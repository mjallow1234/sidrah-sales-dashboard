import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildHistoricalValuationPreview,
  serializeValuationPreviewItems,
  valuationManifestRowsFromPreviewItems,
  valuationManifestRowsFromSourceRows,
  valuationManifestSha256,
} from '../src/lib/reporting/historicalVisitValuation.mjs';

function fixture() {
  return [
    {
      visit_id: 'VISIT-A', vendor_id: 'V001', product_id: 'P001', linked_product_id: 'P001',
      product_name: 'Test Product A', visit_date: '2025-01-02', timestamp: '2025-01-02 10:00:00',
      stock_added: 2, unit_price: '0.00', expected_cash: '0.00', cash_collected: '0.00',
      default_unit_price: '10.25', created_by: 'U001', is_reversed: 0, reversed_at: null,
      reversed_by: null, reversal_reason: null,
    },
    {
      visit_id: 'VISIT-B', vendor_id: 'V002', product_id: 'P002', linked_product_id: 'P002',
      product_name: 'Test Product B', visit_date: '2025-01-03', timestamp: '2025-01-03 11:00:00',
      stock_added: 3, unit_price: '0.00', expected_cash: '0.00', cash_collected: '2.00',
      default_unit_price: '0.00', created_by: 'U002', is_reversed: 0, reversed_at: null,
      reversed_by: null, reversal_reason: null,
    },
    {
      visit_id: 'VISIT-C', vendor_id: 'V001', product_id: 'P001', linked_product_id: 'P001',
      product_name: 'Test Product A', visit_date: '2025-01-01', timestamp: '2025-01-01 09:00:00',
      stock_added: 4, unit_price: '0.00', expected_cash: '0.00', cash_collected: '0.00',
      default_unit_price: '10.25', created_by: 'U001', is_reversed: 1,
      reversed_at: '2025-02-01 12:00:00', reversed_by: 'U003', reversal_reason: 'Test reversal',
    },
  ];
}

function previewFor(sourceRows, sourceDigest = null) {
  const baseline = valuationManifestRowsFromSourceRows(sourceRows);
  const digest = sourceDigest ?? valuationManifestSha256(JSON.stringify(baseline));
  return { baseline, digest, preview: buildHistoricalValuationPreview(baseline, sourceRows, digest) };
}

test('database source rows produce exact historical values and retain reversed audit rows', () => {
  const source = fixture();
  const { baseline, digest, preview } = previewFor(source);
  assert.equal(baseline.length, 3);
  assert.deepEqual(preview.summary, {
    source_visit_count: 3,
    source_quantity: '9',
    valued_visit_count: 2,
    valued_quantity: '6',
    valued_total: '61.50',
    unavailable_visit_count: 1,
    unavailable_quantity: '3',
    active_visit_count: 2,
    active_quantity: '5',
    active_valued_visit_count: 1,
    active_valued_quantity: '2',
    active_valued_total: '20.50',
    active_unavailable_visit_count: 1,
    active_unavailable_quantity: '3',
    reversed_visit_count: 1,
    reversed_quantity: '4',
    reversed_valued_visit_count: 1,
    reversed_valued_quantity: '4',
    reversed_valued_total: '41.00',
    reversed_unavailable_visit_count: 0,
    reversed_unavailable_quantity: '0',
  });
  assert.equal(preview.sourceFingerprint, buildHistoricalValuationPreview(baseline, source, digest).sourceFingerprint);
  assert.equal(preview.items.find((item) => item.visit_id === 'VISIT-B').valuation_status, 'unavailable');
  assert.equal(preview.items.find((item) => item.visit_id === 'VISIT-C').source_is_reversed, true);
});

test('stored preview items reconstruct an older file-manifest baseline without reading its former CSV', () => {
  const source = fixture();
  const legacyManifestDigest = 'a'.repeat(64);
  const { preview } = previewFor(source, legacyManifestDigest);
  const restoredBaseline = valuationManifestRowsFromPreviewItems(preview.items);
  const restored = buildHistoricalValuationPreview(restoredBaseline, source, legacyManifestDigest);
  assert.equal(restored.sourceFingerprint, preview.sourceFingerprint);
  assert.deepEqual(restored.summary, preview.summary);
  assert.equal(restoredBaseline.length, source.length);
});

test('valuation preview JSON serialization preserves structure, accepts empty arrays, and rejects non-JSON values', () => {
  const items = [{ visit_id: 'VISIT-A', product_id: 'P001', source_quantity: 2, valuation_status: 'valued', snapshot_expected_cash: '20.50' }];
  const serialized = serializeValuationPreviewItems(items);
  assert.deepEqual(JSON.parse(serialized), items);
  assert.equal(serializeValuationPreviewItems([]), '[]');
  assert.throws(() => serializeValuationPreviewItems('{invalid json'), /must be an array/);
  assert.throws(() => serializeValuationPreviewItems([{ visit_id: 'V', product_id: 'P', amount: Number.NaN }]), /non-finite/);
  assert.throws(() => serializeValuationPreviewItems([{ visit_id: 'V', product_id: 'P', missing: undefined }]), /cannot be represented as JSON/);
  assert.throws(() => serializeValuationPreviewItems([{ visit_id: 'V', product_id: 'P', amount: 1n }]), /cannot be represented as JSON/);
  const cyclic = { visit_id: 'V', product_id: 'P' };
  cyclic.self = cyclic;
  assert.throws(() => serializeValuationPreviewItems([cyclic]), /circular reference/);
});

test('large historical valuation preview payloads serialize without changing their records', () => {
  const items = Array.from({ length: 5000 }, (_, index) => ({
    visit_id: `VISIT-${index}`,
    product_id: 'PRODUCT-1',
    source_quantity: 1,
    valuation_status: 'unavailable',
    reason: 'x'.repeat(128),
  }));
  const serialized = serializeValuationPreviewItems(items);
  assert.ok(serialized.length > 700_000);
  assert.deepEqual(JSON.parse(serialized), items);
});

test('database source validation rejects changed records, missing products, duplicates, and valuation drift', () => {
  const source = fixture();
  const { baseline, digest } = previewFor(source);
  const changedQuantity = source.map((row, index) => index === 0 ? { ...row, stock_added: row.stock_added + 1 } : row);
  assert.throws(() => buildHistoricalValuationPreview(baseline, changedQuantity, digest), /changed since the manifest/);
  const missingProduct = source.map((row, index) => index === 0 ? { ...row, linked_product_id: null } : row);
  assert.throws(() => buildHistoricalValuationPreview(baseline, missingProduct, digest), /linked product is missing/);
  assert.throws(() => buildHistoricalValuationPreview([baseline[0], baseline[0]], source.slice(0, 2), digest), /duplicate Visit ID/);
  const changedPrice = source.map((row, index) => index === 0 ? { ...row, default_unit_price: '0.01' } : row);
  assert.throws(() => buildHistoricalValuationPreview(baseline, changedPrice, digest), /changed since the manifest/);
});

test('generic Visit updates reject changes to the saved price and expected-value snapshots', () => {
  const repository = fs.readFileSync('src/repositories/VisitRepository.ts', 'utf8');
  assert.match(repository, /assertVisitSnapshotFieldsUnchanged\(updates/);
  assert.match(repository, /assertVisitSnapshotFieldsUnchanged/);
  assert.doesNotMatch(repository, /parts\.push\('unit_price = \?'/);
  assert.doesNotMatch(repository, /parts\.push\('expected_cash = \?'/);
});
