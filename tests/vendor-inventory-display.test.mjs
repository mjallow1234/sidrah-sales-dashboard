import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('vendor detail displays authoritative stored vendor inventory stock', () => {
  const shell = read('src/components/vendors/vendor-details-shell.tsx');

  assert.match(shell, /const currentStockTotal = currentStockAccounts\.reduce/);
  assert.match(shell, /current_recorded_stock/);
  assert.match(shell, /Current Recorded Stock/);
  assert.match(shell, /Lifetime Supplied Quantity/);
  assert.match(shell, /<p className="mt-2 text-2xl font-semibold text-slate-900">\{currentStockTotal\}<\/p>/);
  assert.doesNotMatch(shell, /record\.total_stock_received \+ \(record\.transfer_in_quantity/);
});

test('historical opening quantity is derived per product and missing stock is not treated as zero', () => {
  const calculator = read('src/lib/reporting/vendorProductBalances.ts');
  const shell = read('src/components/vendors/vendor-details-shell.tsx');

  assert.match(calculator, /const openingQuantity = Math\.max\(totalReceived - account\.supplied_quantity - transferIn, 0\)/);
  assert.match(calculator, /account\.opening_inventory_quantity = \(account\.opening_inventory_quantity \?\? 0\) \+ openingQuantity/);
  assert.match(calculator, /account\.current_recorded_stock = Number\(inventory\.current_stock \?\? 0\)/);
  assert.match(calculator, /resolveRecordedStockFromSnapshots/);
  assert.match(calculator, /snapshot\.opening \+ snapshot\.added - snapshot\.sold === snapshot\.closing/);
  assert.match(calculator, /ordered\[index - 1\]\.closing === snapshot\.opening/);
  assert.match(shell, /account\.current_recorded_stock == null \? 'Unavailable'/);
  assert.match(shell, /account\.opening_inventory_quantity/);
});

test('inventory models remain separate and reversal/retrieval operations are not changed', () => {
  const shell = read('src/components/vendors/vendor-details-shell.tsx');
  const vendorInventoryRoute = read('src/app/api/vendorinventory/route.ts');
  const adminStockService = read('src/services/adminStockService.ts');

  assert.match(shell, /useVendorInventoryQuery\(vendorId\)/);
  assert.match(vendorInventoryRoute, /SELECT vendor_inventory_id, vendor_id, product_id, current_stock/);
  assert.match(adminStockService, /updatedVendorInventoryCurrent/);
  assert.match(adminStockService, /movement_type: 'retrieval'/);
  assert.match(adminStockService, /movement_type: 'transfer'/);
});
