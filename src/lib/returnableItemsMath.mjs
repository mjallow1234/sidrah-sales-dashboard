const SCALE = 1_000_000n;

/** Exact receipt application in integer micro-units. Excess is recorded, never credited. */
export function calculateReceiptMicros(balance, actual) {
  if (balance < 0n || actual < 0n) throw new RangeError('Balance and actual quantity must be non-negative.');
  const applied = actual < balance ? actual : balance;
  return { actual, applied, excess: actual - applied, balanceAfter: balance - applied };
}

/** Reversal accounting is not a return: satisfied liability is recorded separately. */
export function calculateVisitReversalMicros(originalObligation, remainingObligation, balance) {
  if (originalObligation < 0n || remainingObligation < 0n || remainingObligation > originalObligation || balance < 0n) {
    throw new RangeError('Invalid obligation reversal quantities.');
  }
  const amount = remainingObligation < balance ? remainingObligation : balance;
  return {
    reversalAmount: amount,
    satisfiedBeforeReversal: originalObligation - remainingObligation,
    actualReceived: 0n,
    excessReturned: 0n,
    balanceAfter: balance - amount,
  };
}

/** Exact integer-ratio obligation calculation for a whole source quantity. */
export function calculateObligationMicros(productQuantity, numerator, denominator, precision) {
  if (!Number.isSafeInteger(productQuantity) || productQuantity < 0) throw new RangeError('Invalid source quantity.');
  const n = BigInt(String(numerator));
  const d = BigInt(String(denominator));
  if (n <= 0n || d <= 0n || !Number.isInteger(precision) || precision < 0 || precision > 6) throw new RangeError('Invalid ratio or precision.');
  const scaled = BigInt(productQuantity) * n * SCALE;
  if (scaled % d !== 0n) throw new RangeError('Ratio is not exact at supported precision.');
  const result = scaled / d;
  if (result % (10n ** BigInt(6 - precision)) !== 0n) throw new RangeError('Ratio exceeds scheme precision.');
  return result;
}
