'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { defaultReportDateRange, formatDecimal } from '@/lib/reporting/financialDecimal.mjs';
import { downloadFinancialReport, fetchFinancialReport, reportQuery } from '@/lib/api/financialReports';
import { buildSupplyCsvQuery, supplyCsvFilename } from '@/lib/reporting/supplyCsvExport.mjs';
import { HistoricalValuationManagement } from '@/components/reports/historical-valuation-management';

type ReportTab = 'supplies' | 'balances' | 'closing' | 'expenses';
type PageData<T> = { items: T[]; totalCount: number; page: number; pageSize: number };
type SupplyRow = Record<string, string | number | boolean | null>;
type SupplyReport = { summary: Record<string, string | number>; products: SupplyRow[]; customers: SupplyRow[]; salesRepresentatives: SupplyRow[]; transactions: PageData<SupplyRow>; unavailableTransactions: PageData<SupplyRow>; excludedReversedTransactions: PageData<SupplyRow> };
type BalanceReport = { snapshot_at: string; summary: Record<string, string | number>; customers: PageData<SupplyRow> };
type ExpenseReport = { summary: Record<string, string | number>; by_category: SupplyRow[]; by_payment_method: SupplyRow[]; categories: Array<{ category_id: string; name: string }>; expenses: PageData<SupplyRow> };
type ClosingReport = { consolidated_quantity_available: boolean; consolidated_value_available: boolean; factory_snapshot: SupplyRow[]; outlet_recorded_net: SupplyRow[]; limitations: string[] };

function dateDefaults() { return defaultReportDateRange(new Date()); }
function field(value: unknown) { return value == null || value === '' ? '—' : String(value); }
function money(value: unknown) { return formatDecimal(String(value ?? '0.00')); }
function tableField(row: SupplyRow, key: string) {
  if (key === 'is_reversed') return row.is_reversed === true ? 'Reversed' : 'Active';
  if (key === 'valuation_status') {
    const labels: Record<string, string> = {
      visit_snapshot: 'Saved Visit price',
      approved_legacy_snapshot: 'Approved legacy snapshot',
      legacy_catalog_pending_snapshot: 'Catalogue price pending snapshot',
      reviewed_unavailable: 'Reviewed: price unavailable',
      price_unavailable: 'No approved valuation price available',
      product_missing: 'Product reference missing; no approved valuation price available',
    };
    return labels[String(row[key])] ?? field(row[key]);
  }
  return field(row[key]);
}
function banjulDateTime(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Banjul' }).format(new Date(value)); }

function Metric({ label, value, isMoney = false }: { label: string; value: unknown; isMoney?: boolean }) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-xl font-semibold text-slate-900">{isMoney ? money(value) : field(value)}</p></div>;
}

