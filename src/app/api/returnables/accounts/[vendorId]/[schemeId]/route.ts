import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { getReturnableAccountHistory } from '@/services/returnableItemsService';

export async function GET(request: NextRequest, { params }: { params: Promise<{ vendorId: string; schemeId: string }> }) {
  const session = await requirePermission(request, 'returnables.history.view');
  if (session instanceof Response) return session;
  try {
    const { vendorId, schemeId } = await params;
    const query = request.nextUrl.searchParams;
    return Response.json({ status: 'success', data: await getReturnableAccountHistory(vendorId, schemeId, Number(query.get('page')) || 1, Number(query.get('pageSize')) || 50) });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
