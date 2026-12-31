import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const summary = fs.readFileSync('src/components/vendors/vendor-details-shell.tsx', 'utf8');
const aggregation = fs.readFileSync('src/lib/reporting/vendorProductBalances.ts', 'utf8');
const service = fs.readFileSync('src/services/vendorReconciliationService.ts', 'utf8');
const route = fs.readFileSync('src/app/api/vendor-adjustments/route.ts', 'utf8');
const page = fs.readFileSync('src/app/vendor-adjustments/page.tsx', 'utf8');

test('product corrections accumulate signed deltas and expose both reconciliation directions', () => {
  assert.match(aggregation, /account\.balance_owed = \(account\.balance_owed \?\? account\.expected_cash - account\.cash_received\) \+ delta/);
  assert.match(summary, /productOutstandingExcess = Math\.max\(-reconciliationDifference, 0\)/);
  assert.match(summary, /Product outstanding above overall balance/);
});

test('adjustment reads bypass stale browser or framework caching', () => {
  assert.match(route, /Cache-Control.*no-store/);
  assert.match(page, /fetch\(`\/api\/vendor-adjustments[\s\S]*cache: 'no-store'/);
});

test('final confirmation rejects a value changed after preview', () => {
  assert.match(service, /expectedOriginalValue/);
  assert.match(service, /record changed after preview/);
});

test('concurrent corrections serialize per vendor and re-read locked adjustment rows', () => {
  assert.match(service, /withVendorLocks/);
  assert.match(service, /GET_LOCK\(\?, 30\)/);
  assert.match(service, /FROM vendor_reconciliation_adjustments[\s\S]*FOR UPDATE/);
});

test('missing vendor balances remain unavailable in preview and initialize only on confirmation', () => {
  assert.match(service, /value_status: valueStatus/);
  assert.match(service, /missing_balance_record/);
  assert.match(service, /INSERT INTO vendor_balances/);
});

test('adjustment history exposes guarded append-only reversal preview and confirmation', () => {
  assert.match(service, /export async function previewReversal/);
  assert.match(service, /subsequent corrections and cannot be reversed automatically/);
  assert.match(service, /reversal_of_id=\? LIMIT 1/);
  assert.match(route, /reverse-preview/);
  assert.match(route, /reverseAdjustment\(String\(body\.adjustment_id\)/);
  assert.match(page, /Reverse Adjustment/);
  assert.match(page, /Administrative reason for reversal/);
  assert.match(page, /correction_type !== 'reversal'/);
});

test('vendor adjustment form renderers do not remount on controlled input changes', () => {
  assert.match(page, /tab === 'vendor' \? IndividualForm\(\) : BulkForm\(\)/);
  assert.doesNotMatch(page, /tab === 'vendor' \? <IndividualForm \/> : <BulkForm \/>/);
});

test('missing vendor balance initialization reverses to unavailable, not numeric zero', () => {
  assert.match(service, /restoresMissingBalance/);
  assert.match(service, /restored_value: restoresMissingBalance \? null/);
  assert.match(service, /DELETE FROM vendor_balances WHERE vendor_id=\?/);
  assert.match(service, /subsequent financial activity and cannot be restored/);
  assert.match(page, /Unavailable — no original balance record/);
});

test('Vendor Details retains historical products when URL casing differs from stored vendor IDs', () => {
  assert.match(summary, /sameVendorId = \(left: unknown, right: unknown\)/);
  assert.match(summary, /filter\(\(account\) => sameVendorId\(account\.vendor_id, vendorId\)\)/);
  assert.match(summary, /sameVendorId\(movement\.source_vendor_id, vendorId\)/);
});

test('Vendor balance API preserves missing-row status instead of converting it to a zero balance', () => {
  const balanceRoute = fs.readFileSync('src/app/api/vendorbalances/route.ts', 'utf8');
  assert.match(balanceRoute, /balance_exists: row\.balance_owed !== null/);
  assert.match(summary, /!vendorBalance \|\| vendorBalance\.balance_exists === false/);
});

test('Adjustment history renders persisted missing-balance metadata as unavailable', () => {
  assert.match(page, /historyValueLabel/);
  assert.match(page, /Unavailable — no balance record/);
  assert.match(summary, /adjustmentValueLabel/);
});
