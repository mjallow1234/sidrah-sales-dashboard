import type { NextRequest } from 'next/server';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { createHistoricalVisitValuationPreview } from '@/services/historicalVisitValuationService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const data = await createHistoricalVisitValuationPreview(session.userId);
    return Response.json({ status: 'success', data });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 500
      : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to create valuation preview.' }, { status });
  }
}
