import { createHash } from 'node:crypto';
import { decimalToMinorUnits, minorUnitsToDecimal, multiplyDecimalByInteger } from './financialDecimal.mjs';
import { resolveHistoricalLineValuation } from './historicalValuationPolicy.mjs';

const MAX_DECIMAL_18_2_MINOR = 999999999999999999n;

function normalizeDate(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

function normalizeDateTime(value) {
  if (value == null || value === '') return '';
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
  return String(value).replace('T', ' ').slice(0, 19);
}

function normalizeMoney(value) {
  return minorUnitsToDecimal(decimalToMinorUnits(String(value ?? '0.00')));
}

function requirePositiveQuantity(value, visitId) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
    throw new TypeError(`Visit ${visitId} has an invalid supplied quantity.`);
  }
  return quantity;
}

function assertJsonCompatible(value, ancestors) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Historical valuation preview contains a non-finite number.');
    return;
  }
  if (typeof value !== 'object') throw new TypeError('Historical valuation preview contains a value that cannot be represented as JSON.');
  if (ancestors.has(value)) throw new TypeError('Historical valuation preview contains a circular reference.');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError('Historical valuation preview contains a non-plain object.');
  }
  if (Object.getOwnPropertySymbols(value).length > 0) throw new TypeError('Historical valuation preview contains symbol properties.');
  ancestors.add(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) assertJsonCompatible(child, ancestors);
  ancestors.delete(value);
}

/** Serialize the persisted batch payload without relying on engine-specific JSON casts. */
export function serializeValuationPreviewItems(items) {
  if (!Array.isArray(items)) throw new TypeError('Historical valuation preview items must be an array.');
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || typeof item.visit_id !== 'string' || !item.visit_id
      || typeof item.product_id !== 'string' || !item.product_id) {
      throw new TypeError('Historical valuation preview items must include Visit and product identifiers.');
    }
  }
  assertJsonCompatible(items, new Set());
  const serialized = JSON.stringify(items);
  if (typeof serialized !== 'string') throw new TypeError('Historical valuation preview could not be serialized as JSON.');
  return serialized;
}

/** Build the reviewed source descriptor from database rows. It contains no local file paths or external data. */
export function valuationManifestRowsFromSourceRows(sourceRows) {
  if (!Array.isArray(sourceRows) || sourceRows.length === 0) {
    throw new TypeError('No unvalued historical supply Visits are available for preview.');
  }
  return sourceRows.map((source) => {
    const visitId = String(source.visit_id ?? '').trim();
    if (!visitId || source.linked_product_id == null) {
      throw new Error(`Visit ${visitId || '(missing ID)'} or its linked product is missing.`);
    }
    const quantity = requirePositiveQuantity(source.stock_added, visitId);
    const unitPrice = normalizeMoney(source.unit_price);
    if (unitPrice !== '0.00') throw new Error(`Visit ${visitId} already has a saved price snapshot and is not eligible for legacy valuation.`);
    const resolved = resolveHistoricalLineValuation({ quantity, explicitChargeableValue: source.expected_cash, unitPriceSnapshot: source.unit_price, catalogueUnitPrice: source.default_unit_price });
    const catalogPrice = normalizeMoney(source.default_unit_price);
    const isValued = resolved.status === 'valued';
    const expectedCash = isValued ? resolved.chargeable_value : '0.00';
    if (decimalToMinorUnits(expectedCash) > MAX_DECIMAL_18_2_MINOR) {
      throw new RangeError(`Valuation for Visit ${visitId} exceeds DECIMAL(18,2).`);
    }
    return {
      'Visit ID': visitId,
      'Vendor ID': String(source.vendor_id ?? ''),
      'Product ID': String(source.product_id ?? ''),
      'Product name': String(source.product_name ?? ''),
      'Visit date': normalizeDate(source.visit_date),
      'Supplied quantity': String(quantity),
      'Existing Visit unit_price': unitPrice,
      'Existing Visit expected_cash': normalizeMoney(source.expected_cash),
      Reversed: Boolean(Number(source.is_reversed)) ? '1' : '0',
      'Reversed at': normalizeDateTime(source.reversed_at),
      'Current catalogue price': catalogPrice,
      'Proposed historical value': expectedCash,
      'Proposed action': isValued ? 'candidate_approved_catalog_snapshot' : 'unvalued_zero_price_requires_review',
    };
  }).sort((a, b) => a['Visit ID'].localeCompare(b['Visit ID']));
}

