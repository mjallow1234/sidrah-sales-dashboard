const SCALE = 1_000_000n;

function quantityMicros(value, field) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error(`${field} must be a valid non-negative quantity.`);
  }
  const raw = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) throw new Error(`${field} must be a non-negative quantity with at most six decimal places.`);
  return BigInt(match[1]) * SCALE + BigInt(((match[2] ?? '') + '000000').slice(0, 6));
}

export function signedBalanceDeltaMicros(value) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error('The preview balance delta is invalid.');
  }
  const raw = String(value).trim();
  if (raw.startsWith('-')) return -quantityMicros(raw.slice(1), 'preview balance delta');
  return quantityMicros(raw, 'preview balance delta');
}

/**
 * Reconciliation items store proposed_quantity as a signed balance delta.
 * Physical source quantities remain non-negative; the transaction type gives
 * the delta its direction when posting to the ledger.
 */
export function calculateHistoricalPostingMicros({ sourceType, sourceQuantity, proposedQuantity, balanceBefore }) {
  if (sourceType !== 'visit' && sourceType !== 'delivery_request') {
    throw new Error(`Unsupported historical source type: ${String(sourceType)}.`);
  }

  const source = quantityMicros(sourceQuantity, 'source quantity');
  const deltaFromPreview = signedBalanceDeltaMicros(proposedQuantity);
  const before = quantityMicros(balanceBefore, 'balance before');

  if (sourceType === 'visit') {
    if (deltaFromPreview < 0n) throw new Error('A historical obligation cannot reduce the outstanding balance.');
    return {
      actualReceived: 0n,
      applied: 0n,
      excess: 0n,
      delta: deltaFromPreview,
      after: before + deltaFromPreview,
    };
  }

  if (deltaFromPreview > 0n) throw new Error('A historical return cannot increase the outstanding balance.');
  const applied = -deltaFromPreview;
  const expectedApplied = source < before ? source : before;
  if (applied !== expectedApplied) {
    throw new Error('The previewed historical return allocation changed; create a fresh preview.');
  }

  return {
    actualReceived: source,
    applied,
    excess: source - applied,
    delta: -applied,
    after: before - applied,
  };
}
