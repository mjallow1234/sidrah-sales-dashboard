import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransactionHistoryPagination, buildTransactionHistoryWhere, parseTransactionHistoryFilters, resolveTransactionHistoryScope } from '../src/lib/transactionHistory/query.mjs';

test('history defaults to all dates and bounded server pagination', () => {
  const filters = parseTransactionHistoryFilters(new URLSearchParams());
  assert.equal(filters.startDate, undefined);
  assert.equal(filters.endDate, undefined);
  assert.equal(filters.page, 1);
  assert.equal(filters.pageSize, 50);
});

test('combines filters and enforces the authenticated agent scope alongside a vendor filter', () => {
  const filters = parseTransactionHistoryFilters(new URLSearchParams('vendorId=V12&productId=P2&startDate=2026-01-01&endDate=2026-01-31&type=supply&status=active&search=rice'));
  const query = buildTransactionHistoryWhere(filters, 'SR-OWN');
  assert.match(query.whereSql, /vl\.sales_rep_id = \?/);
  assert.match(query.whereSql, /vl\.vendor_id = \?/);
  assert.match(query.whereSql, /vl\.product_id = \?/);
  assert.match(query.whereSql, /LOWER\(vl\.payment_method\) = 'supply'/);
  assert.match(query.whereSql, /COALESCE\(vl\.is_reversed, 0\) = 0/);
  assert.equal(query.params[0], 'SR-OWN');
  assert.equal(query.params[1], '2026-01-01');
  assert.equal(query.params[2], '2026-01-31');
  assert.equal(query.params[3], 'P2');
  assert.equal(query.params[4], 'V12');
  assert.equal(query.params.at(-1), '%rice%');
});

test('administrator representative filtering is supported without an implicit owner scope', () => {
  const filters = parseTransactionHistoryFilters(new URLSearchParams('salesRepId=SR-22'));
  const query = buildTransactionHistoryWhere(filters);
  assert.match(query.whereSql, /vl\.sales_rep_id = \?/);
  assert.deepEqual(query.params, ['SR-22']);
});

test('agents are scoped to their signed-in representative identity and cannot override it', () => {
  assert.deepEqual(resolveTransactionHistoryScope('agent', 'SR-OWN', null), { allowed: true, ownerSalesRepId: 'SR-OWN' });
  assert.deepEqual(resolveTransactionHistoryScope('agent', 'SR-OWN', 'SR-OTHER'), { allowed: false });
  assert.deepEqual(resolveTransactionHistoryScope('agent', undefined, null), { allowed: false });
  assert.equal(resolveTransactionHistoryScope('admin', undefined, 'SR-OTHER').allowed, true);
  assert.equal(resolveTransactionHistoryScope('foreman', undefined, null).allowed, false);
});

test('rejects malformed dates, unsupported transaction types and excessive page sizes', () => {
  assert.throws(() => parseTransactionHistoryFilters(new URLSearchParams('startDate=2026-02-30')));
  assert.throws(() => parseTransactionHistoryFilters(new URLSearchParams('type=payment')));
  assert.throws(() => parseTransactionHistoryFilters(new URLSearchParams('pageSize=101')));
});

test('pagination uses only bounded validated integer literals for MySQL LIMIT/OFFSET', () => {
  assert.equal(buildTransactionHistoryPagination(1, 50), 'LIMIT 50 OFFSET 0');
  assert.equal(buildTransactionHistoryPagination(3, 25), 'LIMIT 25 OFFSET 50');
  assert.throws(() => buildTransactionHistoryPagination(1.5, 50));
  assert.throws(() => buildTransactionHistoryPagination(1, 101));
});

test('query and summary SQL use visit source, exclude reversed values from active totals, and preserve cash decimals', async () => {
  const source = await (await import('node:fs/promises')).readFile(new URL('../src/repositories/TransactionHistoryRepository.ts', import.meta.url), 'utf8');
  assert.match(source, /FROM visit_logs vl/);
  assert.match(source, /CAST\(vl\.cash_collected AS CHAR\)/);
  assert.match(source, /CAST\(COALESCE\(SUM\(CASE WHEN COALESCE\(vl\.is_reversed, 0\) = 0 THEN vl\.cash_collected ELSE 0 END\), 0\) AS CHAR\)/);
  assert.match(source, /CASE WHEN COALESCE\(vl\.is_reversed, 0\) <> 0 THEN 1 ELSE 0 END/);
  assert.match(source, /buildTransactionHistoryPagination\(filters\.page, filters\.pageSize\)/);
  assert.match(source, /this\.execute<TransactionHistoryRow\[]>\(itemsSql, params\)/);
});
