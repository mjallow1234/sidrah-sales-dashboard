import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { createReturnableScheme, listReturnableSchemes } from '@/services/returnableItemsService';

function errorResponse(error: unknown) {
  const status = error && typeof error === 'object' && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
  return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
}

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.balances.view');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) && session.role !== 'delivery') return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try {
    const includeInactive = !isAdminRole(session.role) || request.nextUrl.searchParams.get('includeInactive') === '1';
    const schemes = await listReturnableSchemes(includeInactive);
    const visibleSchemes = isAdminRole(session.role) ? schemes : schemes.filter((scheme) => scheme.has_accounting_cutover);
    const data = isAdminRole(session.role) ? schemes : visibleSchemes.map((scheme) => ({
      ...scheme,
      current_version: scheme.current_version ? { ...scheme.current_version, rules: [] } : null,
    }));
    return Response.json({ status: 'success', data });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.schemes.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role) || !session.userId) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  try { return Response.json({ status: 'success', data: await createReturnableScheme(await request.json(), session.userId) }, { status: 201 }); }
  catch (error) { return errorResponse(error); }
}