/** Reconstruct the immutable source descriptor persisted in an older or current batch. */
export function valuationManifestRowsFromPreviewItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new TypeError('The saved valuation preview is empty.');
  return items.map((item) => ({
    'Visit ID': String(item.visit_id ?? ''),
    'Vendor ID': String(item.vendor_id ?? ''),
    'Product ID': String(item.product_id ?? ''),
    'Product name': String(item.product_name ?? ''),
    'Visit date': normalizeDate(item.visit_date),
    'Supplied quantity': String(item.source_quantity ?? ''),
    'Existing Visit unit_price': normalizeMoney(item.source_unit_price),
    'Existing Visit expected_cash': normalizeMoney(item.source_expected_cash),
    Reversed: Boolean(item.source_is_reversed) ? '1' : '0',
    'Reversed at': normalizeDateTime(item.source_reversed_at),
    'Current catalogue price': normalizeMoney(item.catalogue_unit_price),
    'Proposed historical value': item.snapshot_expected_cash == null ? '0.00' : normalizeMoney(item.snapshot_expected_cash),
    'Proposed action': item.valuation_status === 'valued' ? 'candidate_approved_catalog_snapshot' : 'unvalued_zero_price_requires_review',
  })).sort((a, b) => a['Visit ID'].localeCompare(b['Visit ID']));
}