function CsvButton({ path, filename, label = 'Export CSV' }: { path: string; filename: string; label?: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <div className="text-right"><button disabled={busy} className="rounded-xl border border-slate-300 px-3 py-2 text-sm disabled:opacity-50" onClick={async () => { setBusy(true); setError(''); try { await downloadFinancialReport(path, filename); } catch (cause) { setError(cause instanceof Error ? cause.message : 'CSV export failed.'); } finally { setBusy(false); } }}>{busy ? 'Preparing…' : label}</button>{error && <p role="alert" className="mt-1 text-sm text-red-700">{error}</p>}</div>;
}

function Table({ columns, rows, empty }: { columns: Array<[string, string, boolean?]>; rows: SupplyRow[]; empty: string }) {
  if (!rows.length) return <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-600">{empty}</p>;
  return <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="min-w-full divide-y divide-slate-200 text-sm"><thead className="bg-slate-50"><tr>{columns.map(([, label]) => <th key={label} className="whitespace-nowrap px-3 py-3 text-left font-medium text-slate-600">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 bg-white">{rows.map((row, index) => <tr key={String(row.visit_id ?? row.expense_id ?? row.vendor_id ?? row.product_id ?? `${index}`)}>{columns.map(([key, , isMoney]) => <td key={key} className="whitespace-nowrap px-3 py-3 text-slate-700">{isMoney ? (row.valuation_status && row[key] == null ? 'Unavailable' : money(row[key])) : tableField(row, key)}</td>)}</tr>)}</tbody></table></div>;
}

function SearchableReportTable({ columns, rows, empty, search, onSearchChange, pageSize = 25 }: { columns: Array<[string, string, boolean?]>; rows: SupplyRow[]; empty: string; search: string; onSearchChange: (value: string) => void; pageSize?: number }) {
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    if (!term) return rows;
    return rows.filter((row) => Object.values(row).some((value) => String(value ?? '').toLocaleLowerCase().includes(term)));
  }, [rows, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return <div className="space-y-3">
    <label className="block max-w-sm text-sm text-slate-600">Search these records<input value={search} maxLength={120} onChange={(event) => { onSearchChange(event.target.value); setPage(1); }} className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" placeholder="Search this section" /></label>
    <Table columns={columns} rows={visible} empty={empty} />
    {filtered.length > pageSize && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600"><span>{filtered.length} matching records · page {currentPage} of {pages}</span><div className="flex gap-2"><button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-40">Previous</button><button type="button" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-40">Next</button></div></div>}
  </div>;
}

function VisitRecordTable({ rows, kind, empty }: { rows: SupplyRow[]; kind: 'active' | 'unavailable' | 'reversed'; empty: string }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  if (!rows.length) return <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600">{empty}</p>;
  const isExpanded = (id: string) => expanded.includes(id);
  const toggle = (id: string) => setExpanded((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const date = (row: SupplyRow, key: string) => field(row[key]);
  return <>
    <div className="hidden overflow-x-auto rounded-xl border border-slate-200 md:block">
      <table className="min-w-full divide-y divide-slate-200 text-sm"><thead className="bg-slate-50"><tr>{(kind === 'reversed' ? ['Visit', 'Visit date', 'Customer / product', 'Original quantity', 'Reversed at', 'Known excluded value', ''] : kind === 'unavailable' ? ['Visit', 'Visit date', 'Customer / product', 'Unavailable quantity', 'Reason', ''] : ['Visit', 'Visit date', 'Customer / product', 'Representative', 'Quantity', 'Historical value', '']).map((label, i) => <th key={label || i} className="whitespace-nowrap px-3 py-3 text-left font-medium text-slate-600">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100 bg-white">{rows.map((row) => { const id = String(row.visit_id); const open = isExpanded(id); return <FragmentRow key={id} row={row} kind={kind} open={open} onToggle={() => toggle(id)} date={date} />; })}</tbody>
      </table>
    </div>
    <div className="space-y-3 md:hidden">{rows.map((row) => { const id = String(row.visit_id); const open = isExpanded(id); return <article key={id} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-mono text-xs text-slate-500">Visit {id}</p><p className="mt-1 text-sm font-medium text-slate-900">{field(row.vendor_name)}</p><p className="text-sm text-slate-700">{field(row.product_name)}</p></div><p className="shrink-0 text-right text-sm font-semibold">{kind === 'reversed' ? `${field(row.supplied_quantity)} units` : kind === 'unavailable' ? `${field(row.supplied_quantity)} unvalued` : `${field(row.supplied_quantity)} units`}</p></div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs"><div><dt className="text-slate-500">Visit date</dt><dd className="text-slate-800">{date(row, 'visit_date')}</dd></div>{kind === 'reversed' ? <><div><dt className="text-slate-500">Reversed at</dt><dd className="break-words text-slate-800">{date(row, 'reversed_at')}</dd></div><div><dt className="text-slate-500">Known excluded value</dt><dd>{money(row.supplied_value)}</dd></div></> : kind === 'unavailable' ? <div><dt className="text-slate-500">Reason</dt><dd className="text-slate-800">{tableField(row, 'valuation_status')}</dd></div> : <><div><dt className="text-slate-500">Representative</dt><dd className="text-slate-800">{field(row.sales_rep_name)}</dd></div><div><dt className="text-slate-500">Historical value</dt><dd>{row.supplied_value == null ? 'Unavailable' : money(row.supplied_value)}</dd></div></>}</dl>
      <button type="button" aria-expanded={open} onClick={() => toggle(id)} className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-sm">{open ? 'Hide details' : 'More details'}</button>
      {open && <RecordExtra row={row} kind={kind} />}
    </article>; })}</div>
  </>;
}

function FragmentRow({ row, kind, open, onToggle, date }: { row: SupplyRow; kind: 'active' | 'unavailable' | 'reversed'; open: boolean; onToggle: () => void; date: (row: SupplyRow, key: string) => string }) {
  const id = String(row.visit_id);
  return <>
    <tr><td className="whitespace-nowrap px-3 py-3 font-mono text-xs">{id}</td><td className="whitespace-nowrap px-3 py-3">{date(row, 'visit_date')}</td><td className="min-w-48 px-3 py-3"><div className="font-medium">{field(row.vendor_name)}</div><div className="text-xs text-slate-500">{field(row.product_name)}</div></td>
      {kind === 'reversed' ? <><td className="whitespace-nowrap px-3 py-3">{field(row.supplied_quantity)}</td><td className="min-w-40 px-3 py-3">{date(row, 'reversed_at')}</td><td className="whitespace-nowrap px-3 py-3">{row.supplied_value == null ? 'Unavailable' : money(row.supplied_value)}</td></> : kind === 'unavailable' ? <><td className="whitespace-nowrap px-3 py-3">{field(row.supplied_quantity)}</td><td className="max-w-64 px-3 py-3">{tableField(row, 'valuation_status')}</td></> : <><td className="whitespace-nowrap px-3 py-3">{field(row.sales_rep_name)}</td><td className="whitespace-nowrap px-3 py-3">{field(row.supplied_quantity)}</td><td className="whitespace-nowrap px-3 py-3">{row.supplied_value == null ? 'Unavailable' : money(row.supplied_value)}</td></>}
      <td className="whitespace-nowrap px-3 py-3"><button type="button" aria-expanded={open} aria-controls={`visit-${id}-details`} onClick={onToggle} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">{open ? 'Hide' : 'Details'}</button></td>
    </tr>
    {open && <tr id={`visit-${id}-details`}><td colSpan={kind === 'reversed' ? 7 : kind === 'unavailable' ? 6 : 7} className="bg-slate-50 px-4 py-3"><RecordExtra row={row} kind={kind} /></td></tr>}
  </>;
}

function RecordExtra({ row, kind }: { row: SupplyRow; kind: 'active' | 'unavailable' | 'reversed' }) {
  return <dl className="grid gap-x-5 gap-y-2 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
    <div><dt className="text-xs text-slate-500">Customer ID</dt><dd>{field(row.vendor_id)}</dd></div>
    <div><dt className="text-xs text-slate-500">Product ID</dt><dd>{field(row.product_id)}</dd></div>
    <div><dt className="text-xs text-slate-500">Sales representative</dt><dd>{field(row.sales_rep_name)}{row.sales_rep_id ? ` (${row.sales_rep_id})` : ''}</dd></div>
    <div><dt className="text-xs text-slate-500">Unit price</dt><dd>{row.unit_price == null ? 'Unavailable' : money(row.unit_price)}</dd></div>
    <div><dt className="text-xs text-slate-500">Historical supplied value</dt><dd>{row.supplied_value == null ? 'Unavailable' : money(row.supplied_value)}</dd></div>
    <div><dt className="text-xs text-slate-500">Valuation / reversal status</dt><dd>{kind === 'reversed' ? 'Reversed; excluded from active totals' : `${tableField(row, 'is_reversed')} · ${tableField(row, 'valuation_status')}`}</dd></div>
    <div><dt className="text-xs text-slate-500">Recorded by</dt><dd>{field(row.recorded_actor)}</dd></div>
    {kind === 'reversed' && <><div><dt className="text-xs text-slate-500">Reversal timestamp</dt><dd>{field(row.reversed_at)}</dd></div><div><dt className="text-xs text-slate-500">Reversed by</dt><dd>{field(row.reversed_by)}</dd></div><div className="sm:col-span-2 lg:col-span-3"><dt className="text-xs text-slate-500">Reversal reason</dt><dd>{field(row.reversal_reason)}</dd></div></>}
  </dl>;
}

function SupplyDetailSearch({ draft, setDraft, onApply, onClear, applied }: { draft: string; setDraft: (value: string) => void; onApply: () => void; onClear: () => void; applied: string }) {
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); onApply(); }}>
    <label className="min-w-64 flex-1 text-sm text-slate-600">Search all matching Visits<input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={120} className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" placeholder="Visit ID, date, customer, product, representative" /></label>
    <button className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm font-medium text-white">Search</button>
    {applied && <button type="button" onClick={onClear} className="rounded-xl border border-slate-300 px-4 py-2 text-sm">Clear search</button>}
  </form>;
}

function useReportQuery<T>(key: string, path: string, enabled = true) {
  return useQuery<T>({ queryKey: ['financial-report', key, path], queryFn: () => fetchFinancialReport<T>(path), enabled, retry: false, refetchOnWindowFocus: false, staleTime: 30_000 });
}

function DateFilters({ dates, setDates, apply }: { dates: { startDate: string; endDate: string }; setDates: (next: { startDate: string; endDate: string }) => void; apply: () => void }) {
  return <div className="flex flex-wrap items-end gap-3"><label className="text-sm text-slate-600">Start date<input className="mt-1 block rounded-xl border border-slate-300 px-3 py-2" type="date" value={dates.startDate} onChange={(event) => setDates({ ...dates, startDate: event.target.value })} /></label><label className="text-sm text-slate-600">End date<input className="mt-1 block rounded-xl border border-slate-300 px-3 py-2" type="date" value={dates.endDate} onChange={(event) => setDates({ ...dates, endDate: event.target.value })} /></label><button onClick={apply} className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm font-medium text-white">Apply filters</button></div>;
}


function SupplyReport({ canManageHistoricalValuation }: { canManageHistoricalValuation: boolean }) {
  const [draft, setDraft] = useState(dateDefaults);
  const [draftIds, setDraftIds] = useState({ productId: '', vendorId: '', salesRepId: '' });
  const [filters, setFilters] = useState({ ...draft, ...draftIds });
  const [page, setPage] = useState(1);
  const [detailSearchDraft, setDetailSearchDraft] = useState('');
  const [detailSearch, setDetailSearch] = useState('');
  const [breakdownSearch, setBreakdownSearch] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportMode, setExportMode] = useState<'all' | 'product' | 'customer' | 'representative' | 'current'>('all');
  const [exportSelection, setExportSelection] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState('');
  const [section, setSection] = useState<'overview' | 'products' | 'customers' | 'representatives' | 'visits' | 'unavailable' | 'reversed'>('overview');
  const sections = [
    ['overview', 'Overview'], ['products', 'By Product'], ['customers', 'By Customer/Vendor'],
    ['representatives', 'By Sales Representative'], ['visits', 'Visit Details'],
    ['unavailable', 'Unavailable Valuations'], ['reversed', 'Reversed Visits'],
  ] as const;
  const query = reportQuery({ ...filters, search: detailSearch, page, pageSize: 50 });
  const report = useReportQuery<SupplyReport>('supplies', `/api/reports/supplies?${query}`);
  const data = report.data;
  const selectionRows = exportMode === 'product' ? data?.products ?? [] : exportMode === 'customer' ? data?.customers ?? [] : exportMode === 'representative' ? data?.salesRepresentatives ?? [] : [];
  const exportNeedsSelection = exportMode === 'product' || exportMode === 'customer' || exportMode === 'representative';
  const exportQuery = (mode: typeof exportMode, selection: string) => buildSupplyCsvQuery(filters, {
    scope: mode, selection, section, detailSearch, breakdownSearch,
  });
  const startSupplyExport = async () => {
    if (!data || (exportNeedsSelection && !exportSelection)) return;
    setExportBusy(true); setExportError('');
    const selected = exportNeedsSelection ? exportSelection : '';
    const currentView = exportMode === 'current' ? section : '';
    try {
      await downloadFinancialReport(`/api/reports/supplies?${exportQuery(exportMode, selected)}`, supplyCsvFilename(exportMode, selected, currentView));
      setExportOpen(false); setExportSelection('');
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : 'CSV export failed.');
    } finally { setExportBusy(false); }
  };
  return <section className="space-y-5">
    <HistoricalValuationManagement canManage={canManageHistoricalValuation} />
    <p className="text-sm text-slate-600">Supply date uses the Visit date in the Africa/Banjul reporting calendar. Only non-reversed Visits with stock_added greater than zero are included. Historical supplied value uses the existing Visit or approved legacy valuation snapshot calculation. Delivery Requests and Delivery Payments are not added. This is a stock value measure, not the amount charged or collected.</p>
    <DateFilters dates={draft} setDates={setDraft} apply={() => { setFilters({ ...draft, ...draftIds }); setPage(1); }} />
    <div className="grid gap-3 sm:grid-cols-3"><label className="text-sm text-slate-600">Product ID<input className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={draftIds.productId} onChange={(event) => setDraftIds({ ...draftIds, productId: event.target.value })} /></label><label className="text-sm text-slate-600">Customer/vendor ID<input className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={draftIds.vendorId} onChange={(event) => setDraftIds({ ...draftIds, vendorId: event.target.value })} /></label><label className="text-sm text-slate-600">Sales representative ID<input className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={draftIds.salesRepId} onChange={(event) => setDraftIds({ ...draftIds, salesRepId: event.target.value })} /></label></div>
    <div className="flex justify-end"><button type="button" className="rounded-xl border border-slate-300 px-3 py-2 text-sm" onClick={() => { setExportMode('all'); setExportSelection(''); setExportError(''); setExportOpen(true); }}>Export CSV</button></div>
    {exportOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !exportBusy) setExportOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="supply-export-title" className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
        <div><h3 id="supply-export-title" className="text-lg font-semibold text-slate-900">Export Supplies CSV</h3><p className="mt-1 text-sm text-slate-600">Applied dates and report filters are preserved. Exports include every matching record across all pages.</p></div>
        <label className="block text-sm text-slate-700">Export scope<select className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={exportMode} onChange={(event) => { setExportMode(event.target.value as typeof exportMode); setExportSelection(''); setExportError(''); }}>
          <option value="all">All records</option><option value="product">By product</option><option value="customer">By customer/vendor</option><option value="representative">By sales representative</option><option value="current">Current view ({sections.find(([key]) => key === section)?.[1]})</option>
        </select></label>
        {exportNeedsSelection && <label className="block text-sm text-slate-700">{exportMode === 'product' ? 'Product' : exportMode === 'customer' ? 'Customer/vendor' : 'Sales representative'}<select className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={exportSelection} onChange={(event) => setExportSelection(event.target.value)}>
          <option value="">Select one…</option>{selectionRows.map((row, index) => { const value = row.id == null ? (exportMode === 'representative' ? '__unassigned__' : '') : String(row.id); return value ? <option key={`${value}-${index}`} value={value}>{field(row.name)}{row.id == null ? '' : ` (${value})`}</option> : null; })}
        </select></label>}
        {exportError && <p role="alert" className="text-sm text-red-700">{exportError}</p>}
        <div className="flex justify-end gap-2"><button type="button" disabled={exportBusy} onClick={() => setExportOpen(false)} className="rounded-xl border border-slate-300 px-4 py-2 text-sm">Cancel</button><button type="button" disabled={!data || exportBusy || (exportNeedsSelection && !exportSelection)} onClick={startSupplyExport} className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{exportBusy ? 'Preparing…' : 'Export CSV'}</button></div>
      </section>
    </div>}
    {report.isLoading ? <p>Loading supplied quantity and value?</p> : report.error ? <p role="alert" className="text-red-700">{report.error.message}</p> : data && <>
      <div className="sticky top-0 z-10 space-y-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-sm backdrop-blur">
        <div className="grid gap-3 sm:grid-cols-3"><Metric label="Supplied quantity" value={data.summary.supplied_quantity} /><Metric label="Historical supplied value (known-price items)" value={data.summary.supplied_value} isMoney /><Metric label="Qualifying Visits" value={data.summary.visit_count} /></div>
        {Number(data.summary.unvalued_quantity) > 0 && <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><strong>Value is incomplete.</strong> {field(data.summary.unvalued_quantity)} supplied units across {field(data.summary.unavailable_price_product_count)} products have no available catalogue price and are excluded from the monetary total. A zero catalogue price is treated as unavailable, not as a free supply. Free or promotional supplies are not separately identified by the current Visit records.</div>}
        {Number(data.summary.pending_snapshot_quantity) > 0 && <div role="status" className="rounded-xl border border-sky-300 bg-sky-50 p-3 text-sm text-sky-950"><strong>One-time legacy price snapshot pending.</strong> {field(data.summary.pending_snapshot_quantity)} units ({field(data.summary.pending_snapshot_visit_count)} Visits) use the approved linked catalogue price while awaiting an approved valuation snapshot.</div>}
        {Number(data.summary.unvalued_quantity) === 0 && Number(data.summary.pending_snapshot_visit_count) === 0 && <p className="text-sm text-emerald-800">All qualifying supply quantities have a saved Visit or approved legacy price snapshot.</p>}
        <p className="text-sm text-slate-600">Excluded reversed Visits: <strong>{field(data.summary.excluded_reversed_visit_count)}</strong> ({field(data.summary.excluded_reversed_quantity)} units).</p>
      </div>
      <nav className="flex gap-2 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-2" aria-label="Supplied quantity and value sections">{sections.map(([key, label]) => <button key={key} type="button" aria-pressed={section === key} onClick={() => { setSection(key); setPage(1); setBreakdownSearch(''); }} className={'shrink-0 rounded-lg px-3 py-2 text-sm font-medium ' + (section === key ? 'bg-sidrah-600 text-white shadow-sm' : 'text-slate-700 hover:bg-white')}>{label}</button>)}</nav>
      {section === 'overview' && <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">Overview</h3><p className="text-sm text-slate-700">{field(data.summary.visit_count)} qualifying Visits contributed {field(data.summary.supplied_quantity)} units and {money(data.summary.supplied_value)} in known historical stock value for the applied filters. {Number(data.summary.unvalued_quantity) > 0 ? `${field(data.summary.unvalued_quantity)} units remain unvalued and are excluded from that monetary total.` : 'All included quantities have a known valuation.'}</p><p className="text-sm text-slate-600">The amount above is the value of stock supplied, not the amount charged or cash collected. Collection-only Visits, reversed Visits, Delivery Requests and Delivery Payments are excluded from active supply totals.</p></div>}
      {section === 'products' && <div className="space-y-3"><h3 className="font-semibold">By Product</h3><SearchableReportTable search={breakdownSearch} onSearchChange={setBreakdownSearch} columns={[["name", "Product"], ["id", "Product ID"], ["visit_count", "Visits"], ["supplied_quantity", "Quantity"], ["supplied_value", "Known historical value", true], ["unvalued_quantity", "Unavailable quantity"], ["pending_snapshot_quantity", "Pending snapshot quantity"]]} rows={data.products} empty="No qualifying supply Visits for this period." /></div>}
      {section === 'customers' && <div className="space-y-3"><h3 className="font-semibold">By Customer/Vendor</h3><SearchableReportTable search={breakdownSearch} onSearchChange={setBreakdownSearch} columns={[["name", "Customer/vendor"], ["id", "Customer ID"], ["visit_count", "Visits"], ["supplied_quantity", "Quantity"], ["supplied_value", "Known historical value", true], ["unvalued_quantity", "Unavailable quantity"], ["pending_snapshot_quantity", "Pending snapshot quantity"]]} rows={data.customers} empty="No customer supply totals." /></div>}
      {section === 'representatives' && <div className="space-y-3"><h3 className="font-semibold">By Sales Representative</h3><p className="text-sm text-slate-600">Records without a representative assignment appear as Unknown.</p><SearchableReportTable search={breakdownSearch} onSearchChange={setBreakdownSearch} columns={[["name", "Representative"], ["id", "Representative ID"], ["visit_count", "Visits"], ["supplied_quantity", "Quantity"], ["supplied_value", "Known historical value", true], ["unvalued_quantity", "Unavailable quantity"], ["pending_snapshot_quantity", "Pending snapshot quantity"]]} rows={data.salesRepresentatives} empty="No representative supply totals." /></div>}
      {section === 'visits' && <div className="space-y-3"><h3 className="font-semibold">Visit Details</h3><SupplyDetailSearch draft={detailSearchDraft} setDraft={setDetailSearchDraft} applied={detailSearch} onApply={() => { setDetailSearch(detailSearchDraft.trim()); setPage(1); }} onClear={() => { setDetailSearchDraft(''); setDetailSearch(''); setPage(1); }} /><VisitRecordTable kind="active" rows={data.transactions.items} empty="No qualifying supply Visits match these filters." /><Pagination page={page} pageSize={data.transactions.pageSize} count={data.transactions.totalCount} onChange={setPage} /></div>}
      {section === 'unavailable' && <div className="space-y-3"><h3 className="font-semibold">Unavailable Valuations</h3><p className="text-sm text-amber-900">These active supply Visits have no approved historical price. Quantities remain included; no monetary value is assumed.</p><SupplyDetailSearch draft={detailSearchDraft} setDraft={setDetailSearchDraft} applied={detailSearch} onApply={() => { setDetailSearch(detailSearchDraft.trim()); setPage(1); }} onClear={() => { setDetailSearchDraft(''); setDetailSearch(''); setPage(1); }} /><VisitRecordTable kind="unavailable" rows={data.unavailableTransactions.items} empty="No unavailable valuations match these filters." /><Pagination page={page} pageSize={data.unavailableTransactions.pageSize} count={data.unavailableTransactions.totalCount} onChange={setPage} /></div>}
      {section === 'reversed' && <div className="space-y-3"><h3 className="font-semibold">Reversed Visits</h3><p className="text-sm text-slate-600">These source rows remain visible for audit and are excluded from all active supply totals.</p><SupplyDetailSearch draft={detailSearchDraft} setDraft={setDetailSearchDraft} applied={detailSearch} onApply={() => { setDetailSearch(detailSearchDraft.trim()); setPage(1); }} onClear={() => { setDetailSearchDraft(''); setDetailSearch(''); setPage(1); }} /><VisitRecordTable kind="reversed" rows={data.excludedReversedTransactions.items} empty="No reversed Visits match these filters." /><Pagination page={page} pageSize={data.excludedReversedTransactions.pageSize} count={data.excludedReversedTransactions.totalCount} onChange={setPage} /></div>}
    </>}
  </section>;
}

function CustomerBalancesReport() {
  const [draft, setDraft] = useState(''); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const query = reportQuery({ search, page, pageSize: 50 });
  const report = useReportQuery<BalanceReport>('balances', `/api/reports/customer-balances?${query}`);
  const data = report.data;
  return <section className="space-y-5"><p className="text-sm text-amber-800">This is the current in-app balance snapshot, not a historical balance report. Snapshot time (Africa/Banjul): {data ? banjulDateTime(data.snapshot_at) : 'loading'}.</p>
    <div className="flex flex-wrap items-end gap-2"><form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); setSearch(draft); setPage(1); }}><input className="min-w-64 rounded-xl border border-slate-300 px-3 py-2" placeholder="Search customer name or ID" value={draft} onChange={(event) => setDraft(event.target.value)} /><button className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm text-white">Search</button></form><CsvButton path={`/api/reports/customer-balances?${reportQuery({ search, format: 'csv' })}`} filename="current-customer-balances.csv" /></div>
    {report.isLoading ? <p>Loading current balances…</p> : report.error ? <p role="alert" className="text-red-700">{report.error.message}</p> : data && <>
      <div className="grid gap-3 sm:grid-cols-3"><Metric label="Customers" value={data.summary.customer_count} /><Metric label="Positive balances owed" value={data.summary.total_outstanding} isMoney /><Metric label="Customer credit balances" value={data.summary.total_credits} isMoney /></div>
      <p className="text-sm text-slate-600">Balances come directly from vendor_balances. Positive amounts are owed to the company; negative stored balances are shown separately as customer credits. Last supply and collection dates come from qualifying non-reversed Visits.</p>
      <Table columns={[["vendor_id", "Customer ID"], ["vendor_name", "Customer"], ["total_expected_value", "Total expected", true], ["total_cash_collected", "Cash collected", true], ["outstanding_balance", "Stored balance", true], ["credit_balance", "Credit", true], ["last_supply_date", "Last supply"], ["last_collection_date", "Last collection"]]} rows={data.customers.items} empty="No customers match this search." />
      <Pagination page={page} pageSize={data.customers.pageSize} count={data.customers.totalCount} onChange={setPage} />
    </>}
  </section>;
}

