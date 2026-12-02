import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { createAdministrativeAdjustment } from '@/services/returnableItemsService';

export async function POST(request: NextRequest, { params }: { params: Promise<{ vendorId: string; schemeId: string }> }) {
  const session = await requirePermission(request, 'returnables.adjustments.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const { vendorId, schemeId } = await params;
    const body = await request.json();
    const data = await createAdministrativeAdjustment({
      vendorId, schemeId, actorUserId: session.userId, delta: body.quantity_delta,
      reason: body.reason, opening: Boolean(body.opening_balance), operationId: body.operation_id, correctionOf: body.correction_of,
    });
    return Response.json({ status: 'success', data }, { status: 201 });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
