import { prisma } from './db';
import { renderCertificateAssets } from './certificateService';
import { sendMail, sleep, getBulkEmailDelayMs } from './email';

export interface EmailActionResult {
  ok: boolean;
  error?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function certificateEmailHtml(opts: {
  participantName: string;
  programTitle: string;
  certificateUid: string;
  verifyUrl: string;
}): string {
  return `
    <p>Dear ${escapeHtml(opts.participantName)},</p>
    <p>Congratulations on completing <strong>${escapeHtml(opts.programTitle)}</strong>. Your certificate is attached to this email as a PDF.</p>
    <p>You can verify it at any time here: <a href="${opts.verifyUrl}">${opts.verifyUrl}</a></p>
    <p style="color:#666;font-size:12px;">Certificate ID: ${opts.certificateUid}</p>
  `.trim();
}

/** Emails one certificate's PDF to the participant's own email address on file. */
export async function sendCertificateEmailToParticipant(certificateUid: string): Promise<EmailActionResult> {
  const certificate = await prisma.certificate.findUnique({
    where: { certificateUid },
    include: { participant: true, program: { select: { title: true } } },
  });
  if (!certificate) return { ok: false, error: 'Certificate not found' };
  if (!certificate.participant.email) {
    return { ok: false, error: 'This participant has no email address on file' };
  }

  const assets = await renderCertificateAssets(certificateUid);
  if (!assets) return { ok: false, error: 'Could not render certificate' };

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? '';
  const verifyUrl = `${appUrl}/verify/${certificateUid}`;

  const result = await sendMail({
    to: certificate.participant.email,
    subject: `Your certificate for ${certificate.program.title}`,
    html: certificateEmailHtml({
      participantName: certificate.participant.fullName,
      programTitle: certificate.program.title,
      certificateUid,
      verifyUrl,
    }),
    attachments: [{ filename: `${certificateUid}.pdf`, content: assets.pdf, contentType: 'application/pdf' }],
  });

  if (result.ok) {
    await prisma.certificate.update({
      where: { certificateUid },
      data: { lastEmailedAt: new Date() },
    });
  }

  return result;
}

export interface BulkEmailResult {
  sent: number;
  failed: string[];
}

/**
 * Sends every active certificate in a program to one admin-chosen address —
 * one email per certificate (each with its own PDF), all to the same
 * destination, throttled between sends (see email.ts's getBulkEmailDelayMs)
 * so a company mailbox's own sending-rate policy isn't tripped.
 */
export async function sendProgramCertificatesToAddress(
  programId: string,
  toEmail: string
): Promise<BulkEmailResult> {
  const certificates = await prisma.certificate.findMany({
    where: { programId, status: 'active' },
    include: { participant: true, program: { select: { title: true } } },
    orderBy: { issuedAt: 'asc' },
  });

  const delayMs = getBulkEmailDelayMs();
  let sent = 0;
  const failed: string[] = [];

  for (const certificate of certificates) {
    const assets = await renderCertificateAssets(certificate.certificateUid);
    if (!assets) {
      failed.push(certificate.certificateUid);
      continue;
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? '';
    const verifyUrl = `${appUrl}/verify/${certificate.certificateUid}`;
    const result = await sendMail({
      to: toEmail,
      subject: `Certificate — ${certificate.participant.fullName} — ${certificate.program.title}`,
      html: certificateEmailHtml({
        participantName: certificate.participant.fullName,
        programTitle: certificate.program.title,
        certificateUid: certificate.certificateUid,
        verifyUrl,
      }),
      attachments: [
        { filename: `${certificate.certificateUid}.pdf`, content: assets.pdf, contentType: 'application/pdf' },
      ],
    });

    if (result.ok) sent += 1;
    else failed.push(certificate.certificateUid);

    if (delayMs > 0) await sleep(delayMs);
  }

  return { sent, failed };
}
