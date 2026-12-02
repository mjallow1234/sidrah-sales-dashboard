import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { createReconciliationPreview, getReconciliationBatch, listReconciliationBatches, previewReturnableReconciliation } from '@/services/returnableItemsService';

function responseError(error: unknown) {
  const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
  return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
}
export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.reconciliation.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role)) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const q = request.nextUrl.searchParams;
    if (q.get('list') === '1') return Response.json({ status: 'success', data: await listReconciliationBatches(Number(q.get('page')) || 1, Number(q.get('pageSize')) || 25) });
    if (q.get('batchId')) return Response.json({ status: 'success', data: await getReconciliationBatch(q.get('batchId') as string) });
    const schemeId = q.get('schemeId') || '';
    const versionId = q.get('versionId') || '';
    if (!schemeId || !versionId) return Response.json({ status: 'error', message: 'schemeId and versionId are required.' }, { status: 400 });
    return Response.json({ status: 'success', data: await previewReturnableReconciliation(schemeId, versionId, q.get('includeLegacyReturns') === '1') });
  } catch (error) { return responseError(error); }
}
export async function POST(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.reconciliation.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const body = await request.json();
    const data = await createReconciliationPreview(String(body.scheme_id ?? ''), String(body.scheme_version_id ?? ''), session.userId, body.reason, body.include_legacy_returns === true);
    return Response.json({ status: 'success', data }, { status: 201 });
  } catch (error) { return responseError(error); }
}
