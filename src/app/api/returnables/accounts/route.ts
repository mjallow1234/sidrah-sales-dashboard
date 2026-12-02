import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { listReturnableAccounts } from '@/services/returnableItemsService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.balances.view');
  if (session instanceof Response) return session;
  try {
    const query = request.nextUrl.searchParams;
    const page = Math.max(1, Number(query.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize')) || 25));
    const result = await listReturnableAccounts({
      admin: isAdminRole(session.role),
      query: query.get('search') || undefined,
      schemeId: query.get('schemeId') || undefined,
      page,
      pageSize,
    });
    return Response.json({ status: 'success', data: result });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
