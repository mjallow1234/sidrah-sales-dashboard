import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { banjulDate, decimalToMinorUnits, formatDecimal, minorUnitsToDecimal, multiplyDecimalByInteger, sumDecimalStrings, validateReportDate } from '../src/lib/reporting/financialDecimal.mjs';
import { rowsToCsv } from '../src/lib/reporting/csv.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('financial decimal helpers preserve cents and do not pass through floating point', () => {
  for (const value of ['1.00', '1.10', '1.15', '10.25', '100.99', '0.01', '9999999999999999.99']) {
    assert.equal(minorUnitsToDecimal(decimalToMinorUnits(value)), value);
  }
  assert.equal(decimalToMinorUnits('9999999999999999.99'), 999999999999999999n);
  assert.equal(minorUnitsToDecimal(decimalToMinorUnits('1.10')), '1.10');
  assert.equal(minorUnitsToDecimal(decimalToMinorUnits('1.15')), '1.15');
  assert.equal(sumDecimalStrings(['9999999999999999.99', '9999999999999999.99']), '19999999999999999.98');
  assert.equal(formatDecimal('19999999999999999.98'), 'D 19,999,999,999,999,999.98');
});

test('report date parsing validates the Banjul calendar date without UTC date drift', () => {
  assert.equal(banjulDate(new Date('2026-11-15T23:30:00.000Z')), '2026-11-15');
  assert.equal(validateReportDate('2026-02-28'), '2026-02-28');
  assert.throws(() => validateReportDate('2026-02-30'));
});

test('report decimal parser rejects excess precision and values beyond supported DECIMAL(18,2)', () => {
  assert.throws(() => decimalToMinorUnits('1.001'));
  assert.throws(() => decimalToMinorUnits('10000000000000000.00'));
});

test('CSV export preserves exact negative monetary values and neutralizes formula text', () => {
  assert.equal(rowsToCsv([{ key: 'amount', label: 'Amount' }, { key: 'name', label: 'Name' }], [{ amount: '-12.34', name: '=SUM(A1:A2)' }]), '"Amount","Name"\r\n"-12.34","\'=SUM(A1:A2)"');
});