function ExpensesReport() {
  const [draft, setDraft] = useState(dateDefaults); const [filters, setFilters] = useState(draft); const [categoryId, setCategoryId] = useState(''); const [appliedCategory, setAppliedCategory] = useState(''); const [page, setPage] = useState(1);
  const query = reportQuery({ ...filters, categoryId: appliedCategory, page, pageSize: 50 });
  const report = useReportQuery<ExpenseReport>('expenses', `/api/reports/expenses?${query}`);
  const data = report.data;
  return <section className="space-y-5"><p className="text-sm text-slate-600">Factory expenses use expense_date in the Africa/Banjul calendar. Active expenses count in totals; voided records remain visible in details. Administrative expenses are not currently recorded in the Sales Platform.</p>
    <DateFilters dates={draft} setDates={setDraft} apply={() => { setFilters(draft); setAppliedCategory(categoryId); setPage(1); }} />
    <label className="block max-w-sm text-sm text-slate-600">Expense category<select className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">All categories</option>{data?.categories.map((category) => <option key={category.category_id} value={category.category_id}>{category.name}</option>)}</select></label>
    <CsvButton path={`/api/reports/expenses?${reportQuery({ ...filters, categoryId: appliedCategory, format: 'csv' })}`} filename="factory-expenses.csv" />
    {report.isLoading ? <p>Loading Factory expenses…</p> : report.error ? <p role="alert" className="text-red-700">{report.error.message}</p> : data && <>
      <div className="grid gap-3 sm:grid-cols-3"><Metric label="Active expense total" value={data.summary.active_total} isMoney /><Metric label="Active expense records" value={data.summary.active_count} /><Metric label="Voided records shown" value={data.summary.voided_count} /></div>
      <h3 className="font-semibold">By category</h3><Table columns={[["category_name", "Category"], ["expense_count", "Records"], ["active_total", "Active total", true]]} rows={data.by_category} empty="No Factory expenses in this period." />
      <h3 className="font-semibold">By payment method</h3><Table columns={[["payment_method", "Payment method"], ["expense_count", "Records"], ["active_total", "Active amount", true]]} rows={data.by_payment_method} empty="No active expenses in this period." />
      <Table columns={[["expense_id", "Expense ID"], ["expense_date", "Date"], ["category_name", "Category"], ["description", "Description"], ["amount", "Amount", true], ["paid_to", "Payee"], ["payment_method", "Method"], ["reference", "Reference"], ["status", "Status"], ["recorded_by", "Recorded by"], ["voided_at", "Voided at"], ["void_reason", "Void reason"]]} rows={data.expenses.items} empty="No expense records found." />
      <Pagination page={page} pageSize={data.expenses.pageSize} count={data.expenses.totalCount} onChange={setPage} />
    </>}
  </section>;
}

