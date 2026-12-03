'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useAuthQuery, useReturnableAccountsQuery, useReturnableManagementOverviewQuery, useReturnableSchemesQuery } from '@/lib/hooks/queries';
import { isAdminRole } from '@/lib/authorization';
import { formatReturnableQuantity, sumReturnableQuantities } from '@/lib/returnableQuantityFormat.mjs';

export function ReturnableAccounts() {
  const auth = useAuthQuery();
  const admin = isAdminRole(auth.data?.role);
  const overviewQuery = useReturnableManagementOverviewQuery(admin);
  const [search, setSearch] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const [page, setPage] = useState(1);
  const { data: schemes = [] } = useReturnableSchemesQuery(admin, Boolean(auth.data?.role));
  const filters = useMemo(() => ({ search: search.trim() || undefined, schemeId: schemeId || undefined, page, pageSize: 25 }), [search, schemeId, page]);
  const accountsQuery = useReturnableAccountsQuery(filters);
  const accounts = accountsQuery.data?.items ?? [];
  const pages = Math.max(1, Math.ceil((accountsQuery.data?.total ?? 0) / 25));
  const overviewSchemes = overviewQuery.data?.schemes ?? [];
  const measurementKeys = new Set(overviewSchemes.map((scheme) => `${scheme.returned_item_name.trim().toLocaleLowerCase()}\u0000${scheme.returned_quantity_unit.trim().toLocaleLowerCase()}`));
  const multipleMeasurements = measurementKeys.size > 1 || overviewSchemes.some((scheme) => !scheme.measurement_versions_consistent);
  const measurementKnown = overviewSchemes.length > 0 && overviewSchemes.every((scheme) => scheme.returned_item_name.trim() && scheme.returned_quantity_unit.trim());
  const overviewTotal = (key: 'issued_quantity' | 'returned_quantity' | 'outstanding_quantity') => {
    if (overviewSchemes.length === 0) return '0';
    if (multipleMeasurements) return 'Multiple units';
    if (!measurementKnown || overviewSchemes.some((scheme) => scheme[key] == null)) return 'Unavailable';
    const quantity = sumReturnableQuantities(overviewSchemes.map((scheme) => scheme[key] ?? '0'));
    const unit = overviewSchemes[0]?.returned_quantity_unit;
    return `${formatReturnableQuantity(quantity)}${unit ? ` ${unit}` : ''}`;
  };

  const summaryCards = [
    { title: 'Total Outstanding', value: overviewTotal('outstanding_quantity') },
    { title: 'Total Issued', value: overviewTotal('issued_quantity') },
    { title: 'Total Returned', value: overviewTotal('returned_quantity') },
    { title: 'Vendors with Outstanding Balances', value: overviewQuery.isError ? 'Unavailable' : String(overviewQuery.data?.vendors_with_outstanding ?? 0) },
  ];

  return <section className="space-y-4">
    {admin ? <section aria-label="Returnables overview" className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {summaryCards.map((card) => <article key={card.title} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-soft">
          <h2 className="text-sm font-medium text-slate-600">{card.title}</h2>
          <p className="mt-2 text-2xl font-bold text-slate-900">{overviewQuery.isLoading ? '…' : card.value}</p>
        </article>)}
      </div>
      {overviewQuery.isError ? <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">Unable to load the Returnables overview: {overviewQuery.error.message}</p> : null}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-soft">
        <div className="border-b border-slate-100 px-4 py-3"><h2 className="font-semibold text-slate-900">Breakdown by Tracking Scheme</h2></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Scheme and returned item</th><th className="px-4 py-3">Total issued</th><th className="px-4 py-3">Total returned</th><th className="px-4 py-3">Total outstanding</th><th className="px-4 py-3">Vendors with balances</th></tr></thead>
          <tbody>{overviewSchemes.map((scheme) => <tr key={scheme.scheme_id} className="border-t border-slate-100">
            <td className="px-4 py-3"><div className="font-medium text-slate-900">{scheme.scheme_name}</div><div className="text-xs text-slate-500">{scheme.returned_item_name || 'Returned item unavailable'}{scheme.returned_quantity_unit ? ` · ${scheme.returned_quantity_unit}` : ''}</div>{!scheme.measurement_versions_consistent ? <div className="mt-1 text-xs text-amber-700">Historical versions use different returned items or units.</div> : null}</td>
            <td className="px-4 py-3">{scheme.issued_quantity == null ? 'Unavailable' : `${formatReturnableQuantity(scheme.issued_quantity, scheme.quantity_precision)} ${scheme.returned_quantity_unit}`}</td>
            <td className="px-4 py-3">{scheme.returned_quantity == null ? 'Unavailable' : `${formatReturnableQuantity(scheme.returned_quantity, scheme.quantity_precision)} ${scheme.returned_quantity_unit}`}</td>
            <td className="px-4 py-3 font-semibold">{formatReturnableQuantity(scheme.outstanding_quantity, scheme.quantity_precision)} {scheme.returned_quantity_unit}</td>
            <td className="px-4 py-3">{scheme.vendors_with_outstanding}</td>
          </tr>)}</tbody>
        </table></div>
        {!overviewQuery.isLoading && overviewSchemes.length === 0 ? <p className="p-6 text-sm text-slate-500">No returnable schemes are configured.</p> : null}
        {overviewSchemes.some((scheme) => !scheme.ledger_reconciles) ? <p role="alert" className="border-t border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Some ledger totals do not match the authoritative account balances. Review the affected scheme before relying on the totals.</p> : null}
      </div>
    </section> : null}
    <div className="grid gap-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-soft sm:grid-cols-[minmax(0,1fr)_minmax(220px,280px)]">
      <label className="text-sm font-medium text-slate-700">Search vendor name or ID<input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Name or vendor ID" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
      <label className="text-sm font-medium text-slate-700">Tracking scheme<select value={schemeId} onChange={(event) => { setSchemeId(event.target.value); setPage(1); }} className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5"><option value="">All schemes</option>{schemes.map((scheme) => scheme.current_version ? <option key={scheme.scheme_id} value={scheme.scheme_id}>{scheme.current_version.scheme_name}{!scheme.is_active ? ' (inactive)' : ''}</option> : null)}</select></label>
    </div>
    {accountsQuery.isLoading ? <p className="rounded-2xl bg-white p-5 text-slate-600">Loading outstanding balances...</p> : null}
    {accountsQuery.isError ? <p role="alert" className="rounded-2xl bg-rose-50 p-5 text-rose-700">{accountsQuery.error.message}</p> : null}
    <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
      <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Vendor</th><th className="px-4 py-3">Location</th><th className="px-4 py-3">Tracking scheme and item</th><th className="px-4 py-3">Outstanding quantity</th><th className="px-4 py-3"><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{accounts.map((account) => <tr key={`${account.vendor_id}:${account.scheme_id}`} className="border-t border-slate-100">
          <td className="px-4 py-3"><div className="font-semibold text-slate-900">{account.vendor_name}</div><div className="mt-1 text-xs text-slate-500">{account.vendor_id}</div></td>
          <td className="px-4 py-3">{account.location || 'Not specified'}</td>
          <td className="px-4 py-3"><div className="font-medium">{account.scheme_name}</div><div className="text-xs text-slate-500">{account.returned_item_name}</div></td>
          <td className="px-4 py-3 font-semibold text-amber-800">{formatReturnableQuantity(account.current_balance, account.quantity_precision)} {account.returned_quantity_unit}</td>
          <td className="px-4 py-3 text-right"><Link className="inline-flex rounded-lg bg-sidrah-700 px-3 py-2 font-medium text-white hover:bg-sidrah-800" href={`/returnables/accounts/${encodeURIComponent(account.vendor_id)}/${encodeURIComponent(account.scheme_id)}`}>Open account</Link></td>
        </tr>)}</tbody>
      </table></div>
      {!accountsQuery.isLoading && accounts.length === 0 ? <p className="p-8 text-center text-slate-500">No vendors have an outstanding balance matching these filters.</p> : null}
      <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm"><span>{accountsQuery.data?.total ?? 0} outstanding accounts</span><div className="flex gap-2"><button className="rounded-lg border px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><span className="px-2 py-1.5">{page} / {pages}</span><button className="rounded-lg border px-3 py-1.5 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage((value) => value + 1)}>Next</button></div></div>
    </div>
  </section>;
}
