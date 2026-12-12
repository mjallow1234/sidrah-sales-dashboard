import { NextRequest } from 'next/server';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { importExistingVendorLocations } from '@/services/formDefinitionService';

export async function POST(request: NextRequest, context: { params: Promise<{ formId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    return Response.json({ status: 'success', data: await importExistingVendorLocations((await context.params).formId, body?.locations, session.userId!, session.role) });
  } catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
