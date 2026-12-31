import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import type { DeliveryPaymentCorrection, DeliveryPaymentHistory, DeliveryPaymentOption, DeliveryPaymentSummary } from '@/lib/types';
import { DeliveryPaymentRepository } from '@/repositories/DeliveryPaymentRepository';
import { NotFoundError } from '@/repositories/errors';
import { createDeliveryPaymentFingerprint, normalizeDeliveryPaymentIdempotencyKey, runDeliveryPaymentIdempotentWrite } from '@/lib/deliveryPaymentIdempotency.mjs';
import { parseDeliveryPaymentAmount } from '@/lib/deliveryPaymentInput.mjs';

export class DeliveryPaymentHttpError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export class DeliveryPaymentIdempotencyError extends DeliveryPaymentHttpError {
  public readonly code = 'IDEMPOTENCY_KEY_REUSED';
  constructor(status: number, message: string) { super(status, message); }
}

export class DeliveryPaymentOutcomeUnknownError extends DeliveryPaymentHttpError {
  public readonly code = 'PAYMENT_OUTCOME_UNKNOWN';
  constructor() { super(503, 'We could not confirm whether this payment completed. Retry only with the same Idempotency-Key and unchanged payment details.'); }
}

function buildId(prefix = 'DPM'): string { return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`; }

function todayUtcDate(): string { return new Date().toISOString().slice(0, 10); }

function validateDate(value: unknown): string {
  const date = typeof value === 'string' && value.trim() ? value.trim() : todayUtcDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DeliveryPaymentHttpError(400, 'A valid date is required.');
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new DeliveryPaymentHttpError(400, 'A valid date is required.');
  return date;
}

export async function getDeliveryPaymentOptions(includeInactive = false): Promise<DeliveryPaymentOption[]> {
  return new DeliveryPaymentRepository(getPool()).listOptions(includeInactive);
}

export async function createDeliveryPaymentOption(nameValue: unknown): Promise<DeliveryPaymentOption> {
  if (typeof nameValue !== 'string' || !nameValue.trim()) throw new DeliveryPaymentHttpError(400, 'Payment option name is required.');
  const name = nameValue.trim();
  if (name.length > 128) throw new DeliveryPaymentHttpError(400, 'Payment option name is too long.');
  try { return await new DeliveryPaymentRepository(getPool()).createOption(buildId(), name); }
  catch (error: any) { if (error?.code === 'ER_DUP_ENTRY') throw new DeliveryPaymentHttpError(409, 'That payment option already exists.'); throw error; }
}

export async function updateDeliveryPaymentOption(id: string, payload: { name?: unknown; is_active?: unknown }): Promise<DeliveryPaymentOption> {
  let name: string | undefined;
  if (payload.name !== undefined) {
    if (typeof payload.name !== 'string' || !payload.name.trim()) throw new DeliveryPaymentHttpError(400, 'Payment option name is required.');
    name = payload.name.trim();
    if (name.length > 128) throw new DeliveryPaymentHttpError(400, 'Payment option name is too long.');
  }
  const isActive = payload.is_active === undefined ? undefined : Boolean(payload.is_active);
  try { return await new DeliveryPaymentRepository(getPool()).updateOption(id, name, isActive); }
  catch (error: any) { if (error?.code === 'ER_DUP_ENTRY') throw new DeliveryPaymentHttpError(409, 'That payment option already exists.'); if (error instanceof NotFoundError) throw new DeliveryPaymentHttpError(404, error.message); throw error; }
}

export async function getDeliveryPayments(deliveryId: string): Promise<DeliveryPaymentHistory> {
  const repository = new DeliveryPaymentRepository(getPool());
  try { await repository.ensureDelivery(deliveryId); return await repository.listPayments(deliveryId); }
  catch (error: unknown) { if (error instanceof NotFoundError) throw new DeliveryPaymentHttpError(404, error.message); throw error; }
}

export async function getDeliveryPaymentSummary(dateValue?: unknown, location?: unknown, customerSearch?: unknown): Promise<DeliveryPaymentSummary> {
  const date = validateDate(dateValue);
  const locationValue = typeof location === 'string' ? location.trim() : '';
  const searchValue = typeof customerSearch === 'string' ? customerSearch.trim() : '';
  return new DeliveryPaymentRepository(getPool()).listSummary(date, locationValue || undefined, searchValue || undefined);
}

export async function recordDeliveryPayment(deliveryId: string, value: unknown, paymentOptionId: unknown, actorUserId: string, rawIdempotencyKey: unknown): Promise<DeliveryPaymentHistory & { payment_id?: string; idempotency_key?: string; replayed?: boolean }> {
  const normalizedPayment = parseDeliveryPaymentAmount(value);
  if (!normalizedPayment) throw new DeliveryPaymentHttpError(400, 'Amount received must be greater than zero and have at most two decimal places.');
  const amount = Number(normalizedPayment.amount);
  if (typeof paymentOptionId !== 'string' || !paymentOptionId.trim()) throw new DeliveryPaymentHttpError(400, 'Payment method is required.');
  const idempotencyKey = normalizeDeliveryPaymentIdempotencyKey(rawIdempotencyKey);
  if (!idempotencyKey) throw new DeliveryPaymentHttpError(400, 'A valid Idempotency-Key is required.');
  const amountCents = normalizedPayment.amountCents;
  const fingerprint = createDeliveryPaymentFingerprint({ deliveryId, actorUserId, amountCents, paymentOptionId: paymentOptionId.trim() });
  try {
    return await runDeliveryPaymentIdempotentWrite({
      deliveryId,
      actorUserId,
      paymentOptionId: paymentOptionId.trim(),
      amount,
      amountCents,
      idempotencyKey,
      fingerprint,
      paymentId: buildId(),
      transaction,
      createRepository: (connection: any) => new DeliveryPaymentRepository(connection),
      createFreshRepository: () => new DeliveryPaymentRepository(getPool()),
      onMismatch: () => new DeliveryPaymentIdempotencyError(409, 'This Idempotency-Key was already used with different payment details.'),
      onOutcomeUnknown: () => new DeliveryPaymentOutcomeUnknownError(),
      mismatchErrorClass: DeliveryPaymentIdempotencyError,
    });
  } catch (error: unknown) {
    if (error instanceof DeliveryPaymentHttpError) throw error;
    if (error instanceof NotFoundError) throw new DeliveryPaymentHttpError(400, 'Delivery or active payment method was not found.');
    throw error;
  }
}

function correctionAmount(value: unknown): number {
  if (value === '' || (typeof value === 'string' && !value.trim())) throw new DeliveryPaymentHttpError(400, 'Corrected amount is required.');
  const amount = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new DeliveryPaymentHttpError(400, 'Corrected amount must be zero or greater.');
  if (Math.round(amount * 100) !== amount * 100) throw new DeliveryPaymentHttpError(400, 'Corrected amount can have at most two decimal places.');
  return amount;
}

function correctionReason(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new DeliveryPaymentHttpError(400, 'A correction reason is required.');
  const reason = value.trim();
  if (reason.length > 2000) throw new DeliveryPaymentHttpError(400, 'Correction reason is too long.');
  return reason;
}

export async function correctDeliveryPayment(input: { deliveryId: string; paymentId: string; amount: unknown; reason: unknown; operationId?: unknown; actorUserId: string }): Promise<DeliveryPaymentCorrection> {
  const amount = correctionAmount(input.amount);
  const reason = correctionReason(input.reason);
  const operationId = typeof input.operationId === 'string' && input.operationId.trim() ? input.operationId.trim() : buildId('DPC');
  try {
    return await transaction(async (connection) => new DeliveryPaymentRepository(connection).correctPayment({ correction_id: buildId('DPC'), operation_id: operationId, payment_id: input.paymentId, delivery_id: input.deliveryId, corrected_amount: amount, reason, corrected_by: input.actorUserId }));
  } catch (error: unknown) {
    if (error instanceof DeliveryPaymentHttpError) throw error;
    if (error instanceof NotFoundError) throw new DeliveryPaymentHttpError(404, error.message);
    if (error instanceof Error && error.message.includes('Only completed deliveries')) throw new DeliveryPaymentHttpError(409, error.message);
    if ((error as any)?.code === 'ER_DUP_ENTRY') throw new DeliveryPaymentHttpError(409, 'This correction operation has already been recorded.');
    throw error;
  }
}
