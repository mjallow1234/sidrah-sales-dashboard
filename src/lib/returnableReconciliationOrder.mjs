const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Converts supported source timestamps to UTC microseconds. MySQL DATETIME
 * values have no timezone, so timestamp strings without an offset are treated
 * as UTC, matching the application's persisted source-event convention.
 * JavaScript Date values are absolute instants. Numeric values are epoch ms.
 * Unsupported, missing, and invalid values return null for explicit review.
 */
export function sourceTimestampMicros(value) {
  if (value instanceof Date) {
    const milliseconds = value.getTime();
    return Number.isFinite(milliseconds) ? BigInt(milliseconds) * 1000n : null;
  }

  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? BigInt(value) * 1000n : null;
  }

  if (typeof value !== 'string') return null;
  const match = TIMESTAMP_PATTERN.exec(value.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const fraction = match[7] ?? '';
  const offset = match[8]?.toUpperCase() ?? '';

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  // setUTCFullYear avoids Date.UTC's special handling of years 0 through 99.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;

  let offsetMinutes = 0;
  if (offset && offset !== 'Z') {
    const offsetMatch = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
    if (!offsetMatch) return null;
    const hours = Number(offsetMatch[2]);
    const minutes = Number(offsetMatch[3]);
    if (hours > 23 || minutes > 59) return null;
    offsetMinutes = (hours * 60 + minutes) * (offsetMatch[1] === '+' ? 1 : -1);
  }

  const epochMilliseconds = date.getTime() - offsetMinutes * 60_000;
  const fractionalMicroseconds = Number((fraction + '000000').slice(0, 6));
  return BigInt(epochMilliseconds) * 1000n + BigInt(fractionalMicroseconds);
}

function sourceTypeOrder(sourceType) {
  // At equal source timestamps, count issued obligations before receipts.
  // This deterministic tie rule avoids classifying a same-time return as
  // excess solely because the source records have only second precision.
  if (sourceType === 'visit') return 0;
  if (sourceType === 'delivery_request') return 1;
  return 2;
}

function sourceRecordId(item) {
  if (item.source_type === 'visit' && item.visit_id != null) return String(item.visit_id);
  if (item.source_type === 'delivery_request' && item.legacy_return_id != null) return String(item.legacy_return_id);
  if (item.delivery_id != null) return String(item.delivery_id);
  return String(item.source_key ?? '');
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Stable chronological order for reconciliation source events. Invalid dates
 * sort last; callers must flag them as exceptions and exclude them from math. */
export function compareReconciliationSourceEvents(left, right) {
  const leftTimestamp = sourceTimestampMicros(left.source_occurred_at);
  const rightTimestamp = sourceTimestampMicros(right.source_occurred_at);

  if (leftTimestamp === null && rightTimestamp !== null) return 1;
  if (leftTimestamp !== null && rightTimestamp === null) return -1;
  if (leftTimestamp !== null && rightTimestamp !== null) {
    if (leftTimestamp < rightTimestamp) return -1;
    if (leftTimestamp > rightTimestamp) return 1;
  }

  const typeOrder = sourceTypeOrder(left.source_type) - sourceTypeOrder(right.source_type);
  if (typeOrder !== 0) return typeOrder;
  return compareText(sourceRecordId(left), sourceRecordId(right)) || compareText(String(left.source_key ?? ''), String(right.source_key ?? ''));
}

export function orderReconciliationSourceEvents(items) {
  return [...items].sort(compareReconciliationSourceEvents);
}
