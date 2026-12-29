import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { CommissionControlError, createCommissionPayment, reverseCommissionPayment } from '@/services/commissionControlService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  const requestedAgent = request.nextUrl.searchParams.get('agent_user_id');
  if (requestedAgent && !isAdminRole(session.role) && requestedAgent !== session.userId) return forbiddenResponse();
  const agent = isAdminRole(session.role) ? requestedAgent : session.userId;
  const [rows] = await getPool().query(`SELECT cp.*, creator.name AS created_by_name, authorizer.name AS authorized_by_name,
    COALESCE(SUM(CASE WHEN ca.entry_sign='positive' THEN ca.amount ELSE -ca.amount END),0) AS allocated_amount
    FROM commission_payment_batches cp
    LEFT JOIN commission_payment_allocations ca ON ca.payment_id=cp.payment_id
    LEFT JOIN app_users creator ON creator.user_id=cp.created_by
    LEFT JOIN app_users authorizer ON authorizer.user_id=cp.authorized_by
    WHERE (? IS NULL OR cp.agent_user_id=?) GROUP BY cp.payment_id ORDER BY cp.paid_at DESC`, [agent, agent]);
  return NextResponse.json({ success: true, data: rows });
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    if (body.action === 'reverse') return NextResponse.json({ success: true, data: await reverseCommissionPayment({ paymentId: String(body.payment_id), actorUserId: session.userId ?? '', role: session.role as any, operationId: String(body.operation_id ?? '').trim(), reason: body.reason }) });
    return NextResponse.json({ success: true, data: await createCommissionPayment({ agentUserId: String(body.agent_user_id), amount: String(body.amount), paymentMethod: String(body.payment_method ?? ''), paymentReference: body.payment_reference == null ? null : String(body.payment_reference), paidAt: String(body.paid_at ?? ''), actorUserId: session.userId ?? '', role: session.role as any, operationId: String(body.operation_id ?? '').trim(), reason: body.reason, entryIds: Array.isArray(body.entry_ids) ? body.entry_ids.map(String) : undefined }) });
  } catch (error) {
    const status = error instanceof CommissionControlError ? error.statusCode : 400;
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
