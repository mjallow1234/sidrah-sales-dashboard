'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { adjustReturnableAccount } from '@/lib/api/returnables';
import { useReturnableHistoryQuery } from '@/lib/hooks/queries';
import { formatReturnableQuantity, isReturnableQuantityValid } from '@/lib/returnableQuantityFormat.mjs';

export function ReturnableAdminAdjustments({ vendorId, schemeId }: { vendorId: string; schemeId: string }) {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const historyQuery = useReturnableHistoryQuery(vendorId, schemeId, page);
  const data = historyQuery.data;
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const quantityPrecision = Number(data?.account.quantity_precision ?? 6);
  const validDelta = isReturnableQuantityValid(delta, quantityPrecision, { allowNegative: true });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !validDelta) return;
    setPending(true); setMessage(''); setError('');
    try {
      await adjustReturnableAccount(vendorId, schemeId, { quantity_delta: delta, reason, opening_balance: opening, operation_id: crypto.randomUUID() });
      setDelta(''); setReason(''); setOpening(false);
      setMessage('Administrative ledger entry recorded.');
      await Promise.all([client.invalidateQueries({ queryKey: ['returnableHistory', vendorId, schemeId] }), client.invalidateQueries({ queryKey: ['returnableAccounts'] })]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPending(false); }
  }

  if (historyQuery.isLoading) return <p className="rounded-2xl bg-white p-6">Loading administrative ledger...</p>;
  if (historyQuery.isError || !data) return <p role="alert" className="rounded-xl bg-rose-50 p-4 text-rose-800">{historyQuery.error?.message ?? 'Account not found.'}</p>;

  const rows = data.items ?? [];
  const pages = Math.max(1, Math.ceil(data.total / 50));
  return <div className="space-y-5">
    <Link href={`/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}`} className="text-sm font-medium text-sidrah-700 hover:underline">Back to vendor account</Link>
    <header className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft"><p className="text-sm uppercase tracking-wide text-sidrah-700">Restricted administration</p><h1 className="mt-1 text-2xl font-semibold">Manual ledger entries</h1><p className="mt-2 text-slate-600">{data.vendor.vendor_name} · {data.account.scheme_name} · {formatReturnableQuantity(data.account.current_balance, quantityPrecision)} {data.account.returned_quantity_unit} outstanding</p>{!data.account.reconciles ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">Cached balance {formatReturnableQuantity(data.account.current_balance, quantityPrecision)} does not match ledger balance {formatReturnableQuantity(data.account.calculated_balance, quantityPrecision)}. Review the ledger before posting an adjustment.</p> : null}</header>
    <form onSubmit={submit} className="grid gap-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-soft lg:grid-cols-[1fr_2fr_auto]">
      <div className="space-y-3"><h2 className="font-semibold">Audited balance transaction</h2><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={opening} onChange={(event) => setOpening(event.target.checked)} />Establish opening balance</label></div>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">{opening ? 'Opening quantity' : 'Signed quantity adjustment'}<input required inputMode="decimal" value={delta} onChange={(event) => setDelta(event.target.value)} placeholder={opening ? '0' : 'e.g. 2 or -1'} className="mt-1 w-full rounded-xl border px-3 py-2.5" /><span className="mt-1 block text-xs text-slate-500">Positive increases outstanding; negative reduces it. A return excess is never a credit. Up to {quantityPrecision} decimal places are allowed.</span>{delta && !validDelta ? <span role="alert" className="mt-1 block text-xs text-rose-700">Enter a valid quantity with no more than {quantityPrecision} decimal places.</span> : null}</label><label className="text-sm">Reason (required)<textarea required minLength={5} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border px-3 py-2.5" /></label></div>
      <div className="flex flex-col justify-end gap-2"><Button type="submit" disabled={pending || !delta || !validDelta || reason.trim().length < 5}>{pending ? 'Saving...' : 'Record administrative entry'}</Button>{error ? <p role="alert" className="max-w-xs text-sm text-rose-700">{error}</p> : null}{message ? <p role="status" className="max-w-xs text-sm text-emerald-700">{message}</p> : null}</div>
    </form>
    <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft"><div className="border-b p-5"><h2 className="text-lg font-semibold">Administrative audit history</h2><p className="mt-1 text-sm text-slate-500">Each entry retains its source, actor, reason and related transaction.</p></div><div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Entry type</th><th className="px-4 py-3">Physical/source quantity</th><th className="px-4 py-3">Applied</th><th className="px-4 py-3">Excess</th><th className="px-4 py-3">Balance</th><th className="px-4 py-3">Actor / reason</th><th className="px-4 py-3">Reference</th></tr></thead><tbody>{rows.map((row: any) => <tr key={row.transaction_id} className="border-t"><td className="whitespace-nowrap px-4 py-3">{new Date(row.occurred_at).toLocaleString()}</td><td className="px-4 py-3">{String(row.transaction_type).replace(/_/g, ' ')}</td><td className="px-4 py-3">{formatReturnableQuantity(row.actual_received_quantity ?? row.source_quantity, quantityPrecision)}</td><td className="px-4 py-3">{formatReturnableQuantity(row.applied_quantity, quantityPrecision)}</td><td className="px-4 py-3">{formatReturnableQuantity(row.excess_quantity, quantityPrecision)}</td><td className="px-4 py-3">{formatReturnableQuantity(row.balance_before, quantityPrecision)} → {formatReturnableQuantity(row.balance_after, quantityPrecision)}</td><td className="px-4 py-3"><div>{row.actor_name ?? 'System'}</div>{row.reason ? <div className="max-w-xs text-xs text-slate-500">{row.reason}</div> : null}</td><td className="px-4 py-3 text-xs">{row.related_transaction_id ?? row.source_delivery_id ?? row.source_visit_id ?? row.transaction_id}</td></tr>)}</tbody></table></div>{rows.length === 0 ? <p className="p-8 text-center text-slate-500">No ledger transactions recorded.</p> : null}<div className="flex items-center justify-between border-t px-4 py-3 text-sm"><span>{data.total} entries</span><div className="flex gap-2"><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span>{page}/{pages}</span><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage((value) => value + 1)}>Next</button></div></div></section>
  </div>;
}
