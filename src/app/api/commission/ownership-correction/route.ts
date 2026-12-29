import { NextRequest, NextResponse } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { correctCommissionOwnership } from '@/services/commissionService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    const result = await transaction((connection) => correctCommissionOwnership(connection, {
      operationId: String(body.operation_id ?? ''), obligationId: String(body.obligation_id ?? ''), targetAgentUserId: String(body.target_agent_user_id ?? ''), actorUserId: session.userId ?? '', reason: String(body.reason ?? ''),
    }));
    return NextResponse.json({ status: 'success', data: result });
  } catch (error) {
    return NextResponse.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
