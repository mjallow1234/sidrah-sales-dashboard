export function calculateReceiptMicros(balance: bigint, actual: bigint): {
  actual: bigint;
  applied: bigint;
  excess: bigint;
  balanceAfter: bigint;
};
export function calculateVisitReversalMicros(originalObligation: bigint, remainingObligation: bigint, balance: bigint): {
  reversalAmount: bigint;
  satisfiedBeforeReversal: bigint;
  actualReceived: 0n;
  excessReturned: 0n;
  balanceAfter: bigint;
};
export function calculateObligationMicros(productQuantity: number, numerator: string | number, denominator: string | number, precision: number): bigint;
