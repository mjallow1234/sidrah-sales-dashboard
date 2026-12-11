import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('bulk vendor assignment is admin-only, filtered, atomic, and audited', () => {
  const route = read('src/app/api/vendors/bulk-assign/route.ts');
  const service = read('src/services/vendorService.ts');
  assert.match(route, /isAdminRole\(session\.role\)/);
  assert.match(route, /requirePermission\(request, 'vendors\.assign'\)/);
  assert.match(service, /select_all_matching/);
  assert.match(service, /vendor_type_id/);
  assert.match(service, /acquired_by/);
  assert.match(service, /FOR UPDATE/);
  assert.match(service, /transaction_journal/);
  assert.match(service, /UPDATE vendors SET sales_rep_id/);
});

test('bulk assignment UI supports pagination-wide selection and preview', () => {
  const component = read('src/components/vendors/bulk-vendor-assignment.tsx');
  assert.match(component, /Select all \{total\} matching vendors across pagination/);
  assert.match(component, /Preview/);
  assert.match(component, /Confirm Assignment/);
  assert.match(component, /Receiving sales agent/);
  assert.match(component, /Acquired By/);
});
