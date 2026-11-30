const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;
const MAX_CENTS = 999999999999999999n;

function parseDecimalToMinorUnits(value) {
  const text = String(value ?? '').trim();
  const match = DECIMAL_PATTERN.exec(text);
  if (!match) throw new TypeError('Expected a decimal amount with at most two fractional digits.');
  const whole = BigInt(match[2]);
  const fraction = BigInt((match[3] ?? '').padEnd(2, '0') || '0');
  let cents = whole * 100n + fraction;
  if (match[1] === '-') cents = -cents;
  return cents;
}

export function decimalToMinorUnits(value) {
  const cents = parseDecimalToMinorUnits(value);
  if (cents > MAX_CENTS || cents < -MAX_CENTS) throw new RangeError('Amount exceeds DECIMAL(18,2).');
  return cents;
}

export function decimalStringToMinorUnitsUnbounded(value) {
  return parseDecimalToMinorUnits(value);
}

export function minorUnitsToDecimal(value) {
  const cents = typeof value === 'bigint' ? value : BigInt(value);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

export function sumDecimalStrings(values) {
  return minorUnitsToDecimal(values.reduce((sum, value) => sum + decimalStringToMinorUnitsUnbounded(value), 0n));
}

export function multiplyDecimalByInteger(value, factor) {
  if (!Number.isSafeInteger(factor) || factor < 0) throw new TypeError('Quantity must be a non-negative safe integer.');
  return minorUnitsToDecimal(decimalToMinorUnits(value) * BigInt(factor));
}

export function formatDecimal(value, locale = 'en-GM', prefix = 'D') {
  const text = minorUnitsToDecimal(decimalStringToMinorUnitsUnbounded(value));
  const negative = text.startsWith('-');
  const [whole, fraction] = (negative ? text.slice(1) : text).split('.');
  const grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(whole));
  return `${prefix} ${negative ? '-' : ''}${grouped}.${fraction}`;
}

export function banjulDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Banjul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function validateReportDate(value, fieldName = 'date') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError(`${fieldName} must use YYYY-MM-DD format.`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new TypeError(`${fieldName} must be a real calendar date.`);
  }
  return value;
}

export function defaultReportDateRange(now = new Date()) {
  const endDate = banjulDate(now);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() - 29);
  return { startDate: end.toISOString().slice(0, 10), endDate };
}
