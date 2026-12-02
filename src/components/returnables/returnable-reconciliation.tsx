'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { approveReturnablePreview, createReturnablePreview, getReturnableReconciliationBatch, getReturnableReconciliationBatches } from '@/lib/api/returnables';
import { useReturnableSchemesQuery, useReturnableSchemeVersionsQuery } from '@/lib/hooks/queries';
import { formatReturnableQuantity } from '@/lib/returnableQuantityFormat.mjs';

export function ReturnableReconciliation() {
  const client = useQueryClient();
  const schemesQuery = useReturnableSchemesQuery(true);
  const schemes = schemesQuery.data ?? [];
  const [schemeId, setSchemeId] = useState('');
  const selected = useMemo(() => schemes.find((scheme) => scheme.scheme_id === schemeId), [schemes, schemeId]);
  const versionsQuery = useReturnableSchemeVersionsQuery(schemeId, Boolean(schemeId));
  const versions = versionsQuery.data ?? [];
  const [versionId, setVersionId] = useState('');
  const effectiveVersionId = versionId || selected?.current_version?.scheme_version_id || '';
  const [reason, setReason] = useState('');
  const [includeLegacy, setIncludeLegacy] = useState(false);
  const [acknowledgeExceptions, setAcknowledgeExceptions] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [page, setPage] = useState(1);
  const [batches, setBatches] = useState<any[]>([]);
  const [batchPage, setBatchPage] = useState(1);
  const [batchTotal, setBatchTotal] = useState(0);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const pageSize = 50;

  async function refreshBatches(targetPage = batchPage) {
    setLoadingBatches(true);
    try { const result = await getReturnableReconciliationBatches(targetPage); setBatches(result.items); setBatchTotal(result.total); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoadingBatches(false); }
  }
  useEffect(() => { void refreshBatches(1); }, []);

  const runPreview = async () => {
    if (!schemeId || !effectiveVersionId) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await createReturnablePreview({ scheme_id: schemeId, scheme_version_id: effectiveVersionId, reason, include_legacy_returns: includeLegacy });
      setPreview(result); setPage(1); setAcknowledgeExceptions(false); setMessage('Preview saved. No balances were posted.');
      await refreshBatches(1); setBatchPage(1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const approve = async () => {
    if (!preview?.batch_id || reason.trim().length < 5) return;
    if (!window.confirm('Approve this reconciliation? This posts opening transactions and cannot be repeated.')) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await approveReturnablePreview(preview.batch_id, reason, acknowledgeExceptions);
      setMessage('Reconciliation approved and opening transactions posted.');
      setPreview({ ...preview, approved: true });
      await client.invalidateQueries({ queryKey: ['returnableAccounts'] });
      await refreshBatches();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const rows = preview?.items ?? [];
  const quantityPrecision = Number(preview?.scheme?.quantity_precision ?? preview?.quantity_precision ?? 6);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const batchPages = Math.max(1, Math.ceil(batchTotal / 25));

  return <div className="space-y-5">
    <section className="grid gap-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-soft lg:grid-cols-4">
      <label className="text-sm font-medium">Scheme<select value={schemeId} onChange={(e) => { setSchemeId(e.target.value); setVersionId(''); setPreview(null); }} className="mt-1 w-full rounded-xl border bg-white p-2.5"><option value="">Select a scheme</option>{schemes.map((scheme) => <option key={scheme.scheme_id} value={scheme.scheme_id}>{scheme.current_version?.scheme_name ?? scheme.scheme_id} {scheme.is_active ? '' : '(inactive)'}</option>)}</select></label>
      <label className="text-sm font-medium">Configuration version<select value={effectiveVersionId} onChange={(e) => { setVersionId(e.target.value); setPreview(null); }} className="mt-1 w-full rounded-xl border bg-white p-2.5"><option value="">Select a version</option>{versions.map((version: any) => <option key={version.scheme_version_id} value={version.scheme_version_id}>v{version.version_number} · {version.version_status}</option>)}</select></label>
      <label className="flex items-center gap-2 self-center text-sm"><input type="checkbox" checked={includeLegacy} onChange={(e) => { setIncludeLegacy(e.target.checked); setPreview(null); }} /> Include legacy Delivery Request returns for explicit review</label>
      <label className="text-sm font-medium">Review reason<textarea value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={2000} rows={2} className="mt-1 w-full rounded-xl border p-2.5" placeholder="Required to save/approve this review" /></label>
      <div className="lg:col-span-4"><Button type="button" disabled={busy || !schemeId || !effectiveVersionId || reason.trim().length < 5} onClick={runPreview}>{busy ? 'Working…' : 'Generate read-only preview'}</Button>{error ? <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p> : null}{message ? <p role="status" className="mt-2 text-sm text-emerald-700">{message}</p> : null}</div>
    </section>
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">Saved reconciliation reviews</h2><p className="text-sm text-slate-500">Open a prior preview or inspect its approval record.</p></div><button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => refreshBatches()} disabled={loadingBatches}>{loadingBatches ? 'Refreshing…' : 'Refresh'}</button></div>
      {loadingBatches ? <p className="mt-3 text-sm text-slate-500">Loading saved reviews…</p> : null}
      <div className="mt-3 space-y-2">{batches.map((batch) => <div key={batch.batch_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3"><div><div className="font-medium">{batch.scheme_name} · {batch.batch_id}</div><div className="mt-1 text-xs text-slate-500">{batch.batch_status} · {batch.source_record_count} source rows · {batch.exception_count} exceptions · created by {batch.created_by_name ?? 'Unknown'} on {new Date(batch.created_at).toLocaleString()}{batch.reviewed_by_name ? ` · reviewed by ${batch.reviewed_by_name}` : ''}</div></div><Button type="button" variant="secondary" onClick={async () => { setBusy(true); setError(''); try { const saved = await getReturnableReconciliationBatch(batch.batch_id); setPreview({ ...saved, approved: saved.batch_status === 'approved' }); setPage(1); setAcknowledgeExceptions(false); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } }}>View</Button></div>)}</div>
      {batches.length === 0 && !loadingBatches ? <p className="mt-3 text-sm text-slate-500">No saved reconciliation previews.</p> : null}
      <div className="mt-3 flex items-center justify-end gap-2 text-sm"><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={batchPage <= 1} onClick={() => { const p = batchPage - 1; setBatchPage(p); void refreshBatches(p); }}>Previous</button><span>{batchPage}/{batchPages}</span><button className="rounded border px-3 py-1.5 disabled:opacity-40" disabled={batchPage >= batchPages} onClick={() => { const p = batchPage + 1; setBatchPage(p); void refreshBatches(p); }}>Next</button></div>
    </section>
    {preview ? <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-semibold">Review preview {preview.batch_id ? `· ${preview.batch_id}` : ''}</h2><p className="mt-1 text-sm text-slate-500">{preview.items?.length ?? 0} source records · {preview.summary?.exceptions ?? 0} exceptions. Previewing does not update account balances.</p></div>{preview.batch_id && !preview.approved ? <Button type="button" disabled={busy || ((preview.summary?.exceptions ?? 0) > 0 && !acknowledgeExceptions)} onClick={approve}>Approve reviewed source transactions</Button> : null}</div>
      {(preview.summary?.exceptions ?? 0) > 0 ? <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><input type="checkbox" checked={acknowledgeExceptions} onChange={(e) => setAcknowledgeExceptions(e.target.checked)} className="mt-1" />I reviewed the flagged source rows and approve posting only the eligible rows shown without an exception. Flagged rows remain unposted for manual follow-up.</label> : null}
      <div className="overflow-x-auto rounded-2xl border"><table className="w-full min-w-[1000px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Source</th><th className="p-3">Date</th><th className="p-3">Vendor</th><th className="p-3">Product</th><th className="p-3">Source qty</th><th className="p-3">Proposed balance effect</th><th className="p-3">Exception</th></tr></thead><tbody>{visibleRows.map((item: any) => <tr key={item.source_key} className="border-t"><td className="p-3">{item.source_type} · {item.visit_id ?? item.delivery_id ?? item.source_key}</td><td className="p-3 whitespace-nowrap">{item.source_occurred_at ? new Date(item.source_occurred_at).toLocaleString() : 'Unknown'}</td><td className="p-3">{item.vendor_name ?? item.vendor_id ?? 'Missing vendor'}</td><td className="p-3">{item.product_name ?? item.product_id ?? '—'}</td><td className="p-3">{formatReturnableQuantity(item.source_quantity, quantityPrecision)}</td><td className="p-3">{formatReturnableQuantity(item.proposed_quantity, quantityPrecision)}{item.actual_receipt_quantity != null ? ` (received ${formatReturnableQuantity(item.actual_receipt_quantity, quantityPrecision)}, applied ${item.applied_quantity == null ? 'pending' : formatReturnableQuantity(item.applied_quantity, quantityPrecision)}, excess ${item.excess_quantity == null ? 'pending' : formatReturnableQuantity(item.excess_quantity, quantityPrecision)})` : ''}</td><td className="p-3 text-amber-800">{item.exception_code ? `${item.exception_code}: ${item.exception_detail ?? ''}` : '—'}</td></tr>)}</tbody></table></div>
      <div className="flex items-center justify-between text-sm"><span>Page {page} of {pages}</span><div className="flex gap-2"><button className="rounded-lg border px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button><button className="rounded-lg border px-3 py-1.5 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button></div></div>
      {preview.proposedBalances?.length ? <details><summary className="cursor-pointer font-medium">Proposed vendor balances ({preview.proposedBalances.length})</summary><div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{preview.proposedBalances.map((account: any) => <div key={account.vendor_id} className="rounded-lg bg-slate-50 p-2 text-sm">{account.vendor_id}: {formatReturnableQuantity(account.balance, quantityPrecision)} {preview.scheme?.returned_quantity_unit ?? preview.returned_quantity_unit ?? ''}</div>)}</div></details> : null}
    </section> : null}
  </div>;
}
