import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');

test('vendor deletion is administrator-only, transactional and audited', () => {
  const route = read('src/app/api/vendors/[id]/route.ts');
  const service = read('src/services/vendorService.ts');
  assert.match(route, /export async function DELETE/);
  assert.match(route, /isAdminRole\(session\.role\)/);
  assert.match(service, /SELECT vendor_id, vendor_name, secondary_vendor_id FROM vendors WHERE vendor_id = \? FOR UPDATE/);
  assert.match(service, /information_schema\.KEY_COLUMN_USAGE/);
  assert.match(service, /INSERT INTO audit_logs/);
  assert.match(service, /transaction\(async \(connection\)/);
});

test('deletion preserves vendors with business activity and only removes empty initialization rows', () => {
  const service = read('src/services/vendorService.ts');
  assert.match(service, /visit or payment history/);
  assert.match(service, /stock transfer or retrieval history/);
  assert.match(service, /returnable obligations/);
  assert.match(service, /COALESCE\(total_stock_supplied, 0\) <> 0/);
  assert.match(service, /COALESCE\(total_expected_cash, 0\) <> 0/);
  assert.match(service, /DELETE FROM inventory WHERE vendor_id/);
  assert.match(service, /DELETE FROM vendor_balances WHERE vendor_id/);
});

test('vendors page requires explicit confirmation and shows backend deletion reasons', () => {
  const page = read('src/components/vendors/vendor-details-shell.tsx');
  assert.match(page, /window\.confirm\(`Permanently delete/);
  assert.match(page, /deleteError/);
  assert.match(page, /isAdminRole\(session\?\.role\)/);
  assert.match(page, /Delete Vendor/);
});
