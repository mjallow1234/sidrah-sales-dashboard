import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { getVendorActivityPreferences, saveVendorActivityPreferences } from '@/services/vendorActivityService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.view');
  if (session instanceof Response) return session;
  return Response.json({ status: 'success', data: await getVendorActivityPreferences(session.userId ?? '') });
}

export async function PUT(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.view');
  if (session instanceof Response) return session;
  try { return Response.json({ status: 'success', data: await saveVendorActivityPreferences(session.userId ?? '', await request.json()) }); }
  catch (error: any) { return Response.json({ status: 'error', message: error?.message ?? String(error) }, { status: 400 }); }
}


