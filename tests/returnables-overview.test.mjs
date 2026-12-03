import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatReturnableQuantity, sumReturnableQuantities } from '../src/lib/returnableQuantityFormat.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const repository = read('src/repositories/ReturnableItemsRepository.ts');
const route = read('src/app/api/returnables/overview/route.ts');
const component = read('src/components/returnables/returnable-accounts.tsx');
const hook = read('src/lib/hooks/queries.ts');
const client = read('src/lib/api/returnables.ts');
const service = read('src/services/returnableItemsService.ts');
const authorization = read('src/lib/authorization.ts');

test('overview quantities preserve exact decimals and omit insignificant zeroes', () => {
  assert.equal(formatReturnableQuantity('5.000000', 0), '5');
  assert.equal(formatReturnableQuantity('1.250000', 2), '1.25');
  assert.equal(formatReturnableQuantity('0.000000'), '0');
  assert.equal(formatReturnableQuantity('-0.000000'), '0');
  assert.equal(formatReturnableQuantity('123456789012345.120000'), '123456789012345.12');
  assert.equal(sumReturnableQuantities(['1.100000', '1.150000', '0.010000']), '2.26');
  assert.equal(sumReturnableQuantities(['999999999999999999.000000', '0.010000']), '999999999999999999.01');
  assert.throws(() => sumReturnableQuantities(['0.0000001']), RangeError);
});

test('overview aggregation classifies corrections, applied returns, reversals and excludes excess', () => {
  const query = repository.slice(repository.indexOf('public async getManagementOverview'), repository.indexOf('public async listTransactions'));
  assert.match(query, /WITH RECURSIVE correction_roots/);
  assert.match(query, /WHEN t\.transaction_type IN \('receipt', 'historical_receipt'\) THEN t\.applied_quantity/);
  assert.match(query, /WHEN t\.transaction_type = 'correction' AND roots\.root_type IN \('receipt', 'historical_receipt'\) THEN -t\.quantity_delta/);
  assert.match(query, /WHEN t\.transaction_type = 'correction' AND roots\.root_type IN \('receipt', 'historical_receipt'\) THEN 0/);
  assert.match(query, /ELSE t\.quantity_delta/);
  assert.doesNotMatch(query, /SUM\(t\.excess_quantity\)/);
  assert.match(query, /COUNT\(DISTINCT CASE WHEN current_balance > 0 THEN vendor_id END\)/);
  assert.match(query, /AS ledger_balance/);
  assert.match(query, /COALESCE\(accounts\.outstanding_quantity, 0\) = COALESCE\(ledger\.ledger_balance, 0\) AS ledger_reconciles/);
  assert.match(query, /COUNT\(DISTINCT CONCAT\(/);
  assert.match(query, /COALESCE\(profiles\.measurement_versions, 0\) = 1/);
  assert.match(repository, /FROM returnable_vendor_accounts[\s\S]*WHERE current_balance > 0/);
});

test('the overview remains server-authorized, read-only and separate from vendor filters', () => {
  assert.match(route, /requirePermission\(request, 'returnables\.reconciliation\.manage'\)/);
  assert.match(route, /getReturnableManagementOverview\(\)/);
  assert.match(route, /Response\.json\(\{ status: 'success', data \}\)/);
  assert.match(authorization, /admin: Object\.values\(ACCESS_CATALOG\)/);
  const deliveryPermissions = authorization.match(/delivery: \[([^\]]+)\]/)?.[1] ?? '';
  assert.match(deliveryPermissions, /returnablesBalancesView/);
  assert.doesNotMatch(deliveryPermissions, /returnablesReconciliationManage/);
  assert.match(service, /\.getManagementOverview\(\)/);
  assert.match(client, /fetchJson[\s\S]*'\/api\/returnables\/overview'/);
  assert.match(hook, /queryKey: \['returnableManagementOverview'\]/);
  assert.match(hook, /refetchOnWindowFocus: false/);
  assert.match(component, /useReturnableManagementOverviewQuery\(admin\)/);
  assert.match(component, /if \(multipleMeasurements\) return 'Multiple units'/);
  assert.match(component, /sumReturnableQuantities\(overviewSchemes\.map/);
  assert.match(component, /useReturnableAccountsQuery\(filters\)/);
  assert.match(component, /Breakdown by Tracking Scheme/);
  assert.match(component, /ledger_reconciles/);
  assert.match(component, /Vendors with Outstanding Balances/);
  const cards = component.slice(component.indexOf('const summaryCards'), component.indexOf('return <section'));
  assert.doesNotMatch(cards, /description|scheme_name|schemeSummaryLine/);
});

test('historical measurement changes are withheld from scheme flow totals', () => {
  assert.match(repository, /COUNT\(DISTINCT CONCAT\([\s\S]*returned_item_name[\s\S]*returned_quantity_unit/);
  assert.match(repository, /CASE WHEN COALESCE\(profiles\.measurement_versions, 0\) = 1 THEN CAST\(COALESCE\(ledger\.issued_quantity, 0\) AS CHAR\) ELSE NULL END/);
  assert.match(repository, /CASE WHEN COALESCE\(profiles\.measurement_versions, 0\) = 1 THEN CAST\(COALESCE\(ledger\.returned_quantity, 0\) AS CHAR\) ELSE NULL END/);
});
