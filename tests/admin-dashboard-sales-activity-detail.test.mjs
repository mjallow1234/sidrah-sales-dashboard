import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isValidActivityDate, parseSalesActivityDetailFilter } from '../src/lib/dashboard/salesActivityDetailFilter.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function activityParams(scope, salesRepId) {
  const params = new URLSearchParams({ salesActivityDetail: '1', representativeScope: scope, dateBasis: 'cash_collection', startDate: '2026-12-03', endDate: '2026-12-03' });
  if (salesRepId !== undefined) params.set('activitySalesRepId', salesRepId);
  return params;
}

test('named representative detail filters to the exact representative ID', () => {
  const parsed = parseSalesActivityDetailFilter(activityParams('id', 'SR-17'));
  assert.equal(parsed.values.activitySalesRepId, 'SR-17');
  assert.match(parsed.where, /CASE[\s\S]*WHEN au\.role = 'agent' THEN au\.sales_rep_id[\s\S]*= :activitySalesRepId/);
});

test('unassigned representative detail filters only NULL representative assignments', () => {
  assert.deepEqual(parseSalesActivityDetailFilter(activityParams('unassigned')), {
    where: "vl.sales_rep_id IS NULL AND (au.user_id IS NULL OR au.role <> 'agent')", values: {}, scope: 'unassigned',
  });
});

test('unresolved non-NULL representative IDs remain exact ID filters', () => {
  const id = 'legacy-rep-id';
  const parsed = parseSalesActivityDetailFilter(activityParams('id', id));
  assert.match(parsed.where, /CASE[\s\S]*= :activitySalesRepId/);
  assert.equal(parsed.values.activitySalesRepId, id);
});

test('missing, malformed and contradictory activity scopes fail closed instead of becoming unfiltered requests', () => {
  assert.throws(() => parseSalesActivityDetailFilter(new URLSearchParams({ salesActivityDetail: '1' })), /representative scope/);
  assert.throws(() => parseSalesActivityDetailFilter(activityParams('id')), /representative ID is required/);
  const emptyId = activityParams('id', '');
  assert.throws(() => parseSalesActivityDetailFilter(emptyId), /representative ID is required/);
  const conflicting = activityParams('unassigned');
  conflicting.set('salesRepId', 'SR-17');
  assert.throws(() => parseSalesActivityDetailFilter(conflicting), /cannot include a representative ID/);
  assert.throws(() => parseSalesActivityDetailFilter(new URLSearchParams({ salesActivityDetail: 'true', representativeScope: 'unassigned' })), /Invalid sales activity detail/);
});

test('activity date validation accepts valid inclusive calendar dates and rejects invalid dates', () => {
  assert.equal(isValidActivityDate('2026-12-03'), true);
  assert.equal(isValidActivityDate('2026-02-29'), false);
  assert.equal(isValidActivityDate('2026-12-3'), false);
});

test('transactions API scopes activity details to administrators and applies active reversal filtering only in that mode', () => {
  const route = read('src/app/api/transactions/route.ts');
  assert.match(route, /query\.has\('salesActivityDetail'\) && !isAdminRole\(session\.role\)/);
  assert.match(route, /parseSalesActivityDetailFilter\(query\)/);
  const activityBranch = route.slice(route.indexOf('if (activityDetail)'), route.indexOf("if (vendorId)"));
  assert.match(activityBranch, /filters\.push\(activityDetail\.where\)/);
  assert.match(activityBranch, /COALESCE\(vl\.is_reversed, 0\) = 0/);
  assert.doesNotMatch(route.slice(route.indexOf('const whereClause')), /is_reversed/);
  assert.match(route, /activityDetail\s*\?\s*SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL/);
});

test('transaction history remains a separate endpoint and still handles historical reversal data', () => {
  const history = read('src/app/api/transactions/history/route.ts');
  assert.match(history, /getTransactionHistory/);
  const visitHistory = read('src/components/vendors/transaction-table.tsx');
  assert.match(visitHistory, /transaction\.is_reversed/);
});

test('activity detail distinguishes assigned, recorded-by and last-modified identities', () => {
  const route = read('src/app/api/transactions/route.ts');
  const api = read('src/lib/api/transactions.ts');
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(route, /LEFT JOIN app_users au ON au\.user_id = vl\.created_by/);
  assert.match(route, /LEFT JOIN app_users modified_by_user ON modified_by_user\.user_id = vl\.updated_by/);
  assert.match(route, /AS actor_name/);
  assert.match(route, /AS updated_by_name/);
  assert.match(api, /actor: log\.actor/);
  assert.match(api, /updated_by_name: log\.updated_by_name/);
  assert.match(route, /au\.role AS creator_role, au\.sales_rep_id AS creator_sales_rep_id/);
  assert.match(route, /modified_by_user\.role AS updated_by_role/);
  assert.match(ui, /getDistinctSalesActivityIdentityLines/);
  assert.match(ui, /Sales representative: \{representativeLabel\(row\)\}/);
  assert.match(ui, /hasModifier: Boolean\(row\.updated_by\)/);
  assert.match(ui, /\{identity\.label\}: \{identity\.value\}/);
});

test('cash activity UI shows visit date separately from collection date', () => {
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  const detail = ui.slice(ui.indexOf('function TransactionDetailRows'), ui.indexOf('function DetailModal'));
  assert.match(detail, /Visit date: \{row\.date/);
  assert.match(detail, /Collection date: \{row\.effective_cash_collection_date/);
  assert.match(ui, /Cash collected \(effective activity date\)/);
  assert.match(ui, /visits without cash use their Visit date/i);
  assert.match(ui, /row\.cash_collected > 0 \? <p className="mt-1 text-sm text-slate-600">Cash collection date:/);
  assert.doesNotMatch(ui, /No cash collected<\/p>/);
});

test('summary retains expected_cash calculation and labels it without implying revenue', () => {
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  const ui = read('src/components/dashboard/admin-control-center.tsx');
  assert.match(repository, /SUM\(vl\.expected_cash\)/);
  assert.match(ui, /Expected cash/);
  assert.doesNotMatch(ui, /Revenue by Representative|Realized Sales by Representative/);
});
