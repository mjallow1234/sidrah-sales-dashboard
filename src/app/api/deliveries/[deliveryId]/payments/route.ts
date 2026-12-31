import type { NextRequest } from 'next/server';
import { canRecordDeliveryPayment } from '@/lib/authorization';
import { forbiddenResponse, getVerifiedSession, unauthorizedResponse } from '@/lib/session';
import { databaseOutcomeUnknownResponse } from '@/lib/apiErrorHandling.mjs';
import { getDeliveryPayments, recordDeliveryPayment } from '@/services/deliveryPaymentService';

function getDeliveryId(request: NextRequest): string { const parts = request.nextUrl.pathname.split('/').filter(Boolean); return parts[parts.length - 2] || ''; }

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  try { return Response.json({ status: 'success', data: await getDeliveryPayments(getDeliveryId(request)) }); }
  catch (error: unknown) { const status = error instanceof Error && 'status' in error ? Number((error as any).status) : 500; return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status }); }
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!canRecordDeliveryPayment(session.role)) return forbiddenResponse();
  try {
    const payload = await request.json().catch(() => ({}));
    const result = await recordDeliveryPayment(getDeliveryId(request), payload?.amount, payload?.payment_option_id, session.userId ?? '', request.headers.get('Idempotency-Key'));
    return Response.json({ status: 'success', data: result }, { status: result.replayed ? 200 : 201 });
  } catch (error: unknown) {
    const ambiguous = databaseOutcomeUnknownResponse(error);
    if (ambiguous) return ambiguous;
    const status = error instanceof Error && 'status' in error ? Number((error as any).status) : 500;
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: string }).code : undefined;
    if (code === 'PAYMENT_OUTCOME_UNKNOWN') {
      return Response.json({
        status: 'error',
        code,
        outcome: 'unknown',
        retryable: true,
        retryPolicy: 'same_key_same_payload',
        message: 'We could not confirm whether this payment completed. Retry only with the same Idempotency-Key and unchanged payment details.',
      }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) }, { status });
  }
}
