import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const service = fs.readFileSync('src/services/productService.ts', 'utf8');

test('product create and update format DATETIME values for MySQL', () => {
  assert.match(service, /function formatSqlDateTime\(date: Date\): string/);
  assert.match(service, /date\.toISOString\(\)\.slice\(0, 19\)\.replace\('T', ' '\)/);
  assert.match(service, /last_updated: formatSqlDateTime\(now\)/);
  assert.match(service, /updatePayload\.last_updated = formatSqlDateTime\(new Date\(\)\)/);
  assert.doesNotMatch(service, /last_updated: now,\s*created_by/);
});
