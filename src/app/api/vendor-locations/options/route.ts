import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { getVendorLocationConfiguration } from '@/services/formDefinitionService';

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.view');
  if (session instanceof Response) return session;
  try { return Response.json({ status: 'success', data: await getVendorLocationConfiguration() }); }
  catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 503 }); }
}
