import { decimalToMinorUnits, minorUnitsToDecimal, multiplyDecimalByInteger } from './financialDecimal.mjs';

/**
 * Resolve a historical supply line using the approved stable-product-price
 * policy. Explicit chargeable values and explicit free stock always win;
 * otherwise the immutable product record supplies the historical price.
 */
export function resolveHistoricalLineValuation({ quantity, explicitChargeableValue, unitPriceSnapshot, catalogueUnitPrice, explicitFreeQuantity = 0 }) {
  const units = Number(quantity ?? 0);
  if (!Number.isSafeInteger(units) || units < 0) throw new TypeError('Historical supplied quantity must be a non-negative integer.');
  const explicitFree = Number(explicitFreeQuantity ?? 0) > 0;
  const explicitValue = explicitChargeableValue === '' || explicitChargeableValue == null ? null : String(explicitChargeableValue);
  const snapshot = unitPriceSnapshot == null || unitPriceSnapshot === '' ? '0.00' : minorUnitsToDecimal(decimalToMinorUnits(String(unitPriceSnapshot)));
  const catalogue = catalogueUnitPrice == null || catalogueUnitPrice === '' ? '0.00' : minorUnitsToDecimal(decimalToMinorUnits(String(catalogueUnitPrice)));
  if (explicitFree) return { status: 'free', unit_price: '0.00', chargeable_value: '0.00', reason: 'explicit_free_stock' };
  if (explicitValue != null && decimalToMinorUnits(explicitValue) > 0n) {
    const value = minorUnitsToDecimal(decimalToMinorUnits(explicitValue));
    return { status: 'valued', unit_price: units > 0 ? minorUnitsToDecimal(decimalToMinorUnits(value) / BigInt(units)) : '0.00', chargeable_value: value, reason: 'explicit_chargeable_value' };
  }
  if (decimalToMinorUnits(snapshot) > 0n) return { status: 'valued', unit_price: snapshot, chargeable_value: multiplyDecimalByInteger(snapshot, units), reason: 'stored_unit_price' };
  if (decimalToMinorUnits(catalogue) > 0n) return { status: 'valued', unit_price: catalogue, chargeable_value: multiplyDecimalByInteger(catalogue, units), reason: 'stable_product_default_price' };
  return { status: 'unavailable', unit_price: null, chargeable_value: null, reason: 'missing_product_price' };
}
