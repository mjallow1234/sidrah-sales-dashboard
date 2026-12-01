'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTransactionHistoryQuery } from '@/lib/hooks/transactionHistoryQueries';
import { formatDecimal } from '@/lib/reporting/financialDecimal.mjs';
import { DATE_RANGE_PRESETS, getDateRangeForPreset, matchingDatePreset, type DateRangePresetId } from '@/lib/dateRangePresets.mjs';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { useReverseVisitMutation, useSalesRepsQuery } from '@/lib/hooks/queries';
import type { TransactionHistoryFilters, TransactionHistoryItem } from '@/lib/api/transactionHistory';

type Role = 'agent' | 'supervisor' | 'admin' | 'super_admin' | 'delivery' | 'foreman' | undefined;
const initialFilters: TransactionHistoryFilters = { page: 1, pageSize: 50, type: 'all', status: 'all', search: '' };

function dateText(value: string | Date | null | undefined) {
  if (!value) return '—';
  const raw = value instanceof Date ? value.toISOString() : String(value);
  return raw.slice(0, 10);
}

function dateTimeText(value: string | Date | null | undefined) {
  if (!value) return '—';
  return value instanceof Date ? value.toLocaleString() : String(value).replace('T', ' ').replace(/\.000Z$/, ' UTC');
}

function StatCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>{note ? <p className="mt-1 text-xs text-slate-500">{note}</p> : null}</div>;
}

