import type { NextRequest } from 'next/server';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { approveHistoricalVisitValuationBatch } from '@/services/historicalVisitValuationService';

export async function POST(request: NextRequest, context: { params: Promise<{ batchId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const { batchId } = await context.params;
    const body = await request.json();
    const data = await approveHistoricalVisitValuationBatch(batchId, session.userId, body?.reason);
    return Response.json({ status: 'success', data });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 500
      : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to approve historical valuation.' }, { status });
  }
}
