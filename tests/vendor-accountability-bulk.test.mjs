import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');

test('bulk accountability is admin-only and uses the existing selection endpoint', () => {
  const route = read('src/app/api/vendors/bulk-accountability/route.ts');
  const component = read('src/components/vendors/bulk-vendor-accountability.tsx');
  assert.match(route, /requirePermission\(request, 'vendors\.assign'\)/);
  assert.match(route, /if \(!isAdminRole\(session\.role\)\)/);
  assert.match(component, /select_all_matching/);
  assert.match(component, /Remove accountability assignment/);
  assert.match(component, /Confirm Assignment/);
});

test('bulk accountability changes assignment records only and is transactionally locked', () => {
  const service = read('src/services/vendorService.ts');
  assert.match(service, /transaction\(async \(connection\)/);
  assert.match(service, /ORDER BY v\.vendor_id ASC\$\{lock \? ' FOR UPDATE' : ''\}/);
  assert.match(service, /agent_vendor_accountability_assignments SET status = 'ended'/);
  assert.match(service, /INSERT INTO agent_vendor_accountability_assignments/);
  assert.match(service, /bulk-accountability/);
  const bulkSection = service.slice(service.indexOf('export async function bulkAssignAccountability'));
  assert.doesNotMatch(bulkSection, /UPDATE vendors SET/);
});
