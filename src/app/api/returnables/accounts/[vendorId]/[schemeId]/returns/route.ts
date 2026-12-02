import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { recordIndependentReturn, ReturnableItemsError } from '@/services/returnableItemsService';

export async function POST(request: NextRequest, { params }: { params: Promise<{ vendorId: string; schemeId: string }> }) {
  const session = await requirePermission(request, 'returnables.returns.record');
  if (session instanceof Response) return session;
  if (!session.userId) return Response.json({ status: 'error', message: 'Authenticated user is required.' }, { status: 403 });
  try {
    const { vendorId, schemeId } = await params;
    let body: any;
    try { body = await request.json(); }
    catch { return Response.json({ status: 'error', message: 'A valid JSON request body is required.' }, { status: 400 }); }
    const data = await recordIndependentReturn({
      vendorId, schemeId, actorUserId: session.userId,
      quantityReceived: body?.quantity_received, operationId: body?.operation_id,
    });
    return Response.json({ status: 'success', data }, { status: data.replayed ? 200 : 201 });
  } catch (error) {
    const status = error instanceof ReturnableItemsError ? error.statusCode : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
