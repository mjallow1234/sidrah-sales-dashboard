import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { approveReconciliation } from '@/services/returnableItemsService';

export async function POST(request: NextRequest, { params }: { params: Promise<{ batchId: string }> }) {
  const session = await requirePermission(request, 'returnables.reconciliation.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const { batchId } = await params;
    const body = await request.json();
    return Response.json({ status: 'success', data: await approveReconciliation(batchId, session.userId, body.reason, body.acknowledge_exceptions === true) });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
