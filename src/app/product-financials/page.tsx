'use client';

import { useState } from 'react';

export default function ProductFinancialsPage() {
  const [vendorId, setVendorId] = useState('T8C-V1');
  const [rows, setRows] = useState<any[]>([]);
  const [message, setMessage] = useState('Enter a synthetic vendor ID and load the tracked product summary.');
  const [paymentId, setPaymentId] = useState('');
  const [allocationProductId, setAllocationProductId] = useState('');
  const [allocationAmount, setAllocationAmount] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [reason, setReason] = useState('');
  const [transferObligationId, setTransferObligationId] = useState('');
  const [transferFromAgent, setTransferFromAgent] = useState('');
  const [transferToAgent, setTransferToAgent] = useState('');
  const [transferValue, setTransferValue] = useState('');
  async function load() {
    setMessage('Loading…');
    const response = await fetch(`/api/product-financials/${encodeURIComponent(vendorId)}`);
    const result = await response.json();
    if (!response.ok) { setMessage(result.message ?? 'Unable to load product tracking.'); return; }
    setRows(result.data?.products ?? []); setMessage(`${result.data?.products?.length ?? 0} tracked product account(s). Unapplied: D ${result.data?.unappliedAmount ?? '0.00'}.`);
  }
  async function reallocate() {
    setMessage('Saving payment reallocation…');
    const response = await fetch('/api/product-financials/reallocate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payment_id: paymentId, operation_id: `UI-${Date.now()}`, allocations: allocationProductId && allocationAmount ? [{ productId: allocationProductId, amount: allocationAmount }] : [], refund_amount: refundAmount || undefined, reason }) });
    const result = await response.json();
    setMessage(response.ok ? `Payment updated. Reallocated D ${result.data.reallocated}; refunded D ${result.data.refunded}.` : result.message ?? 'Unable to update payment.');
  }
  async function transferAccountability() {
    setMessage('Saving accountability transfer…');
    const response = await fetch('/api/product-financials/accountability-transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ obligation_id: transferObligationId, from_agent_user_id: transferFromAgent || null, to_agent_user_id: transferToAgent, value_amount: transferValue, reason, operation_id: `UI-AT-${Date.now()}` }) });
    const result = await response.json();
    setMessage(response.ok ? 'Accountability transfer recorded without changing inventory or vendor debt.' : result.message ?? 'Unable to transfer accountability.');
  }
  return <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
    <div className="rounded-3xl bg-white p-5 shadow-soft">
      <p className="text-sm uppercase tracking-[0.2em] text-sidrah-500">Local administration</p>
      <h1 className="mt-2 text-2xl font-semibold text-slate-900">Product Financial Tracking</h1>
      <p className="mt-2 text-sm text-slate-600">Tracked obligations only. Existing vendor balances remain authoritative.</p>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <input value={vendorId} onChange={event => setVendorId(event.target.value)} className="min-w-0 flex-1 rounded-2xl border border-slate-200 px-4 py-3" placeholder="Vendor ID" />
        <button onClick={load} className="rounded-2xl bg-sidrah-500 px-5 py-3 font-medium text-white">Load summary</button>
      </div>
      <p className="mt-3 text-sm text-slate-500">{message}</p>
      <section className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <h2 className="font-semibold text-slate-900">Payment credit or refund</h2>
        <p className="mt-1 text-xs text-slate-600">Administrator action. Only available unallocated credit can be reallocated or refunded.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <input value={paymentId} onChange={event => setPaymentId(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Payment ID" />
          <input value={allocationProductId} onChange={event => setAllocationProductId(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Target product ID" />
          <input value={allocationAmount} onChange={event => setAllocationAmount(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Amount to reallocate" />
          <input value={refundAmount} onChange={event => setRefundAmount(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Refund amount" />
          <input value={reason} onChange={event => setReason(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2 sm:col-span-2" placeholder="Mandatory reason" />
        </div>
        <button onClick={reallocate} className="mt-3 rounded-2xl bg-amber-700 px-4 py-2 font-medium text-white">Apply payment correction</button>
      </section>
      <section className="mt-6 rounded-2xl border border-sidrah-200 bg-sidrah-50 p-4">
        <h2 className="font-semibold text-slate-900">Formal obligation accountability transfer</h2>
        <p className="mt-1 text-xs text-slate-600">Transfers ownership of remaining obligation value only; inventory and vendor debt are unchanged.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <input value={transferObligationId} onChange={event => setTransferObligationId(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Obligation ID" />
          <input value={transferFromAgent} onChange={event => setTransferFromAgent(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="From agent ID" />
          <input value={transferToAgent} onChange={event => setTransferToAgent(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="To agent ID" />
          <input value={transferValue} onChange={event => setTransferValue(event.target.value)} className="rounded-2xl border border-slate-200 px-3 py-2" placeholder="Remaining value" />
        </div>
        <button onClick={transferAccountability} className="mt-3 rounded-2xl bg-sidrah-700 px-4 py-2 font-medium text-white">Transfer accountability</button>
      </section>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {rows.map(row => <article key={row.product_id} className="rounded-2xl border border-slate-200 p-4">
          <h2 className="font-semibold text-slate-900">{row.product_name}</h2>
          <p className="mt-1 text-xs text-slate-500">{row.product_id}</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <div><dt className="text-slate-500">Chargeable quantity</dt><dd className="font-medium">{row.chargeable_quantity}</dd></div>
            <div><dt className="text-slate-500">Free quantity</dt><dd className="font-medium">{row.free_quantity}</dd></div>
            <div><dt className="text-slate-500">Supplied value</dt><dd className="font-medium">D {row.supplied_value}</dd></div>
            <div><dt className="text-slate-500">Recovered</dt><dd className="font-medium">D {row.allocated_payments ?? '0.00'}</dd></div>
            <div><dt className="text-slate-500">Fully paid units</dt><dd className="font-medium">{row.fully_paid_units ?? '0'}</dd></div>
            <div><dt className="text-slate-500">Partially paid units</dt><dd className="font-medium">{row.partially_paid_units ?? '0'}</dd></div>
            <div><dt className="text-slate-500">Accounted recovered</dt><dd className="font-medium">D {row.accounted_recovered_value ?? '0.00'}</dd></div>
            <div><dt className="text-slate-500">Fully accounted units</dt><dd className="font-medium">{row.fully_accounted_units ?? '0'}</dd></div>
            <div className="col-span-2"><dt className="text-slate-500">Outstanding</dt><dd className="font-semibold text-slate-900">D {row.outstanding_value ?? '0.00'}</dd></div>
          </dl>
        </article>)}
      </div>
    </div>
  </main>;
}