export function buildHistoricalValuationPreview(manifestRows, sourceRows, manifestSha256) {
  if (!Array.isArray(manifestRows) || !Array.isArray(sourceRows) || manifestRows.length === 0) {
    throw new TypeError('The historical valuation source set is empty.');
  }
  if (manifestRows.length !== sourceRows.length) throw new Error('The manifest and current source Visit count differ. Regenerate the review preview.');
  const manifestById = new Map();
  for (const row of manifestRows) {
    const id = String(row['Visit ID'] ?? '').trim();
    if (!id || manifestById.has(id)) throw new TypeError('The manifest has a missing or duplicate Visit ID.');
    manifestById.set(id, row);
  }
  const sourceById = new Map(sourceRows.map((row) => [String(row.visit_id), row]));
  if (sourceById.size !== sourceRows.length) throw new Error('Source Visit IDs are not unique.');
  const items = [];
  const fingerprintRows = [];
  let sourceQuantity = 0n; let valuedQuantity = 0n; let unavailableQuantity = 0n;
  let valuedTotal = 0n; let reversedVisitCount = 0; let reversedQuantity = 0n;
  let valuedVisitCount = 0; let unavailableVisitCount = 0;
  let activeVisitCount = 0; let activeQuantity = 0n;
  let activeValuedVisitCount = 0; let activeValuedQuantity = 0n; let activeValuedTotal = 0n;
  let activeUnavailableVisitCount = 0; let activeUnavailableQuantity = 0n;
  let reversedValuedVisitCount = 0; let reversedValuedQuantity = 0n; let reversedValuedTotal = 0n;
  let reversedUnavailableVisitCount = 0; let reversedUnavailableQuantity = 0n;

  for (const [visitId, manifest] of manifestById) {
    const source = sourceById.get(visitId);
    if (!source || source.linked_product_id == null) throw new Error(`Visit ${visitId} or its linked product is missing.`);
    const quantity = requirePositiveQuantity(source.stock_added, visitId);
    const catalogPrice = normalizeMoney(source.default_unit_price);
    const sourceUnitPrice = normalizeMoney(source.unit_price);
    const sourceExpectedCash = normalizeMoney(source.expected_cash);
    const isReversed = Boolean(Number(source.is_reversed));
    const reversedAt = normalizeDateTime(source.reversed_at);

    if (String(source.vendor_id) !== manifest['Vendor ID']
      || String(source.product_id) !== manifest['Product ID']
      || String(source.product_name) !== manifest['Product name']
      || normalizeDate(source.visit_date) !== manifest['Visit date']
      || String(quantity) !== manifest['Supplied quantity']
      || sourceUnitPrice !== normalizeMoney(manifest['Existing Visit unit_price'])
      || sourceExpectedCash !== normalizeMoney(manifest['Existing Visit expected_cash'])
      || Number(isReversed) !== Number(manifest.Reversed === '1')
      || reversedAt !== normalizeDateTime(manifest['Reversed at'])
      || catalogPrice !== normalizeMoney(manifest['Current catalogue price'])) {
      throw new Error(`Source details for Visit ${visitId} changed since the manifest was reviewed.`);
    }
    if (sourceUnitPrice !== '0.00') throw new Error(`Visit ${visitId} already has a saved price snapshot and is not eligible for legacy valuation.`);

    const resolved = resolveHistoricalLineValuation({ quantity, explicitChargeableValue: source.expected_cash, unitPriceSnapshot: source.unit_price, catalogueUnitPrice: source.default_unit_price });
    const status = resolved.status === 'valued' ? 'valued' : 'unavailable';
    const expectedCash = status === 'valued' ? resolved.chargeable_value : null;
    if (expectedCash !== null && decimalToMinorUnits(expectedCash) > MAX_DECIMAL_18_2_MINOR) {
      throw new RangeError(`Valuation for Visit ${visitId} exceeds DECIMAL(18,2).`);
    }
    const proposedValue = expectedCash;
    if (manifest['Proposed action'] !== (status === 'valued' ? 'candidate_approved_catalog_snapshot' : 'unvalued_zero_price_requires_review')) {
      throw new Error(`Valuation classification for Visit ${visitId} differs from the reviewed manifest.`);
    }
    if (normalizeMoney(manifest['Proposed historical value'] || '0.00') !== (proposedValue ?? '0.00')) {
      throw new Error(`Proposed historical value for Visit ${visitId} differs from exact catalogue arithmetic.`);
    }
    const item = {
      visit_id: visitId,
      vendor_id: String(source.vendor_id),
      product_id: String(source.product_id),
      product_name: String(source.product_name),
      visit_date: normalizeDate(source.visit_date),
      timestamp: normalizeDateTime(source.timestamp),
      source_quantity: quantity,
      source_unit_price: sourceUnitPrice,
      source_expected_cash: sourceExpectedCash,
      source_cash_collected: normalizeMoney(source.cash_collected),
      source_created_by: source.created_by == null ? null : String(source.created_by),
      source_is_reversed: isReversed,
      source_reversed_at: reversedAt || null,
      source_reversed_by: source.reversed_by == null ? null : String(source.reversed_by),
      source_reversal_reason: source.reversal_reason == null ? null : String(source.reversal_reason),
      catalogue_unit_price: catalogPrice,
      valuation_status: status,
      snapshot_unit_price: status === 'valued' ? catalogPrice : null,
      snapshot_expected_cash: expectedCash,
    };
    items.push(item);
    fingerprintRows.push(item);
    sourceQuantity += BigInt(quantity);
    if (status === 'valued') {
      valuedVisitCount += 1; valuedQuantity += BigInt(quantity); valuedTotal += decimalToMinorUnits(expectedCash);
    } else {
      unavailableVisitCount += 1; unavailableQuantity += BigInt(quantity);
    }
    if (isReversed) {
      reversedVisitCount += 1; reversedQuantity += BigInt(quantity);
      if (status === 'valued') { reversedValuedVisitCount += 1; reversedValuedQuantity += BigInt(quantity); reversedValuedTotal += decimalToMinorUnits(expectedCash); }
      else { reversedUnavailableVisitCount += 1; reversedUnavailableQuantity += BigInt(quantity); }
    } else {
      activeVisitCount += 1; activeQuantity += BigInt(quantity);
      if (status === 'valued') { activeValuedVisitCount += 1; activeValuedQuantity += BigInt(quantity); activeValuedTotal += decimalToMinorUnits(expectedCash); }
      else { activeUnavailableVisitCount += 1; activeUnavailableQuantity += BigInt(quantity); }
    }
  }
  if (sourceById.size !== manifestById.size) throw new Error('The live source set differs from the manifest.');
  items.sort((a, b) => a.visit_id.localeCompare(b.visit_id));
  fingerprintRows.sort((a, b) => a.visit_id.localeCompare(b.visit_id));
  const sourceFingerprint = createHash('sha256').update(JSON.stringify({ manifestSha256, rows: fingerprintRows })).digest('hex');
  return {
    sourceFingerprint,
    manifestSha256,
    items,
    summary: {
      source_visit_count: items.length,
      source_quantity: sourceQuantity.toString(),
      valued_visit_count: valuedVisitCount,
      valued_quantity: valuedQuantity.toString(),
      valued_total: minorUnitsToDecimal(valuedTotal),
      unavailable_visit_count: unavailableVisitCount,
      unavailable_quantity: unavailableQuantity.toString(),
      active_visit_count: activeVisitCount,
      active_quantity: activeQuantity.toString(),
      active_valued_visit_count: activeValuedVisitCount,
      active_valued_quantity: activeValuedQuantity.toString(),
      active_valued_total: minorUnitsToDecimal(activeValuedTotal),
      active_unavailable_visit_count: activeUnavailableVisitCount,
      active_unavailable_quantity: activeUnavailableQuantity.toString(),
      reversed_visit_count: reversedVisitCount,
      reversed_quantity: reversedQuantity.toString(),
      reversed_valued_visit_count: reversedValuedVisitCount,
      reversed_valued_quantity: reversedValuedQuantity.toString(),
      reversed_valued_total: minorUnitsToDecimal(reversedValuedTotal),
      reversed_unavailable_visit_count: reversedUnavailableVisitCount,
      reversed_unavailable_quantity: reversedUnavailableQuantity.toString(),
    },
  };
}

export function valuationManifestSha256(content) {
  return createHash('sha256').update(content).digest('hex');
}
