export interface ReconciliationSourceEvent {
  source_type: string;
  source_key?: string | null;
  source_occurred_at: Date | string | number | null;
  visit_id?: string | null;
  legacy_return_id?: string | null;
  delivery_id?: string | null;
}

export function sourceTimestampMicros(value: unknown): bigint | null;
export function compareReconciliationSourceEvents(left: ReconciliationSourceEvent, right: ReconciliationSourceEvent): number;
export function orderReconciliationSourceEvents<T extends ReconciliationSourceEvent>(items: readonly T[]): T[];
