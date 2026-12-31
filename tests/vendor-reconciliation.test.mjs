import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync('db/migrations/0064_vendor_reconciliation_adjustments.sql', 'utf8');
const service = fs.readFileSync('src/services/vendorReconciliationService.ts', 'utf8');
const route = fs.readFileSync('src/app/api/vendor-adjustments/route.ts', 'utf8');
const auth = fs.readFileSync('src/lib/authorization.ts', 'utf8');
const vendorDetails = fs.readFileSync('src/components/vendors/vendor-details-shell.tsx', 'utf8');
const adjustmentPage = fs.readFileSync('src/app/vendor-adjustments/page.tsx', 'utf8');

assert.match(migration, /CREATE TABLE vendor_reconciliation_adjustments/);
assert.match(migration, /UNIQUE KEY ux_vendor_reconciliation_operation/);
assert.match(migration, /UNIQUE KEY ux_vendor_reconciliation_reversal/);
assert.match(migration, /trg_vendor_reconciliation_no_update/);
assert.match(migration, /trg_vendor_reconciliation_no_delete/);
assert.match(service, /return transaction\(async \(connection\)/);
assert.match(service, /physical_stock_movement: false/);
assert.match(service, /commission_generated: false/);
assert.match(service, /WHERE operation_id=\?/);
assert.match(service, /effectiveBatchReference/);
assert.match(route, /isAdminRole/);
assert.match(route, /isAdminRole/);
assert.match(auth, /vendor-adjustments/);
assert.match(vendorDetails, /Adjust Records/);
assert.match(vendorDetails, /Adjustment History/);
assert.match(adjustmentPage, /useProductsQuery/);
assert.match(adjustmentPage, /Array\.isArray\(productQuery\.data\)/);
assert.match(adjustmentPage, /Array\.isArray\(vendorQuery\.data\)/);

console.log('vendor-reconciliation.test.mjs: all assertions passed');
