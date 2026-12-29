import { NextRequest, NextResponse } from 'next/server';
import { transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { recordAccountabilityEvidence } from '@/services/productFinancialTrackingService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    await transaction(connection => recordAccountabilityEvidence(connection, {
      operationId: String(body.operation_id ?? ''), paymentId: String(body.payment_id ?? ''), amount: String(body.amount ?? ''), method: String(body.evidence_method ?? 'administrative'), reference: body.evidence_reference ?? null, reason: body.reason ?? null, actorUserId: session.userId ?? '', verified: body.verified === true,
    }));
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
