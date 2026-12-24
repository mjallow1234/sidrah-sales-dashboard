import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { getVendorActivityReport, normalizeVendorActivityFilters } from '@/services/vendorActivityService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.view');
  if (session instanceof Response) return session;
  try {
    const params = Object.fromEntries(request.nextUrl.searchParams.entries());
    const page = Number(params.page ?? 1); const pageSize = Number(params.pageSize ?? 25);
    return Response.json({ status: 'success', data: await getVendorActivityReport(normalizeVendorActivityFilters(params), session, page, pageSize) });
  } catch (error: any) { return Response.json({ status: 'error', message: error?.message ?? String(error) }, { status: 400 }); }
}