function ClosingStockReport() {
  const report = useReportQuery<ClosingReport>('closing', '/api/reports/inventory/closing'); const data = report.data;
  return <section className="space-y-5"><div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><strong>Consolidated closing stock and monetary value are not available.</strong> The records do not establish complete opening stock, linked Factory-to-outlet transfers, or an approved inventory cost basis. The figures below are location records only, not a company-wide total.</div>
    <CsvButton path="/api/reports/inventory/closing?format=csv" filename="location-stock-records.csv" label="Export location records CSV" />
    {report.isLoading ? <p>Loading location records…</p> : report.error ? <p role="alert" className="text-red-700">{report.error.message}</p> : data && <>
      <h3 className="font-semibold">Factory current snapshot</h3><Table columns={[["product_id", "Product ID"], ["product_name", "Product"], ["quantity", "Quantity"], ["unit", "Unit"], ["updated_at", "Snapshot updated"]]} rows={data.factory_snapshot} empty="No Factory inventory snapshots are recorded." />
      <h3 className="font-semibold">Outlet recorded receipts less sales</h3><Table columns={[["outlet_name", "Outlet"], ["product_name", "Product"], ["recorded_receipts", "Recorded receipts"], ["recorded_sales", "Non-reversed sales"], ["recorded_net_quantity", "Recorded net"], ["unit", "Unit"]]} rows={data.outlet_recorded_net} empty="No outlet receipt or sale movement records are available." />
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">{data.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
      <p className="text-sm text-slate-600">Vendor inventory is excluded because it belongs to customers. No stock monetary value is calculated without a supported cost basis.</p>
    </>}
  </section>;
}

