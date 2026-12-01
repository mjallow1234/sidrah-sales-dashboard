import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSupplyCsvQuery, getSupplyCsvExport, supplyCsvFilename, supplyVisitCsvColumns } from '../src/lib/reporting/supplyCsvExport.mjs';
import { rowsToCsv } from '../src/lib/reporting/csv.mjs';

const report = {
  transactions: { items: [{ visit_id: 'V1', supplied_value: '1.10' }, { visit_id: 'V2', supplied_value: '1.15' }], totalCount: 2 },
  unavailableTransactions: { items: [{ visit_id: 'V3', supplied_value: null, valuation_status: 'price_unavailable' }], totalCount: 1 },
  excludedReversedTransactions: { items: [{ visit_id: 'V4', supplied_value: '10.25', is_reversed: true }], totalCount: 1 },
  products: [{ id: 'P1', name: 'Product 1', supplied_value: '100.99', supplied_quantity: '10' }, { id: 'P2', name: 'Product 2', supplied_value: null, supplied_quantity: '3' }],
  customers: [{ id: 'C1', name: 'Customer 1', supplied_value: '0.01', supplied_quantity: '1' }],
  salesRepresentatives: [{ id: null, name: 'Unknown', supplied_value: '1.10', supplied_quantity: '2' }, { id: 'SR1', name: 'Rep One', supplied_value: '1.15', supplied_quantity: '2' }],
};

const baseFilters = { startDate: '2026-01-01', endDate: '2026-01-31', productId: 'P0', vendorId: 'C0', salesRepId: 'SR0' };

test('All records exports every active matching record and keeps the established visit CSV columns', () => {
  const query = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { detailSearch: 'needle' }));
  assert.equal(query.get('exportScope'), 'all');
  assert.equal(query.get('exportView'), 'visits');
  assert.equal(query.get('page'), '1');
  assert.equal(query.get('pageSize'), '10000');
  assert.equal(query.get('search'), 'needle');
  assert.deepEqual(getSupplyCsvExport(report, 'visits').rows.map((row) => row.visit_id), ['V1', 'V2']);
  assert.deepEqual(supplyVisitCsvColumns.map(({ key }) => key), [
    'visit_id', 'visit_date', 'vendor_id', 'vendor_name', 'product_id', 'product_name', 'sales_rep_id', 'sales_rep_name',
    'supplied_quantity', 'unit_price', 'supplied_value', 'valuation_status', 'recorded_actor', 'source_workflow',
  ]);
  assert.equal(supplyCsvFilename('all'), 'supplied-quantity-value-all-records.csv');
});

test('product-specific export overrides only the selected product and preserves the other report filters', () => {
  const query = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'product', selection: 'P2', detailSearch: 'customer' }));
  assert.equal(query.get('productId'), 'P2');
  assert.equal(query.get('vendorId'), 'C0');
  assert.equal(query.get('salesRepId'), 'SR0');
  assert.equal(query.get('startDate'), baseFilters.startDate);
  assert.equal(query.get('endDate'), baseFilters.endDate);
  assert.equal(query.get('search'), 'customer');
  assert.equal(supplyCsvFilename('product', 'P2'), 'supplied-quantity-value-product-p2.csv');
});

test('customer/vendor-specific export preserves date, product and representative filters', () => {
  const query = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'customer', selection: 'C8' }));
  assert.equal(query.get('vendorId'), 'C8');
  assert.equal(query.get('productId'), 'P0');
  assert.equal(query.get('salesRepId'), 'SR0');
  assert.equal(supplyCsvFilename('customer', 'C8'), 'supplied-quantity-value-customer-c8.csv');
});

test('sales-representative export supports assigned and unassigned records', () => {
  const query = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'representative', selection: '__unassigned__' }));
  assert.equal(query.get('salesRepId'), '__unassigned__');
  assert.equal(supplyCsvFilename('representative', '__unassigned__'), 'supplied-quantity-value-sales-representative-unassigned.csv');
  assert.equal(getSupplyCsvExport(report, 'representatives').rows.length, 2);
});

test('current view exports the full selected breakdown after its all-record search', () => {
  const query = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'current', section: 'products', breakdownSearch: 'product 2' }));
  assert.equal(query.get('exportView'), 'products');
  assert.equal(query.get('search'), 'product 2');
  const exported = getSupplyCsvExport(report, 'products', query.get('search'));
  assert.deepEqual(exported.rows.map((row) => row.id), ['P2']);
  assert.equal(exported.totalCount, 1);
  assert.equal(supplyCsvFilename('current', '', 'products'), 'supplied-quantity-value-current-products.csv');
});

test('current unavailable and reversed views export their own records with the active detail search', () => {
  const unavailableQuery = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'current', section: 'unavailable', detailSearch: 'V3' }));
  const reversedQuery = new URLSearchParams(buildSupplyCsvQuery(baseFilters, { scope: 'current', section: 'reversed', detailSearch: 'V4' }));
  assert.deepEqual(getSupplyCsvExport(report, unavailableQuery.get('exportView')).rows.map((row) => row.visit_id), ['V3']);
  assert.deepEqual(getSupplyCsvExport(report, reversedQuery.get('exportView')).rows.map((row) => row.visit_id), ['V4']);
  assert.equal(unavailableQuery.get('search'), 'V3');
  assert.equal(reversedQuery.get('search'), 'V4');
});

test('export formatting preserves exact decimal strings and shared CSV injection protection', () => {
  const csv = rowsToCsv(supplyVisitCsvColumns.filter(({ key }) => ['visit_id', 'supplied_value'].includes(key)), [
    { visit_id: 'V1', supplied_value: '1.10' }, { visit_id: 'V2', supplied_value: '1.15' },
  ]);
  assert.match(csv, /"1\.10"/);
  assert.match(csv, /"1\.15"/);
  assert.equal(rowsToCsv([{ key: 'name', label: 'Name' }], [{ name: '=1+1' }]), '"Name"\r\n"\'=1+1"');
});

test('CSV route authorizes export, requests all pages, and rejects oversized result sets', async () => {
  const route = await readFile(new URL('../src/app/api/reports/supplies/route.ts', import.meta.url), 'utf8');
  assert.match(route, /requirePermission\(request, csv \? 'reports\.export' : 'reports\.view'\)/);
  assert.match(route, /params\.set\('pageSize', \['products', 'customers', 'representatives'\]\.includes\(exportView\) \? '1' : '10000'\)/);
  assert.match(route, /slice\(0, 120\)/);
  assert.match(route, /exported\.totalCount > 10_000/);
  assert.match(route, /rowsToCsv\(exported\.columns, exported\.rows\)/);
});
