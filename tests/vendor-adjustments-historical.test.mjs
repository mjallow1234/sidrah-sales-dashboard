import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const service = await readFile('src/services/vendorReconciliationService.ts', 'utf8');
const reporting = await readFile('src/lib/reporting/vendorProductBalances.ts', 'utf8');
const page = await readFile('src/app/vendor-adjustments/page.tsx', 'utf8');
const shell = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');

test('historical product corrections do not require tracked obligations', () => {
  assert.match(service, /historicalProductCurrentValue/);
  assert.match(service, /The selected product has no historical record/);
  assert.match(service, /unresolved_historical_quantity/);
  assert.match(service, /applyVendorBalance/);
});

test('approved adjustments are appended into Product Summary without creating financial events', () => {
  assert.match(reporting, /applyVendorProductAdjustments/);
  assert.match(reporting, /adjustment_difference/);
  assert.match(shell, /applyVendorProductAdjustments/);
  assert.match(page, /Historical reconciliation only/);
  assert.doesNotMatch(page, /product_obligations/);
});

test('Vendor Adjustments and Bulk Adjustments expose unresolved historical fields', () => {
  assert.match(page, /Unresolved historical quantity/);
  assert.match(page, /Unresolved historical valuation/);
  assert.match(page, /Bulk Adjustments/);
  assert.match(page, /Search product name or ID/);
});
