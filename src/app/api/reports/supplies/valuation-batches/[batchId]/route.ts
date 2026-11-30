import type { NextRequest } from 'next/server';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { getHistoricalVisitValuationBatch } from '@/services/historicalVisitValuationService';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ batchId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const { batchId } = await context.params;
    const data = await getHistoricalVisitValuationBatch(batchId, session.userId);
    return Response.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 500 : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to inspect historical valuation batch.' }, { status });
  }
}
