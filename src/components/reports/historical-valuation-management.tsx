'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  approveHistoricalValuation,
  createHistoricalValuationPreview,
  getHistoricalValuationBatch,
  listHistoricalValuationBatches,
  type HistoricalValuationBatch,
  type HistoricalValuationBatchDetail,
} from '@/lib/api/financialReports';
import { formatDecimal } from '@/lib/reporting/financialDecimal.mjs';

type Row = Record<string, string | number | boolean | null>;
type Section = 'overview' | 'products' | 'customers' | 'representatives' | 'visits' | 'unavailable' | 'reversed' | 'approval';
const sections: Array<[Section, string]> = [
  ['overview', 'Overview'], ['products', 'By Product'], ['customers', 'By Customer/Vendor'],
  ['representatives', 'By Sales Representative'], ['visits', 'Visit Details'],
  ['unavailable', 'Unavailable Valuations'], ['reversed', 'Reversed Visits'], ['approval', 'Approval History'],
];

function text(value: unknown) { return value == null || value === '' ? '—' : String(value); }
function money(value: unknown) { return value == null ? 'Unavailable' : formatDecimal(String(value)); }
function cellText(row: Row, key: string) {
  if (key === 'source_is_reversed') return row[key] === true ? 'Reversed' : 'Active';
  if (key === 'valuation_status') return row[key] === 'unavailable' ? 'Price unavailable' : row[key] === 'valued' ? 'Valued' : text(row[key]);
  return text(row[key]);
}
function dateTime(value: string | null) {
  return value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Banjul' }).format(new Date(value)) : '—';
}

function SummaryMetric({ label, value, financial = false }: { label: string; value: unknown; financial?: boolean }) {
  return <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5"><div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</div><div className="mt-1 text-base font-semibold text-slate-900">{financial ? money(value) : text(value)}</div></div>;
}

function DataTable({ rows, columns, empty, searchable = false }: { rows: Row[]; columns: Array<[string, string, boolean?]>; empty: string; searchable?: boolean }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const filtered = searchable && search.trim()
    ? rows.filter((row) => Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(search.trim().toLowerCase())))
    : rows;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return <div className="space-y-3">
    {searchable && <label className="block max-w-sm text-sm text-slate-600">Search records<input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="Search this table" /></label>}
    {!visible.length ? <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600">{empty}</p> : <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="min-w-full divide-y divide-slate-200 text-sm"><thead className="bg-slate-50"><tr>{columns.map(([, label]) => <th key={label} className="whitespace-nowrap px-3 py-2.5 text-left font-medium text-slate-600">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 bg-white">{visible.map((row, index) => <tr key={String(row.visit_id ?? row.product_id ?? row.vendor_id ?? row.sales_rep_id ?? `${currentPage}-${index}`)}>{columns.map(([key, , isMoney]) => <td key={key} className="whitespace-nowrap px-3 py-2.5 text-slate-700">{isMoney ? money(row[key]) : cellText(row, key)}</td>)}</tr>)}</tbody></table></div>}
    {filtered.length > pageSize && <div className="flex items-center justify-between text-sm text-slate-600"><span>{filtered.length} records · page {currentPage} of {pages}</span><div className="flex gap-2"><button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-40">Previous</button><button disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-40">Next</button></div></div>}
  </div>;
}

function BatchSummary({ summary }: { summary: HistoricalValuationBatch['summary'] }) {
  return <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
    <SummaryMetric label="Total source Visits" value={summary.source_visit_count} />
    <SummaryMetric label="Total source quantity" value={summary.source_quantity} />
    <SummaryMetric label="Active Visits" value={summary.active_visit_count} />
    <SummaryMetric label="Active quantity" value={summary.active_quantity} />
    <SummaryMetric label="Active known historical value" value={summary.active_valued_total} financial />
    <SummaryMetric label="Unavailable-price quantity" value={summary.unavailable_quantity} />
    <SummaryMetric label="Reversed Visits / quantity" value={`${summary.reversed_visit_count} / ${summary.reversed_quantity}`} />
    <SummaryMetric label="Known reversed value" value={summary.reversed_valued_total} financial />
  </div>;
}

