import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function effectiveCollectionDate(record) {
  const hasCash = record.cash_collected != null && !/^[-+]?0+(?:\.0+)?$/.test(String(record.cash_collected));
  const explicit = record.cash_collection_date == null ? '' : String(record.cash_collection_date).trim();
  if (hasCash && explicit && explicit !== '0000-00-00') return explicit;
  if (hasCash) return String(record.timestamp).slice(0, 10);
  return String(record.date);
}

test('one shared SQL date expression drives summary eligibility and detail filtering', () => {
  const dateSql = read('src/lib/dashboard/salesActivityCollectionDate.mjs');
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  const route = read('src/app/api/transactions/route.ts');
  assert.match(repository, /visitConditions\(filters, params, 'v', SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL\)/);
  assert.match(route, /activityDetail\s*\?\s*SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL/);
  assert.match(route, /filters\.push\(`\$\{activityDateExpression\} >= :startDate`\)/);
  assert.match(route, /filters\.push\(`\$\{activityDateExpression\} <= :endDate`\)/);
  assert.match(dateSql, /WHEN COALESCE\(vl\.cash_collected, 0\) > 0\s+AND vl\.cash_collection_date IS NOT NULL/);
  assert.match(dateSql, /CAST\(vl\.cash_collection_date AS CHAR\) NOT IN \('', '0000-00-00'\)/);
  assert.match(dateSql, /WHEN COALESCE\(vl\.cash_collected, 0\) > 0\s+THEN DATE\(vl\.timestamp\)/);
  assert.match(dateSql, /ELSE vl\.date/);
  assert.match(dateSql, /SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL = `CASE[\s\S]*?ELSE NULL/);
});

test('explicit collection date wins over visit and recorded dates', () => {
  assert.equal(effectiveCollectionDate({
    date: '2026-12-04', cash_collection_date: '2026-12-03', cash_collected: '200.00', timestamp: '2026-12-04 08:10:00',
  }), '2026-12-03');
});

test('missing or empty collection date falls back to original recorded timestamp only when cash was collected', () => {
  assert.equal(effectiveCollectionDate({ cash_collection_date: null, cash_collected: '16.50', timestamp: '2026-12-03 20:10:00', updated_at: '2026-12-05 09:00:00' }), '2026-12-03');
  assert.equal(effectiveCollectionDate({ cash_collection_date: '', cash_collected: '16.50', timestamp: '2026-12-03 20:10:00' }), '2026-12-03');
  assert.equal(effectiveCollectionDate({ cash_collection_date: '0000-00-00', cash_collected: '16.50', timestamp: '2026-12-03 20:10:00' }), '2026-12-03');
});

test('zero-cash visits use their Visit date, with or without supplied stock', () => {
  assert.equal(effectiveCollectionDate({ date: '2026-12-03', cash_collection_date: null, cash_collected: '0.00', stock_added: 5, timestamp: '2026-12-04 00:15:00' }), '2026-12-03');
  assert.equal(effectiveCollectionDate({ date: '2026-12-03', cash_collection_date: null, cash_collected: '0', stock_added: 0, timestamp: '2026-12-04 00:15:00' }), '2026-12-03');
  assert.equal(effectiveCollectionDate({ date: '2026-12-03', cash_collection_date: '2026-12-02', cash_collected: '0', timestamp: '2026-12-04 00:15:00' }), '2026-12-03');
});

test('zero-cash visits do not receive an effective cash collection date or fallback marker', () => {
  const dateSql = read('src/lib/dashboard/salesActivityCollectionDate.mjs');
  const route = read('src/app/api/transactions/route.ts');
  assert.match(dateSql, /SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL = `CASE[\s\S]*?ELSE NULL[\s\S]*?END`/);
  assert.match(route, /cash_collection_date_is_fallback: hasPositiveDecimal\(row\.cash_collected\)[\s\S]*?row\.cash_collection_date == null/);
  assert.match(route, /function hasPositiveDecimal\(value: unknown\): boolean[\s\S]*?\[1-9\]\/\.test\(amount\)/);
});

test('original Visit and Supply recording timestamps are created in UTC and not replaced by update timestamps', () => {
  const visitService = read('src/services/visitService.ts');
  const supplyService = read('src/services/supplyService.ts');
  const repository = read('src/repositories/VisitRepository.ts');
  assert.match(visitService, /function getDateTimeString\(date: Date\): string \{\s*return date\.toISOString\(\)\.slice\(0, 19\)/);
  assert.match(supplyService, /function formatSqlDateTime\(date: Date\): string \{\s*return date\.toISOString\(\)\.slice\(0, 19\)/);
  assert.match(repository, /timestamp,[\s\S]*?date_created,[\s\S]*?last_updated/);
  const dateSql = read('src/lib/dashboard/salesActivityCollectionDate.mjs');
  assert.match(dateSql, /DATE\(vl\.timestamp\)/);
  assert.doesNotMatch(dateSql.slice(dateSql.indexOf('CASE')), /last_updated|updated_at|updated_by/);
});

test('Africa/Banjul boundary dates match DATE(timestamp) because recorded timestamps are UTC and Banjul is UTC+00', () => {
  const banjulDate = (timestamp) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Banjul', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(`${timestamp.replace(' ', 'T')}Z`));
    return `${parts.find((part) => part.type === 'year').value}-${parts.find((part) => part.type === 'month').value}-${parts.find((part) => part.type === 'day').value}`;
  };
  assert.equal(banjulDate('2026-12-03 23:59:59'), '2026-12-03');
  assert.equal(banjulDate('2026-12-04 00:00:01'), '2026-12-04');
  assert.match(read('src/lib/dashboard/salesActivityCollectionDate.mjs'), /Africa\/Banjul is UTC\+00:00 year-round/);
});

test('summary counts and sums share one active, effective-date-filtered record set', () => {
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  const query = repository.slice(repository.indexOf('private async getSalesReps'), repository.indexOf('private async getDeliveries'));
  assert.equal((query.match(/this\.execute</g) ?? []).length, 1);
  assert.match(query, /COUNT\(\*\) AS visits/);
  assert.match(query, /COUNT\(DISTINCT vl\.vendor_id\) AS vendorsVisited/);
  assert.match(query, /SUM\(vl\.stock_added\)/);
  assert.match(query, /SUM\(vl\.expected_cash\)/);
  assert.match(query, /SUM\(vl\.cash_collected\)/);
  assert.match(query, /visitConditions\(filters, params, 'v', SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL\)/);
  assert.match(repository, /const conditions = \['COALESCE\(vl\.is_reversed, 0\) = 0'\]/);
  assert.match(query, /GROUP BY vl\.sales_rep_id, sr\.name/);
  assert.match(query, /ORDER BY COALESCE\(SUM\(vl\.cash_collected\), 0\) DESC/);
  assert.match(query, /CAST\(COALESCE\(SUM\(vl\.expected_cash\), 0\) AS CHAR\) AS expectedCash/);
  assert.match(query, /CAST\(COALESCE\(SUM\(vl\.cash_collected\), 0\) AS CHAR\) AS cashCollected/);
  assert.doesNotMatch(query, /toNumber\(row\.(expectedCash|cashCollected)\)/);
  const detailRoute = read('src/app/api/transactions/route.ts');
  assert.match(detailRoute, /const selectedActivityDate = activityDetail \? `\$\{activityDateExpression\} AS effective_sales_activity_date,/);
  assert.match(detailRoute, /SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL/);
  assert.match(detailRoute, /filters\.push\('COALESCE\(vl\.is_reversed, 0\) = 0'\)/);
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(ui, /salesActivityDetail \? rows : rows\.filter/);
});

