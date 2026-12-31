import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Control Center preserves KPI and row scope in drill-down URLs', () => {
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(ui, /openTransactions\(/);
  assert.match(ui, /productId: row\.productId/);
  assert.match(ui, /location: row\.location/);
  assert.match(ui, /activityRepresentativeFilter:/);
  assert.match(ui, /scope === 'id'/);
  assert.match(ui, /params\.set\('representativeScope', spec\.activityRepresentativeFilter\.scope\)/);
  assert.match(ui, /onPointClick/);
  assert.match(ui, /unassigned: true/);
  assert.match(ui, /Vendor Balance · \$\{vendor\.vendorName\}/);
});

test('destination pages consume dashboard filters', () => {
  assert.match(`${read('src/app/transactions/page.tsx')}\n${read('src/components/transactions/transaction-history-dashboard.tsx')}`, /URLSearchParams\(window\.location\.search\)/);
  assert.match(read('src/components/transactions/transaction-history-dashboard.tsx'), /useTransactionHistoryQuery\(filters/);
  assert.match(read('src/components/vendors/vendor-list.tsx'), /searchParams\.get\('location'\)/);
  assert.match(read('src/components/products/product-list.tsx'), /URLSearchParams\(window\.location\.search\).*productId/s);
  assert.match(read('src/components/deliveries/delivery-list.tsx'), /searchParams\.get\('productId'\)/);
  assert.match(read('src/lib/hooks/queries.ts'), /effectiveFilters = filters/);
});

test('sales activity vendor names link by vendor id', () => {
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(ui, /vendorHref\(row\.vendor_id/);
  assert.match(ui, /row\.vendor_name \|\| row\.vendor_id/);
});

test('destination APIs apply the missing scopes', () => {
  assert.match(read('src/app/api/vendors/route.ts'), /COALESCE\(NULLIF\(TRIM\(v\.location\)/);
  assert.match(read('src/app/api/products/route.ts'), /product_id = :product_id/);
  assert.match(read('src/app/api/deliveries/route.ts'), /productId/);
  assert.match(read('src/repositories/DeliveryRepository.ts'), /JSON_CONTAINS/);
  assert.match(read('src/repositories/FactoryStockMovementRepository.ts'), /filters\.startDate/);
});
