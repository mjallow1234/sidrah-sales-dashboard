'use client';

import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { useProductsQuery, useVendorsQuery, useVendorInventoryQuery, useVendorBalanceQuery, useTransferStockMutation, useRetrieveStockMutation, useResolveVendorInventoryValuationMutation, useProductObligationsQuery, useVendorProductFinancialsQuery } from '@/lib/hooks/queries';
import { Button } from '@/components/ui/button';

export default function AdminStockPage() {
  const { data: vendors } = useVendorsQuery();
  const { data: products } = useProductsQuery();
  const transferMutation = useTransferStockMutation();
  const retrieveMutation = useRetrieveStockMutation();
  const valuationMutation = useResolveVendorInventoryValuationMutation();
  const [mode, setMode] = useState<'transfer' | 'retrieval'>('transfer');
  const [sourceVendorId, setSourceVendorId] = useState('');
  const [destinationVendorId, setDestinationVendorId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState(0);
  const [notes, setNotes] = useState('');
  const [selectedAllocations, setSelectedAllocations] = useState<Record<string, number>>({});
  const [manualRetrievalOverride, setManualRetrievalOverride] = useState(false);
  const [paymentDisposition, setPaymentDisposition] = useState<'reallocate' | 'credit' | 'refund' | null>(null);
  const [dispositionAllocations, setDispositionAllocations] = useState<Record<string, string>>({});
  const [refundPaymentMethod, setRefundPaymentMethod] = useState('');
  const [refundReference, setRefundReference] = useState('');
  const [refundDate, setRefundDate] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [valuationVendorId, setValuationVendorId] = useState('');
  const [valuationProductId, setValuationProductId] = useState('');
  const [approvedUnitValue, setApprovedUnitValue] = useState('');
  const [valuationReason, setValuationReason] = useState('');
  const [valuationMessage, setValuationMessage] = useState<string | null>(null);
  const isTransfer = mode === 'transfer';
  const { data: valuationInventory } = useVendorInventoryQuery(valuationVendorId);
  const { data: productFinancials } = useVendorProductFinancialsQuery(vendorId, Boolean(vendorId && !isTransfer));

  const productOptions = products ?? [];
  const vendorOptions = vendors ?? [];
  const selectedValuationInventory = valuationInventory?.find((row) => row.product_id === valuationProductId);
  const obligationVendorId = isTransfer ? sourceVendorId : vendorId;
  const { data: obligations } = useProductObligationsQuery(obligationVendorId, productId, Boolean(obligationVendorId && productId));
  const { data: selectedVendorBalance } = useVendorBalanceQuery(vendorId);
  const selectedVendorInventory = useVendorInventoryQuery(vendorId).data?.find((row) => row.product_id === productId);
  const entirelyUnpaid = (obligations ?? []).reduce((sum, row) => sum + row.entirely_unpaid_quantity, 0);
  const partiallyPaid = (obligations ?? []).reduce((sum, row) => sum + row.partially_paid_units, 0);
  const fullyPaid = (obligations ?? []).reduce((sum, row) => sum + row.fully_paid_units, 0);
  const totalAvailableQuantity = (obligations ?? []).reduce((sum, row) => sum + row.available_quantity, 0);
  const selectedAllocationTotal = Object.values(selectedAllocations).reduce((sum, value) => sum + (Number(value) || 0), 0);
  const retrievalUnitValue = obligations?.find((row) => row.original_unit_price)?.original_unit_price ?? selectedVendorInventory?.average_unit_value ?? '0';
  const quantityPreviewValid = quantity > 0 && quantity <= totalAvailableQuantity && (!manualRetrievalOverride || selectedAllocationTotal === quantity);
  const expectedBalanceAfterRetrieval = selectedVendorBalance && quantityPreviewValid ? Number(selectedVendorBalance.balance_owed) - (quantity * Number(retrievalUnitValue || 0)) : null;
  const affectedRecoveredAmount = useMemo(() => {
    if (isTransfer || !manualRetrievalOverride || !obligations?.length) return 0;
    return Object.entries(selectedAllocations).reduce((total, [obligationId, selected]) => {
      const row = obligations.find((item) => item.obligation_id === obligationId);
      const selectedQuantity = Number(selected) || 0;
      if (!row || selectedQuantity <= row.entirely_unpaid_quantity) return total;
      return total + Number(row.partially_recovered_amount ?? 0);
    }, 0);
  }, [isTransfer, manualRetrievalOverride, obligations, selectedAllocations]);
  const dispositionAllocationTotal = Object.values(dispositionAllocations).reduce((sum, value) => sum + (Number(value) || 0), 0);
  const dispositionPreview = useMemo(() => {
    if (!selectedVendorBalance || affectedRecoveredAmount <= 0) return null;
    const netChargeable = Number(selectedVendorBalance.total_expected_cash) - (quantity * Number(retrievalUnitValue || 0));
    const grossOutstanding = Number(selectedVendorBalance.balance_owed) - (quantity * Number(retrievalUnitValue || 0)) + affectedRecoveredAmount;
    const netBalanceBeforeRefund = Number(selectedVendorBalance.balance_owed) - (quantity * Number(retrievalUnitValue || 0));
    return { netChargeable, grossOutstanding, netBalanceBeforeRefund, refundBalance: grossOutstanding };
  }, [selectedVendorBalance, affectedRecoveredAmount, quantity, retrievalUnitValue]);
  const dispositionValid = affectedRecoveredAmount <= 0 || Boolean(
    paymentDisposition && notes.trim() &&
    (paymentDisposition === 'credit' ||
      (paymentDisposition === 'reallocate' && Math.abs(dispositionAllocationTotal - affectedRecoveredAmount) <= 0.001) ||
      (paymentDisposition === 'refund' && refundPaymentMethod.trim() && refundReference.trim() && refundDate))
  );

  useEffect(() => {
    setSelectedAllocations({});
    setManualRetrievalOverride(false);
    setPaymentDisposition(null);
    setDispositionAllocations({});
    setRefundPaymentMethod('');
    setRefundReference('');
    setRefundDate('');
  }, [obligationVendorId, productId]);

  function resetForm() {
    setSourceVendorId('');
    setDestinationVendorId('');
    setVendorId('');
    setProductId('');
    setQuantity(0);
    setNotes('');
    setSelectedAllocations({});
    setManualRetrievalOverride(false);
    setPaymentDisposition(null);
    setDispositionAllocations({});
    setRefundPaymentMethod('');
    setRefundReference('');
    setRefundDate('');
    setMessage(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!productId) {
      setMessage('Product is required.');
      return;
    }
    if (quantity <= 0) {
      setMessage('Quantity must be greater than zero.');
      return;
    }
    if (isTransfer) {
      if (!sourceVendorId || !destinationVendorId) {
        setMessage('Source and destination vendors are required.');
        return;
      }
      if (sourceVendorId === destinationVendorId) {
        setMessage('Source and destination must differ.');
        return;
      }
      const obligation_allocations = Object.entries(selectedAllocations).filter(([, amount]) => amount > 0).map(([obligation_id, amount]) => ({ obligation_id, quantity: amount }));
      if (obligations?.length && obligation_allocations.reduce((sum, item) => sum + item.quantity, 0) !== quantity) {
        setMessage('Selected obligation quantities must equal the transfer quantity.');
        return;
      }

      transferMutation.mutate(
        {
          source_vendor_id: sourceVendorId,
          destination_vendor_id: destinationVendorId,
          product_id: productId,
          quantity,
          notes: notes.trim() || undefined,
          obligation_allocations,
        },
        {
          onSuccess: () => {
            setMessage('Stock transfer completed successfully.');
            resetForm();
          },
          onError: (error) => {
            setMessage(error.message);
          },
        }
      );
    } else {
      if (!vendorId) {
        setMessage('Vendor is required.');
        return;
      }
      if (obligations?.length && quantity > totalAvailableQuantity) {
        setMessage(`Quantity cannot exceed the ${totalAvailableQuantity} units currently available for this product.`);
        return;
      }
      const obligation_allocations = Object.entries(selectedAllocations).filter(([, amount]) => amount > 0).map(([obligation_id, amount]) => ({ obligation_id, quantity: amount }));
      if (manualRetrievalOverride && obligations?.length && obligation_allocations.reduce((sum, item) => sum + item.quantity, 0) !== quantity) {
        setMessage('Selected obligation quantities must equal the retrieval quantity.');
        return;
      }
      if (obligation_allocations.length > 0 && !notes.trim()) {
        setMessage('A documented reason is required for a manual retrieval override.');
        return;
      }
      if (affectedRecoveredAmount > 0) {
        if (!paymentDisposition) {
          setMessage('Choose how to handle the previously recovered payment before confirming.');
          return;
        }
        if (!notes.trim()) {
          setMessage('A documented reason is required for the payment disposition.');
          return;
        }
        if (paymentDisposition === 'reallocate' && Math.abs(dispositionAllocationTotal - affectedRecoveredAmount) > 0.001) {
          setMessage(`Reallocation must equal GMD ${affectedRecoveredAmount.toLocaleString()}.`);
          return;
        }
        if (paymentDisposition === 'refund' && (!refundPaymentMethod || !refundReference.trim() || !refundDate)) {
          setMessage('Refund method, reference and date are required.');
          return;
        }
      }

      retrieveMutation.mutate(
        {
          vendor_id: vendorId,
          product_id: productId,
          quantity,
          notes: notes.trim() || undefined,
          obligation_allocations,
          manual_obligation_override: manualRetrievalOverride || obligation_allocations.length > 0,
          payment_disposition: paymentDisposition ?? undefined,
          payment_disposition_amount: affectedRecoveredAmount > 0 ? affectedRecoveredAmount.toFixed(2) : undefined,
          payment_disposition_allocations: paymentDisposition === 'reallocate'
            ? Object.entries(dispositionAllocations).filter(([, amount]) => Number(amount) > 0).map(([product_id, amount]) => ({ product_id, amount: Number(amount).toFixed(2) }))
            : undefined,
          refund_payment_method: paymentDisposition === 'refund' ? refundPaymentMethod : undefined,
          refund_reference: paymentDisposition === 'refund' ? refundReference.trim() : undefined,
          refund_date: paymentDisposition === 'refund' ? refundDate : undefined,
        },
        {
          onSuccess: () => {
            setMessage('Stock retrieval completed successfully.');
            resetForm();
          },
          onError: (error) => {
            setMessage(error.message);
          },
        }
      );
    }
  }

  function handleValuationSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValuationMessage(null);
    if (!valuationVendorId || !valuationProductId) {
      setValuationMessage('Vendor and product are required.');
      return;
    }
    if (!approvedUnitValue || !Number.isFinite(Number(approvedUnitValue)) || Number(approvedUnitValue) <= 0) {
      setValuationMessage('Approved unit valuation must be greater than zero.');
      return;
    }
    if (!valuationReason.trim()) {
      setValuationMessage('Reason is required.');
      return;
    }
    valuationMutation.mutate(
      {
        vendor_id: valuationVendorId,
        product_id: valuationProductId,
        approved_unit_value: Number(approvedUnitValue),
        reason: valuationReason.trim(),
      },
      {
        onSuccess: () => {
          setValuationMessage('Vendor stock valuation resolved successfully.');
          setApprovedUnitValue('');
          setValuationReason('');
        },
        onError: (error) => setValuationMessage(error.message),
      },
    );
  }

  return (
    <main className="px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Admin stock movement</p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-900">Transfer or retrieve stock</h1>
          <p className="mt-2 text-sm text-slate-600">Use this page to move stock between vendors or retrieve stock from a vendor.</p>
        </section>

        <section className="rounded-3xl border border-amber-200 bg-amber-50 p-6 shadow-soft">
          <p className="text-sm uppercase tracking-[0.22em] text-amber-700">Stock valuation resolution</p>
          <h2 className="mt-2 text-xl font-semibold text-slate-900">Resolve unvalued vendor stock</h2>
          <p className="mt-2 text-sm text-slate-700">Valuation resolution changes the stock valuation only. It does not change the vendor balance.</p>
          <form className="mt-5 space-y-4" onSubmit={handleValuationSubmit}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm text-slate-700">
                Vendor
                <select value={valuationVendorId} onChange={(event) => { setValuationVendorId(event.target.value); setValuationProductId(''); }} className="mt-2 w-full rounded-3xl border border-amber-200 bg-white px-4 py-3 outline-none">
                  <option value="">Select vendor</option>
                  {vendorOptions.map((vendor) => <option key={vendor.vendor_id} value={vendor.vendor_id}>{vendor.vendor_name} ({vendor.vendor_id}{vendor.secondary_vendor_id ? ` · ${vendor.secondary_vendor_id}` : ''})</option>)}
                </select>
              </label>
              <label className="block text-sm text-slate-700">
                Product
                <select value={valuationProductId} onChange={(event) => setValuationProductId(event.target.value)} className="mt-2 w-full rounded-3xl border border-amber-200 bg-white px-4 py-3 outline-none">
                  <option value="">Select product</option>
                  {(valuationInventory ?? []).map((row) => <option key={row.product_id} value={row.product_id}>{productOptions.find((product) => product.product_id === row.product_id)?.product_name ?? row.product_id}</option>)}
                </select>
              </label>
            </div>
            {selectedValuationInventory ? <p className="text-sm text-slate-700">Current stock: <strong>{selectedValuationInventory.current_stock}</strong> · Current valuation: <strong>GMD {selectedValuationInventory.average_unit_value.toLocaleString()}</strong></p> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm text-slate-700">Approved unit valuation<input type="number" min="0.01" step="0.01" value={approvedUnitValue} onChange={(event) => setApprovedUnitValue(event.target.value)} className="mt-2 w-full rounded-3xl border border-amber-200 bg-white px-4 py-3 outline-none" /></label>
              <label className="block text-sm text-slate-700">Reason<textarea value={valuationReason} onChange={(event) => setValuationReason(event.target.value)} rows={2} className="mt-2 w-full rounded-3xl border border-amber-200 bg-white px-4 py-3 outline-none" /></label>
            </div>
            {valuationMessage ? <p className="text-sm text-rose-700">{valuationMessage}</p> : null}
            <Button type="submit" disabled={valuationMutation.isPending}>{valuationMutation.isPending ? 'Resolving…' : 'Resolve valuation'}</Button>
          </form>
        </section>

        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={`rounded-3xl px-4 py-2 text-sm font-semibold ${isTransfer ? 'bg-sidrah-500 text-white' : 'bg-slate-100 text-slate-700'}`}
              onClick={() => {
                setMode('transfer');
                resetForm();
              }}
            >
              Transfer stock
            </button>
            <button
              type="button"
              className={`rounded-3xl px-4 py-2 text-sm font-semibold ${!isTransfer ? 'bg-sidrah-500 text-white' : 'bg-slate-100 text-slate-700'}`}
              onClick={() => {
                setMode('retrieval');
                resetForm();
              }}
            >
              Retrieve stock
            </button>
          </div>

          <form className="mt-6 space-y-5" onSubmit={handleSubmit}>
            {isTransfer ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm text-slate-700">
                  Source vendor
                  <select
                    value={sourceVendorId}
                    onChange={(event) => setSourceVendorId(event.target.value)}
                    className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                  >
                    <option value="">Select source vendor</option>
                    {vendorOptions.map((vendor) => (
                      <option key={vendor.vendor_id} value={vendor.vendor_id}>
                        {vendor.vendor_name} ({vendor.vendor_id}{vendor.secondary_vendor_id ? ` · ${vendor.secondary_vendor_id}` : ''})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm text-slate-700">
                  Destination vendor
                  <select
                    value={destinationVendorId}
                    onChange={(event) => setDestinationVendorId(event.target.value)}
                    className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                  >
                    <option value="">Select destination vendor</option>
                    {vendorOptions.map((vendor) => (
                      <option key={vendor.vendor_id} value={vendor.vendor_id}>
                        {vendor.vendor_name} ({vendor.vendor_id}{vendor.secondary_vendor_id ? ` · ${vendor.secondary_vendor_id}` : ''})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : (
              <label className="block text-sm text-slate-700">
                Vendor
                <select
                  value={vendorId}
                  onChange={(event) => setVendorId(event.target.value)}
                  className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                >
                  <option value="">Select vendor</option>
                  {vendorOptions.map((vendor) => (
                    <option key={vendor.vendor_id} value={vendor.vendor_id}>
                      {vendor.vendor_name} ({vendor.vendor_id}{vendor.secondary_vendor_id ? ` · ${vendor.secondary_vendor_id}` : ''})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm text-slate-700">
                Product
                <select
                  value={productId}
                  onChange={(event) => setProductId(event.target.value)}
                  className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                >
                  <option value="">Select product</option>
                  {productOptions.map((product) => (
                    <option key={product.product_id} value={product.product_id}>
                      {product.product_name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm text-slate-700">
                Quantity
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(event) => setQuantity(Number(event.target.value))}
                  className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                />
              </label>
            </div>

            {!isTransfer && obligations?.length ? (
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
                <h2 className="font-semibold text-slate-900">Automatic FIFO retrieval</h2>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <p><span className="block text-xs text-slate-500">Requested quantity</span><strong>{quantity || 0}</strong></p>
                  <p><span className="block text-xs text-slate-500">Entirely unpaid units available</span><strong>{entirelyUnpaid}</strong></p>
                  <p><span className="block text-xs text-slate-500">Partially paid units</span><strong>{partiallyPaid}</strong></p>
                  <p><span className="block text-xs text-slate-500">Fully paid units</span><strong>{fullyPaid}</strong></p>
                  <p><span className="block text-xs text-slate-500">Original retrieval valuation</span><strong>GMD {Number(retrievalUnitValue || 0).toLocaleString()} per unit</strong></p>
                  <p><span className="block text-xs text-slate-500">Current vendor outstanding</span><strong>{selectedVendorBalance ? `GMD ${Number(selectedVendorBalance.balance_owed).toLocaleString()}` : 'Loading…'}</strong></p>
                  <p><span className="block text-xs text-slate-500">Expected balance after retrieval</span><strong>{expectedBalanceAfterRetrieval == null ? 'Unavailable until quantity and allocation are valid' : `GMD ${Math.max(0, expectedBalanceAfterRetrieval).toLocaleString()}`}</strong></p>
                </div>
                <label className="mt-4 flex items-start gap-2 text-xs text-slate-600"><input type="checkbox" checked={manualRetrievalOverride} onChange={(event) => setManualRetrievalOverride(event.target.checked)} className="mt-0.5" /> Use administrative override and select specific obligations</label>
              </section>
            ) : null}

            {obligations?.length && (isTransfer || manualRetrievalOverride) ? (
              <fieldset className="rounded-2xl border border-sidrah-200 bg-sidrah-50 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-800">{isTransfer ? 'Select stock obligations for transfer' : 'Administrative retrieval override'}</legend>
                <p className="mt-1 text-xs text-slate-600">Select quantities using the supply date, price and payment status. The selected quantities must equal the movement quantity.</p>
                <div className="mt-3 space-y-2">
                  {obligations.map((obligation) => (
                    <label key={obligation.obligation_id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white p-3 text-sm">
                      <input type="number" min={0} max={obligation.available_quantity} value={selectedAllocations[obligation.obligation_id] ?? 0} onChange={(event) => setSelectedAllocations((current) => ({ ...current, [obligation.obligation_id]: Math.max(0, Math.min(obligation.available_quantity, Number(event.target.value) || 0)) }))} className="w-24 rounded-xl border border-slate-200 px-3 py-2" />
                      <span className="min-w-0 flex-1"><strong>{new Date(obligation.supplied_at).toLocaleDateString()} · {obligation.source_reference}</strong><br /><span className="text-xs text-slate-500">Supplied {obligation.supplied_quantity} · Remaining {obligation.available_quantity} · GMD {obligation.original_unit_price} per unit · {obligation.entirely_unpaid_quantity} entirely unpaid · {obligation.partially_paid_units} partially paid · {obligation.fully_paid_units} fully paid</span></span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}

            {!isTransfer && affectedRecoveredAmount > 0 && dispositionPreview ? (
              <section className="rounded-2xl border border-rose-200 bg-rose-50 p-4" aria-labelledby="previously-recovered-payment">
                <h2 id="previously-recovered-payment" className="font-semibold text-slate-900">Previously Recovered Payment</h2>
                <p className="mt-1 text-sm text-slate-700">This retrieval affects <strong>GMD {affectedRecoveredAmount.toLocaleString()}</strong> already recovered from the selected partially paid stock. Choose one disposition before confirming.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  {(['reallocate', 'credit', 'refund'] as const).map((option) => (
                    <button key={option} type="button" aria-pressed={paymentDisposition === option} onClick={() => setPaymentDisposition(option)} className={`rounded-2xl border p-3 text-left text-sm ${paymentDisposition === option ? 'border-sidrah-500 bg-white ring-2 ring-sidrah-200' : 'border-slate-200 bg-white'}`}>
                      <strong>{option === 'reallocate' ? 'Reallocate payment' : option === 'credit' ? 'Retain as vendor credit' : 'Refund vendor'}</strong>
                      <span className="mt-1 block text-xs text-slate-600">{option === 'reallocate' ? 'Apply it to another outstanding product.' : option === 'credit' ? 'Keep it available for a future authorized allocation.' : 'Record the refund details; selection is not proof of payment.'}</span>
                    </button>
                  ))}
                </div>

                {paymentDisposition === 'reallocate' ? (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
                    <p className="text-sm font-semibold text-slate-900">Outstanding products in this vendor account</p>
                    <div className="mt-2 space-y-2">
                      {(productFinancials?.products ?? []).filter((row: any) => row.product_id !== productId && Number(row.outstanding_value ?? 0) > 0).map((row: any) => (
                        <label key={row.product_id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                          <span className="min-w-0 flex-1"><strong>{row.product_name ?? row.product_id}</strong><span className="block text-xs text-slate-600">Outstanding GMD {Number(row.outstanding_value).toLocaleString()}</span></span>
                          <input aria-label={`Reallocate to ${row.product_name ?? row.product_id}`} inputMode="decimal" type="number" min="0" step="0.01" value={dispositionAllocations[row.product_id] ?? ''} onChange={(event) => setDispositionAllocations((current) => ({ ...current, [row.product_id]: event.target.value }))} className="w-32 rounded-xl border border-slate-200 px-3 py-2" placeholder="Amount" />
                        </label>
                      ))}
                    </div>
                    <p className="mt-2 text-xs text-slate-600">Allocated here: GMD {dispositionAllocationTotal.toLocaleString()} of GMD {affectedRecoveredAmount.toLocaleString()}.</p>
                  </div>
                ) : null}

                {paymentDisposition === 'refund' ? (
                  <div className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-3">
                    <label className="text-sm text-slate-700">Payment method<input required value={refundPaymentMethod} onChange={(event) => setRefundPaymentMethod(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" placeholder="Cash, bank, mobile money" /></label>
                    <label className="text-sm text-slate-700">Reference<input required value={refundReference} onChange={(event) => setRefundReference(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" placeholder="Refund reference" /></label>
                    <label className="text-sm text-slate-700">Refund date<input required type="date" value={refundDate} onChange={(event) => setRefundDate(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
                    <p className="text-xs text-slate-600 sm:col-span-3">GMD {affectedRecoveredAmount.toLocaleString()} will be recorded as refunded. The record is evidence of the authorized refund, not automatic proof that money was returned.</p>
                  </div>
                ) : null}

                <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <p><span className="block text-xs text-slate-500">Net chargeable value</span><strong>GMD {dispositionPreview.netChargeable.toLocaleString()}</strong></p>
                  <p><span className="block text-xs text-slate-500">{paymentDisposition === 'reallocate' ? 'Vendor outstanding' : 'Gross outstanding obligations'}</span><strong>GMD {(paymentDisposition === 'reallocate' ? dispositionPreview.netBalanceBeforeRefund : dispositionPreview.grossOutstanding).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></p>
                  <p><span className="block text-xs text-slate-500">{paymentDisposition === 'credit' ? 'Available vendor credit' : paymentDisposition === 'refund' ? 'Refund recorded' : 'Allocated recovered payments'}</span><strong>GMD {(paymentDisposition === 'credit' || paymentDisposition === 'refund' ? affectedRecoveredAmount : Number(selectedVendorBalance?.cash_collected ?? 0)).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></p>
                  <p><span className="block text-xs text-slate-500">{paymentDisposition === 'refund' ? 'Vendor balance after refund' : 'Net vendor balance'}</span><strong>GMD {(paymentDisposition === 'refund' ? dispositionPreview.refundBalance : dispositionPreview.netBalanceBeforeRefund).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></p>
                </div>
                <p className="mt-3 text-xs text-slate-600">A documented reason is required below. No option is selected by default.</p>
              </section>
            ) : null}

            <label className="block text-sm text-slate-700">
              Notes
              <textarea
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
                rows={4}
              />
            </label>

            {message ? <p className="text-sm text-slate-700">{message}</p> : null}
            {transferMutation.isError || retrieveMutation.isError ? (
              <p className="text-sm text-rose-600">{(transferMutation.error || retrieveMutation.error)?.message}</p>
            ) : null}

            <Button type="submit" className="w-full" disabled={transferMutation.isPending || retrieveMutation.isPending || (!isTransfer && !dispositionValid)}>
              {transferMutation.isPending || retrieveMutation.isPending ? 'Processing…' : isTransfer ? 'Transfer stock' : 'Retrieve stock'}
            </Button>
          </form>
        </section>
      </div>
    </main>
  );
}