function BatchDetails({ detail, batches, onApproved, busy, setBusy, setError }: {
  detail: HistoricalValuationBatchDetail;
  batches: HistoricalValuationBatch[];
  onApproved: () => Promise<void>;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setError: (value: string) => void;
}) {
  const [section, setSection] = useState<Section>('overview');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const { batch, summary } = detail;
  const siblingApproved = batches.some((candidate) => candidate.status === 'approved' && candidate.batch_id !== batch.batch_id && candidate.source_fingerprint === batch.source_fingerprint);
  const items = detail.items as Row[];
  const unavailableItems = items.filter((item) => item.valuation_status === 'unavailable');
  const reversedItems = items.filter((item) => item.source_is_reversed === true);
  const unavailableProducts = (detail.product_breakdown as Row[]).filter((row) => Number(row.unavailable_quantity) > 0);
  const approve = async () => {
    if (batch.status !== 'pending' || detail.validation.status !== 'current' || siblingApproved || reason.trim().length < 3 || !confirmed) return;
    setBusy(true); setError('');
    try { await approveHistoricalValuation(batch.batch_id, reason); await onApproved(); setConfirmed(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to approve snapshots.'); }
    finally { setBusy(false); }
  };

  return <section className="space-y-4" aria-label="Selected historical valuation batch">
    <div className="sticky top-0 z-20 space-y-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-sm backdrop-blur">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Selected batch</p><h3 className="mt-1 break-all font-mono text-sm font-semibold text-slate-900">{batch.batch_id}</h3><p className="mt-1 text-sm text-slate-600">Created {dateTime(batch.created_at)} by {batch.created_by_name ?? batch.created_by}</p>{batch.status === 'approved' && <><p className="text-sm text-slate-600">Approved {dateTime(batch.approved_at)} by {batch.approved_by_name ?? batch.approved_by}</p><p className="mt-1 max-w-4xl text-sm text-slate-600">Approval reason: {text(batch.approval_reason)}</p></>}</div>
        <span className={'rounded-full px-3 py-1.5 text-sm font-semibold ' + (batch.status === 'approved' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900')}>{batch.status === 'approved' ? 'Approved' : 'Pending'}</span>
      </div>
      <p className={'text-sm ' + (detail.validation.status === 'current' ? 'text-emerald-800' : 'text-red-700')}>Source validation: {detail.validation.message}</p>
      <BatchSummary summary={summary} />
    </div>

    <nav className="flex gap-2 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-2" aria-label="Valuation batch sections">{sections.map(([key, label]) => <button key={key} type="button" aria-pressed={section === key} onClick={() => setSection(key)} className={'shrink-0 rounded-lg px-3 py-2 text-sm font-medium ' + (section === key ? 'bg-sidrah-600 text-white shadow-sm' : 'text-slate-700 hover:bg-white')}>{label}</button>)}</nav>

    {section === 'overview' && <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"><h4 className="font-semibold">Overview</h4><p className="text-sm text-slate-700">This batch records a proposed one-time valuation of historical Visit quantities using the approved linked product catalogue price at preview time. Reversed Visits remain in the historical source set but are excluded from active totals. Zero or unavailable catalogue prices remain unvalued; they are not treated as free.</p><dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-slate-500">Known historical value across all source Visits</dt><dd className="font-medium">{money(summary.valued_total)} ({summary.valued_visit_count} Visits / {summary.valued_quantity} units)</dd></div><div><dt className="text-slate-500">Unavailable values</dt><dd className="font-medium">{summary.unavailable_visit_count} Visits / {summary.unavailable_quantity} units</dd></div><div className="sm:col-span-2"><dt className="text-slate-500">Source fingerprint</dt><dd className="break-all font-mono text-xs">{batch.source_fingerprint}</dd></div><div className="sm:col-span-2"><dt className="text-slate-500">Persisted source-set SHA-256</dt><dd className="break-all font-mono text-xs">{batch.manifest_sha256}</dd></div><div className="sm:col-span-2"><dt className="text-slate-500">Method</dt><dd>Visit and product records are read from the database, captured in the persisted preview, and revalidated before approval using exact decimal arithmetic.</dd></div></dl></div>}

    {section === 'products' && <div className="space-y-3"><h4 className="font-semibold">Source totals by product</h4><DataTable rows={detail.product_breakdown as Row[]} columns={[["product_name", "Product"], ["product_id", "Product ID"], ["visit_count", "Source Visits"], ["quantity", "Total source quantity"], ["active_quantity", "Active quantity"], ["active_known_value", "Active known value", true], ["unavailable_quantity", "Unavailable quantity"], ["reversed_visit_count", "Reversed Visits"], ["reversed_quantity", "Reversed quantity"], ["reversed_known_value", "Reversed known value", true]]} empty="No product rows." searchable /></div>}
    {section === 'customers' && <div className="space-y-3"><h4 className="font-semibold">Source totals by customer/vendor</h4><DataTable rows={detail.customer_breakdown as Row[]} columns={[["vendor_name", "Customer/vendor"], ["vendor_id", "Vendor ID"], ["visit_count", "Source Visits"], ["quantity", "Total source quantity"], ["active_quantity", "Active quantity"], ["active_known_value", "Active known value", true], ["unavailable_quantity", "Unavailable quantity"], ["reversed_visit_count", "Reversed Visits"], ["reversed_quantity", "Reversed quantity"], ["reversed_known_value", "Reversed known value", true]]} empty="No customer rows." searchable /></div>}
    {section === 'representatives' && <div className="space-y-3"><h4 className="font-semibold">Current Visit representative attribution</h4><p className="text-sm text-amber-800">{detail.attribution_note}</p><DataTable rows={detail.sales_representative_breakdown as Row[]} columns={[["sales_rep_name", "Sales representative"], ["sales_rep_id", "Representative ID"], ["visit_count", "Source Visits"], ["quantity", "Total source quantity"], ["active_quantity", "Active quantity"], ["active_known_value", "Active known value", true], ["unavailable_quantity", "Unavailable quantity"], ["reversed_visit_count", "Reversed Visits"], ["reversed_quantity", "Reversed quantity"], ["reversed_known_value", "Reversed known value", true]]} empty="No representative attribution rows." searchable /></div>}
    {section === 'visits' && <div className="space-y-3"><h4 className="font-semibold">Individual source Visits</h4><DataTable rows={items} columns={[["visit_id", "Visit ID"], ["visit_date", "Date"], ["vendor_name", "Customer/vendor"], ["vendor_id", "Vendor ID"], ["product_name", "Product"], ["sales_rep_name", "Sales representative"], ["source_quantity", "Quantity"], ["valuation_status", "Valuation status"], ["snapshot_unit_price", "Valuation unit price", true], ["snapshot_expected_cash", "Calculated value", true], ["source_is_reversed", "Reversed"]]} empty="No source Visits." searchable /></div>}
    {section === 'unavailable' && <div className="space-y-4"><h4 className="font-semibold">Unavailable valuations</h4><p className="text-sm text-amber-800">These records have a zero or unavailable linked catalogue price in the saved preview. No value is assumed.</p><div><h5 className="mb-2 font-medium">Affected products</h5><DataTable rows={unavailableProducts} columns={[["product_name", "Product"], ["product_id", "Product ID"], ["unavailable_visit_count", "Visits without value"], ["unavailable_quantity", "Unvalued quantity"]]} empty="No unavailable-price products." searchable /></div><div><h5 className="mb-2 font-medium">Individual Visits</h5><DataTable rows={unavailableItems} columns={[["visit_id", "Visit ID"], ["visit_date", "Date"], ["vendor_name", "Customer/vendor"], ["product_name", "Product"], ["source_quantity", "Quantity"], ["catalogue_unit_price", "Catalogue price"], ["valuation_status", "Status"], ["source_is_reversed", "Reversed"]]} empty="No unavailable valuation Visits." searchable /></div></div>}
    {section === 'reversed' && <div className="space-y-3"><h4 className="font-semibold">Reversed Visits</h4><p className="text-sm text-slate-600">These source records are retained for audit and excluded from active valuation totals.</p><DataTable rows={reversedItems} columns={[["visit_id", "Visit ID"], ["visit_date", "Date"], ["vendor_name", "Customer/vendor"], ["product_name", "Product"], ["source_quantity", "Original quantity"], ["snapshot_unit_price", "Known unit price", true], ["snapshot_expected_cash", "Known value excluded", true], ["valuation_status", "Valuation status"], ["source_reversed_at", "Reversed at"], ["source_reversed_by", "Reversed by"], ["source_reversal_reason", "Reason"]]} empty="No reversed Visits in this batch." searchable /></div>}
    {section === 'approval' && <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"><h4 className="font-semibold">Approval history</h4><ol className="space-y-3"><li className="border-l-2 border-slate-300 pl-3"><p className="font-medium">Batch created</p><p className="text-sm text-slate-600">{dateTime(batch.created_at)} · {batch.created_by_name ?? batch.created_by}</p></li><li className="border-l-2 border-slate-300 pl-3"><p className="font-medium">Source validation checked on this view</p><p className="text-sm text-slate-600">{detail.validation.status === 'current' ? 'Matches current source values' : 'Stale or could not be validated'} · this is a current read-only check, not a separately stored audit event.</p></li>{batch.status === 'approved' && <li className="border-l-2 border-emerald-500 pl-3"><p className="font-medium">Snapshots approved</p><p className="text-sm text-slate-600">{dateTime(batch.approved_at)} · {batch.approved_by_name ?? batch.approved_by}</p><p className="mt-1 text-sm"><span className="text-slate-500">Reason: </span>{text(batch.approval_reason)}</p></li>}</ol>
      {batch.status === 'pending' && <div className="space-y-3 border-t border-slate-200 pt-4"><h5 className="font-semibold">Approve this pending batch</h5><p className="text-sm text-slate-700">Review the summary above before approving: {summary.source_visit_count} source Visits, {summary.active_quantity} active units, {money(summary.active_valued_total)} active known value, {summary.active_unavailable_quantity} unavailable units, and {summary.reversed_visit_count} reversed Visits ({summary.reversed_quantity} units; {money(summary.reversed_valued_total)} known value).</p>{siblingApproved && <p role="alert" className="text-sm text-red-700">Another batch with this source fingerprint is already approved. This batch cannot be approved.</p>}{detail.validation.status !== 'current' && <p role="alert" className="text-sm text-red-700">The source set is stale or could not be validated, so approval is unavailable.</p>}<label className="block text-sm text-slate-700">Approval reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={3} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="Explain why this batch is approved." /></label><label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1" /><span>I reviewed this batch summary and confirm approval of this exact source set.</span></label><button type="button" disabled={busy || reason.trim().length < 3 || !confirmed || siblingApproved || detail.validation.status !== 'current'} onClick={approve} className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Approve and post snapshots</button></div>}
      {batch.status === 'approved' && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">This batch is approved and read-only. No approval action is available.</p>}
    </div>}
  </section>;
}

export function HistoricalValuationManagement({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const batchesQuery = useQuery({ queryKey: ['historical-valuation-batches'], queryFn: listHistoricalValuationBatches, enabled: canManage, retry: false, refetchOnWindowFocus: false, staleTime: 30_000 });
  const detailQuery = useQuery({ queryKey: ['historical-valuation-batch', selectedId], queryFn: () => getHistoricalValuationBatch(selectedId), enabled: canManage && Boolean(selectedId), retry: false, refetchOnWindowFocus: false, staleTime: 30_000 });
  if (!canManage) return null;

  const generatePreview = async () => {
    setBusy(true); setError('');
    try {
      const preview = await createHistoricalValuationPreview();
      setSelectedId(preview.batch_id);
      await client.invalidateQueries({ queryKey: ['historical-valuation-batches'] });
      await client.invalidateQueries({ queryKey: ['historical-valuation-batch', preview.batch_id] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to create a review preview.'); }
    finally { setBusy(false); }
  };
  const refreshAfterApproval = async () => {
    await client.invalidateQueries({ queryKey: ['historical-valuation-batches'] });
    await client.invalidateQueries({ queryKey: ['historical-valuation-batch', selectedId] });
    await detailQuery.refetch();
  };

  return <section className="space-y-4 rounded-2xl border border-slate-300 bg-slate-50 p-4" aria-labelledby="historical-valuation-title">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 id="historical-valuation-title" className="font-semibold text-slate-900">Historical valuation management</h3><p className="mt-1 max-w-3xl text-sm text-slate-600">Review saved batches and their source records. Opening this section only retrieves saved batches; it never generates a preview automatically.</p></div><button type="button" disabled={busy} onClick={generatePreview} className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50">{busy ? 'Working…' : 'Generate new preview'}</button></div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {batchesQuery.isLoading && <p className="text-sm text-slate-600">Loading saved batches…</p>}
    {batchesQuery.isError && <p role="alert" className="text-sm text-red-700">Unable to load batches: {batchesQuery.error.message}</p>}
    {!batchesQuery.isLoading && !batchesQuery.isError && !batchesQuery.data?.length && <p className="rounded-xl bg-white p-4 text-sm text-slate-600">No historical valuation batches have been saved.</p>}
    {!!batchesQuery.data?.length && <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="min-w-full divide-y divide-slate-200 text-sm"><thead className="bg-slate-100"><tr>{['Batch ID', 'Created', 'Creator', 'Status', 'Source Visits', 'Active quantity', 'Active known value', ''].map((label, index) => <th key={label || `action-${index}`} className="whitespace-nowrap px-3 py-2.5 text-left font-medium text-slate-600">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{batchesQuery.data.map((batch) => <tr key={batch.batch_id} className={selectedId === batch.batch_id ? 'bg-sky-50' : ''}><td className="px-3 py-2 font-mono text-xs">{batch.batch_id}</td><td className="px-3 py-2">{dateTime(batch.created_at)}</td><td className="px-3 py-2">{batch.created_by_name ?? batch.created_by}</td><td className="px-3 py-2"><span className={'rounded-full px-2 py-1 text-xs font-medium ' + (batch.status === 'approved' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900')}>{batch.status === 'approved' ? 'Approved' : 'Pending'}</span></td><td className="px-3 py-2">{batch.summary.source_visit_count}</td><td className="px-3 py-2">{batch.summary.active_quantity}</td><td className="px-3 py-2">{money(batch.summary.active_valued_total)}</td><td className="px-3 py-2"><button type="button" onClick={() => setSelectedId(batch.batch_id)} className="rounded-lg border border-slate-300 px-3 py-1.5">View details</button></td></tr>)}</tbody></table></div>}
    {detailQuery.isLoading && <p className="text-sm text-slate-600">Loading batch details…</p>}
    {detailQuery.isError && <p role="alert" className="text-sm text-red-700">Unable to retrieve batch details: {detailQuery.error.message}</p>}
    {detailQuery.data && batchesQuery.data && <BatchDetails detail={detailQuery.data} batches={batchesQuery.data} busy={busy} setBusy={setBusy} setError={setError} onApproved={refreshAfterApproval} />}
  </section>;
}
