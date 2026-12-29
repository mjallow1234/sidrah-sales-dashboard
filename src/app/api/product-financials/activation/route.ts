import { NextRequest, NextResponse } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { setProductTrackingMode } from '@/services/productFinancialTrackingService';
import type { AppUserRole } from '@/lib/authorization';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!['admin', 'super_admin'].includes(String(session.role))) return forbiddenResponse();
  try {
    const body = await request.json();
    await transaction(async connection => setProductTrackingMode(connection, {
      actorUserId: session.userId ?? '',
      role: session.role as AppUserRole,
      mode: body.mode,
      operationId: String(body.operation_id ?? ''),
      reason: String(body.reason ?? ''),
    }));
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!['admin', 'super_admin'].includes(String(session.role))) return forbiddenResponse();
  const [rows] = await getPool().query('SELECT system_id,current_mode,state_version,activated_at,suspended_at FROM commission_activation_states WHERE system_id = \'product_tracking\'');
  const [history] = await getPool().query('SELECT previous_mode,new_mode,transition_reason,actor_user_id,occurred_at,operation_id FROM commission_activation_transitions WHERE system_id = \'product_tracking\' ORDER BY occurred_at DESC');
  return NextResponse.json({ data: (rows as any[])[0] ?? null, history });
}
