import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('product catalog exposes an edit route and the edit page reuses the existing form', () => {
  const list = read('src/components/products/product-list.tsx');
  const page = read('src/app/products/[id]/edit/page.tsx');
  const client = read('src/components/products/product-edit-page.tsx');
  assert.match(list, /\/products\/\$\{encodeURIComponent\(product\.product_id\)\}\/edit/);
  assert.match(page, /getPagePermission\('products\.manage'\)/);
  assert.match(client, /useProductQuery\(productId\)/);
  assert.match(client, /<ProductForm initialValues=\{product\} productId=\{product\.product_id\}/);
  assert.match(client, /router\.push\('\/products'\)/);
});

test('product edit keeps identifiers immutable and validates safe update values', () => {
  const service = read('src/services/productService.ts');
  const form = read('src/components/forms/product-form.tsx');
  const route = read('src/app/api/products/[id]/route.ts');
  assert.match(service, /\['product_id', 'sku', 'date_created', 'created_by', 'version'\]/);
  assert.match(service, /\$\{field\} cannot be updated/);
  assert.match(service, /Number\.isFinite\(Number\(payload\.default_unit_price\)\)/);
  assert.match(service, /Number\.isFinite\(Number\(payload\.low_stock_threshold\)\)/);
  assert.match(form, /value=\{sku\}/);
  assert.match(form, /disabled/);
  assert.match(route, /isAdminOrSupervisorRole\(session\.role\)/);
});

test('product updates invalidate catalog and statistics without changing creation flow', () => {
  const hooks = read('src/lib/hooks/queries.ts');
  const form = read('src/components/forms/product-form.tsx');
  assert.match(hooks, /queryClient\.invalidateQueries\(\{ queryKey: \['products'\] \}\)/);
  assert.match(hooks, /queryClient\.invalidateQueries\(\{ queryKey: \['stats'\] \}\)/);
  assert.match(form, /useCreateProductMutation/);
  assert.match(form, /useUpdateProductMutation/);
});

test('price changes require explicit confirmation and reason, are audited atomically, and cannot restate unsnapshotted Visits', () => {
  const service = read('src/services/productService.ts');
  const repository = read('src/repositories/ProductRepository.ts');
  const form = read('src/components/forms/product-form.tsx');
  const migration = read('db/migrations/0053_product_price_audit_and_visit_valuation_snapshots.sql');
  const visits = read('src/services/visitService.ts');
  const supply = read('src/services/supplyService.ts');
  assert.match(service, /return transaction\(async \(connection\)/);
  assert.match(service, /getUnitPriceForUpdate\(productId\)/);
  assert.match(service, /price_change_confirmed !== true/);
  assert.match(service, /price_change_reason/);
  assert.match(service, /countUnmappedLegacySupplyVisits\(productId\)/);
  assert.match(service, /recordPriceChange\(/);
  assert.doesNotMatch(service, /UPDATE visit_logs/);
  assert.match(repository, /LEFT JOIN visit_price_valuation_snapshots snapshot/);
  assert.match(repository, /INSERT INTO product_price_changes/);
  assert.match(form, /I confirm this price change applies to new transactions only/);
  assert.match(form, /Reason for this price change/);
  assert.match(migration, /previous_unit_price DECIMAL\(18,2\)/);
  assert.match(migration, /new_unit_price DECIMAL\(18,2\)/);
  assert.match(migration, /effective_at DATETIME\(6\)/);
  assert.match(migration, /changed_by VARCHAR\(32\)/);
  assert.match(migration, /visit_price_valuation_snapshots/);
  assert.match(migration, /BEFORE UPDATE ON product_price_changes/);
  assert.match(migration, /BEFORE UPDATE ON visit_price_valuation_snapshots/);
  assert.match(visits, /default_unit_price FROM products WHERE product_id = \? FOR UPDATE/);
  assert.match(supply, /default_unit_price FROM products WHERE product_id = \? LIMIT 1 FOR UPDATE/);
  assert.match(visits, /expected_cash: visitExpectedCashSnapshot/);
  assert.match(supply, /expected_cash: visitExpectedCashSnapshot/);
});
