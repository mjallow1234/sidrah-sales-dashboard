import { NextRequest, NextResponse } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { validateActivationTransition } from '@/services/commissionFoundationService';
import { postCommissionEntries } from '@/services/commissionService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  const [rows] = await getPool().query(`SELECT * FROM commission_activation_states WHERE system_id='commission_management'`);
  const [history] = await getPool().query(`SELECT previous_mode,new_mode,transition_reason,actor_user_id,occurred_at,operation_id FROM commission_activation_transitions WHERE system_id='commission_management' ORDER BY occurred_at DESC`);
  return NextResponse.json({ data: (rows as any[])[0] ?? null, history });
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    const mode = String(body.mode);
    const reason = String(body.reason ?? '').trim();
    const operationId = String(body.operation_id ?? '').trim();
    if (!reason || !operationId) throw new Error('Activation reason and operation_id are required.');
    await transaction(async connection => {
      const [rows] = await connection.query<any[]>(`SELECT * FROM commission_activation_states WHERE system_id='commission_management' FOR UPDATE`);
      const current = String(rows[0]?.current_mode ?? 'INACTIVE');
      if (current === mode) return;
      if (!validateActivationTransition('commission_management', current as any, mode as any)) throw new Error(`Invalid commission transition from ${current} to ${mode}.`);
      if (mode === 'ACTIVE') {
        const [tracking] = await connection.query<any[]>(`SELECT current_mode FROM commission_activation_states WHERE system_id='product_tracking' FOR UPDATE`);
        if (String(tracking[0]?.current_mode ?? 'DISABLED') !== 'CAPTURING') throw new Error('Product financial tracking must be CAPTURING before commission can be activated.');
      }
      await connection.query(`UPDATE commission_activation_states SET current_mode=?,state_version=state_version+1,last_actor=?,last_operation_id=?,activated_at=CASE WHEN ?='ACTIVE' AND activated_at IS NULL THEN CURRENT_TIMESTAMP(6) ELSE activated_at END,updated_at=CURRENT_TIMESTAMP(6) WHERE system_id='commission_management'`, [mode, session.userId, operationId, mode]);
      await connection.query(`INSERT INTO commission_activation_transitions (transition_id,system_id,previous_mode,new_mode,state_version,operation_id,actor_user_id,transition_reason,occurred_at) SELECT ?, 'commission_management', ?, ?, state_version, ?, ?, ?, CURRENT_TIMESTAMP(6) FROM commission_activation_states WHERE system_id='commission_management'`, [`CAT_${Date.now()}`, current, mode, operationId, session.userId, reason]);
      if (mode === 'ACTIVE') await postCommissionEntries(connection, session.userId ?? '', operationId);
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
