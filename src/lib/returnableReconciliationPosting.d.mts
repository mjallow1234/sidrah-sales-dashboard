export interface HistoricalPostingInput {
  sourceType: 'visit' | 'delivery_request';
  sourceQuantity: string | number | bigint;
  proposedQuantity: string | number | bigint;
  balanceBefore: string | number | bigint;
}

export interface HistoricalPostingResult {
  actualReceived: bigint;
  applied: bigint;
  excess: bigint;
  delta: bigint;
  after: bigint;
}

export function signedBalanceDeltaMicros(value: string | number | bigint): bigint;
export function calculateHistoricalPostingMicros(input: HistoricalPostingInput): HistoricalPostingResult;
