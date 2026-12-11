import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('vendor schema already provides historical creation date and creator fields without a migration', () => {
  const schema = read('db/migrations/0001_create_schema.sql');
  const listRoute = read('src/app/api/vendors/route.ts');
  const detailRoute = read('src/app/api/vendors/[id]/route.ts');
  assert.match(schema, /date_created DATE NOT NULL/);
  assert.match(schema, /created_by VARCHAR\(32\) NULL/);
  assert.match(listRoute, /creator_user\.name AS created_by_name/);
  assert.match(detailRoute, /creator_user\.name AS created_by_name/);
});

test('new vendor creation uses the authenticated creator and server creation date, while edits preserve both', () => {
  const createRoute = read('src/app/api/vendors/route.ts');
  const service = read('src/services/vendorService.ts');
  assert.match(createRoute, /const \{ created_by: _ignoredCreatedBy, date_created: _ignoredDateCreated, \.\.\.vendorPayload \} = payload/);
  assert.match(createRoute, /created_by: session\.userId/);
  assert.match(service, /date_created: typeof payload\.date_created === 'string'/);
  assert.doesNotMatch(service.slice(service.indexOf('export async function updateVendor(')), /created_by\s*=/);
});

test('vendor pages show recorded creator information without guessing historical gaps', () => {
  const list = read('src/components/vendors/vendor-list.tsx');
  const detail = read('src/components/vendors/vendor-details-shell.tsx');
  assert.match(list, /Created By:/);
  assert.match(list, /Not recorded/);
  assert.match(detail, /Created On:/);
  assert.match(detail, /vendor\.created_by_name \|\| vendor\.created_by \|\| 'Not recorded'/);
});
