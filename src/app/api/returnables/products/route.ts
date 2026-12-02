import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { isAdminRole } from '@/lib/authorization';
import { listReturnableProducts } from '@/services/returnableItemsService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'returnables.schemes.manage');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role)) return Response.json({ status: 'error', message: 'Forbidden.' }, { status: 403 });
  return Response.json({ status: 'success', data: await listReturnableProducts() });
}
