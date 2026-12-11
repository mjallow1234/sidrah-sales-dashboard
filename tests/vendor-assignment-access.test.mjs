import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');

test('agent vendor reads remain broad while action selection is filtered', () => {
  const vendorsRoute = read('src/app/api/vendors/route.ts');
  const visitShell = read('src/components/visits/visit-shell.tsx');
  const supplyForm = read('src/components/forms/supply-form.tsx');
  const visitForm = read('src/components/forms/visit-form.tsx');
  assert.doesNotMatch(vendorsRoute, /session_sales_rep_id/);
  assert.match(visitShell, /!vendor\.sales_rep_id \|\| vendor\.sales_rep_id === auth\.data\?\.sales_rep_id/);
  assert.match(supplyForm, /!item\.sales_rep_id \|\| item\.sales_rep_id === authQuery\.data\?\.sales_rep_id/);
  assert.match(visitForm, /!vendors\.some\(\(vendor\) => vendor\.vendor_id === visitDraft\.vendor_id\)/);
});

test('visit and supply services reject agents operating another agent’s vendor', () => {
  const access = read('src/services/vendorAccess.ts');
  const visit = read('src/services/visitService.ts');
  const supply = read('src/services/supplyService.ts');
  assert.match(access, /assigned to another sales agent and is read-only/);
  assert.match(visit, /assertAgentCanOperateVendor/);
  assert.match(supply, /assertAgentCanOperateVendor/);
  assert.match(visit, /SELECT status, sales_rep_id FROM vendors/);
  assert.match(supply, /SELECT vendor_id, sales_rep_id FROM vendors/);
});

test('assigned vendors show a read-only notice and hide agent actions', () => {
  const details = read('src/components/vendors/vendor-details-shell.tsx');
  assert.match(details, /Read-only vendor: assigned to/);
  assert.match(details, /canOperateVendor/);
  assert.match(details, /enableAgentReversal=\{session\?\.role === 'agent' && canOperateVendor\}/);
});

test('vendor selectors refresh assignment changes when opened or refocused', () => {
  const queries = read('src/lib/hooks/queries.ts');
  assert.match(queries, /refetchOnMount: 'always'/);
  assert.match(queries, /refetchOnWindowFocus: true/);
});
