export const DELIVERY_PAYMENT_CREATE_SCOPE: 'delivery-payment-create:v1';
export function normalizeDeliveryPaymentIdempotencyKey(value: unknown): string | null;
export function createDeliveryPaymentFingerprint(input: { deliveryId: string; actorUserId: string; amountCents: number | string; paymentOptionId: string }): string;
export function isSameDeliveryPaymentRequest(existing: unknown, expected: { deliveryId: string; actorUserId: string; paymentOptionId: string; fingerprint: string }): boolean;
export function runDeliveryPaymentIdempotentWrite<T>(input: {
  transaction: (callback: (connection: any) => Promise<T>) => Promise<T>;
  createRepository: (connection: any) => any;
  createFreshRepository: () => any;
  deliveryId: string;
  actorUserId: string;
  paymentOptionId: string;
  amount: number | string;
  idempotencyKey: string;
  fingerprint: string;
  paymentId: string;
  mismatchErrorClass: new (...args: any[]) => Error;
  onMismatch: () => Error;
  onOutcomeUnknown: () => Error;
}): Promise<T>;