function TransactionDetails({ item, close, onReversed, canAdministrativeReversal, currentSalesRepId, now }: { item: TransactionHistoryItem; close: () => void; onReversed: () => void; canAdministrativeReversal: boolean; currentSalesRepId?: string; now: number }) {
  const reversed = Boolean(item.is_reversed);
  const [reason, setReason] = useState('');
  const reverseMutation = useReverseVisitMutation();
  const recordedAt = new Date(item.timestamp).getTime();
  const canAgentReverse = Boolean(currentSalesRepId && item.sales_rep_id === currentSalesRepId && !reversed && Number.isFinite(recordedAt) && now <= recordedAt + 24 * 60 * 60 * 1000);
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/40 p-3 sm:items-center" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section role="dialog" aria-modal="true" aria-labelledby="transaction-detail-heading" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white p-5 shadow-xl sm:p-6">
      <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-wider text-sidrah-600">Visit {item.visit_id}</p><h2 id="transaction-detail-heading" className="mt-1 text-xl font-semibold text-slate-900">Transaction details</h2></div><button className="rounded-xl border px-3 py-2 text-sm" onClick={close}>Close</button></div>
      <dl className="mt-5 grid gap-3 sm:grid-cols-2">
        {[
          ['Date', dateText(item.date)], ['Type', item.payment_method?.toLowerCase() === 'supply' ? 'Supply' : 'Visit'],
          ['Customer/vendor', `${item.vendor_name || 'Unknown'} (${item.vendor_id})`], ['Product', `${item.product_name || 'Unknown'} (${item.product_id})`],
          ['Quantity supplied', String(item.stock_added)], ['Cash collected', formatDecimal(item.cash_collected)],
          ['Recorded by', item.actor_name || item.created_by || 'Unavailable'], ['Sales representative', item.sales_rep_name || item.sales_rep_id || 'Unassigned'],
          ['Reference', item.payment_reference || item.client_transaction_id || '—'], ['Status', reversed ? 'Reversed' : 'Active'],
          ...(reversed ? [['Reversed at', dateTimeText(item.reversed_at)], ['Reversed by', item.reversed_by_name || 'Unavailable'], ['Reversal reason', item.reversal_reason || 'Not recorded']] : []),
        ].map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs font-medium text-slate-500">{label}</dt><dd className="mt-1 break-words text-sm font-medium text-slate-900">{value}</dd></div>)}
      </dl>
      {!reversed && (canAdministrativeReversal || canAgentReverse) ? <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4"><p className="text-sm font-semibold text-amber-900">Reverse this Visit</p><p className="mt-1 text-xs text-amber-800">Reversal applies the existing Visit reversal workflow and audit rules.</p><textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="Required reversal reason" className="mt-3 w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" /><button type="button" disabled={!reason.trim() || reverseMutation.isPending} onClick={() => reverseMutation.mutate({ visit_id: item.visit_id, reason: reason.trim() }, { onSuccess: () => { onReversed(); close(); } })} className="mt-3 rounded-xl bg-amber-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{reverseMutation.isPending ? 'Reversing…' : 'Confirm reversal'}</button>{reverseMutation.isError ? <p role="alert" className="mt-2 text-sm text-rose-700">{reverseMutation.error.message}</p> : null}</div> : null}
    </section>
  </div>;
}

export function TransactionHistoryDashboard({ role, currentSalesRepId }: { role: Role; currentSalesRepId?: string }) {
  const canChooseRep = isAdminOrSupervisorRole(role);
  const { data: reps = [] } = useSalesRepsQuery(canChooseRep);
  const [draft, setDraft] = useState<TransactionHistoryFilters>(initialFilters);
  const [filters, setFilters] = useState<TransactionHistoryFilters>(initialFilters);
  const [urlFiltersReady, setUrlFiltersReady] = useState(false);
  const [selected, setSelected] = useState<TransactionHistoryItem | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const query = useTransactionHistoryQuery(filters, Boolean(role) && urlFiltersReady);
  const summary = query.data?.summary;
  const activePreset = matchingDatePreset(draft);
  const pageNumbers = useMemo(() => {
    const totalPages = query.data?.totalPages ?? 1;
    const start = Math.max(1, Math.min(filters.page - 2, totalPages - 4));
    return Array.from({ length: Math.min(5, totalPages) }, (_, i) => start + i);
  }, [filters.page, query.data?.totalPages]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const restored: TransactionHistoryFilters = {
      ...initialFilters,
      startDate: params.get('startDate') || undefined,
      endDate: params.get('endDate') || undefined,
      productId: params.get('productId') || undefined,
      vendorId: params.get('vendorId') || params.get('vendor_id') || undefined,
      ...(canChooseRep ? { salesRepId: params.get('salesRepId') || params.get('sales_rep_id') || undefined } : {}),
      search: params.get('search') || '',
    };
    const type = params.get('type');
    const status = params.get('status');
    if (type === 'visit' || type === 'supply') restored.type = type;
    if (status === 'active' || status === 'reversed') restored.status = status;
    setDraft(restored);
    setFilters(restored);
    setUrlFiltersReady(true);
  }, [canChooseRep]);

  function setField<K extends keyof TransactionHistoryFilters>(key: K, value: TransactionHistoryFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }
  function applyFilters(event?: React.FormEvent) {
    event?.preventDefault();
    setFilters({ ...draft, page: 1 });
  }
  function setPreset(preset: DateRangePresetId) {
    const range = getDateRangeForPreset(preset);
    setDraft((current) => ({ ...current, ...range, page: 1 }));
    setFilters((current) => ({ ...current, ...range, page: 1 }));
  }
  function reset() {
    setDraft(initialFilters);
    setFilters(initialFilters);
  }

  return <main className="px-4 py-7 sm:px-6 lg:px-8">
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sidrah-600">Operations</p>
        <h1 className="mt-2 text-2xl font-semibold text-slate-900">Transaction history</h1>
        <p className="mt-1 text-sm text-slate-600">Search Visit and Supply records across your permitted history. Reversed records remain available for audit.</p>
      </header>

      <section aria-label="Transaction summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Matching transactions" value={query.data ? query.data.total.toLocaleString() : '—'} />
        <StatCard label="Quantity supplied" value={summary ? Number(summary.totalQuantitySupplied).toLocaleString() : '—'} note="Active matching records" />
        <StatCard label="Cash collected" value={summary ? formatDecimal(summary.totalCashCollected) : '—'} note="Exact database decimal total; active records" />
        <StatCard label="Reversed transactions" value={summary ? summary.reversedTransactions.toLocaleString() : '—'} note="Excluded from active quantity and cash totals" />
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold text-slate-900">Filters</h2><div className="flex flex-wrap gap-2" aria-label="Date presets">
          {DATE_RANGE_PRESETS.map(({ id, label }) => <button key={id} type="button" aria-pressed={activePreset === id} onClick={() => setPreset(id)} className={`rounded-full border px-3 py-1.5 text-xs font-medium ${activePreset === id ? 'border-sidrah-600 bg-sidrah-600 text-white' : 'border-slate-200 text-slate-700 hover:border-sidrah-400 hover:text-sidrah-700'}`}>{label}</button>)}
        </div></div>
        <form onSubmit={applyFilters} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium text-slate-600">Start date<input type="date" value={draft.startDate || ''} onChange={(e) => setField('startDate', e.target.value || undefined)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900" /></label>
          <label className="text-xs font-medium text-slate-600">End date<input type="date" value={draft.endDate || ''} onChange={(e) => setField('endDate', e.target.value || undefined)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900" /></label>
          <label className="text-xs font-medium text-slate-600">Product ID<input value={draft.productId || ''} onChange={(e) => setField('productId', e.target.value || undefined)} placeholder="All products" className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-600">Customer/vendor ID<input value={draft.vendorId || ''} onChange={(e) => setField('vendorId', e.target.value || undefined)} placeholder="All customers" className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></label>
          {canChooseRep ? <label className="text-xs font-medium text-slate-600">Sales representative<select value={draft.salesRepId || ''} onChange={(e) => setField('salesRepId', e.target.value || undefined)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"><option value="">All representatives</option>{reps.map((rep) => <option key={rep.sales_rep_id} value={rep.sales_rep_id}>{rep.name} · {rep.sales_rep_id}</option>)}</select></label> : null}
          <label className="text-xs font-medium text-slate-600">Transaction type<select value={draft.type} onChange={(e) => setField('type', e.target.value as TransactionHistoryFilters['type'])} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"><option value="all">All types</option><option value="visit">Visit</option><option value="supply">Supply</option></select></label>
          <label className="text-xs font-medium text-slate-600">Status<select value={draft.status} onChange={(e) => setField('status', e.target.value as TransactionHistoryFilters['status'])} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"><option value="all">All statuses</option><option value="active">Active</option><option value="reversed">Reversed</option></select></label>
          <label className="text-xs font-medium text-slate-600 sm:col-span-2">Search vendor, product, Visit or reference<input value={draft.search} onChange={(e) => setField('search', e.target.value)} placeholder="Name, ID or reference" className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></label>
          <div className="flex items-end gap-2"><button type="submit" className="rounded-xl bg-sidrah-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sidrah-700">Apply filters</button><button type="button" onClick={reset} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">Reset</button></div>
        </form>
      </section>

      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4"><div><h2 className="font-semibold text-slate-900">Records</h2><p className="mt-1 text-xs text-slate-500">{query.data ? `${query.data.total.toLocaleString()} matching records · Page ${query.data.page} of ${query.data.totalPages}` : 'All matching history is filtered and paginated on the server.'}</p></div><label className="text-xs text-slate-600">Rows<select value={filters.pageSize} onChange={(e) => setFilters((current) => ({ ...current, page: 1, pageSize: Number(e.target.value) }))} className="ml-2 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"><option>25</option><option>50</option><option>100</option></select></label></div>
        {query.isLoading ? <p className="p-8 text-center text-sm text-slate-600">Loading transaction history…</p> : query.isError ? <div className="p-8 text-center"><p className="text-sm text-rose-700">{query.error.message}</p><button onClick={() => void query.refetch()} className="mt-3 rounded-lg border px-3 py-2 text-sm">Try again</button></div> : query.data?.items.length === 0 ? <p className="p-8 text-center text-sm text-slate-600">No matching transactions. Adjust your filters or choose All Time.</p> : <>
          <div className="hidden overflow-x-auto lg:block"><table className="w-full min-w-[1050px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Customer/vendor</th><th className="px-4 py-3">Product</th><th className="px-4 py-3">Type</th><th className="px-4 py-3 text-right">Qty supplied</th><th className="px-4 py-3 text-right">Cash collected</th><th className="px-4 py-3">Recorded by</th><th className="px-4 py-3">Sales rep</th><th className="px-4 py-3">Status</th><th className="px-4 py-3"></th></tr></thead><tbody className="divide-y divide-slate-100">{query.data?.items.map((item) => <tr key={item.visit_id} className={item.is_reversed ? 'bg-rose-50/50' : ''}><td className="whitespace-nowrap px-4 py-3">{dateText(item.date)}</td><td className="px-4 py-3"><div className="font-medium text-slate-900">{item.vendor_name || 'Unknown vendor'}</div><div className="text-xs text-slate-500">{item.vendor_id}</div></td><td className="px-4 py-3"><div className="font-medium text-slate-900">{item.product_name || 'Unknown product'}</div><div className="text-xs text-slate-500">{item.product_id}</div></td><td className="px-4 py-3">{item.payment_method?.toLowerCase() === 'supply' ? 'Supply' : 'Visit'}</td><td className="px-4 py-3 text-right tabular-nums">{item.stock_added}</td><td className="px-4 py-3 text-right tabular-nums">{formatDecimal(item.cash_collected)}</td><td className="px-4 py-3">{item.actor_name || 'Unavailable'}</td><td className="px-4 py-3">{item.sales_rep_name || 'Unassigned'}</td><td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.is_reversed ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>{item.is_reversed ? 'Reversed' : 'Active'}</span></td><td className="px-4 py-3"><button onClick={() => setSelected(item)} className="whitespace-nowrap font-semibold text-sidrah-700 hover:underline">View details</button></td></tr>)}</tbody></table></div>
          <div className="space-y-3 p-4 lg:hidden">{query.data?.items.map((item) => <article key={item.visit_id} className={`rounded-2xl border p-4 ${item.is_reversed ? 'border-rose-200 bg-rose-50/60' : 'border-slate-200'}`}><div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-slate-900">{item.vendor_name || 'Unknown vendor'}</p><p className="text-xs text-slate-500">{item.vendor_id} · {dateText(item.date)}</p></div><span className={`rounded-full px-2 py-1 text-xs font-semibold ${item.is_reversed ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>{item.is_reversed ? 'Reversed' : 'Active'}</span></div><div className="mt-3 grid grid-cols-2 gap-2 text-sm"><div><p className="text-xs text-slate-500">Product</p><p className="font-medium">{item.product_name || item.product_id}</p></div><div><p className="text-xs text-slate-500">Type</p><p>{item.payment_method?.toLowerCase() === 'supply' ? 'Supply' : 'Visit'}</p></div><div><p className="text-xs text-slate-500">Quantity</p><p>{item.stock_added}</p></div><div><p className="text-xs text-slate-500">Cash collected</p><p>{formatDecimal(item.cash_collected)}</p></div></div><button onClick={() => setSelected(item)} className="mt-3 text-sm font-semibold text-sidrah-700">View details</button></article>)}</div>
          <nav aria-label="Transaction history pages" className="flex flex-wrap items-center justify-center gap-2 border-t border-slate-200 px-4 py-4"><button disabled={filters.page <= 1} onClick={() => setFilters((current) => ({ ...current, page: current.page - 1 }))} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-40">Previous</button>{pageNumbers.map((page) => <button key={page} aria-current={filters.page === page ? 'page' : undefined} onClick={() => setFilters((current) => ({ ...current, page }))} className={`rounded-lg px-3 py-2 text-sm ${filters.page === page ? 'bg-sidrah-600 text-white' : 'border text-slate-700'}`}>{page}</button>)}<button disabled={filters.page >= (query.data?.totalPages ?? 1)} onClick={() => setFilters((current) => ({ ...current, page: current.page + 1 }))} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-40">Next</button></nav>
        </>}
      </section>
    </div>
    {selected ? <TransactionDetails key={selected.visit_id} item={selected} close={() => setSelected(null)} onReversed={() => { void query.refetch(); }} canAdministrativeReversal={isAdminOrSupervisorRole(role)} currentSalesRepId={role === 'agent' ? currentSalesRepId : undefined} now={now} /> : null}
  </main>;
}
