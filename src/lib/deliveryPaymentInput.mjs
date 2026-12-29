const MAX_PAYMENT_CENTS = '999999999999999999';
const PAYMENT_INTENT_PREFIX = 'delivery-payment-intent:';

export function parseDeliveryPaymentAmount(value) {
  return parseDecimal(value, false);
}

export function parseDeliveryPaymentCorrectionAmount(value) {
  return parseDecimal(value, true);
}

function parseDecimal(value, allowZero) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;

  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;

  const whole = match[1].replace(/^0+(?=\d)/, '');
  const fraction = (match[2] ?? '').padEnd(2, '0');
  const cents = `${whole}${fraction}`.replace(/^0+(?=\d)/, '');
  if (cents === '0' && !allowZero) return null;
  if (cents.length > MAX_PAYMENT_CENTS.length || (cents.length === MAX_PAYMENT_CENTS.length && cents > MAX_PAYMENT_CENTS)) return null;

  const normalizedCents = cents;
  const normalizedWhole = normalizedCents.slice(0, -2) || '0';
  const normalizedFraction = normalizedCents.slice(-2).padStart(2, '0');
  return { amountCents: normalizedCents, amount: `${normalizedWhole}.${normalizedFraction}` };
}

export function formatDeliveryPaymentAmount(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, '');
  const fraction = (match[2] ?? '').padEnd(2, '0');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}

export function sumDeliveryPaymentAmounts(values) {
  let cents = 0n;
  for (const value of values) {
    const parsed = parseDecimal(value, true);
    if (!parsed) throw new TypeError('Payment history contains an invalid decimal amount.');
    cents += BigInt(parsed.amountCents);
  }
  const digits = cents.toString().padStart(3, '0');
  const whole = digits.slice(0, -2) || '0';
  return `${whole}.${digits.slice(-2)}`;
}

export function canSubmitDeliveryPayment(isIntentBlocked) {
  return isIntentBlocked !== true;
}

export function canRetryDeliveryPaymentIntent(intent, deliveryId, actorUserId) {
  return Boolean(intent && intent.deliveryId === deliveryId && intent.actorUserId === actorUserId);
}

function normalizeStoredCents(value) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const cents = String(value);
  if (!/^\d+$/.test(cents)) return null;
  const normalized = cents.replace(/^0+(?=\d)/, '');
  if (normalized === '0' || normalized.length > MAX_PAYMENT_CENTS.length || (normalized.length === MAX_PAYMENT_CENTS.length && normalized > MAX_PAYMENT_CENTS)) return null;
  return normalized;
}

export function formatDeliveryPaymentCents(value) {
  const cents = normalizeStoredCents(value);
  if (!cents) return null;
  const whole = cents.slice(0, -2) || '0';
  return `${whole}.${cents.slice(-2).padStart(2, '0')}`;
}

export function deliveryPaymentIntentStorageKey(actorUserId, deliveryId, idempotencyKey) {
  return `${PAYMENT_INTENT_PREFIX}${actorUserId}:${deliveryId}:${idempotencyKey.toLowerCase()}`;
}

function deliveryPaymentIntentCompletionKey(actorUserId, deliveryId, idempotencyKey) {
  return `delivery-payment-intent-completed:${actorUserId}:${deliveryId}:${idempotencyKey.toLowerCase()}`;
}

function isValidPaymentIntent(value, deliveryId) {
  if (!value || typeof value !== 'object') return null;
  const intent = value;
  const amountCents = normalizeStoredCents(intent.amountCents);
  if (typeof intent.key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(intent.key)) return null;
  if (intent.deliveryId !== deliveryId || typeof intent.actorUserId !== 'string' || !intent.actorUserId) return null;
  if (!amountCents || typeof intent.paymentOptionId !== 'string' || !intent.paymentOptionId.trim()) return null;
  return { ...intent, amountCents };
}

/**
 * Inspects every same-delivery intent in this browser so switching accounts
 * cannot bypass an unresolved payment saved under another account's key.
 */
