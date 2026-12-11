import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Vendors page provides All, Active, and Inactive filters with status indicators', () => {
  const list = read('src/components/vendors/vendor-list.tsx');
  assert.match(list, /<option value="">All<\/option>/);
  assert.match(list, /<option value="active">Active<\/option>/);
  assert.match(list, /<option value="inactive">Inactive<\/option>/);
  assert.match(list, /bg-emerald-500/);
  assert.match(list, /bg-rose-500/);
});

test('visit selection requests active vendors and the service rejects inactive vendors', () => {
  const shell = read('src/components/visits/visit-shell.tsx');
  const service = read('src/services/visitService.ts');
  assert.match(shell, /useVendorsQuery\(\{ status: 'active' \}\)/);
  assert.match(service, /SELECT status FROM vendors WHERE vendor_id = \? FOR UPDATE/);
  assert.match(service, /Inactive vendors cannot receive new visits/);
  assert.match(service, /stage: 'inactive_vendor'/);
});
