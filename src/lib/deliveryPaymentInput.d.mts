export function parseDeliveryPaymentAmount(value: unknown): { amountCents: string; amount: string } | null;
export function parseDeliveryPaymentCorrectionAmount(value: unknown): { amountCents: string; amount: string } | null;
export function formatDeliveryPaymentAmount(value: string | number): string | null;
export function sumDeliveryPaymentAmounts(values: Array<string | number>): string;
export function canSubmitDeliveryPayment(isIntentBlocked: boolean): boolean;
export function canRetryDeliveryPaymentIntent(intent: unknown, deliveryId: string, actorUserId: string): boolean;
export function formatDeliveryPaymentCents(value: number | string): string | null;
export function deliveryPaymentIntentStorageKey(actorUserId: string, deliveryId: string, idempotencyKey: string): string;
export function inspectSavedDeliveryPaymentIntents(
  entries: Array<{ storageKey: string; value: string }>,
  completedIntentKeys: Set<string>,
  deliveryId: string,
  actorUserId: string,
): { status: 'none' } | { status: 'blocked'; reason: 'multiple' | 'unreadable' | 'invalid' | 'other-user' | 'conflict' } | { status: 'restore'; intents: Array<{ key: string; deliveryId: string; actorUserId: string; amountCents: string; amount: string; paymentOptionId: string; storageKey: string; legacyStorageKey?: string }> };
export function inspectDeliveryPaymentIntentStorage(
  storage: { readonly length: number; key(index: number): string | null; getItem(key: string): string | null },
  deliveryId: string,
  actorUserId: string,
): ReturnType<typeof inspectSavedDeliveryPaymentIntents>;
export function completeDeliveryPaymentIntent(storage: { setItem(key: string, value: string): void; removeItem(key: string): void }, intent: { key: string; deliveryId: string; actorUserId: string; storageKey: string; legacyStorageKey?: string }, paymentId: string): void;
