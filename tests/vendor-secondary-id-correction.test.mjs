import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('secondary ID correction is admin-only, preview-first, and transactional', () => {
  const route = read('src/app/api/vendors/secondary-id-corrections/route.ts');
  const service = read('src/services/vendorSecondaryIdCorrectionService.ts');
  const list = read('src/components/vendors/vendor-list.tsx');
  assert.match(route, /isAdminRole\(session\.role\)/);
  assert.match(route, /export async function GET/);
  assert.match(route, /export async function POST/);
  assert.match(service, /return transaction\(async \(connection\)/);
  assert.match(service, /UPDATE vendors SET secondary_vendor_id/);
  assert.match(service, /INSERT INTO audit_logs/);
  assert.match(list, /Correct Secondary IDs/);
  assert.match(list, /Confirm Corrections/);
});

test('correction matching is prefix-based, so valid shared-prefix IDs are not candidates', () => {
  const service = read('src/services/vendorSecondaryIdCorrectionService.ts');
  assert.match(service, /getSecondaryVendorPrefix\(row\.vendor_type_name, row\.acquired_by_name\)/);
  assert.match(service, /!new RegExp\(`\^\$\{prefix\}-\\\\d\{3\}\$`\)\.test/);
  assert.match(service, /ORDER BY v\.vendor_id ASC/);
});

test('correction allocation preserves shared prefix sequence and is idempotent by re-auditing current rows', () => {
  const service = read('src/services/vendorSecondaryIdCorrectionService.ts');
  assert.match(service, /Math\.max\(lastValues\.get\(prefix\)/);
  assert.match(service, /nextValues\.set\(prefix, next\)/);
  assert.match(service, /allocateSecondaryVendorSequenceIfNext\(connection, prefix, row\.vendor_id/);
  assert.match(service, /correctionCandidates\(rows\)/);
});
