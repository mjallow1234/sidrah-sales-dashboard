import { NextRequest, NextResponse } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { transferObligationAccountability } from '@/services/productFinancialTrackingService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    await transaction((connection) => transferObligationAccountability(connection, {
      operationId: String(body.operation_id ?? ''), obligationId: String(body.obligation_id ?? ''), fromAgentUserId: body.from_agent_user_id == null ? null : String(body.from_agent_user_id), toAgentUserId: String(body.to_agent_user_id ?? ''), valueAmount: String(body.value_amount ?? ''), reason: String(body.reason ?? ''), actorUserId: session.userId ?? '',
    }));
    return NextResponse.json({ status: 'success' });
  } catch (error) {
    return NextResponse.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