export function inspectSavedDeliveryPaymentIntents(entries, completedIntentKeys, deliveryId, actorUserId) {
  const candidates = entries.filter(({ storageKey }) => {
    if (typeof storageKey !== 'string' || !storageKey.startsWith(PAYMENT_INTENT_PREFIX)) return false;
    const parts = storageKey.split(':');
    return (parts.length === 3 && parts[0] === 'delivery-payment-intent' && parts[2] === deliveryId)
      || (parts.length === 4 && parts[0] === 'delivery-payment-intent' && parts[2] === deliveryId);
  });

  if (candidates.length === 0) return { status: 'none' };

  const intentsByKey = new Map();
  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate.value);
    } catch {
      return { status: 'blocked', reason: 'unreadable' };
    }
    const intent = isValidPaymentIntent(parsed, deliveryId);
    if (!intent) return { status: 'blocked', reason: 'invalid' };
    if (intent.actorUserId !== actorUserId) return { status: 'blocked', reason: 'other-user' };

    const scopedKey = deliveryPaymentIntentStorageKey(actorUserId, deliveryId, intent.key);
    const candidateLegacyKey = `${PAYMENT_INTENT_PREFIX}${intent.actorUserId}:${deliveryId}`;
    if (candidate.storageKey !== scopedKey && candidate.storageKey !== candidateLegacyKey) return { status: 'blocked', reason: 'other-user' };
    if (completedIntentKeys.has(intent.key.toLowerCase())) continue;

    const existing = intentsByKey.get(intent.key.toLowerCase());
    if (existing && (existing.intent.deliveryId !== intent.deliveryId
      || existing.intent.actorUserId !== intent.actorUserId
      || existing.intent.amountCents !== intent.amountCents
      || existing.intent.paymentOptionId !== intent.paymentOptionId)) return { status: 'blocked', reason: 'conflict' };
    if (!existing) {
      intentsByKey.set(intent.key.toLowerCase(), {
        intent,
        storageKey: candidate.storageKey,
        legacyStorageKey: candidate.storageKey === candidateLegacyKey ? candidate.storageKey : undefined,
      });
    } else if (candidate.storageKey === scopedKey) {
      intentsByKey.set(intent.key.toLowerCase(), {
        intent,
        storageKey: candidate.storageKey,
        legacyStorageKey: existing.legacyStorageKey ?? (existing.storageKey === candidateLegacyKey ? existing.storageKey : undefined),
      });
    }
  }

  const intents = [...intentsByKey.values()].map(({ intent, storageKey, legacyStorageKey }) => ({ ...intent, storageKey, legacyStorageKey }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return intents.length ? { status: 'restore', intents } : { status: 'none' };
}

export function inspectDeliveryPaymentIntentStorage(storage, deliveryId, actorUserId) {
  try {
    const entries = [];
    const completedIntentKeys = new Set();
    for (let index = 0; index < storage.length; index += 1) {
      const storageKey = storage.key(index);
      if (storageKey?.startsWith('delivery-payment-intent-completed:')) {
        const parts = storageKey.split(':');
        if (parts.length === 4 && parts[1] === actorUserId && parts[2] === deliveryId) completedIntentKeys.add(parts[3].toLowerCase());
      } else if (storageKey?.startsWith(PAYMENT_INTENT_PREFIX)) {
        const value = storage.getItem(storageKey);
        const parts = storageKey.split(':');
        if (value !== null && ((parts.length === 3 || parts.length === 4) && parts[0] === 'delivery-payment-intent' && parts[2] === deliveryId)) entries.push({ storageKey, value });
      }
    }
    return inspectSavedDeliveryPaymentIntents(entries, completedIntentKeys, deliveryId, actorUserId);
  } catch {
    return { status: 'blocked', reason: 'unreadable' };
  }
}

export function completeDeliveryPaymentIntent(storage, intent, paymentId) {
  if (intent.legacyStorageKey) {
    const completedKey = deliveryPaymentIntentCompletionKey(intent.actorUserId, intent.deliveryId, intent.key);
    storage.setItem(completedKey, String(paymentId));
  } else if (intent.storageKey === deliveryPaymentIntentStorageKey(intent.actorUserId, intent.deliveryId, intent.key)) {
    storage.removeItem(intent.storageKey);
  }
}
