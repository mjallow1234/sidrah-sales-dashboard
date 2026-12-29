import { NextRequest, NextResponse } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { reallocateProductPayment } from '@/services/productFinancialTrackingService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    const data = await transaction((connection) => reallocateProductPayment(connection, {
      operationId: String(body.operation_id ?? ''), paymentId: String(body.payment_id ?? ''), allocations: Array.isArray(body.allocations) ? body.allocations : [], refundAmount: body.refund_amount == null ? undefined : String(body.refund_amount), reason: String(body.reason ?? ''), actorUserId: session.userId ?? '',
    }));
    return NextResponse.json({ status: 'success', data });
  } catch (error) {
    return NextResponse.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
