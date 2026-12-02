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
