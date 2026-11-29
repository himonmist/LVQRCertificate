import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { parseJsonBody, unauthorized, notFound } from '@/lib/apiHelpers';
import { getAdminContext } from '@/lib/adminContext';
import { certificateBulkEmailInputSchema } from '@/lib/validation';
import { isEmailConfigured } from '@/lib/email';
import { sendProgramCertificatesToAddress } from '@/lib/certificateEmail';
import { logAudit } from '@/lib/audit';

// Sends one email per certificate (throttled — see email.ts) to a single
// address; can run long for large programs, same reasoning as the bulk
// generate route's maxDuration — see README.md's scope notes.
export const maxDuration = 60;

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  const program = await prisma.trainingProgram.findUnique({ where: { id: params.id } });
  if (!program) return notFound('Program not found');

  if (!isEmailConfigured()) {
    return NextResponse.json({ error: 'Email sending is not configured on this deployment' }, { status: 400 });
  }

  const parsed = await parseJsonBody(request, certificateBulkEmailInputSchema);
  if (!parsed.success) return parsed.response;

  const { sent, failed } = await sendProgramCertificatesToAddress(params.id, parsed.data.toEmail);

  await logAudit({
    adminId: admin.adminId,
    action: 'bulk_email_certificates',
    entity: 'program',
    entityId: params.id,
    details: { toEmail: parsed.data.toEmail, sent, failed: failed.length },
  });

  return NextResponse.json({ sent, failed });
}
