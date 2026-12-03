/** Format a decimal quantity without adding insignificant trailing zeroes. */
export function formatReturnableQuantity(value, precision = 6) {
  const raw = String(value ?? '0').trim();
  const safePrecision = Number.isInteger(Number(precision)) && Number(precision) >= 0 && Number(precision) <= 6
    ? Number(precision)
    : 6;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) return raw;

  const sign = match[1] === '-' ? '-' : '';
  const whole = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  if (!fraction) return sign && whole !== '0' ? `${sign}${whole}` : whole;

  // Precision controls what the scheme accepts, not rounding at display time.
  // Preserve any unexpected nonzero digits so a data issue cannot be hidden.
  return `${sign}${whole}.${fraction}`;
}

const QUANTITY_SCALE = 1_000_000n;
function quantityToMicros(value) {
  const raw = String(value ?? '0').trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match || (match[3]?.length ?? 0) > 6) throw new RangeError('Returnable quantity must be a decimal with at most six places.');
  const amount = BigInt(match[2]) * QUANTITY_SCALE + BigInt((match[3] ?? '').padEnd(6, '0') || '0');
  return match[1] === '-' ? -amount : amount;
}

/** Sum ledger quantities without losing decimal precision. */
export function sumReturnableQuantities(values) {
  const total = values.reduce((sum, value) => sum + quantityToMicros(value), 0n);
  const sign = total < 0n ? '-' : '';
  const absolute = total < 0n ? -total : total;
  const whole = absolute / QUANTITY_SCALE;
  const fraction = String(absolute % QUANTITY_SCALE).padStart(6, '0');
  return formatReturnableQuantity(`${sign}${whole}.${fraction}`);
}

/** Validate a plain decimal string using the scheme's configured scale. */
export function isReturnableQuantityValid(value, precision = 6, { allowNegative = false, allowZero = true } = {}) {
  const raw = String(value ?? '').trim();
  const safePrecision = Number.isInteger(Number(precision)) && Number(precision) >= 0 && Number(precision) <= 6
    ? Number(precision)
    : 6;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match || (match[3]?.length ?? 0) > safePrecision) return false;
  if (match[1] === '-' && !allowNegative) return false;
  const nonzero = /[1-9]/.test(`${match[2]}${match[3] ?? ''}`);
  return allowZero || nonzero;
}
