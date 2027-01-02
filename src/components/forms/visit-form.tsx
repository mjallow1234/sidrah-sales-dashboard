'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { useAppStore } from '@/lib/store/useAppStore';
import { useAuthQuery, useCreateVisitMutation, useProductsQuery, useSalesRepsQuery, useVendorInventoryQuery, useVisitPaymentContextQuery } from '@/lib/hooks/queries';
import type { Vendor, Product, SalesRep } from '@/lib/types';

function getUtcDateOffset(offsetDays: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

const visitSchema = z.object({
  vendor_id: z.string().min(1, 'Vendor is required'),
  product_id: z.string().optional(),
  sales_rep_id: z.string().optional(),
  unit_price: z.number().min(0, 'Unit price must be 0 or more'),
  payment_method: z.string().min(1, 'Payment method is required'),
  cash_collected: z.number().min(0, 'Cash collected must be 0 or more'),
  cash_collection_date: z.string().optional(),
  stock_added: z.number().min(0, 'Stock added must be 0 or more'),
  notes: z.string().max(200).optional(),
});

interface VisitFormProps {
  vendors: Vendor[];
  initialVendorId?: string;
  returnTo?: string;
}

export function VisitForm({ vendors, initialVendorId, returnTo }: VisitFormProps) {
  const router = useRouter();
  const visitDraft = useAppStore((state) => state.visitDraft);
  const setVisitDraft = useAppStore((state) => state.setVisitDraft);
  const resetVisitDraft = useAppStore((state) => state.resetVisitDraft);
  const errorMessage = useAppStore((state) => state.errorMessage);
  const setErrorMessage = useAppStore((state) => state.setErrorMessage);
  const clientTransactionIdRef = useRef<string | null>(null);

  useEffect(() => {
    const preferredVendorId = initialVendorId && vendors.some((vendor) => vendor.vendor_id === initialVendorId)
      ? initialVendorId
      : vendors[0]?.vendor_id ?? '';
    if (preferredVendorId && (!visitDraft.vendor_id || (initialVendorId && visitDraft.vendor_id !== initialVendorId))) {
      resetVisitDraft(preferredVendorId);
    } else if (visitDraft.vendor_id && !vendors.some((vendor) => vendor.vendor_id === visitDraft.vendor_id)) {
      resetVisitDraft(preferredVendorId);
    }
  }, [vendors, resetVisitDraft, visitDraft.vendor_id, initialVendorId]);

  const authQuery = useAuthQuery();
  const authData = authQuery.data;
  const isAgent = authData?.valid && authData.role === 'agent';
  const agentCashDateMin = isAgent ? getUtcDateOffset(-1) : undefined;
  const agentCashDateMax = isAgent ? getUtcDateOffset(0) : undefined;
  const productQuery = useProductsQuery();
  const salesRepsQuery = useSalesRepsQuery();
  const vendorInventoryQuery = useVendorInventoryQuery(visitDraft.vendor_id);
  const paymentContextQuery = useVisitPaymentContextQuery(visitDraft.vendor_id);
  const vendorInventoryRecords = vendorInventoryQuery.data ?? [];
  const selectedVendorInventory = vendorInventoryRecords.find((record) => record.product_id === visitDraft.product_id);
  const openingStock = visitDraft.product_id ? selectedVendorInventory?.current_stock ?? 0 : vendorInventoryRecords.reduce((sum, record) => sum + Number(record.current_stock ?? 0), 0);
  const paymentProducts = paymentContextQuery.data?.products ?? [];
  const hasVendorInventory = vendorInventoryRecords.length > 0;
  const historicalDebtOutstanding = Number(paymentContextQuery.data?.historical_debt_outstanding ?? 0);
  const canRecordVisit = hasVendorInventory || paymentProducts.length > 0 || historicalDebtOutstanding > 0 || Boolean(visitDraft.restock_products?.length);
  const { mutate, status, isSuccess, isPending } = useCreateVisitMutation();
  const isError = status === 'error';
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [previewDraft, setPreviewDraft] = useState<Parameters<typeof mutate>['0'] | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [allowGeneralPayment, setAllowGeneralPayment] = useState(false);

  const products = productQuery.data ?? [];
  const salesReps: SalesRep[] = Array.isArray(salesRepsQuery.data)
    ? salesRepsQuery.data
    : Array.isArray((salesRepsQuery.data as any)?.items)
    ? (salesRepsQuery.data as any).items
    : [];

  const selectedVendor = vendors.find((vendor) => vendor.vendor_id === visitDraft.vendor_id);
  const selectedProduct = products.find((product) => product.product_id === visitDraft.product_id);
  const selectedSalesRep = salesReps.find((salesRep) => salesRep.sales_rep_id === visitDraft.sales_rep_id);
  const cashCollectors = paymentContextQuery.data?.cash_collectors ?? [];
  const selectedCashCollector = cashCollectors.find((collector) => collector.user_id === visitDraft.cash_collector_user_id);
  const selectedPaymentProduct = paymentProducts.find((product) => product.product_id === visitDraft.product_id);
  const selectedProductBalance = (paymentContextQuery.data?.product_balances ?? []).find((product) => product.product_id === visitDraft.product_id);
  const selectedOutstandingValue = selectedPaymentProduct ? Number(selectedPaymentProduct.outstanding_value) : null;
  const productCashEligible = Boolean(
    visitDraft.product_id
      && selectedPaymentProduct
      && Number.isFinite(selectedOutstandingValue)
      && (selectedOutstandingValue ?? 0) > 0,
  );
  const generalPaymentEligible = !visitDraft.product_id && allowGeneralPayment && historicalDebtOutstanding > 0;
  const explicitAllocations = (visitDraft.payment_allocations ?? []).filter((allocation) => Number(allocation.amount) > 0);
  const allocatedTotal = explicitAllocations.reduce((sum, allocation) => sum + Number(allocation.amount), 0);
  const unappliedPreview = Math.max(0, Number(visitDraft.cash_collected || 0) - allocatedTotal);
  const historicalDebtPortionPreview = Math.min(Number(visitDraft.cash_collected || 0), Math.max(0, historicalDebtOutstanding));
  const trackedDebtPortionPreview = Math.max(0, Number(visitDraft.cash_collected || 0) - historicalDebtPortionPreview);
  const restockRows = visitDraft.restock_products ?? [];
  const totalRestockQuantity = restockRows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
  const totalFreeQuantity = restockRows.reduce((sum, row) => sum + Number(row.free_quantity || 0), 0);
  const totalRestockValue = restockRows.reduce((sum, row) => {
    const product = products.find((item) => item.product_id === row.product_id);
    return sum + Math.max(0, Number(row.quantity || 0) - Number(row.free_quantity || 0)) * Number(product?.default_unit_price ?? 0);
  }, 0);
  const restockCashTotal = restockRows.reduce((sum, row) => sum + Number(row.cash_collected || 0), 0);
  const additionalCashTotal = Math.max(0, Number(visitDraft.cash_collected || 0) - restockCashTotal);
  const remainingSupplyValue = Math.max(0, totalRestockValue - restockCashTotal);
  const projectedVendorBalance = paymentContextQuery.data?.authoritative_balance == null
    ? null
    : Number(paymentContextQuery.data.authoritative_balance) + totalRestockValue - Number(visitDraft.cash_collected || 0);
  let additionalRestockPaymentCursor = additionalCashTotal;
  const restockPaymentPreview = restockRows.map((row) => {
    const product = products.find((item) => item.product_id === row.product_id);
    const value = Math.max(0, Number(row.quantity || 0) - Number(row.free_quantity || 0)) * Number(product?.default_unit_price ?? 0);
    const requestedCash = Math.min(value, Number(row.cash_collected || 0));
    const additionalCash = Math.min(Math.max(0, value - requestedCash), additionalRestockPaymentCursor);
    const amount = requestedCash + additionalCash;
    additionalRestockPaymentCursor = Math.max(0, additionalRestockPaymentCursor - additionalCash);
    return { product_id: row.product_id, product_name: product?.product_name ?? row.product_id, amount };
  }).filter((row) => row.amount > 0);
  const cashCollectionEnabled = !paymentContextQuery.isLoading && (productCashEligible || generalPaymentEligible || (restockRows.length > 0 && totalRestockValue > 0));
  const canAuthorizeFreeStock = authData?.valid && (authData.role === 'admin' || authData.role === 'supervisor' || authData.role === 'super_admin');

  useEffect(() => {
    setAllowGeneralPayment(false);
    if ((visitDraft.payment_allocations ?? []).length > 0 || previewDraft) {
      setVisitDraft({ payment_allocations: [] });
      setPreviewDraft(null);
      setIsPreviewOpen(false);
    }
  }, [visitDraft.vendor_id, visitDraft.product_id]);

  const selectedSalesRepName =
    selectedSalesRep?.name ??
    selectedVendor?.sales_rep_name ??
    (authData?.valid && authData.role === 'agent'
      ? authData.name ?? authData.display_name ?? authData.full_name ?? authData.username
      : undefined) ??
    visitDraft.sales_rep_id;

  useEffect(() => {
    if (authData?.valid && authData.role === 'agent' && authData.sales_rep_id && visitDraft.sales_rep_id !== authData.sales_rep_id) {
      setVisitDraft({ sales_rep_id: authData.sales_rep_id });
      return;
    }

    if (authData?.valid && authData.role === 'agent') {
      return;
    }

  }, [authData, salesReps, setVisitDraft, visitDraft.sales_rep_id]);

  useEffect(() => {
    if (authData?.valid && authData.role === 'agent') return;
    if (selectedVendor?.sales_rep_id && !visitDraft.sales_rep_id) setVisitDraft({ sales_rep_id: selectedVendor.sales_rep_id });
  }, [authData, selectedVendor?.vendor_id, selectedVendor?.sales_rep_id, setVisitDraft, visitDraft.sales_rep_id]);

  useEffect(() => {
    if (authData?.valid && authData.role === 'agent' && authData.userId && visitDraft.cash_collector_user_id !== authData.userId) {
      setVisitDraft({ cash_collector_user_id: authData.userId });
    }
  }, [authData, setVisitDraft, visitDraft.cash_collector_user_id]);

  useEffect(() => {
    if (isSuccess) {
      setSuccessMessage('Visit submitted successfully.');
    }
  }, [isSuccess]);

  function updateRestockRows(nextRows: typeof restockRows): void {
    const existingAdditionalCash = Math.max(0, Number(visitDraft.cash_collected || 0) - restockCashTotal);
    const nextRestockCash = nextRows.reduce((sum, row) => sum + Number(row.cash_collected || 0), 0);
    setVisitDraft({
      restock_products: nextRows,
      cash_collected: nextRestockCash + existingAdditionalCash,
      payment_allocations: [],
    });
    setPreviewDraft(null);
    setIsPreviewOpen(false);
  }

  function updateMainCashAmount(amount: number): void {
    setVisitDraft({ cash_collected: Math.max(restockCashTotal, amount), payment_allocations: [] });
    setPreviewDraft(null);
    setIsPreviewOpen(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (isPending) {
      return;
    }

    const result = visitSchema.safeParse(visitDraft);
    if (!result.success) {
      setErrorMessage(result.error.errors.map((item) => item.message).join(', '));
      return;
    }

    const salesRepIdToSubmit = authData?.valid && authData.role === 'agent'
      ? authData.sales_rep_id ?? ''
      : visitDraft.sales_rep_id || null;
    if (authData?.valid && authData.role === 'agent' && !authData.sales_rep_id) {
      setErrorMessage('Unable to determine your authenticated sales rep.');
      return;
    }
    if (authData?.valid && authData.role === 'agent' && !salesRepIdToSubmit) {
      setErrorMessage('Sales representative is required for agents.');
      return;
    }
    if (!salesRepIdToSubmit) {
      setErrorMessage('Select a sales representative before submitting this visit.');
      return;
    }
    if (restockRows.length > 0 && !visitDraft.restock_date) {
      setErrorMessage('Restock Date is required when restocking products.');
      return;
    }
    if (visitDraft.restock_date && visitDraft.restock_date > getUtcDateOffset(0)) {
      setErrorMessage('Restock Date cannot be in the future.');
      return;
    }
    if (visitDraft.cash_collected > 0 && !visitDraft.cash_collection_date) {
      setErrorMessage('Date Cash Was Collected is required for a positive cash collection.');
      return;
    }
    if (visitDraft.cash_collection_date && visitDraft.cash_collection_date > getUtcDateOffset(0)) {
      setErrorMessage('Date Cash Was Collected cannot be in the future.');
      return;
    }
    if (visitDraft.cash_collected > 0 && !visitDraft.cash_collector_user_id) {
      setErrorMessage('Select the person who physically collected the cash.');
      return;
    }
    if (visitDraft.cash_collected > 0 && !cashCollectionEnabled) {
      setErrorMessage('Select a product with an outstanding balance to record a cash collection.');
      return;
    }

    if (!clientTransactionIdRef.current) {
      clientTransactionIdRef.current = `${visitDraft.vendor_id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    if (explicitAllocations.length > 0) {
      if (visitDraft.cash_collected <= 0) {
        setErrorMessage('Enter cash collected before adding product allocations.');
        return;
      }
      if (allocatedTotal > visitDraft.cash_collected) {
        setErrorMessage('Product allocations cannot exceed total cash collected.');
        return;
      }
      for (const allocation of explicitAllocations) {
        const product = paymentProducts.find((row) => row.product_id === allocation.product_id);
        if (!product) {
          setErrorMessage('One selected product has no outstanding balance available for allocation.');
          return;
        }
        if (Number(allocation.amount) > Number(product.outstanding_value)) {
          setErrorMessage(`Allocation for ${product.product_name} exceeds its outstanding balance.`);
          return;
        }
      }
    }
    if (restockRows.some((row) => Number(row.quantity) <= 0)) {
      setErrorMessage('Each restock product must have a positive quantity.');
      return;
    }
    if (restockRows.some((row) => Number(row.free_quantity) > Number(row.quantity))) {
      setErrorMessage('Free quantity cannot exceed the restock quantity.');
      return;
    }
    if (restockRows.some((row) => Number(row.free_quantity) > 0 && !canAuthorizeFreeStock)) {
      setErrorMessage('Only an administrator or supervisor can record free stock.');
      return;
    }
    if (restockRows.some((row) => Number(row.free_quantity) > 0 && !row.free_reason.trim())) {
      setErrorMessage('Each free-stock line requires a documented reason.');
      return;
    }

    const draftPayload = {
      vendor_id: visitDraft.vendor_id,
      product_id: visitDraft.product_id || null,
      sales_rep_id: salesRepIdToSubmit,
      stock_added: totalRestockQuantity || visitDraft.stock_added,
      cash_collected: visitDraft.cash_collected,
      cash_collector_user_id: visitDraft.cash_collected > 0 ? visitDraft.cash_collector_user_id : null,
      cash_collection_date: visitDraft.cash_collected > 0 ? visitDraft.cash_collection_date : null,
      restock_date: restockRows.length > 0 ? visitDraft.restock_date : null,
      unit_price: visitDraft.unit_price,
      payment_method: visitDraft.payment_method,
      payment_reference: visitDraft.payment_reference,
      client_transaction_id: clientTransactionIdRef.current,
      notes: visitDraft.notes,
      payment_allocations: explicitAllocations,
      restock_products: restockRows,
    } as const;

    setPreviewDraft(draftPayload);
    setIsPreviewOpen(true);
  }

  function handleConfirmSubmit() {
    if (!previewDraft) {
      setErrorMessage('Unable to submit visit. Preview data is missing.');
      return;
    }

    mutate(previewDraft, {
      onSuccess: () => {
        clientTransactionIdRef.current = null;
        resetVisitDraft(visitDraft.vendor_id);
        setErrorMessage(null);
        setPreviewDraft(null);
        setIsPreviewOpen(false);
        if (returnTo) router.push(returnTo);
      },
      onError: (mutationError) => {
        setErrorMessage((mutationError as Error).message || 'Unable to save visit.');
      },
    });
  }

  function handleCancelPreview() {
    if (returnTo) {
      router.push(returnTo);
      return;
    }
    setIsPreviewOpen(false);
  }

  function handleEditFromPreview() {
    setIsPreviewOpen(false);
  }

  useEffect(() => {
    if (!isPreviewOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsPreviewOpen(false);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPreviewOpen]);

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
      <form className="space-y-5" onSubmit={handleSubmit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-slate-700">
            Vendor
            <select
              value={visitDraft.vendor_id}
              onChange={(event) => { const vendor = vendors.find((item) => item.vendor_id === event.target.value); setErrorMessage(null); setSuccessMessage(null); setVisitDraft({ vendor_id: event.target.value, product_id: '', unit_price: 0, sales_rep_id: vendor?.sales_rep_id ?? '', cash_collector_user_id: '', payment_allocations: [], restock_products: [] }); }}
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
            >
              {vendors.map((vendor) => (
                <option key={vendor.vendor_id} value={vendor.vendor_id}>
                  {`${vendor.vendor_name} — ${vendor.vendor_id}${vendor.secondary_vendor_id ? ` / ${vendor.secondary_vendor_id}` : ''} — ${vendor.phone}`}
                </option>
              ))}
            </select>
          </label>
          <div className="rounded-3xl bg-slate-50 p-4">
            <p className="text-sm text-slate-500">Current stock</p>
            <p className="mt-2 text-2xl font-semibold text-slate-900">{vendorInventoryQuery.isLoading ? '…' : openingStock}</p>
            <p className="mt-1 text-xs text-slate-500">{visitDraft.product_id ? 'For the selected product' : 'Across this vendor’s products; select a product for detail'}</p>
          </div>
        </div>

        {authData?.valid && authData.role === 'agent' ? (
          <div className="rounded-3xl bg-slate-50 p-4">
            <p className="text-sm text-slate-500">Sales Representative</p>
            <p className="mt-2 font-semibold text-slate-900">{selectedSalesRepName}</p>
            <p className="mt-1 text-xs text-slate-500">Your authenticated sales representative</p>
          </div>
        ) : (
          <label className="block text-sm text-slate-700">
            Sales Representative (Optional)
            <select
              value={visitDraft.sales_rep_id}
              onChange={(event) => setVisitDraft({ sales_rep_id: event.target.value })}
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
            >
              <option value="">Select sales representative</option>
              {salesReps.map((salesRep) => (
                <option key={salesRep.sales_rep_id} value={salesRep.sales_rep_id}>
                  {salesRep.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-slate-500">This is the representative associated with the visit, not the user recording it.</span>
          </label>
        )}

        <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-sm text-slate-500">Current Accountable Agent</p>
          {paymentContextQuery.isLoading ? <p className="mt-1 font-semibold text-slate-700">Loading assignment…</p> : paymentContextQuery.isError ? <p className="mt-1 font-semibold text-rose-700">Unable to retrieve the current assignment.</p> : <p className="mt-1 font-semibold text-slate-900">{paymentContextQuery.data?.accountable_agent?.name ?? 'No Accountable Agent assigned'}</p>}
          {visitDraft.cash_collected > 0 ? <label className="mt-3 block text-sm text-slate-700">Cash Collector
              {authData?.valid && authData.role === 'agent' ? (
                <p className="mt-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 font-medium text-slate-900">{selectedCashCollector?.name ?? authData.name ?? authData.userId}</p>
              ) : (
                <select value={visitDraft.cash_collector_user_id} onChange={(event) => setVisitDraft({ cash_collector_user_id: event.target.value })} className="mt-2 w-full rounded-3xl border border-slate-200 bg-white px-4 py-3 outline-none" required>
                  <option value="">Select cash collector</option>
                  {cashCollectors.map((collector) => <option key={collector.user_id} value={collector.user_id}>{collector.name} · {collector.role}</option>)}
                </select>
              )}
              <span className="mt-1 block text-xs text-slate-500">This identifies who physically received the cash; it does not change the sales representative or accountable agent.</span>
            </label> : null}
        </div>

        {!vendorInventoryQuery.isLoading && !vendorInventoryQuery.isError && !hasVendorInventory && paymentProducts.length === 0 && restockRows.length === 0 ? (
          <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <p className="font-semibold text-slate-900">This vendor has not received any stock yet.</p>
            <p className="mt-2 text-slate-600">Supply stock before recording visits.</p>
            <div className="mt-4">
              <a
                href={`/supply?vendorId=${visitDraft.vendor_id}`}
                className="inline-flex rounded-3xl bg-sidrah-500 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-sidrah-600"
              >
                Supply Stock
              </a>
            </div>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-slate-700">
            Product (optional for restock-only or general vendor payment)
            <select
              value={visitDraft.product_id}
              onChange={(event) => {
                const selectedProductId = event.target.value;
                const selectedProduct = products.find((product) => product.product_id === selectedProductId);
                setAllowGeneralPayment(false);
                setVisitDraft({
                  product_id: selectedProductId,
                  unit_price: selectedProduct?.default_unit_price ?? 0,
                });
              }}
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
            >
              <option value="">Select a product</option>
              {products
                .filter((product) => product.active)
                .map((product) => (
                  <option key={product.product_id} value={product.product_id}>
                    {product.product_name} ({product.sku})
                  </option>
                ))}
            </select>
          </label>
          {!visitDraft.product_id && historicalDebtOutstanding > 0 ? (
            <label className="mt-3 flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-sm text-slate-700 sm:col-span-2">
              <input type="checkbox" checked={allowGeneralPayment} onChange={(event) => setAllowGeneralPayment(event.target.checked)} className="mt-1 h-4 w-4" />
              <span><span className="font-semibold text-slate-900">General vendor payment</span><span className="mt-1 block text-xs text-slate-500">Use this explicit option for verified unattributed historical debt (GMD {historicalDebtOutstanding.toLocaleString()}).</span></span>
            </label>
          ) : null}

          <div className="rounded-3xl bg-slate-50 p-4">
            <p className="text-sm text-slate-500">Unit price</p>
            <p className="mt-2 text-2xl font-semibold text-slate-900">
              {visitDraft.product_id ? `GMD ${Number(visitDraft.unit_price || 0).toLocaleString()}` : '—'}
            </p>
          </div>
        </div>

        <details className="rounded-3xl border border-slate-200 bg-slate-50 p-4" open={restockRows.length > 0}>
          <summary className="cursor-pointer list-none font-semibold text-slate-900">Restock Products</summary>
          <p className="mt-1 text-xs text-slate-600">Add one or more products to this visit. Existing company-stock availability is enforced by the standalone supply controls; unavailable figures are not shown as zero here.</p>
          <label className="mt-3 block text-sm text-slate-700">Restock Date
            <input type="date" value={visitDraft.restock_date} max={getUtcDateOffset(0)} onChange={(event) => setVisitDraft({ restock_date: event.target.value })} disabled={restockRows.length === 0} className="mt-1 w-full rounded-2xl border border-slate-200 bg-white px-3 py-3" />
            <span className="mt-1 block text-xs text-slate-500">Applies to all products in this restock. The system recording timestamp remains separate.</span>
          </label>
          <div className="mt-3 space-y-3">
            {restockRows.map((row, index) => {
              const rowProduct = products.find((product) => product.product_id === row.product_id);
              const rowInventory = vendorInventoryRecords.find((record) => record.product_id === row.product_id);
              const selectedOtherProducts = restockRows.filter((_, otherIndex) => otherIndex !== index).map((item) => item.product_id);
              return (
                <div key={`${row.product_id}-${index}`} className="rounded-2xl border border-slate-200 bg-white p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm text-slate-700">Product
                      <select value={row.product_id} onChange={(event) => { const next = [...restockRows]; next[index] = { ...row, product_id: event.target.value }; updateRestockRows(next); }} className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3">
                        {products.filter((product) => product.active && (product.product_id === row.product_id || !selectedOtherProducts.includes(product.product_id))).map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}
                      </select>
                    </label>
                    <div className="rounded-2xl bg-slate-50 p-3 text-sm"><span className="text-slate-500">Current attributable quantity</span><span className="mt-1 block font-semibold text-slate-900">{rowInventory ? Number(rowInventory.current_stock ?? 0) : '—'}</span></div>
                    <div className="rounded-2xl bg-slate-50 p-3 text-sm"><span className="text-slate-500">Unit selling price</span><span className="mt-1 block font-semibold text-slate-900">{rowProduct ? `GMD ${Number(rowProduct.default_unit_price).toLocaleString()}` : 'Unavailable'}</span></div>
                    <label className="block text-sm text-slate-700">Quantity to supply<input type="number" min={0} inputMode="numeric" value={row.quantity || ''} onChange={(event) => { const next = [...restockRows]; next[index] = { ...row, quantity: Number(event.target.value) || 0 }; updateRestockRows(next); }} className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3" /></label>
                    {canAuthorizeFreeStock ? <label className="block text-sm text-slate-700">Free quantity<input type="number" min={0} inputMode="numeric" value={row.free_quantity || ''} onChange={(event) => { const next = [...restockRows]; next[index] = { ...row, free_quantity: Number(event.target.value) || 0 }; updateRestockRows(next); }} className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3" /></label> : null}
                    {canAuthorizeFreeStock && row.free_quantity > 0 ? <label className="block text-sm text-slate-700 sm:col-span-2">Free-stock reason<input value={row.free_reason} onChange={(event) => { const next = [...restockRows]; next[index] = { ...row, free_reason: event.target.value }; updateRestockRows(next); }} className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3" placeholder="Required for free stock" /></label> : null}
                  </div>
                  {(() => {
                    const chargeableValue = Math.max(0, Number(row.quantity || 0) - Number(row.free_quantity || 0)) * Number(rowProduct?.default_unit_price ?? 0);
                    const remainingValue = Math.max(0, chargeableValue - Number(row.cash_collected || 0));
                    return <>
                      <div className="mt-2 grid gap-3 sm:grid-cols-2">
                        <div className="text-sm text-slate-600">Chargeable value: <span className="font-semibold text-slate-900">GMD {chargeableValue.toLocaleString()}</span></div>
                        <label className="block text-sm text-slate-700">Cash Collected
                          <input type="number" min={0} step="0.01" inputMode="decimal" value={row.cash_collected ?? 0} onChange={(event) => { const next = [...restockRows]; next[index] = { ...row, cash_collected: Number(event.target.value) || 0 }; updateRestockRows(next); }} className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3" />
                        </label>
                        <div className="text-sm text-slate-600 sm:col-span-2">Remaining supply value: <span className="font-semibold text-slate-900">GMD {remainingValue.toLocaleString()}</span>{Number(row.cash_collected || 0) > chargeableValue ? <span className="ml-2 text-xs text-slate-500">Excess follows the existing unapplied-credit rules.</span> : null}</div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-sm"><button type="button" onClick={() => { if (Number(row.cash_collected || 0) > 0 && !window.confirm('Remove this product and its entered cash payment intention?')) return; updateRestockRows(restockRows.filter((_, otherIndex) => otherIndex !== index)); }} className="rounded-2xl px-3 py-2 font-semibold text-rose-700 hover:bg-rose-50">Remove</button></div>
                    </>;
                  })()}
                </div>
              );
            })}
            <button type="button" onClick={() => { const available = products.find((product) => product.active && !restockRows.some((row) => row.product_id === product.product_id)); if (available) updateRestockRows([...restockRows, { product_id: available.product_id, quantity: 0, free_quantity: 0, free_reason: '', cash_collected: 0 }]); }} className="w-full rounded-2xl border border-dashed border-sidrah-300 px-4 py-3 text-sm font-semibold text-sidrah-700">Add restock product</button>
            {restockRows.length > 0 ? <div className="rounded-2xl bg-white p-3 text-sm text-slate-700"><div>Total quantity supplied: <span className="font-semibold">{totalRestockQuantity} units</span></div><div>Total chargeable value: <span className="font-semibold">GMD {totalRestockValue.toLocaleString()}</span></div><div>Total free quantity: <span className="font-semibold">{totalFreeQuantity}</span></div><div>Total cash collected: <span className="font-semibold">GMD {restockCashTotal.toLocaleString()}</span></div><div>Remaining supply value: <span className="font-semibold">GMD {remainingSupplyValue.toLocaleString()}</span></div><div>Estimated vendor balance after this visit: <span className="font-semibold">{projectedVendorBalance == null ? 'Unavailable' : `GMD ${projectedVendorBalance.toLocaleString()}`}</span></div></div> : null}
          </div>
        </details>

        <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
          <h2 className="font-semibold text-slate-900">Cash Collection</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-slate-700">
            Cash Collected
            <input
              type="number"
              min={0}
              value={visitDraft.cash_collected}
              onChange={(event) => updateMainCashAmount(Number(event.target.value) || 0)}
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
              disabled={!cashCollectionEnabled}
            />
            {!cashCollectionEnabled ? <span className="mt-1 block text-xs text-slate-500">Select a product with an outstanding balance or add chargeable restock stock to record a cash collection.</span> : null}
            {restockRows.length > 0 && restockCashTotal > 0 ? <span className="mt-1 block text-xs text-slate-500">Includes GMD {restockCashTotal.toLocaleString()} entered on the restock cards; any additional GMD {additionalCashTotal.toLocaleString()} is a normal collection and will be recorded once.</span> : null}
            {visitDraft.product_id ? <span className="mt-1 block text-xs text-slate-500">Remaining outstanding balance: {paymentContextQuery.isLoading ? 'Loading…' : selectedProductBalance ? `GMD ${Number(selectedProductBalance.outstanding_value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Unavailable'}</span> : null}
          </label>
          <label className="block text-sm text-slate-700">
            Date Cash Was Collected
            <input type="date" value={visitDraft.cash_collection_date} onChange={(event) => setVisitDraft({ cash_collection_date: event.target.value })} min={agentCashDateMin} max={agentCashDateMax || getUtcDateOffset(0)} disabled={visitDraft.cash_collected <= 0 || !cashCollectionEnabled} className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none" />
            <span className="mt-1 block text-xs text-slate-500">Use the date the cash was actually collected.</span>
          </label>
          </div>
        </div>

        {visitDraft.cash_collected > 0 && (paymentProducts.length > 0 || historicalDebtOutstanding > 0) ? (
          <section className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-slate-900">Allocate this collection</h2>
                <p className="mt-1 text-xs text-slate-600">Leave the cards empty for the selected product’s normal allocation. Enter amounts when one collection covers multiple products.</p>
              </div>
              <div className="text-right text-sm"><span className="text-slate-500">Cash:</span> <span className="font-semibold">GMD {Number(visitDraft.cash_collected).toLocaleString()}</span></div>
            </div>
            {paymentContextQuery.data?.reconciliation_difference && Number(paymentContextQuery.data.reconciliation_difference) < 0 ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">Payment allocation is paused because tracked obligations exceed the authoritative vendor balance. Reconcile the discrepancy first.</p> : <p className="mt-3 rounded-xl bg-white p-3 text-sm text-slate-700">Historical debt priority: <span className="font-semibold">GMD {historicalDebtPortionPreview.toLocaleString()}</span> · New tracked debt: <span className="font-semibold">GMD {trackedDebtPortionPreview.toLocaleString()}</span> · Total balance: <span className="font-semibold">GMD {Number(paymentContextQuery.data?.authoritative_balance ?? 0).toLocaleString()}</span></p>}
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {paymentProducts.map((product) => {
                const current = visitDraft.payment_allocations?.find((allocation) => allocation.product_id === product.product_id)?.amount ?? 0;
                const catalogueProduct = products.find((item) => item.product_id === product.product_id);
                return (
                  <label key={product.product_id} className="rounded-2xl border border-slate-200 bg-white p-3 text-sm">
                    <span className="block font-semibold text-slate-900">{product.product_name}</span>
                    <span className="mt-1 block text-xs text-slate-500">Outstanding GMD {Number(product.outstanding_value).toLocaleString()} · Unit price GMD {Number(catalogueProduct?.default_unit_price ?? 0).toLocaleString()}</span>
                    <input
                      aria-label={`Allocation for ${product.product_name}`}
                      type="number"
                      min={0}
                      max={Number(product.outstanding_value)}
                      step="0.01"
                      value={current || ''}
                      onChange={(event) => {
                        const amount = Number(event.target.value) || 0;
                        const next = (visitDraft.payment_allocations ?? []).filter((allocation) => allocation.product_id !== product.product_id);
                        if (amount > 0) next.push({ product_id: product.product_id, amount });
                        setVisitDraft({ payment_allocations: next });
                      }}
                      className="mt-2 w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3 outline-none"
                      placeholder="Optional amount"
                    />
                  </label>
                );
              })}
            </div>
            {explicitAllocations.length > 0 ? <p className="mt-3 text-sm text-slate-700">Allocated: <span className="font-semibold">GMD {allocatedTotal.toLocaleString()}</span> · Unapplied credit: <span className="font-semibold">GMD {unappliedPreview.toLocaleString()}</span></p> : null}
          </section>
        ) : null}

        <label className="block text-sm text-slate-700">
          Notes
          <textarea
            value={visitDraft.notes}
            onChange={(event) => setVisitDraft({ notes: event.target.value })}
            className="mt-2 h-24 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
            placeholder="Optional visit notes"
          />
        </label>

        {successMessage ? <p role="status" className="text-sm text-emerald-700">{successMessage}</p> : null}
        {errorMessage ? <p role="alert" className="text-sm text-rose-600">{errorMessage}</p> : null}
        {isError ? <p className="text-sm text-rose-600">Unable to save visit. Please try again.</p> : null}
        {vendorInventoryQuery.isError ? (
          <p className="text-sm text-slate-600">
            Inventory information is unavailable. Vendor details are still visible.
          </p>
        ) : null}

        <Button
          type="submit"
          className="w-full"
          disabled={isPending || vendorInventoryQuery.isLoading || paymentContextQuery.isLoading || !visitDraft.vendor_id || !canRecordVisit}
        >
          {isPending ? 'Submitting…' : 'Preview Visit'}
        </Button>
      </form>

      {isPreviewOpen && previewDraft ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 px-4 py-6">
          <div className="w-full max-w-2xl max-h-[calc(100vh-3rem)] overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">Preview visit details</h2>
                <p className="mt-1 text-sm text-slate-500">Review the visit before submitting.</p>
              </div>
              <button
                type="button"
                onClick={handleCancelPreview}
                className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close preview"
              >
                ✕
              </button>
            </div>
            <div className="mt-6 flex h-[calc(100vh-14rem)] flex-col overflow-hidden">
              <div className="overflow-y-auto pr-1 pb-4">
                {errorMessage || isError ? <p role="alert" className="mb-4 rounded-2xl bg-rose-50 p-3 text-sm text-rose-800">{errorMessage || 'Unable to save visit. Please correct the issue and try again.'}</p> : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Vendor</div>
                    <div className="mt-2 font-semibold text-slate-900">{selectedVendor ? `${selectedVendor.vendor_name}` : previewDraft.vendor_id}</div>
                    <div className="text-sm text-slate-600">{selectedVendor ? `${selectedVendor.vendor_id}${selectedVendor.secondary_vendor_id ? ` · ${selectedVendor.secondary_vendor_id}` : ''}` : previewDraft.vendor_id}</div>
                    <div className="mt-2 text-sm text-slate-600">{selectedVendor?.phone}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Product</div>
                    <div className="mt-2 font-semibold text-slate-900">{selectedProduct ? `${selectedProduct.product_name}` : previewDraft.product_id || 'General vendor payment'}</div>
                    <div className="text-sm text-slate-600">{selectedProduct ? selectedProduct.sku : 'No product attribution'}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Sales rep</div>
                    <div className="mt-2 font-semibold text-slate-900">{selectedSalesRepName}</div>
                    <div className="text-sm text-slate-600">{selectedSalesRep ? selectedSalesRep.sales_rep_id : previewDraft.sales_rep_id}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Payment</div>
                    <div className="mt-2 font-semibold text-slate-900">{previewDraft.payment_method}</div>
                    {previewDraft.payment_reference ? <div className="text-sm text-slate-600">Ref: {previewDraft.payment_reference}</div> : null}
                  </div>
                </div>
                <div className="mt-6 grid gap-4 sm:grid-cols-4">
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-center">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Stock added</div>
                    <div className="mt-2 text-2xl font-semibold text-slate-900">{previewDraft.stock_added}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-center">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Cash collected</div>
                    <div className="mt-2 text-2xl font-semibold text-slate-900">GMD {Number(previewDraft.cash_collected).toLocaleString()}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-center">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Cash collection date</div>
                    <div className="mt-2 text-sm font-semibold text-slate-900">{previewDraft.cash_collection_date || 'Not applicable'}</div>
                  </div>
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-center">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Restock date</div>
                    <div className="mt-2 text-sm font-semibold text-slate-900">{previewDraft.restock_date || 'Not applicable'}</div>
                  </div>
                </div>
                {(previewDraft.restock_products ?? []).length > 0 ? <div className="mt-6 rounded-3xl border border-slate-200 bg-slate-50 p-4"><div className="text-xs uppercase tracking-[0.24em] text-slate-500">Restock Products</div><div className="mt-3 space-y-2">{(previewDraft.restock_products ?? []).map((line) => { const product = products.find((item) => item.product_id === line.product_id); const chargeable = Math.max(0, Number(line.quantity || 0) - Number(line.free_quantity || 0)); const value = chargeable * Number(product?.default_unit_price ?? 0); const cash = Number(line.cash_collected || 0); return <div key={line.product_id} className="flex flex-wrap justify-between gap-2 rounded-2xl bg-white p-3 text-sm"><span className="font-semibold text-slate-900">{product?.product_name ?? line.product_id} · {line.quantity} units</span><span>Chargeable GMD {value.toLocaleString()} · Cash GMD {cash.toLocaleString()} · Remaining GMD {Math.max(0, value - cash).toLocaleString()} · Free {Number(line.free_quantity || 0)}</span></div>; })}</div></div> : null}
                <div className="mt-6 rounded-3xl border border-slate-200 bg-slate-50 p-4">
                  <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Payment allocation</div>
                  {explicitAllocations.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      {explicitAllocations.map((allocation) => {
                        const product = paymentProducts.find((row) => row.product_id === allocation.product_id);
                        const remaining = Math.max(0, Number(product?.outstanding_value ?? 0) - Number(allocation.amount));
                        return <div key={allocation.product_id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white p-3 text-sm"><span className="font-semibold text-slate-900">{product?.product_name ?? allocation.product_id}</span><span>Allocated GMD {Number(allocation.amount).toLocaleString()} · Remaining GMD {remaining.toLocaleString()}</span></div>;
                      })}
                      <div className="flex flex-wrap justify-between gap-2 pt-2 text-sm font-semibold text-slate-900"><span>Total allocated GMD {allocatedTotal.toLocaleString()}</span><span>Unapplied credit GMD {unappliedPreview.toLocaleString()}</span></div>
                    </div>
                  ) : restockPaymentPreview.length > 0 ? (
                    <div className="mt-3 space-y-2">{restockPaymentPreview.map((allocation) => <div key={allocation.product_id} className="flex justify-between gap-2 rounded-2xl bg-white p-3 text-sm"><span className="font-semibold text-slate-900">{allocation.product_name}</span><span>Planned GMD {allocation.amount.toLocaleString()}</span></div>)}<p className="text-xs text-slate-500">Historical debt is recovered first; any remaining excess follows the existing unapplied-credit rules.</p></div>
                  ) : (
                    <p className="mt-2 text-sm text-slate-700">GMD {Number(previewDraft.cash_collected).toLocaleString()} will follow the selected product’s normal allocation rule.</p>
                  )}
                  <p className="mt-3 text-sm text-slate-700">Previous vendor balance: {paymentContextQuery.data?.authoritative_balance == null ? 'Unavailable' : `GMD ${Number(paymentContextQuery.data.authoritative_balance).toLocaleString()}`} · Expected vendor balance after this visit: GMD {((paymentContextQuery.data?.authoritative_balance == null ? 0 : Number(paymentContextQuery.data.authoritative_balance)) + (previewDraft.restock_products ?? []).reduce((sum, line) => { const product = products.find((item) => item.product_id === line.product_id); return sum + Math.max(0, Number(line.quantity || 0) - Number(line.free_quantity || 0)) * Number(product?.default_unit_price ?? 0); }, 0) - Number(previewDraft.cash_collected)).toLocaleString()}</p>
                </div>
                <div className="mt-6 space-y-4">
                  <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs uppercase tracking-[0.24em] text-slate-500">Notes</div>
                    <div className="mt-2 text-sm text-slate-700">{previewDraft.notes || 'No notes provided.'}</div>
                  </div>
                </div>
              </div>
              <div className="mt-auto flex flex-col gap-3 sm:flex-row sm:justify-end">
                <Button type="button" variant="secondary" onClick={handleEditFromPreview} className="w-full sm:w-auto">
                  Edit
                </Button>
                <Button type="button" className="w-full sm:w-auto" onClick={handleConfirmSubmit} disabled={isPending}>
                  {isPending ? 'Submitting…' : 'Confirm & Submit'}
                </Button>
                <Button type="button" variant="ghost" className="w-full sm:w-auto" onClick={handleCancelPreview}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
