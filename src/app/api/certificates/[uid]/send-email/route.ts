import { NextRequest, NextResponse } from 'next/server';
import { unauthorized, notFound } from '@/lib/apiHelpers';
import { getAdminContext } from '@/lib/adminContext';
import { isValidCertificateUidFormat } from '@/lib/certificateId';
import { isEmailConfigured } from '@/lib/email';
import { sendCertificateEmailToParticipant } from '@/lib/certificateEmail';
import { logAudit } from '@/lib/audit';

export async function POST(request: NextRequest, { params }: { params: { uid: string } }) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  if (!isValidCertificateUidFormat(params.uid)) return notFound('Certificate not found');

  if (!isEmailConfigured()) {
    return NextResponse.json({ error: 'Email sending is not configured on this deployment' }, { status: 400 });
  }

  const result = await sendCertificateEmailToParticipant(params.uid);
  if (!result.ok) {
    const status = result.error === 'Certificate not found' ? 404 : 400;
    return NextResponse.json({ error: result.error ?? 'Failed to send email' }, { status });
  }

  await logAudit({
    adminId: admin.adminId,
    action: 'send_certificate_email',
    entity: 'certificate',
    entityId: params.uid,
    details: { certificateUid: params.uid },
  });

  return NextResponse.json({ ok: true });
}
