import { NextRequest } from 'next/server';
import { isAdminRole } from '@/lib/authorization';
import { forbiddenResponse, getVerifiedSession, unauthorizedResponse } from '@/lib/session';
import { correctSecondaryIds, previewSecondaryIdCorrections } from '@/services/vendorSecondaryIdCorrectionService';

async function requireAdmin(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!session.userId || !isAdminRole(session.role)) return forbiddenResponse();
  return session;
}

export async function GET(request: NextRequest) {
  const session = await requireAdmin(request);
  if (session instanceof Response) return session;
  try {
    return Response.json({ status: 'success', data: await previewSecondaryIdCorrections() });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const session = await requireAdmin(request);
  if (session instanceof Response) return session;
  try {
    return Response.json({ status: 'success', data: await correctSecondaryIds({ userId: session.userId!, role: session.role }) });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
