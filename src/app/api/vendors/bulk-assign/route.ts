import type { NextRequest } from 'next/server';
import { forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { bulkAssignVendors, previewBulkVendorAssignment } from '@/services/vendorService';

function inputFrom(payload: any) {
  return {
    preview: payload?.preview === true,
    vendor_ids: Array.isArray(payload?.vendor_ids) ? payload.vendor_ids.map(String).filter(Boolean) : [],
    select_all_matching: payload?.select_all_matching === true,
    filters: payload?.filters ?? {},
    sales_rep_id: payload?.sales_rep_id ? String(payload.sales_rep_id) : null,
  };
}

export async function POST(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.assign');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const payload = inputFrom(await request.json());
    const preview = payload.preview === true;
    const data = preview
      ? await previewBulkVendorAssignment(payload)
      : await bulkAssignVendors({ ...payload, actor_user_id: session.userId ?? 'system' });
    return Response.json({ status: 'success', data });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error ? Number((error as any).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
