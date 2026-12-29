import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Vendors page provides All, Active, and Inactive filters with status indicators', () => {
  const list = read('src/components/vendors/vendor-list.tsx');
  const filters = read('src/components/vendors/vendor-filter-cards.tsx');
  assert.match(list, /VendorFilterCards/);
  assert.match(filters, /value: '', label: 'All'/);
  assert.match(filters, /value: 'active', label: 'Active'/);
  assert.match(filters, /value: 'inactive', label: 'Inactive'/);
  assert.match(list, /bg-emerald-500/);
  assert.match(list, /bg-rose-500/);
});

test('visit selection requests active vendors and the service rejects inactive vendors', () => {
  const shell = read('src/components/visits/visit-shell.tsx');
  const service = read('src/services/visitService.ts');
  assert.match(shell, /useVendorsQuery\(\{ status: 'active' \}\)/);
  assert.match(service, /SELECT status, sales_rep_id FROM vendors WHERE vendor_id = \? FOR UPDATE/);
  assert.match(service, /Inactive vendors cannot receive new visits/);
  assert.match(service, /stage: 'inactive_vendor'/);
});
