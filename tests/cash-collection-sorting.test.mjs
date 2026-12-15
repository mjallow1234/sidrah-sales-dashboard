import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('cash audit includes historical records using the recording-date fallback', () => {
  const route = read('src/app/api/transactions/route.ts');
  assert.match(route, /COALESCE\(vl\.cash_collection_date, DATE\(vl\.timestamp\)\).*:startDate/);
  assert.match(route, /COALESCE\(vl\.cash_collection_date, DATE\(vl\.timestamp\)\).*:endDate/);
  assert.match(route, /COALESCE\(vl\.cash_collection_date, DATE\(vl\.timestamp\)\) AS effective_cash_collection_date/);
  assert.match(route, /COALESCE\(vl\.cash_collection_date, DATE\(vl\.timestamp\)\) DESC, vl\.timestamp DESC/);
  assert.match(route, /cash_collection_date_is_fallback/);
});

test('explicit collection dates remain authoritative and historical values remain nullable', () => {
  const route = read('src/app/api/transactions/route.ts');
  const types = read('src/lib/types/index.ts');
  assert.match(route, /cash_collection_date: row\.cash_collection_date === null \? undefined/);
  assert.match(route, /effective_cash_collection_date/);
  assert.match(types, /cash_collection_date\?: string \| null/);
});

test('cash drill-down displays effective dates and recording timestamps separately', () => {
  const dashboard = read('src/components/dashboard/admin-control-center.tsx');
  const table = read('src/components/vendors/transaction-table.tsx');
  assert.doesNotMatch(dashboard, /recording-date fallback/);
  assert.doesNotMatch(dashboard, /Collection date: \{row\.effective_cash_collection_date \|\| 'Not available'/);
  assert.match(dashboard, /row\.timestamp\?\.slice\(0, 10\)/);
  assert.match(dashboard, /Recorded at:/);
  assert.match(table, /effective_cash_collection_date/);
  assert.match(table, /Recorded timestamp/);
});

test('cash cards keep zero-cash collection dates hidden and preserve the fallback contract', () => {
  const table = read('src/components/vendors/transaction-table.tsx');
  const route = read('src/app/api/transactions/route.ts');
  assert.match(route, /effective_cash_collection_date: formatDateValue\(row\.effective_cash_collection_date\)/);
  assert.match(table, /transaction\.cash_collected > 0 \? <div>.*Collection Date/s);
  assert.match(table, /transaction\.effective_cash_collection_date \?\? transaction\.cash_collection_date/);
});

test('vendor transaction history selects explicit and fallback collection dates', () => {
  const repository = read('src/repositories/TransactionHistoryRepository.ts');
  assert.match(repository, /vl\.cash_collection_date/);
  assert.match(repository, /effective_cash_collection_date/);
  assert.match(repository, /cash_collection_date_is_fallback/);
});
