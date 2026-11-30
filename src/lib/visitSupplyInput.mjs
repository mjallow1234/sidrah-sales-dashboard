import { decimalToMinorUnits, minorUnitsToDecimal } from './reporting/financialDecimal.mjs';

const MAX_SIGNED_INT = 2_147_483_647;

export class VisitSupplyInputError extends Error {
  constructor(message, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'VisitSupplyInputError';
    this.code = code;
    this.status = 400;
    this.statusCode = 400;
  }
}

export function requiredText(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new VisitSupplyInputError(`${fieldName} is required.`);
  }
  return value.trim();
}

export function nonNegativeInteger(value, fieldName, { allowZero = true, max = MAX_SIGNED_INT } = {}) {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max || (!allowZero && parsed === 0)) {
    throw new VisitSupplyInputError(`${fieldName} must be a ${allowZero ? 'non-negative' : 'positive'} whole number within the supported database range.`);
  }
  return parsed;
}

export function nonNegativeMoney(value, fieldName) {
  if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new VisitSupplyInputError(`${fieldName} must be a valid amount with at most two decimal places.`);
  }
  let minorUnits;
  try {
    minorUnits = decimalToMinorUnits(value);
  } catch {
    throw new VisitSupplyInputError(`${fieldName} must be a valid DECIMAL(18,2) amount with at most two decimal places.`);
  }
  if (minorUnits < 0n) throw new VisitSupplyInputError(`${fieldName} must be zero or greater.`);
  return minorUnitsToDecimal(minorUnits);
}

export function assertVisitSnapshotFieldsUnchanged(updates) {
  if (updates?.stock_added !== undefined) {
    throw new VisitSupplyInputError(
      'stock_added cannot be changed through a generic Visit update; use an authorized audited correction workflow.',
      'IMMUTABLE_VISIT_SNAPSHOT',
    );
  }
  if (updates?.unit_price !== undefined || updates?.expected_cash !== undefined) {
    throw new VisitSupplyInputError(
      'Visit unit_price and expected_cash snapshots cannot be changed through a generic Visit update.',
      'IMMUTABLE_VISIT_SNAPSHOT',
    );
  }
}
