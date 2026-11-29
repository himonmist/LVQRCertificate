import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';

const sendMailMock = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: sendMailMock }) },
}));

import { POST as createTrainer } from '@/app/api/trainers/route';
import { POST as createProgram } from '@/app/api/programs/route';
import { POST as assignTrainer } from '@/app/api/programs/[id]/trainers/route';
import { POST as createParticipant } from '@/app/api/programs/[id]/participants/route';
import { POST as generateCertificates } from '@/app/api/programs/[id]/certificates/generate/route';
import { POST as sendCertificateEmail } from '@/app/api/certificates/[uid]/send-email/route';
import { POST as sendBulkEmail } from '@/app/api/programs/[id]/certificates/email-bulk/route';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth';

let ADMIN_HEADERS: Record<string, string>;

beforeAll(async () => {
  // Throttle is set to 0 here only so the bulk-send test doesn't wait on
  // real delays; production defaults to 400ms (see email.ts).
  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.EMAIL_FROM_ADDRESS = 'certificates@example.com';
  process.env.EMAIL_SEND_DELAY_MS = '0';

  const admin = await prisma.admin.create({
    data: {
      name: 'Email Test Admin',
      email: `email-test-admin-${Date.now()}@example.com`,
      passwordHash: await hashPassword('irrelevant-password-1'),
      role: 'admin',
    },
  });
  ADMIN_HEADERS = { 'x-admin-id': admin.id, 'x-admin-role': 'admin' };
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(() => {
  sendMailMock.mockReset();
});

function jsonRequest(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json', ...ADMIN_HEADERS },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function setupProgramWithParticipants(emails: (string | undefined)[]) {
  const trainerRes = await createTrainer(
    jsonRequest('http://localhost:3000/api/trainers', 'POST', {
      name: 'Dr. Email Trainer',
      email: `email-chief-${Date.now()}-${Math.random()}@example.com`,
    })
  );
  const { trainer } = await trainerRes.json();

  const programRes = await createProgram(
    jsonRequest('http://localhost:3000/api/programs', 'POST', {
      title: 'Certificate Email Test Program',
      category: 'workshop',
      organizedBy: 'MN Corporation',
      issuedBy: 'MN Corporation',
      startDate: '2026-05-01',
      endDate: '2026-05-02',
    })
  );
  const { program } = await programRes.json();

  await assignTrainer(
    jsonRequest(`http://localhost:3000/api/programs/${program.id}/trainers`, 'POST', {
      trainerId: trainer.id,
      role: 'chief_trainer',
    }),
    { params: { id: program.id } }
  );

  for (let i = 0; i < emails.length; i++) {
    await createParticipant(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', {
        fullName: `Email Participant ${i} ${Date.now()}`,
        ...(emails[i] ? { email: emails[i] } : {}),
      }),
      { params: { id: program.id } }
    );
  }

  const genRes = await generateCertificates(
    jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/generate`, 'POST', { prefix: 'MNC' }),
    { params: { id: program.id } }
  );
  const { results } = await genRes.json();

  return { program, results };
}

describe('Certificate email delivery', () => {
  it('requires admin auth on the single-certificate send route', async () => {
    const res = await sendCertificateEmail(
      new NextRequest('http://localhost:3000/api/certificates/MNC-2026-X-000001/send-email', { method: 'POST' }),
      { params: { uid: 'MNC-2026-X-000001' } }
    );
    expect(res.status).toBe(401);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('sends the certificate PDF to the participant email on file', async () => {
    sendMailMock.mockResolvedValue({ messageId: 'abc' });
    const { results } = await setupProgramWithParticipants(['participant-with-email@example.com']);
    const uid = results[0].certificateUid;

    const res = await sendCertificateEmail(
      jsonRequest(`http://localhost:3000/api/certificates/${uid}/send-email`, 'POST'),
      { params: { uid } }
    );
    expect(res.status).toBe(200);
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    const sentWith = sendMailMock.mock.calls[0]![0];
    expect(sentWith.to).toBe('participant-with-email@example.com');
    expect(sentWith.attachments[0].filename).toBe(`${uid}.pdf`);

    const auditRows = await prisma.auditLog.findMany({
      where: { action: 'send_certificate_email', entityId: uid },
    });
    expect(auditRows).toHaveLength(1);

    const stored = await prisma.certificate.findUnique({ where: { certificateUid: uid } });
    expect(stored?.lastEmailedAt).not.toBeNull();
  });

  it('allows resending — a second send updates lastEmailedAt again rather than being blocked', async () => {
    sendMailMock.mockResolvedValue({ messageId: 'abc' });
    const { results } = await setupProgramWithParticipants(['resend-me@example.com']);
    const uid = results[0].certificateUid;

    const first = await sendCertificateEmail(
      jsonRequest(`http://localhost:3000/api/certificates/${uid}/send-email`, 'POST'),
      { params: { uid } }
    );
    expect(first.status).toBe(200);
    const firstStored = await prisma.certificate.findUnique({ where: { certificateUid: uid } });
    const firstTimestamp = firstStored!.lastEmailedAt!.getTime();

    await new Promise((resolve) => setTimeout(resolve, 5));

    const second = await sendCertificateEmail(
      jsonRequest(`http://localhost:3000/api/certificates/${uid}/send-email`, 'POST'),
      { params: { uid } }
    );
    expect(second.status).toBe(200);
    expect(sendMailMock).toHaveBeenCalledTimes(2);
    const secondStored = await prisma.certificate.findUnique({ where: { certificateUid: uid } });
    expect(secondStored!.lastEmailedAt!.getTime()).toBeGreaterThan(firstTimestamp);
  });

  it('refuses to send when the participant has no email on file, and never touches the transport', async () => {
    const { results } = await setupProgramWithParticipants([undefined]);
    const uid = results[0].certificateUid;

    const res = await sendCertificateEmail(
      jsonRequest(`http://localhost:3000/api/certificates/${uid}/send-email`, 'POST'),
      { params: { uid } }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/no email address/i);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('bulk-sends every active certificate in a program to one address regardless of each participant\'s own email', async () => {
    sendMailMock.mockResolvedValue({ messageId: 'abc' });
    const { program, results } = await setupProgramWithParticipants(['p1@example.com', undefined, 'p3@example.com']);
    expect(results).toHaveLength(3);

    const res = await sendBulkEmail(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/email-bulk`, 'POST', {
        toEmail: 'hr@example.com',
      }),
      { params: { id: program.id } }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sent).toBe(3);
    expect(body.failed).toEqual([]);
    expect(sendMailMock).toHaveBeenCalledTimes(3);
    for (const call of sendMailMock.mock.calls) {
      expect(call[0]!.to).toBe('hr@example.com');
    }

    const auditRows = await prisma.auditLog.findMany({
      where: { action: 'bulk_email_certificates', entityId: program.id },
    });
    expect(auditRows).toHaveLength(1);

    // A bulk send goes to an admin-chosen address, not the participant's own
    // — it shouldn't flip the "emailed to participant" indicator used on
    // the single-certificate send/resend action.
    for (const r of results) {
      const stored = await prisma.certificate.findUnique({ where: { certificateUid: r.certificateUid } });
      expect(stored?.lastEmailedAt).toBeNull();
    }
  });

  it('validates the bulk destination email address before sending anything', async () => {
    const { program } = await setupProgramWithParticipants(['p1@example.com']);

    const res = await sendBulkEmail(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/email-bulk`, 'POST', {
        toEmail: 'not-an-email',
      }),
      { params: { id: program.id } }
    );
    expect(res.status).toBe(400);
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});
