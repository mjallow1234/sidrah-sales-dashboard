import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { approveCommissionEntries, CommissionControlError } from '@/services/commissionControlService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    return NextResponse.json({ success: true, data: await approveCommissionEntries({ entryIds: Array.isArray(body.entry_ids) ? body.entry_ids.map(String) : [], actorUserId: session.userId ?? '', role: session.role as any, operationId: String(body.operation_id ?? '').trim(), reason: body.reason }) });
  } catch (error) {
    const status = error instanceof CommissionControlError ? error.statusCode : 400;
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status });
  }
}

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  const [rows] = await getPool().query(`SELECT ce.*,
    COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS current_status,
    COALESCE((SELECT SUM(CASE WHEN a.entry_sign='positive' THEN a.amount ELSE -a.amount END) FROM commission_payment_allocations a WHERE a.entry_id=ce.entry_id),0) AS paid_amount,
    (SELECT e.created_at FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id AND e.to_status='approved' ORDER BY e.created_at ASC,e.event_id ASC LIMIT 1) AS approved_at,
    (SELECT e.created_by FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id AND e.to_status='approved' ORDER BY e.created_at ASC,e.event_id ASC LIMIT 1) AS approved_by,
    (SELECT u.name FROM commission_entry_state_events e LEFT JOIN app_users u ON u.user_id=e.created_by WHERE e.entry_id=ce.entry_id AND e.to_status='approved' ORDER BY e.created_at ASC,e.event_id ASC LIMIT 1) AS approved_by_name
    FROM commission_entries ce ORDER BY ce.created_at DESC`);
  return NextResponse.json({ success: true, data: rows });
}
