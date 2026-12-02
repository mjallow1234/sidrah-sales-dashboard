import type { NextRequest } from 'next/server';
import { isAdminRole } from '@/lib/authorization';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { correctReturnableTransaction } from '@/services/returnableItemsService';

export async function POST(request: NextRequest, { params }: { params: Promise<{ vendorId: string; schemeId: string; transactionId: string }> }) {
  const session = await requirePermission(request, 'returnables.adjustments.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const { vendorId, schemeId, transactionId } = await params;
    const body = await request.json();
    const data = await correctReturnableTransaction({
      vendorId, schemeId, transactionId, actorUserId: session.userId,
      correctedQuantity: body.corrected_quantity, reason: body.reason, operationId: body.operation_id,
    });
    return Response.json({ status: 'success', data }, { status: data.replayed ? 200 : 201 });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
