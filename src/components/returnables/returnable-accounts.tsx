'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useAuthQuery, useReturnableAccountsQuery, useReturnableSchemesQuery } from '@/lib/hooks/queries';
import { isAdminRole } from '@/lib/authorization';
import { formatReturnableQuantity } from '@/lib/returnableQuantityFormat.mjs';

export function ReturnableAccounts() {
  const auth = useAuthQuery();
  const admin = isAdminRole(auth.data?.role);
  const [search, setSearch] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const [page, setPage] = useState(1);
  const { data: schemes = [] } = useReturnableSchemesQuery(admin, Boolean(auth.data?.role));
  const filters = useMemo(() => ({ search: search.trim() || undefined, schemeId: schemeId || undefined, page, pageSize: 25 }), [search, schemeId, page]);
  const accountsQuery = useReturnableAccountsQuery(filters);
  const accounts = accountsQuery.data?.items ?? [];
  const pages = Math.max(1, Math.ceil((accountsQuery.data?.total ?? 0) / 25));

  return <section className="space-y-4">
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
