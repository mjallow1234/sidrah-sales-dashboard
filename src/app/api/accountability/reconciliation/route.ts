import type { NextRequest } from 'next/server';
import { getPool, transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { previewAccountabilityReconciliation, reconcileAccountabilityHandover } from '@/services/accountabilityReconciliationService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request); if (!session || !session.userId) return unauthorizedResponse();
  const permission = await requirePermission(request, 'accountability.view'); if (permission instanceof Response) return permission;
  if (!isAdminRole(session.role)) return forbiddenResponse();
  const handoverId = request.nextUrl.searchParams.get('handoverId');
  if (!handoverId) return Response.json({ status: 'error', message: 'handoverId is required.' }, { status: 400 });
  const connection = await getPool().getConnection(); try { return Response.json({ status: 'success', data: await previewAccountabilityReconciliation(connection, handoverId) }); } catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 }); } finally { connection.release(); }
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request); if (!session || !session.userId) return unauthorizedResponse();
  const permission = await requirePermission(request, 'accountability.handovers.manage'); if (permission instanceof Response) return permission;
  if (!isAdminRole(session.role)) return forbiddenResponse();
  const body = await request.json() as { handover_id?: string; reason?: string; operation_id?: string };
  const handoverId = body.handover_id?.trim(); const reason = body.reason?.trim();
  if (!handoverId || !reason) return Response.json({ status: 'error', message: 'Handover and correction reason are required.' }, { status: 400 });
  const safeHandoverId = handoverId; const safeReason = reason;
  const actorUserId = String(session.userId);
  try { const data = await transaction((connection) => reconcileAccountabilityHandover(connection, { handoverId: safeHandoverId, reason: safeReason, operationId: body.operation_id?.trim() || `AR_${safeHandoverId}`, actorUserId })); return Response.json({ status: 'success', data }); } catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