function Pagination({ page, pageSize, count, onChange }: { page: number; pageSize: number; count: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(count / pageSize));
  return <div className="flex items-center justify-between text-sm text-slate-600"><span>{count.toLocaleString()} records · page {page} of {pages}</span><div className="flex gap-2"><button disabled={page <= 1} className="rounded-lg border px-3 py-1 disabled:opacity-40" onClick={() => onChange(page - 1)}>Previous</button><button disabled={page >= pages} className="rounded-lg border px-3 py-1 disabled:opacity-40" onClick={() => onChange(page + 1)}>Next</button></div></div>;
}

export function ReportsShell({ canManageHistoricalValuation = false }: { canManageHistoricalValuation?: boolean }) {
  const [tab, setTab] = useState<ReportTab>('supplies');
  const tabs = useMemo(() => [
    ['supplies', 'Supplied quantity & value'], ['balances', 'Customer balances'], ['closing', 'Closing stock'], ['expenses', 'Factory & administrative expenses'],
  ] as Array<[ReportTab, string]>, []);
  return <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 pb-24 sm:px-6 lg:px-8">
    <header><p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Financial reporting</p><h1 className="mt-2 text-3xl font-semibold text-slate-900">Business reports</h1><p className="mt-2 text-slate-600">Operational financial records with source-level detail and clear reporting limits.</p></header>
    <nav className="flex flex-wrap gap-2" aria-label="Financial reports">{tabs.map(([key, label]) => <button key={key} aria-selected={tab === key} onClick={() => setTab(key)} className={`rounded-xl px-4 py-2 text-sm font-medium ${tab === key ? 'bg-sidrah-600 text-white' : 'border border-slate-300 bg-white text-slate-700'}`}>{label}</button>)}</nav>
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">{tab === 'supplies' ? <SupplyReport canManageHistoricalValuation={canManageHistoricalValuation} /> : tab === 'balances' ? <CustomerBalancesReport /> : tab === 'expenses' ? <ExpensesReport /> : <ClosingStockReport />}</div>
  </main>;
}
