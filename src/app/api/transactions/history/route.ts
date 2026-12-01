import type { NextRequest } from 'next/server';
import { forbiddenResponse, getVerifiedSession, unauthorizedResponse } from '@/lib/session';
import { resolveTransactionHistoryScope } from '@/lib/transactionHistory/query.mjs';
import { getTransactionHistory } from '@/services/transactionHistoryService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  const requestedSalesRepId = request.nextUrl.searchParams.get('salesRepId');
  const scope = resolveTransactionHistoryScope(session.role, session.sales_rep_id, requestedSalesRepId);
  if (!scope.allowed) return forbiddenResponse();
  try {
    const data = await getTransactionHistory(request.nextUrl.searchParams, {
      // This mandatory scope is always derived from the signed session, never the URL.
      ownerSalesRepId: scope.ownerSalesRepId,
    });
    return Response.json({ status: 'success', data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to retrieve transaction history.';
    const status = error instanceof TypeError ? 400 : 500;
    return Response.json({ status: 'error', message }, { status });
  }
}
