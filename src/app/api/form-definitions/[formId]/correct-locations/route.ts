import { NextRequest } from 'next/server';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { correctVendorLocations, previewVendorLocationCorrection } from '@/services/formDefinitionService';

export async function POST(request: NextRequest, context: { params: Promise<{ formId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    const formId = (await context.params).formId;
    const preview = body?.preview === true;
    const data = preview
      ? await previewVendorLocationCorrection(formId, body?.locations, body?.target_location, session.role)
      : await correctVendorLocations(formId, body?.locations, body?.target_location, session.userId!, session.role);
    return Response.json({ status: 'success', data });
  } catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
