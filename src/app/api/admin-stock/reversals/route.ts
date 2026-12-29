import { NextRequest, NextResponse } from 'next/server';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { compensateStockRetrievalDisposition, previewStockRetrievalReversal, reverseStockRetrieval } from '@/services/adminStockRetrievalReversalService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const movementId = request.nextUrl.searchParams.get('movementId');
    if (!movementId) return NextResponse.json({ status: 'error', message: 'movementId is required.' }, { status: 400 });
    return NextResponse.json({ status: 'success', data: await previewStockRetrievalReversal(movementId) });
  } catch (error: any) { return NextResponse.json({ status: 'error', message: error?.message ?? String(error) }, { status: error?.statusCode ?? 500 }); }
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const payload = await request.json();
    if (payload.action === 'compensate_disposition') {
      return NextResponse.json({ status: 'success', data: await compensateStockRetrievalDisposition(payload.movement_id, payload.reason, { userId: session.userId ?? '' }) });
    }
    return NextResponse.json({ status: 'success', data: await reverseStockRetrieval(payload.movement_id, payload.reason, { userId: session.userId ?? '' }, payload.operation_id) });
  } catch (error: any) { return NextResponse.json({ status: 'error', message: error?.message ?? String(error) }, { status: error?.statusCode ?? 500 }); }
}
