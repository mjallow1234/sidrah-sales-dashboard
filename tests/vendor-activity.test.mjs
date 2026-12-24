import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('shared vendor activity report applies UTC inclusive thresholds and explicit cash-date fallback', () => {
  const repository = read('src/repositories/VendorActivityRepository.ts');
  assert.match(repository, /UTC_DATE\(\)/);
  assert.match(repository, /<= DATE_SUB\(UTC_DATE\(\), INTERVAL/);
  assert.match(repository, /COALESCE\(cash_collection_date, DATE\(timestamp\)\)/);
  assert.match(repository, /COALESCE\(is_reversed,0\)=0/);
});

test('retrievals and outgoing transfers do not reset activity, while optional incoming transfers can qualify', () => {
  const repository = read('src/repositories/VendorActivityRepository.ts');
  assert.match(repository, /last_visit_activity_date END AS last_any_activity_date/);
  assert.match(repository, /includeIncomingTransfers/);
  assert.match(repository, /last_retrieval_date/);
});

test('shared activity API is permission protected and preferences have a dedicated migration', () => {
  const route = read('src/app/api/vendor-activity/route.ts');
  const preferences = read('src/app/api/vendor-activity/preferences/route.ts');
  const migration = read('db/migrations/0054_user_vendor_activity_preferences.sql');
  assert.match(route, /requirePermission\(request, 'vendors\.view'\)/);
  assert.match(preferences, /requirePermission\(request, 'vendors\.view'\)/);
  assert.match(migration, /user_vendor_activity_preferences/);
  assert.match(migration, /PRIMARY KEY/);
});

test('dashboard, agent dashboard and dedicated page use shared activity reporting', () => {
  assert.match(read('src/components/dashboard/admin-control-center.tsx'), /useVendorActivityQuery/);
  assert.match(read('src/components/dashboard/dashboard-shell.tsx'), /useVendorActivityQuery/);
  assert.match(read('src/app/vendor-activity/page.tsx'), /VendorActivityResults/);
});


