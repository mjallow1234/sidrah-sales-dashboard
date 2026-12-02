'use client';

import Link from 'next/link';
import { Fragment } from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthQuery, useReturnableHistoryQuery } from '@/lib/hooks/queries';
import { useEffectivePermissionQuery } from '@/lib/hooks/userQueries';
import { isAdminRole } from '@/lib/authorization';
import { recordIndependentReturn } from '@/lib/api/returnables';
import { calculateReceiptMicros } from '@/lib/returnableItemsMath.mjs';
import { formatReturnableQuantity } from '@/lib/returnableQuantityFormat.mjs';
import { ReturnableTransactionCorrection } from '@/components/returnables/returnable-transaction-correction';

function quantityMicros(value: string, precision: number): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > precision) return null;
  return BigInt(match[1]) * 1_000_000n + BigInt(((match[2] ?? '') + '000000').slice(0, 6));
}

function formatMicros(value: bigint): string {
  const whole = value / 1_000_000n;
  const fraction = String(value % 1_000_000n).padStart(6, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

function returnIntentStorageKey(userId: string, vendorId: string, schemeId: string) {
  return `sidrah:returnable-return:v1:${userId}:${vendorId}:${schemeId}`;
}

function activityLabel(row: any) {
  switch (row.transaction_type) {
    case 'obligation':
    case 'historical_obligation': return 'Containers supplied';
    case 'receipt':
    case 'historical_receipt': return 'Containers returned';
    case 'reversal': return 'Supply reversal';
    case 'correction': return 'Transaction correction';
    default: return 'Balance updated';
  }
}

function activityQuantity(row: any) {
  if (row.transaction_type === 'receipt' || row.transaction_type === 'historical_receipt') return row.actual_received_quantity ?? row.source_quantity;
  if (row.transaction_type === 'obligation' || row.transaction_type === 'historical_obligation') return row.source_quantity;
  if (row.transaction_type === 'correction') return row.source_quantity;
  if (row.transaction_type === 'reversal') return row.applied_quantity;
  return row.quantity_delta;
}

export function ReturnableAccountDetail({ vendorId, schemeId }: { vendorId: string; schemeId: string }) {
  const auth = useAuthQuery();
  const admin = isAdminRole(auth.data?.role);
  const canRecordReturn = useEffectivePermissionQuery('returnables.returns.record', Boolean(auth.data?.role));
  const canManageAdjustments = useEffectivePermissionQuery('returnables.adjustments.manage', admin);
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const historyQuery = useReturnableHistoryQuery(vendorId, schemeId, page);
  const data = historyQuery.data;
  const [returnOpen, setReturnOpen] = useState(false);
  const [quantityReceived, setQuantityReceived] = useState('');
  const [operationId, setOperationId] = useState('');
  const [intentLoaded, setIntentLoaded] = useState(false);
  const [intentBlocked, setIntentBlocked] = useState(false);
  const [returnPending, setReturnPending] = useState(false);
  const [returnError, setReturnError] = useState('');
  const [returnMessage, setReturnMessage] = useState('');
  const [correctionTransactionId, setCorrectionTransactionId] = useState('');

  // Keep all hooks before the loading/error returns below. The data may be
  // absent on the first render, so preview calculations use safe defaults.
  const accountForPreview = data?.account;
  const quantityPrecision = Number(accountForPreview?.quantity_precision ?? 0);
  const currentMicros = quantityMicros(String(accountForPreview?.current_balance ?? '0'), 6) ?? 0n;
  const receivedMicros = quantityMicros(quantityReceived, quantityPrecision);
  const receiptPreview = useMemo(() => receivedMicros == null || receivedMicros <= 0n ? null : calculateReceiptMicros(currentMicros, receivedMicros), [currentMicros, receivedMicros]);

  const storageKey = auth.data?.userId ? returnIntentStorageKey(auth.data.userId, vendorId, schemeId) : '';
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = window.sessionStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!parsed || typeof parsed.operation_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.operation_id) || typeof parsed.quantity_received !== 'string' || !quantityMicros(parsed.quantity_received, 6) || quantityMicros(parsed.quantity_received, 6)! <= 0n) {
          setIntentBlocked(true);
        } else {
          setOperationId(parsed.operation_id);
          setQuantityReceived(parsed.quantity_received);
          setReturnOpen(true);
        }
      }
    } catch {
      setIntentBlocked(true);
    } finally {
      setIntentLoaded(true);
    }
  }, [storageKey]);

  if (historyQuery.isLoading) return <p className="rounded-2xl bg-white p-6">Loading vendor account...</p>;
  if (historyQuery.isError || !data) return <section><Link href="/returnables" className="text-sm text-sidrah-700">Returnable balances</Link><p role="alert" className="mt-4 rounded-xl bg-rose-50 p-4 text-rose-800">{historyQuery.error?.message ?? 'Account not found.'}</p></section>;

  const account = data.account;
  const vendor = data.vendor;
  const totalPages = Math.max(1, Math.ceil(data.total / 50));
  const rows = data.items ?? [];

  async function submitReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (returnPending || intentBlocked || !storageKey || receivedMicros == null || receivedMicros <= 0n) return;
    const opId = operationId || crypto.randomUUID();
    const rawQuantity = quantityReceived.trim();
    setOperationId(opId);
    setReturnPending(true);
    setReturnError('');
    setReturnMessage('');
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ operation_id: opId, quantity_received: rawQuantity }));
      const result = await recordIndependentReturn(vendorId, schemeId, { operation_id: opId, quantity_received: rawQuantity });
      try {
        const saved = window.sessionStorage.getItem(storageKey);
        if (saved && JSON.parse(saved)?.operation_id === opId) window.sessionStorage.removeItem(storageKey);
      } catch { /* A confirmed server result remains successful even if browser cleanup fails. */ }
      setOperationId('');
      setQuantityReceived('');
      setReturnOpen(false);
      setReturnMessage(`Return recorded. Outstanding balance: ${formatReturnableQuantity(result.balance_after, quantityPrecision)} ${account.returned_quantity_unit}.`);
      void Promise.all([
        client.invalidateQueries({ queryKey: ['returnableHistory', vendorId, schemeId] }),
        client.invalidateQueries({ queryKey: ['returnableAccounts'] }),
      ]).catch(() => undefined);
    } catch (cause) {
      setReturnError(cause instanceof Error ? `${cause.message} Retry using the same quantity.` : 'The return outcome could not be confirmed. Retry using the same quantity.');
    } finally {
      setReturnPending(false);
    }
  }

  return <div className="space-y-5">
    <Link href="/returnables" className="text-sm font-medium text-sidrah-700 hover:underline">Returnable balances</Link>
    <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
      <p className="text-sm uppercase tracking-[0.18em] text-sidrah-700">Vendor account</p>
      <h1 className="mt-2 text-2xl font-semibold">{vendor.vendor_name}</h1>
      <p className="mt-1 text-sm text-slate-500">{vendor.vendor_id}{vendor.secondary_vendor_id ? ` · ${vendor.secondary_vendor_id}` : ''} · {vendor.location || 'Location unavailable'}</p>
      <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
        <div><p className="text-sm text-slate-500">{account.scheme_name} · {account.returned_item_name}</p><p className="mt-1 text-4xl font-semibold">{formatReturnableQuantity(account.current_balance, quantityPrecision)} <span className="text-base font-normal text-slate-500">{account.returned_quantity_unit} outstanding</span></p></div>
        <div className="flex flex-wrap gap-2">
          {canRecordReturn.data ? <button type="button" onClick={() => { setReturnOpen(true); setReturnError(''); }} className="inline-flex items-center justify-center rounded-xl bg-sidrah-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sidrah-800">Record Return</button> : null}
          {canManageAdjustments.data ? <Link href={`/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}/adjustments`} className="inline-flex items-center justify-center rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700">Administrative adjustments</Link> : null}
        </div>
      </div>
      <p className="mt-4 text-sm text-slate-500">A return can be recorded here or during Delivery Request completion. Partial returns carry forward; extra containers do not create a credit.</p>
    </header>

    {returnMessage ? <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">{returnMessage}</p> : null}
    {intentBlocked ? <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-800">A saved return attempt could not be read. An earlier return may already have been recorded. This account is blocked from starting another return until an administrator checks the transaction history and resolves the saved attempt.</div> : null}
    {returnOpen && canRecordReturn.data && !intentBlocked ? <form onSubmit={submitReturn} className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-soft" aria-label="Record return form">
      <div><h2 className="text-lg font-semibold">Record Return</h2><p className="mt-1 text-sm text-slate-600">Enter only the quantity physically received. Partial returns carry forward; any excess is recorded without creating a credit.</p></div>
      <label className="block max-w-sm text-sm font-medium">Quantity physically received<input aria-label="Quantity physically received" required type="number" min="0" step={quantityPrecision ? `0.${'0'.repeat(quantityPrecision - 1)}1` : '1'} inputMode="decimal" value={quantityReceived} disabled={!intentLoaded || Boolean(operationId) || returnPending} onChange={(event) => setQuantityReceived(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5" /></label>
      {quantityReceived && receivedMicros == null ? <p role="alert" className="text-sm text-rose-700">Enter a valid positive quantity with no more than {quantityPrecision} decimal places.</p> : null}
      {receivedMicros != null && receivedMicros <= 0n ? <p role="alert" className="text-sm text-rose-700">Quantity received must be greater than zero.</p> : null}
      {receiptPreview ? <div className="rounded-xl bg-slate-50 p-4 text-sm"><p>Applied to outstanding: <strong>{formatMicros(receiptPreview.applied)} {account.returned_quantity_unit}</strong></p><p className="mt-1">Outstanding after return: <strong>{formatMicros(receiptPreview.balanceAfter)} {account.returned_quantity_unit}</strong></p>{receiptPreview.excess > 0n ? <p className="mt-1 text-slate-600">Extra received: {formatMicros(receiptPreview.excess)} {account.returned_quantity_unit}; no credit is created.</p> : null}</div> : null}
      {returnError ? <p role="alert" className="text-sm text-rose-700">{returnError}</p> : null}
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={!intentLoaded || returnPending || intentBlocked || receivedMicros == null || receivedMicros <= 0n} className="rounded-xl bg-sidrah-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{returnPending ? 'Saving...' : operationId ? 'Retry same return' : 'Confirm and save return'}</button>{!operationId ? <button type="button" disabled={returnPending} onClick={() => { setReturnOpen(false); setQuantityReceived(''); }} className="rounded-xl border px-4 py-2.5 text-sm font-semibold">Cancel</button> : null}</div>
    </form> : null}

    <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
      <div className="border-b p-5"><h2 className="text-lg font-semibold">Transaction history</h2><p className="mt-1 text-sm text-slate-500">Containers supplied, containers returned and the resulting outstanding balance.</p></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Activity</th><th className="px-4 py-3">Quantity</th><th className="px-4 py-3">Outstanding balance</th><th className="px-4 py-3">Administrator</th></tr></thead><tbody>
        {rows.map((row: any) => {
          const eligible = ['obligation', 'historical_obligation', 'receipt', 'historical_receipt'].includes(String(row.transaction_type));
          const correctionOpen = correctionTransactionId === row.transaction_id;
          return <Fragment key={row.transaction_id}>
            <tr className="border-t border-slate-100"><td className="whitespace-nowrap px-4 py-3">{new Date(row.occurred_at).toLocaleString()}</td><td className="px-4 py-3">{activityLabel(row)}{row.transaction_type === 'correction' && row.related_transaction_id ? <span className="mt-1 block text-xs text-slate-500">Corrected transaction {row.related_transaction_id}: {formatReturnableQuantity(row.related_transaction_type === 'receipt' || row.related_transaction_type === 'historical_receipt' ? row.related_actual_received_quantity ?? row.related_source_quantity : row.related_source_quantity, quantityPrecision)} → {formatReturnableQuantity(row.source_quantity, quantityPrecision)}</span> : null}{row.has_correction ? <span className="mt-1 block text-xs text-slate-500">A correction is recorded below in the audit history.</span> : null}</td><td className="px-4 py-3">{formatReturnableQuantity(activityQuantity(row), quantityPrecision)} {account.returned_quantity_unit}</td><td className="px-4 py-3 font-medium">{formatReturnableQuantity(row.balance_after, quantityPrecision)} {account.returned_quantity_unit}</td><td className="px-4 py-3">{row.actor_name ?? 'System'}{canManageAdjustments.data && eligible && !row.has_correction && !row.has_reversal ? <button type="button" onClick={() => setCorrectionTransactionId(correctionOpen ? '' : row.transaction_id)} className="mt-1 block text-left text-xs font-semibold text-sidrah-700 hover:underline">{correctionOpen ? 'Close correction' : 'Correct transaction'}</button> : null}</td></tr>
            {correctionOpen ? <tr className="border-t border-slate-100"><td colSpan={5} className="p-3"><ReturnableTransactionCorrection vendorId={vendorId} schemeId={schemeId} row={row} precision={quantityPrecision} unit={account.returned_quantity_unit} onComplete={() => setCorrectionTransactionId('')} /></td></tr> : null}
          </Fragment>;
        })}
      </tbody></table></div>
      {rows.length === 0 ? <p className="p-8 text-center text-slate-500">No transactions recorded.</p> : null}
      <div className="flex items-center justify-between border-t px-4 py-3 text-sm"><span>{data.total} transactions</span><div className="flex items-center gap-2"><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span>{page}/{totalPages}</span><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>Next</button></div></div>
    </section>
  </div>;
}
