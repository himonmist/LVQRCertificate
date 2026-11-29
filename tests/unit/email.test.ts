import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMailMock = vi.fn();
const createTransportMock = vi.fn((..._args: unknown[]) => ({ sendMail: sendMailMock }));

vi.mock('nodemailer', () => ({
  default: { createTransport: (...args: unknown[]) => createTransportMock(...args) },
}));

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  sendMailMock.mockReset();
  createTransportMock.mockClear();
  process.env = { ...ORIGINAL_ENV };
  delete process.env.SMTP_HOST;
  delete process.env.EMAIL_FROM_ADDRESS;
  delete process.env.EMAIL_SEND_DELAY_MS;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('isEmailConfigured', () => {
  it('is false when SMTP_HOST or EMAIL_FROM_ADDRESS is missing', async () => {
    const { isEmailConfigured } = await import('@/lib/email');
    expect(isEmailConfigured()).toBe(false);

    process.env.SMTP_HOST = 'smtp.example.com';
    expect(isEmailConfigured()).toBe(false);
  });

  it('is true once both SMTP_HOST and EMAIL_FROM_ADDRESS are set', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.EMAIL_FROM_ADDRESS = 'certificates@example.com';
    const { isEmailConfigured } = await import('@/lib/email');
    expect(isEmailConfigured()).toBe(true);
  });
});

describe('sendMail', () => {
  it('refuses to send when email is not configured, without touching nodemailer', async () => {
    const { sendMail } = await import('@/lib/email');
    const result = await sendMail({ to: 'a@example.com', subject: 'Hi', html: '<p>Hi</p>' });
    expect(result).toEqual({ ok: false, error: 'Email sending is not configured' });
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it('sends through nodemailer with the configured From header when configured', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '465';
    process.env.SMTP_SECURE = 'true';
    process.env.SMTP_USER = 'user@example.com';
    process.env.SMTP_PASSWORD = 'app-password';
    process.env.EMAIL_FROM_ADDRESS = 'certificates@example.com';
    process.env.EMAIL_FROM_NAME = 'LinkVision Certificates';
    sendMailMock.mockResolvedValue({ messageId: 'abc' });

    const { sendMail } = await import('@/lib/email');
    const result = await sendMail({
      to: 'participant@example.com',
      subject: 'Your certificate',
      html: '<p>Congrats</p>',
      attachments: [{ filename: 'cert.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' }],
    });

    expect(result).toEqual({ ok: true });
    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        auth: { user: 'user@example.com', pass: 'app-password' },
      })
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"LinkVision Certificates" <certificates@example.com>',
        to: 'participant@example.com',
        subject: 'Your certificate',
      })
    );
  });

  it('returns ok:false with the error message when the SMTP send itself fails', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.EMAIL_FROM_ADDRESS = 'certificates@example.com';
    sendMailMock.mockRejectedValue(new Error('connection refused'));

    const { sendMail } = await import('@/lib/email');
    const result = await sendMail({ to: 'a@example.com', subject: 'Hi', html: '<p>Hi</p>' });
    expect(result).toEqual({ ok: false, error: 'connection refused' });
  });
});

describe('getBulkEmailDelayMs', () => {
  it('defaults to 400ms when unset or invalid', async () => {
    const { getBulkEmailDelayMs } = await import('@/lib/email');
    expect(getBulkEmailDelayMs()).toBe(400);

    process.env.EMAIL_SEND_DELAY_MS = 'not-a-number';
    vi.resetModules();
    const reimported = await import('@/lib/email');
    expect(reimported.getBulkEmailDelayMs()).toBe(400);
  });

  it('honors a valid override, including 0 for tests', async () => {
    process.env.EMAIL_SEND_DELAY_MS = '0';
    const { getBulkEmailDelayMs } = await import('@/lib/email');
    expect(getBulkEmailDelayMs()).toBe(0);
  });
});