test('supply report uses saved Visit and approved valuation snapshots and includes pre-product-date Visits', async () => {
  const source = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  assert.match(source, /vl\.date >= :startDate/);
  assert.match(source, /vl\.stock_added > 0/);
  assert.match(source, /COALESCE\(vl\.is_reversed, 0\) = 0/);
  assert.match(source, /LEFT JOIN products p ON p\.product_id = vl\.product_id/);
  assert.match(source, /LEFT JOIN visit_price_valuation_snapshots valuation ON valuation\.visit_id = vl\.visit_id/);
  assert.match(source, /WHEN vl\.unit_price > 0 THEN vl\.unit_price/);
  assert.match(source, /WHEN p\.default_unit_price > 0 THEN p\.default_unit_price/);
  assert.ok(source.indexOf('WHEN valuation.visit_id IS NOT NULL') < source.indexOf('WHEN p.default_unit_price > 0 THEN p.default_unit_price'));
  assert.match(source, /vl\.stock_added \* \(\$\{effectiveUnitPrice\}\)/);
  assert.match(source, /p\.default_unit_price > 0/);
  assert.match(source, /unvalued_quantity/);
  assert.match(source, /unavailable_price_product_count/);
  assert.match(source, /valuation_status/);
  assert.match(source, /COALESCE\(vl\.is_reversed, 0\) = 1/);
  assert.doesNotMatch(source, /vl\.date\s*[<>]\s*p\.date_created/);
  assert.doesNotMatch(source, /vl\.expected_cash/);
  assert.match(source, /\['products', 'vl\.product_id', 'p\.product_name'/);
  assert.doesNotMatch(source, /SUM\(vl\.stock_sold\)/);
  assert.match(source, /source_workflow: String\(row\.payment_method\) === 'supply'/);
});

test('supply report treats zero or missing catalogue prices as unvalued, not free stock', async () => {
  const repository = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  const ui = await read('../src/components/reports/reports-shell.tsx');
  const route = await read('../src/app/api/reports/supplies/route.ts');
  assert.match(repository, /const suppliedValue = `CASE WHEN \$\{priceAvailable\} THEN vl\.stock_added \* \(\$\{effectiveUnitPrice\}\) ELSE 0 END`/);
  assert.match(repository, /const unvaluedQuantity = `CASE WHEN \$\{priceAvailable\} THEN 0 ELSE vl\.stock_added END`/);
  assert.match(repository, /pendingSnapshot/);
  assert.match(repository, /value_complete: Number\(summary\.unvalued_visit_count \?\? 0\) === 0 && Number\(summary\.pending_snapshot_visit_count \?\? 0\) === 0/);
  assert.match(ui, /A zero catalogue price is treated as unavailable, not as a free supply/);
  assert.match(ui, /Historical supplied value \(known-price items\)/);
  assert.match(ui, /Free or promotional supplies are not separately identified by the current Visit records/);
  assert.match(ui, /One-time legacy price snapshot pending/);
  assert.doesNotMatch(ui, /Product date records need review/);
  const csv = await read('../src/lib/reporting/supplyCsvExport.mjs');
  assert.match(csv, /\['valuation_status', 'Valuation status'\]/);
});

test('supply report CSV exports the same catalogue-derived row values and unknown-price status', async () => {
  const route = await read('../src/app/api/reports/supplies/route.ts');
  const repository = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  const csv = await read('../src/lib/reporting/supplyCsvExport.mjs');
  assert.match(route, /getSupplyReport\(params, csv\)/);
  assert.match(route, /getSupplyCsvExport\(report, exportView, \(params\.get\('search'\) \?\? ''\)\.trim\(\)\.slice\(0, 120\)\)/);
  assert.match(route, /rowsToCsv\(exported\.columns, exported\.rows\)/);
  assert.match(csv, /Historical supplied value/);
  assert.match(csv, /Unit price snapshot used/);
  assert.match(repository, /valuation_status: String\(row\.valuation_status\)/);
});

test('ordinary supply report keeps its summary and renders one local tab section at a time', async () => {
  const ui = await read('../src/components/reports/reports-shell.tsx');
  const supply = ui.slice(ui.indexOf('function SupplyReport('), ui.indexOf('\nfunction CustomerBalancesReport()'));
  for (const [key, label] of [['overview', 'Overview'], ['products', 'By Product'], ['customers', 'By Customer/Vendor'], ['representatives', 'By Sales Representative'], ['visits', 'Visit Details'], ['unavailable', 'Unavailable Valuations'], ['reversed', 'Reversed Visits']]) {
    assert.ok(supply.includes(`['${key}', '${label}']`), `missing section ${label}`);
  }
  assert.match(supply, /aria-label="Supplied quantity and value sections"/);
  assert.match(supply, /aria-pressed=\{section === key\}/);
  assert.match(supply, /section === 'overview'/);
  assert.match(supply, /section === 'products'/);
  assert.match(supply, /section === 'customers'/);
  assert.match(supply, /section === 'representatives'/);
  assert.match(supply, /section === 'visits'/);
  assert.match(supply, /section === 'unavailable'/);
  assert.match(supply, /section === 'reversed'/);
  assert.match(supply, /sticky top-0[\s\S]*Metric label="Supplied quantity"[\s\S]*Metric label="Historical supplied value/);
  assert.match(supply, /buildSupplyCsvQuery\(filters/);
  assert.equal((supply.match(/useReportQuery<SupplyReport>/g) ?? []).length, 1, 'tab changes should not create separate report requests');
});

test('supply report provides a separately paginated unavailable-valuation detail set without changing summary calculations', async () => {
  const repository = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  const ui = await read('../src/components/reports/reports-shell.tsx');
  assert.match(repository, /const \[unavailableCountRows\]/);
  assert.match(repository, /const unavailableDetailWhere = `\$\{activeDetailWhere\} AND NOT \(\$\{priceAvailable\}\)`/);
  assert.match(repository, /unavailableTransactions: pageResult\(unavailableRows\.map/);
  assert.match(ui, /data\.unavailableTransactions\.items/);
  assert.match(ui, /data\.unavailableTransactions\.totalCount/);
  assert.match(repository, /const suppliedValue = `CASE WHEN \$\{priceAvailable\} THEN vl\.stock_added \* \(\$\{effectiveUnitPrice\}\) ELSE 0 END`/);
});

test('supply detail search is server-side across active, unavailable, and reversed result pages', async () => {
  const repository = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  const service = await read('../src/services/reports/financialReportService.ts');
  const ui = await read('../src/components/reports/reports-shell.tsx');
  const csv = await read('../src/lib/reporting/supplyCsvExport.mjs');
  assert.match(service, /search: \(params\.get\('search'\) \?\? ''\)\.trim\(\)\.slice\(0, 120\)/);
  assert.match(repository, /CAST\(vl\.visit_id AS CHAR\) LIKE :detailSearch/);
  assert.match(repository, /v\.vendor_name LIKE :detailSearch/);
  assert.match(repository, /p\.product_name LIKE :detailSearch/);
  assert.match(repository, /const activeDetailWhere = detailSearchClause/);
  assert.match(repository, /const reversedDetailWhere = detailSearchClause/);
  assert.match(repository, /const unavailableDetailWhere = `\$\{activeDetailWhere\} AND NOT/);
  assert.match(repository, /reversedCountRows\[0\]\?\.total/);
  assert.match(repository, /unavailableCountRows\[0\]\?\.total/);
  assert.match(ui, /Search all matching Visits/);
  assert.match(ui, /setDetailSearch\(detailSearchDraft\.trim\(\)\)/);
  assert.match(ui, /search: detailSearch, page, pageSize: 50/);
  assert.match(csv, /format: 'csv'/);
});

test('unavailable price wording distinguishes pending review from an actual review', async () => {
  const ui = await read('../src/components/reports/reports-shell.tsx');
  assert.match(ui, /price_unavailable: 'No approved valuation price available'/);
  assert.match(ui, /reviewed_unavailable: 'Reviewed: price unavailable'/);
  assert.match(ui, /product_missing: 'Product reference missing; no approved valuation price available'/);
});

test('Visit detail tables prioritize key fields and expose reversal timestamp responsively', async () => {
  const ui = await read('../src/components/reports/reports-shell.tsx');
  const tables = ui.slice(ui.indexOf('function VisitRecordTable('), ui.indexOf('function SupplyDetailSearch('));
  assert.match(tables, /Visit date/);
  assert.match(tables, /Customer \/ product/);
  assert.match(tables, /Original quantity/);
  assert.match(tables, /Reversed at/);
  assert.match(tables, /Known excluded value/);
  assert.match(tables, /md:hidden/);
  assert.match(tables, /md:block/);
  assert.match(tables, /aria-expanded=\{open\}/);
  assert.match(tables, /Reversal timestamp/);
  assert.match(tables, /Reversed; excluded from active totals/);
});

test('catalogue valuation examples preserve exact cents across distinct products and keep zero-price stock unvalued', () => {
  const multiply = (quantity, unitPrice) => decimalToMinorUnits(unitPrice) <= 0n ? null : multiplyDecimalByInteger(unitPrice, quantity);
  assert.equal(multiply(3, '1.10'), '3.30');
  assert.equal(multiply(7, '1.15'), '8.05');
  assert.equal(multiply(105, '2100.00'), '220500.00');
  assert.equal(multiply(11, '3480.00'), '38280.00');
  assert.equal(multiply(88, '2800.00'), '246400.00');
  assert.equal(multiply(548, '0.00'), null);
});

test('CSV represents an unavailable price as an empty cell rather than a zero value', () => {
  assert.equal(rowsToCsv([{ key: 'price', label: 'Unit price' }, { key: 'status', label: 'Status' }], [{ price: null, status: 'price_unavailable' }]), '"Unit price","Status"\r\n"","price_unavailable"');
});

test('prepared pagination bindings are exact integer strings for every paginated report', async () => {
  const source = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  assert.match(source, /limit: String\(pageSize\)/);
  assert.match(source, /offset: String\(\(page - 1\) \* pageSize\)/);
  assert.equal((source.match(/\.\.\.sqlPageParams\(filters\.page, filters\.pageSize\)/g) ?? []).length, 4);
  assert.doesNotMatch(source, /limit:\s*filters\.pageSize/);
});

test('current customer balance report uses the stored snapshot and derives last dates from Visits', async () => {
  const source = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  assert.match(source, /LEFT JOIN vendor_balances vb ON vb\.vendor_id = v\.vendor_id/);
  assert.match(source, /vb\.balance_owed/);
  assert.match(source, /MAX\(date\).*stock_added > 0/s);
  assert.match(source, /MAX\(COALESCE\(cash_collection_date, DATE\(timestamp\)\)\)/);
  assert.match(source, /snapshot_at: new Date\(\)\.toISOString\(\)/);
});

test('Factory expense totals exclude voided amounts while retaining voided detail records', async () => {
  const source = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  assert.match(source, /CASE WHEN e\.status = 'active' THEN e\.amount ELSE 0 END/);
  assert.match(source, /e\.status, COALESCE\(actor\.name/);
  assert.match(source, /e\.void_reason/);
  assert.match(source, /e\.expense_date >= :startDate/);
});

test('closing stock does not claim a consolidated amount or value without verified support', async () => {
  const source = await read('../src/repositories/reports/FinancialReportsRepository.ts');
  assert.match(source, /consolidated_quantity_available: false/);
  assert.match(source, /consolidated_value_available: false/);
  assert.match(source, /vendor inventory is customer-owned stock/i);
  assert.match(source, /transfer identifier connecting Factory departures to outlet receipts/);
  assert.doesNotMatch(source, /JOIN vendor_inventory/);
});

test('all reporting APIs enforce report view/export permissions server-side', async () => {
  const files = [
    '../src/app/api/reports/supplies/route.ts',
    '../src/app/api/reports/customer-balances/route.ts',
    '../src/app/api/reports/expenses/route.ts',
    '../src/app/api/reports/inventory/closing/route.ts',
  ];
  for (const file of files) {
    const source = await read(file);
    assert.match(source, /requirePermission\(request, csv \? 'reports\.export' : 'reports\.view'\)/);
  }
});

test('Reports page is permission gated and displays the financial reporting shell', async () => {
  const page = await read('../src/app/reports/page.tsx');
  const shell = await read('../src/components/reports/reports-shell.tsx');
  assert.match(page, /getPagePermission\('reports\.view'\)/);
  for (const label of ['Supplied quantity & value', 'Customer balances', 'Closing stock', 'Factory & administrative expenses']) assert.ok(shell.includes(label));
  assert.match(shell, /retry: false/);
  assert.match(shell, /staleTime: 30_000/);
});
