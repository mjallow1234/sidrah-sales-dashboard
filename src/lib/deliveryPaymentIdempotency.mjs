import { createHash } from 'node:crypto';

export const DELIVERY_PAYMENT_CREATE_SCOPE = 'delivery-payment-create:v1';

export function normalizeDeliveryPaymentIdempotencyKey(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)
    ? normalized
    : null;
}

export function createDeliveryPaymentFingerprint({ deliveryId, actorUserId, amountCents, paymentOptionId }) {
  const canonical = JSON.stringify({
    scope: DELIVERY_PAYMENT_CREATE_SCOPE,
    deliveryId: String(deliveryId),
    actorUserId: String(actorUserId),
    amountCents: String(amountCents),
    paymentOptionId: String(paymentOptionId),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function isSameDeliveryPaymentRequest(existing, expected) {
  return existing?.delivery_id === expected.deliveryId
    && existing?.recorded_by === expected.actorUserId
    && existing?.payment_option_id === expected.paymentOptionId
    && existing?.request_fingerprint === expected.fingerprint;
}

export async function runDeliveryPaymentIdempotentWrite(input) {
  const expected = {
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId,
    paymentOptionId: input.paymentOptionId,
    fingerprint: input.fingerprint,
  };

  const resultForExisting = async (repository, existing, replayed) => {
    if (!isSameDeliveryPaymentRequest(existing, expected)) throw input.onMismatch();
    const history = await repository.listPayments(input.deliveryId);
    return { ...history, payment_id: existing.payment_id, idempotency_key: input.idempotencyKey, replayed };
  };

  const findCommittedResult = async () => {
    const repository = input.createFreshRepository();
    const existing = await repository.findIdempotentPayment(input.idempotencyKey);
    return existing ? resultForExisting(repository, existing, true) : null;
  };

  try {
    return await input.transaction(async (connection) => {
      const repository = input.createRepository(connection);
      const existing = await repository.findIdempotentPayment(input.idempotencyKey);
      if (existing) return resultForExisting(repository, existing, true);
      await repository.ensureDelivery(input.deliveryId);
      const option = await repository.findActiveOption(input.paymentOptionId);
      await repository.createPayment({
        payment_id: input.paymentId,
        delivery_id: input.deliveryId,
        payment_option_id: option.payment_option_id,
        payment_method: option.name,
        amount: input.amount,
        recorded_by: input.actorUserId,
        idempotency_key: input.idempotencyKey,
        request_fingerprint: input.fingerprint,
      });
      const history = await repository.listPayments(input.deliveryId);
      return { ...history, payment_id: input.paymentId, idempotency_key: input.idempotencyKey, replayed: false };
    });
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined;
    if (code === 'ER_DUP_ENTRY') {
      try {
        const existing = await findCommittedResult();
        if (existing) return existing;
      } catch (lookupError) {
        if (lookupError instanceof input.mismatchErrorClass) throw lookupError;
        throw input.onOutcomeUnknown();
      }
    }
    if (code === 'AMBIGUOUS_COMMIT_OUTCOME') {
      try {
        const existing = await findCommittedResult();
        if (existing) return existing;
      } catch (lookupError) {
        if (lookupError instanceof input.mismatchErrorClass) throw lookupError;
        throw input.onOutcomeUnknown();
      }
      throw input.onOutcomeUnknown();
    }
    throw error;
  }
}
