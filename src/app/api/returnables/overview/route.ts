import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { getReturnableManagementOverview } from '@/services/returnableItemsService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.reconciliation.manage');
  if (session instanceof Response) return session;
  try {
    const data = await getReturnableManagementOverview();
    return Response.json({ status: 'success', data });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