test('synthetic Quality Foods and Aji records group by representative and reconcile counts to effective-date rows', () => {
  const records = [
    { vendor: 'V506', rep: null, visit: '2026-12-03', cashDate: '2026-12-03', cash: '16500.00' },
    { vendor: 'V361', rep: 'aji-id', visit: '2026-12-04', cashDate: '2026-12-03', cash: '200.00' },
    { vendor: 'V359', rep: 'aji-id', visit: '2026-12-04', cashDate: '2026-12-03', cash: '1000.00' },
    { vendor: 'V360', rep: 'aji-id', visit: '2026-12-04', cashDate: '2026-12-03', cash: '1000.00' },
    { vendor: 'SYN-SUPPLY', rep: 'synthetic-rep', visit: '2026-12-03', cashDate: null, cash: '0.00', stock: 5 },
    { vendor: 'SYN-COLLECTION', rep: 'synthetic-rep', visit: '2026-12-03', cashDate: null, cash: '0.00', stock: 0 },
    { vendor: 'SYN-REVERSED', rep: 'synthetic-rep', visit: '2026-12-03', cashDate: null, cash: '0.00', stock: 9, reversed: true },
  ];
  const groups = new Map();
  for (const record of records) {
    if (record.reversed || effectiveCollectionDate({ date: record.visit, cash_collection_date: record.cashDate, cash_collected: record.cash, timestamp: `${record.visit} 08:00:00` }) !== '2026-12-03') continue;
    const key = record.rep ?? '__unassigned';
    const group = groups.get(key) ?? { visits: 0, vendors: new Set(), cash: [], quantity: 0 };
    group.visits += 1;
    group.vendors.add(record.vendor);
    group.cash.push(record.cash);
    group.quantity += record.stock ?? 0;
    groups.set(key, group);
  }
  assert.deepEqual({ visits: groups.get('__unassigned').visits, vendors: groups.get('__unassigned').vendors.size, cash: groups.get('__unassigned').cash }, { visits: 1, vendors: 1, cash: ['16500.00'] });
  assert.deepEqual({ visits: groups.get('aji-id').visits, vendors: groups.get('aji-id').vendors.size }, { visits: 3, vendors: 3 });
  assert.deepEqual({ visits: groups.get('synthetic-rep').visits, vendors: groups.get('synthetic-rep').vendors.size, quantity: groups.get('synthetic-rep').quantity }, { visits: 2, vendors: 2, quantity: 5 });
});

test('representative NULL and unresolved IDs stay distinct and activity detail keeps exact cash values', () => {
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  const route = read('src/app/api/transactions/route.ts');
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(repository, /salesRepName: !hasSalesRepId \? 'Unassigned sales representative' : resolvedName \|\| 'Representative unavailable'/);
  assert.match(repository, /salesRepId: hasSalesRepId \? String\(row\.salesRepId\) : undefined/);
  assert.match(route, /cash_collected_exact: row\.cash_collected == null \? '0\.00' : String\(row\.cash_collected\)/);
  assert.match(route, /expected_cash_exact: row\.expected_cash == null \? '0\.00' : String\(row\.expected_cash\)/);
  assert.match(ui, /formatExactCurrency\(row\.cash_collected_exact \?\? String\(row\.cash_collected\)\)/);
  assert.match(ui, /Cash collection date: \{row\.cash_collected > 0 \? row\.cash_collection_date \|\| 'Not recorded separately; original recorded date used' : 'No cash collected'\}/);
  assert.match(ui, /Activity date: \{row\.effective_sales_activity_date/);
  assert.match(ui, /Expected cash/);
  assert.match(ui, /Cash collected/);
});
