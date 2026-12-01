export const supplyVisitCsvColumns = [
  ['visit_id', 'Visit ID'], ['visit_date', 'Visit date'], ['vendor_id', 'Customer ID'], ['vendor_name', 'Customer'],
  ['product_id', 'Product ID'], ['product_name', 'Product'], ['sales_rep_id', 'Sales representative ID'], ['sales_rep_name', 'Sales representative'],
  ['supplied_quantity', 'Supplied quantity'], ['unit_price', 'Unit price snapshot used'], ['supplied_value', 'Historical supplied value'],
  ['valuation_status', 'Valuation status'], ['recorded_actor', 'Recorded by'], ['source_workflow', 'Source workflow'],
].map(([key, label]) => ({ key, label }));

const breakdownColumns = {
  products: [
    ['name', 'Product'], ['id', 'Product ID'], ['visit_count', 'Visits'], ['supplied_quantity', 'Quantity'],
    ['supplied_value', 'Known historical value'], ['unvalued_quantity', 'Unavailable quantity'], ['pending_snapshot_quantity', 'Pending snapshot quantity'],
  ],
  customers: [
    ['name', 'Customer/vendor'], ['id', 'Customer ID'], ['visit_count', 'Visits'], ['supplied_quantity', 'Quantity'],
    ['supplied_value', 'Known historical value'], ['unvalued_quantity', 'Unavailable quantity'], ['pending_snapshot_quantity', 'Pending snapshot quantity'],
  ],
  representatives: [
    ['name', 'Representative'], ['id', 'Representative ID'], ['visit_count', 'Visits'], ['supplied_quantity', 'Quantity'],
    ['supplied_value', 'Known historical value'], ['unvalued_quantity', 'Unavailable quantity'], ['pending_snapshot_quantity', 'Pending snapshot quantity'],
  ],
};

const detailViews = {
  overview: 'transactions',
  visits: 'transactions',
  unavailable: 'unavailableTransactions',
  reversed: 'excludedReversedTransactions',
};

export function getSupplyCsvExport(report, view = 'visits', search = '') {
  if (Object.hasOwn(breakdownColumns, view)) {
    const key = view === 'representatives' ? 'salesRepresentatives' : view;
    const term = search.trim().toLocaleLowerCase();
    const rows = (report[key] ?? []).filter((row) => !term || Object.values(row).some((value) => String(value ?? '').toLocaleLowerCase().includes(term)));
    return { columns: breakdownColumns[view].map(([column, label]) => ({ key: column, label })), rows, totalCount: rows.length };
  }

  const dataKey = detailViews[view];
  if (!dataKey) throw new Error('Unsupported Supplies CSV view.');
  const data = report[dataKey];
  return { columns: supplyVisitCsvColumns, rows: data.items, totalCount: data.totalCount };
}

export function buildSupplyCsvQuery(filters, options = {}) {
  const { scope = 'all', selection = '', section = 'overview', detailSearch = '', breakdownSearch = '' } = options;
  const isBreakdown = ['products', 'customers', 'representatives'].includes(section);
  const isDetail = ['visits', 'unavailable', 'reversed'].includes(section);
  const view = scope === 'current' ? section : 'visits';
  const search = scope === 'current' ? (isBreakdown ? breakdownSearch : isDetail ? detailSearch : '') : detailSearch;
  const params = {
    ...filters,
    productId: scope === 'product' ? selection : filters.productId,
    vendorId: scope === 'customer' ? selection : filters.vendorId,
    salesRepId: scope === 'representative' ? selection : filters.salesRepId,
    search,
    format: 'csv', exportScope: scope, exportView: view, page: 1, pageSize: 10_000,
  };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.toString();
}

export function supplyCsvFilename(scope, selection = '', currentView = '') {
  const safe = (value) => String(value || '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  const selected = selection === '__unassigned__' ? 'unassigned' : selection;
  if (scope === 'current') return `supplied-quantity-value-current-${safe(currentView) || 'view'}.csv`;
  if (scope === 'product') return `supplied-quantity-value-product-${safe(selected)}.csv`;
  if (scope === 'customer') return `supplied-quantity-value-customer-${safe(selected)}.csv`;
  if (scope === 'representative') return `supplied-quantity-value-sales-representative-${safe(selected)}.csv`;
  return 'supplied-quantity-value-all-records.csv';
}
