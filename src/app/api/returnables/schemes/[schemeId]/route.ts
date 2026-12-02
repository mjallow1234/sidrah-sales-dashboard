import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { listReturnableSchemeVersions, updateReturnableScheme } from '@/services/returnableItemsService';

export async function GET(request: NextRequest, { params }: { params: Promise<{ schemeId: string }> }) {
  const session = await requirePermission(request, 'returnables.schemes.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role)) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try { return Response.json({ status: 'success', data: await listReturnableSchemeVersions((await params).schemeId) }); }
  catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 }); }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ schemeId: string }> }) {
  const session = await requirePermission(request, 'returnables.schemes.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const { schemeId } = await params;
    return Response.json({ status: 'success', data: await updateReturnableScheme(schemeId, await request.json(), session.userId) });
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
