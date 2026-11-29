import nodemailer from 'nodemailer';

export interface SendMailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendMailInput {
  to: string;
  subject: string;
  html: string;
  attachments?: SendMailAttachment[];
}

export interface SendMailResult {
  ok: boolean;
  error?: string;
}

function getFromAddress(): string | undefined {
  return process.env.EMAIL_FROM_ADDRESS?.trim() || undefined;
}

/** True only once a company sending mailbox (SMTP host + from address) is configured — gates every send so a deployment that never set these up fails fast with a clear message instead of a confusing SMTP connection error. */
export function isEmailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && getFromAddress());
}

function getFromHeader(): string {
  const address = getFromAddress()!;
  const name = process.env.EMAIL_FROM_NAME?.trim();
  return name ? `"${name}" <${address}>` : address;
}

// Created fresh per send rather than cached — email sends are a low-volume,
// admin-triggered action, not a hot path, so the small per-call setup cost
// isn't worth the complexity of a cached transporter surviving env changes.
function createTransporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
      : undefined,
  });
}

export async function sendMail(input: SendMailInput): Promise<SendMailResult> {
  if (!isEmailConfigured()) {
    return { ok: false, error: 'Email sending is not configured' };
  }

  try {
    await createTransporter().sendMail({
      from: getFromHeader(),
      to: input.to,
      subject: input.subject,
      html: input.html,
      attachments: input.attachments,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/**
 * Delay between consecutive sends in a bulk loop, so a company mailbox's own
 * sending-rate policy (most SMTP providers cap emails per minute/day) isn't
 * tripped by a burst. Overridable via EMAIL_SEND_DELAY_MS — tests set it to 0.
 */
export function getBulkEmailDelayMs(): number {
  const raw = process.env.EMAIL_SEND_DELAY_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 400;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
