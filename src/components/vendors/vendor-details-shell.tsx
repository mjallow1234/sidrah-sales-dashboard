'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthQuery, useDeleteVendorMutation, useTransactionsByVendorQuery, useVendorBalanceQuery, useVendorInventoryQuery, useVendorQuery, useProductsQuery, useAdminActivityQuery, useVendorProductFinancialsQuery, useVisitPaymentContextQuery, useStockRetrievalReversalPreviewQuery, useReverseStockRetrievalMutation, useCompensateStockRetrievalDispositionMutation } from '@/lib/hooks/queries';
import { TransactionTable } from '@/components/vendors/transaction-table';
import { MobileBottomNav } from '@/components/ui/mobile-bottom-nav';
import { isAdminOrSupervisorRole, isAdminRole } from '@/lib/authorization';
import { VendorLocationPanel } from '@/components/vendors/vendor-location-panel';
import { usePathname, useSearchParams } from 'next/navigation';
import { getSafeReturnTo } from '@/lib/navigation/vendorNavigation';
import { applyVendorProductAdjustments, calculateVendorProductAccounts, mergeCompleteTrackedProductAccounts, transactionSuppliedQuantity } from '@/lib/reporting/vendorProductBalances';
import { cleanPhoneDisplay } from '@/lib/phoneNormalization';
import { agentCanOperateVendor } from '@/services/vendorAccess';

interface VendorDetailsShellProps {
  vendorId: string;
}

function formatMoney(value: unknown): string {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount.toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'Unavailable';
}

function formatProductSummaryAmount(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Unavailable';
  const amount = Number(value ?? 0);
  return Number.isFinite(amount)
    ? Math.max(0, amount).toLocaleString(undefined, { maximumFractionDigits: 2 })
    : 'Unavailable';
}

function formatProductSummaryBalance(value: number | null): string {
  if (value === null) return 'Unavailable';
  return `GMD ${formatProductSummaryAmount(value)}`;
}

function adjustmentValueLabel(adjustment: { correction_type: string; original_value: string; corrected_value: string; related_effects?: { original_value_status?: string } }, side: 'original' | 'corrected') {
  const status = adjustment.related_effects?.original_value_status;
  const unavailable = side === 'original'
    ? status === 'missing_balance_record'
    : adjustment.correction_type === 'reversal' && status === 'restored_missing_balance';
  return unavailable ? 'Unavailable — no balance record' : `GMD ${side === 'original' ? adjustment.original_value : adjustment.corrected_value}`;
}

export function VendorDetailsShell({ vendorId }: VendorDetailsShellProps) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const returnTo = getSafeReturnTo(searchParams.get('returnTo'), '/vendors');
  const { data: session } = useAuthQuery();
  const canEditVendor = isAdminOrSupervisorRole(session?.role);
  const canViewProductFinances = isAdminRole(session?.role);
  const canDeleteVendor = isAdminRole(session?.role);
  const sameVendorId = (left: unknown, right: unknown) => String(left ?? '').toUpperCase() === String(right ?? '').toUpperCase();
  const deleteMutation = useDeleteVendorMutation();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reversalMovementId, setReversalMovementId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [adjustmentHistory, setAdjustmentHistory] = useState<Array<{ adjustment_id: string; adjustment_reference: string; product_id?: string | null; field_name: string; original_value: string; corrected_value: string; adjustment_difference: string; reason: string; created_at: string; correction_type: string; related_effects?: { original_value_status?: string } }>>([]);
  useEffect(() => {
    if (!canDeleteVendor) return;
    void fetch(`/api/vendor-adjustments?vendorId=${encodeURIComponent(vendorId)}`, { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => setAdjustmentHistory(payload?.data ?? []))
      .catch(() => setAdjustmentHistory([]));
  }, [canDeleteVendor, vendorId]);
  const reversalPreview = useStockRetrievalReversalPreviewQuery(reversalMovementId);
  const reversalMutation = useReverseStockRetrievalMutation();
  const dispositionCompensationMutation = useCompensateStockRetrievalDispositionMutation();
  const {
    data: vendor,
    isLoading: vendorLoading,
    isError: vendorError,
  } = useVendorQuery(vendorId);
  const canOperateVendor = agentCanOperateVendor({ role: session?.role, salesRepId: session?.sales_rep_id, vendorSalesRepId: vendor?.sales_rep_id });
  const assignedToOtherAgent = session?.role === 'agent' && Boolean(vendor?.sales_rep_id) && vendor?.sales_rep_id !== session.sales_rep_id;
  const {
    data: vendorInventory,
    isLoading: vendorInventoryLoading,
    isError: vendorInventoryError,
  } = useVendorInventoryQuery(vendorId);
  const {
    data: vendorBalance,
    isLoading: balanceLoading,
    isError: balanceError,
  } = useVendorBalanceQuery(vendorId);
  const {
    data: transactions,
    isLoading: transactionsLoading,
    isError: transactionsError,
    refetch: refetchTransactions,
  } = useTransactionsByVendorQuery(vendorId);
  const {
    data: products,
    isLoading: productsLoading,
    isError: productsError,
  } = useProductsQuery();
  const { data: productFinancials, isLoading: productFinancialsLoading, isError: productFinancialsError } = useVendorProductFinancialsQuery(vendorId, Boolean(session?.valid) && canViewProductFinances);
  const { data: effectivePaymentContext } = useVisitPaymentContextQuery(vendorId);
  const {
    data: stockMovements,
    isLoading: stockMovementsLoading,
    isError: stockMovementsError,
  } = useAdminActivityQuery({ vendorId }, { enabled: canEditVendor });

  const hasVendorInventory = Array.isArray(vendorInventory) && vendorInventory.length > 0;
  const hasStockMovements = Array.isArray(stockMovements) && stockMovements.length > 0;
  const showStockMovementsError = canEditVendor && !stockMovementsLoading && !!stockMovementsError;
  const showEmptyStockMovements = canEditVendor && !stockMovementsLoading && !stockMovementsError && !hasStockMovements;
  const activeVisitSupplied = (transactions ?? []).reduce((total, transaction) => (
    transaction.is_reversed ? total : total + transactionSuppliedQuantity(transaction)
  ), 0);
  const reversedSupplied = (transactions ?? []).reduce((total, transaction) => (
    transaction.is_reversed ? total + transactionSuppliedQuantity(transaction) : total
  ), 0);
  const reversedCash = (transactions ?? []).reduce((total, transaction) => (
    transaction.is_reversed ? total + (transaction.cash_collected ?? 0) : total
  ), 0);
  const inventoryReceivedTotal = hasVendorInventory
    ? vendorInventory.reduce((sum, record) => sum + (record.total_stock_received ?? 0), 0)
    : 0;
  const financeRows = productFinancials?.products ?? [];
  const financeTotal = (field: string) => financeRows.reduce((sum: number, row: any) => sum + Number(row[field] ?? 0), 0);
  const roleIndependentTransferInQuantity = hasVendorInventory
    ? vendorInventory.reduce((sum, record) => sum + (record.transfer_in_quantity ?? 0), 0)
    : 0;
  const roleIndependentTransferOutQuantity = hasVendorInventory
    ? vendorInventory.reduce((sum, record) => sum + (record.transfer_out_quantity ?? 0), 0)
    : 0;
  const roleIndependentRetrievalQuantity = hasVendorInventory
    ? vendorInventory.reduce((sum, record) => sum + (record.retrieval_quantity ?? 0), 0)
    : 0;
  const totalSupplied = inventoryReceivedTotal + roleIndependentTransferInQuantity - roleIndependentTransferOutQuantity - reversedSupplied - roleIndependentRetrievalQuantity;
  const lastAddedStock = [...(transactions ?? [])]
    .filter((transaction) => !transaction.is_reversed && transactionSuppliedQuantity(transaction) > 0)
    .sort((left, right) => (right.timestamp ? new Date(right.timestamp).getTime() : -Infinity) - (left.timestamp ? new Date(left.timestamp).getTime() : -Infinity))[0];
  const latestActiveSuppliedQuantity = lastAddedStock ? transactionSuppliedQuantity(lastAddedStock) : 0;
  const isLoading = vendorLoading || vendorInventoryLoading || balanceLoading || transactionsLoading || productFinancialsLoading || (canEditVendor && stockMovementsLoading);
  const isVendorError = vendorError || !vendor;
  const showInventoryError = !vendorInventoryLoading && !!vendorInventoryError;
  const showEmptyInventory = !vendorInventoryLoading && !vendorInventoryError && !hasVendorInventory;
  const legacyProductAccounts = calculateVendorProductAccounts(transactions ?? [], vendorInventory ?? [], products ?? [])
    .filter((account) => sameVendorId(account.vendor_id, vendorId));
  const productTrackingReconciles = Boolean(
    productFinancials &&
    productFinancials.products.length > 0 &&
    Number(productFinancials.reconciliationDifference ?? NaN) === 0,
  );
  const productNames = new Map((products ?? []).map((product) => [product.product_id, product.product_name]));
  const effectiveBalanceByProduct = new Map((effectivePaymentContext?.product_balances ?? []).map((row: any) => [String(row.product_id), row]));
  const productAccounts = applyVendorProductAdjustments(mergeCompleteTrackedProductAccounts(
    legacyProductAccounts,
    productFinancials?.products ?? [],
    productTrackingReconciles,
  ), adjustmentHistory, productNames).map((account) => {
    const effective = effectiveBalanceByProduct.get(String(account.product_id));
    const effectiveBalance = effective?.outstanding_value == null ? account.balance_owed : Number(effective.outstanding_value);
    return {
      ...account,
      // Product Summary and Record Visit now display the same authoritative
      // effective outstanding value. Historical quantity and valuation fields
      // remain sourced from the reporting account and are not overwritten.
      balance_owed: effectiveBalance,
      verified_balance_owed: effectiveBalance,
      chargeable_value: account.expected_cash,
      balance_remaining: effectiveBalance,
      verified_balance_remaining: effectiveBalance,
    };
  });
  const currentStockAccounts = productAccounts.filter((account) => account.current_recorded_stock != null);
  const currentStockTotal = currentStockAccounts.reduce((sum, account) => sum + Number(account.current_recorded_stock ?? 0), 0);
  const unavailableCurrentStockAccounts = productAccounts.filter((account) => (
    account.current_stock_status === 'unavailable' && Number(account.historical_supplied_quantity ?? account.supplied_quantity ?? 0) > 0
  ));
  const legacyOpeningQuantity = productAccounts.reduce((sum, account) => sum + Number(account.opening_inventory_quantity ?? 0), 0);
  const productVisitSuppliedQuantity = productAccounts.reduce((sum, account) => sum + Number(account.visit_supplied_quantity ?? 0), 0);
  const settledProductAccounts = productAccounts.filter((account) => !account.unresolved && account.balance_remaining !== null && account.balance_remaining <= 0.005);
  const outstandingProductAccounts = productAccounts.filter((account) => account.unresolved || account.balance_remaining === null || account.balance_remaining > 0.005);
  const vendorCredit = vendorBalance?.balance_owed != null && vendorBalance.balance_owed < 0
    ? Math.abs(vendorBalance.balance_owed)
    : 0;
  const verifiedProductOutstanding = productAccounts.reduce((sum, account) => {
    const balance = Number(account.verified_balance_remaining ?? 0);
    return sum + (balance > 0.005 ? balance : 0);
  }, 0);
  const authoritativeOutstanding = vendorBalance?.balance_owed != null && vendorBalance.balance_owed > 0.005
    ? Number(vendorBalance.balance_owed)
    : 0;
  const reconciliationDifference = authoritativeOutstanding - verifiedProductOutstanding;
  const unattributedOutstanding = Math.max(reconciliationDifference, 0);
  const productOutstandingExcess = Math.max(-reconciliationDifference, 0);
  const unresolvedHistoricalQuantity = productAccounts.reduce((sum, account) => sum + Number(account.unresolved_quantity ?? 0), 0);
  const unallocatedHistoricalPayments = Number(productFinancials?.unappliedAmount ?? 0);
  const hasProductReconciliation = vendorBalance?.balance_owed != null && (
    vendorCredit > 0.005 || unattributedOutstanding > 0.005 || productOutstandingExcess > 0.005 || unresolvedHistoricalQuantity > 0 || unallocatedHistoricalPayments > 0.005
  );
  const productNameCounts = new Map<string, number>();
  for (const account of productAccounts) {
    const name = account.product_name ?? account.product_id;
    productNameCounts.set(name, (productNameCounts.get(name) ?? 0) + 1);
  }

  const renderProductAccount = (account: typeof productAccounts[number]) => (
    <article key={account.product_id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <p className="font-semibold text-slate-900">
        {account.product_name ?? 'Product unavailable'}
        {account.unresolved || (productNameCounts.get(account.product_name ?? account.product_id) ?? 0) > 1 ? ` · ${account.product_id} (historical record)` : ''}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-slate-500">Current Recorded Stock</dt><dd className="mt-1 font-semibold text-slate-900">{account.current_recorded_stock == null ? 'Unavailable' : `${formatProductSummaryAmount(account.current_recorded_stock)} units${account.current_stock_status === 'reconstructed' ? ' (reconstructed)' : ''}`}</dd></div>
        <div><dt className="text-slate-500">Lifetime Supplied Quantity</dt><dd className="mt-1 font-semibold text-slate-900">{formatProductSummaryAmount(account.historical_supplied_quantity ?? account.supplied_quantity)} units</dd></div>
        {account.historical_supplied_value != null && account.historical_supplied_value !== account.expected_cash ? <div><dt className="text-slate-500">Historical supplied value</dt><dd className="mt-1 font-semibold text-slate-900">GMD {formatProductSummaryAmount(account.historical_supplied_value)}</dd></div> : null}
        <div><dt className="text-slate-500">Expected Cash</dt><dd className="mt-1 font-semibold text-slate-900">{account.unresolved && Number(account.chargeable_value ?? 0) <= 0 ? 'Unavailable' : `GMD ${formatProductSummaryAmount(account.chargeable_value)}`}</dd></div>
        <div><dt className="text-slate-500">Cash Received</dt><dd className="mt-1 font-semibold text-slate-900">GMD {formatProductSummaryAmount(account.cash_received)}</dd></div>
        <div><dt className="text-slate-500">Verified Balance Owed</dt><dd className="mt-1 font-semibold text-slate-900">{account.verified_balance_remaining == null || (account.unresolved && Number(account.verified_balance_remaining) <= 0) ? 'Unavailable' : `GMD ${formatProductSummaryAmount(account.verified_balance_remaining)}`}</dd></div>
      </dl>
      {account.unresolved ? <p className="mt-3 text-xs text-amber-800">{Number(account.unresolved_quantity ?? 0).toLocaleString()} historical unit(s) have unresolved valuation. {account.valuation_reason ?? 'The amount above is the verified component only.'}</p> : null}
    </article>
  );

  function requestDelete() {
    if (!vendor || !window.confirm(`Permanently delete ${vendor.vendor_name} (${vendor.vendor_id})? This cannot be undone.`)) return;
    setDeleteError(null);
    deleteMutation.mutate(vendor.vendor_id, {
      onSuccess: () => router.replace('/vendors'),
      onError: (error) => setDeleteError(error.message),
    });
  }

  if (isLoading) {
    return (
      <main className="px-4 py-8 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl rounded-3xl bg-white p-6 shadow-soft">
          <p className="text-slate-700">Loading vendor details…</p>
        </div>
      </main>
    );
  }

  if (isVendorError) {
    return (
      <main className="px-4 py-8 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl rounded-3xl bg-white p-6 shadow-soft">
          <p className="text-slate-700">
            {vendor ? 'Unable to load vendor details.' : 'Vendor not found.'}
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
          <Link href={returnTo} className="mb-4 inline-flex rounded-2xl px-3 py-2 text-sm font-semibold text-sidrah-700 hover:bg-sidrah-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sidrah-500">← Back</Link>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Vendor details</p>
              <h1 className="mt-2 text-2xl font-semibold text-slate-900">{vendor.vendor_name}</h1>
              <p className="mt-1 text-sm font-medium text-sidrah-700">Vendor ID: {vendor.vendor_id}{vendor.secondary_vendor_id ? ` · Secondary ID: ${vendor.secondary_vendor_id}` : ''}</p>
              <p className="mt-1 text-sm text-slate-600">{vendor.location} • {cleanPhoneDisplay(vendor.phone)}</p>
              <p className="mt-1 text-sm text-slate-600">Acquired By: {vendor.acquired_by_name || 'Not specified'}</p>
              <p className="mt-1 text-sm text-slate-600">Vendor Type: {vendor.vendor_type_name || 'Not specified'}</p>
              <p className="mt-1 text-sm text-slate-600">Status: {vendor.status_name || vendor.status}</p>
              <p className="mt-1 text-sm text-slate-600">Created By: {vendor.created_by_name || vendor.created_by || 'Not recorded'} · Created On: {vendor.date_created || 'Not recorded'}</p>
              {assignedToOtherAgent ? <p className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Read-only vendor: assigned to {vendor.sales_rep_name || vendor.sales_rep_id || 'another sales agent'}.</p> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canOperateVendor ? <Link href={`/visits?vendorId=${encodeURIComponent(vendor.vendor_id)}&returnTo=${encodeURIComponent(`${pathname}${searchParams.toString() ? `?${searchParams.toString()}` : ''}`)}`} className="inline-flex rounded-3xl bg-sidrah-500 px-4 py-2 text-sm font-semibold text-white hover:bg-sidrah-600">Record Visit</Link> : null}
              {canDeleteVendor ? <Link href={`/vendor-adjustments?vendorId=${encodeURIComponent(vendor.vendor_id)}`} className="inline-flex rounded-3xl border border-amber-300 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50">Adjust Records</Link> : null}
              {canEditVendor ? (
                <Link
                  href={`/vendors/${vendor.vendor_id}/edit`}
                  className="inline-flex rounded-3xl border border-sidrah-300 px-4 py-2 text-sm font-semibold text-sidrah-700 hover:bg-sidrah-50"
                >
                  Edit Vendor
                </Link>
              ) : null}
            </div>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-3xl bg-slate-50 p-4">
              <p className="text-sm text-slate-500">Current Recorded Stock</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">{currentStockTotal}</p>
              <p className="mt-1 text-xs text-slate-500">{unavailableCurrentStockAccounts.length > 0 ? `${unavailableCurrentStockAccounts.length} product record(s) have unavailable current stock.` : 'Recorded inventory after removals and reversals'}</p>
            </div>
            <div className="rounded-3xl bg-slate-50 p-4">
              <p className="text-sm text-slate-500">Total cash received</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                GMD {(vendorBalance?.cash_collected ?? 0).toLocaleString()}
              </p>
            </div>
            <div className="rounded-3xl bg-slate-50 p-4">
              <p className="text-sm text-slate-500">Balance owed</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {!vendorBalance || vendorBalance.balance_exists === false ? (
                  'Unavailable'
                ) : vendorBalance.balance_owed > 0 ? (
                  `GMD ${vendorBalance.balance_owed.toLocaleString()} owed`
                ) : vendorBalance.balance_owed < 0 ? (
                  `GMD ${Math.abs(vendorBalance.balance_owed).toLocaleString()} credit`
                ) : (
                  'GMD 0'
                )}
              </p>
            </div>
            <div className="rounded-3xl bg-slate-50 p-4">
              <p className="text-sm text-slate-500">Last added stock</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">{latestActiveSuppliedQuantity}</p>
              <p className="mt-1 text-xs text-slate-500">Latest active supplied quantity</p>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
          <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Supply and cash breakdown</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-slate-50 p-4">
              <p className="font-semibold text-slate-900">Supplied quantity</p>
              <dl className="mt-3 space-y-2 text-sm text-slate-600">
                <div className="flex justify-between gap-3"><dt>Visit Supplied Quantity</dt><dd className="font-semibold text-slate-900">{productVisitSuppliedQuantity}</dd></div>
                <div className="flex justify-between gap-3"><dt>Transfer in</dt><dd className="font-semibold text-slate-900">{roleIndependentTransferInQuantity}</dd></div>
                <div className="flex justify-between gap-3"><dt>Previous/Opening Inventory</dt><dd className="font-semibold text-slate-900">{legacyOpeningQuantity}</dd></div>
                <div className="flex justify-between gap-3 border-t border-slate-200 pt-2"><dt>Reversed (excluded)</dt><dd className="font-semibold text-rose-700">{reversedSupplied}</dd></div>
              </dl>
            </div>
            <div className="rounded-2xl bg-slate-50 p-4">
              <p className="font-semibold text-slate-900">Cash received</p>
              <dl className="mt-3 space-y-2 text-sm text-slate-600">
                <div className="flex justify-between gap-3"><dt>Cash received</dt><dd className="font-semibold text-slate-900">GMD {(vendorBalance?.cash_collected ?? 0).toLocaleString()}</dd></div>
                <div className="flex justify-between gap-3"><dt>Reversed (excluded)</dt><dd className="font-semibold text-rose-700">GMD {reversedCash.toLocaleString()}</dd></div>
              </dl>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">Legacy/opening quantity is shown only where it can be derived from the existing inventory and transaction records.</p>
        </section>

        <VendorLocationPanel vendorId={vendorId} canOperate={canOperateVendor} />

        {canDeleteVendor ? <details className="rounded-3xl border border-amber-200 bg-white p-5 shadow-soft">
          <summary className="cursor-pointer font-semibold text-slate-900">Adjustment History ({adjustmentHistory.length})</summary>
          <div className="mt-4 space-y-3">
            {adjustmentHistory.length ? adjustmentHistory.map((adjustment) => <div key={adjustment.adjustment_id} className="rounded-2xl border border-slate-200 p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2 font-semibold"><span>{adjustment.adjustment_reference} · {adjustment.field_name}</span><span>{adjustment.correction_type === 'reversal' ? 'Reversal' : 'Correction'}</span></div>
              <p className="mt-1 text-slate-600">{adjustmentValueLabel(adjustment, 'original')} → {adjustmentValueLabel(adjustment, 'corrected')} · Difference: GMD {adjustment.adjustment_difference} · {new Date(adjustment.created_at).toLocaleString()}</p>
              <p className="mt-1 text-slate-600">{adjustment.reason}</p>
            </div>) : <p className="text-sm text-slate-600">No administrative adjustments recorded.</p>}
          </div>
        </details> : null}

        {canViewProductFinances ? <section className="rounded-3xl border border-sidrah-200 bg-white p-5 shadow-soft">
          <div>
            <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Product finances</p>
            <h2 className="mt-2 text-xl font-semibold text-slate-900">Tracked product obligations</h2>
            <p className="mt-1 text-sm text-slate-600">Tracked figures are separate from the authoritative vendor balance.</p>
          </div>
          {productFinancialsError ? <p className="mt-4 rounded-2xl bg-rose-50 p-3 text-sm text-rose-700">Tracked product finances are unavailable. Existing vendor balances remain unchanged.</p> : null}
          {productFinancials ? (
            <>
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Historical supplied value</p><p className="mt-1 font-semibold">GMD {formatMoney(financeTotal('historical_supplied_value'))}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Net chargeable value</p><p className="mt-1 font-semibold">GMD {formatMoney(financeTotal('net_chargeable_value'))}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Total payments received</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.totalPaymentsReceived)}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Product-allocated payments</p><p className="mt-1 font-semibold">GMD {formatMoney(financeTotal('allocated_payments'))}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Accounted product payments</p><p className="mt-1 font-semibold">GMD {formatMoney(financeTotal('accounted_recovered_value'))}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Accounted vendor credit</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.accountedCredit)}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Total accounted payments</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.totalAccounted)}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Awaiting accountability</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.awaitingAccountability)}</p></div>
                {financeTotal('retrieved_quantity') > 0 || financeTotal('transferred_in_quantity') > 0 || financeTotal('transferred_out_quantity') > 0 ? <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Stock movements</p><p className="mt-1 font-semibold">{financeTotal('retrieved_quantity') + financeTotal('transferred_in_quantity') + financeTotal('transferred_out_quantity')} units</p></div> : null}
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Tracked outstanding</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.trackedNetBalance)}</p></div>
                <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Unallocated credit</p><p className="mt-1 font-semibold">GMD {formatMoney(productFinancials.unappliedAmount)}</p></div>
              </div>
              <div className="mt-4 space-y-3">
                {productFinancials.products.map((row) => (
                  <details key={row.product_id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <summary className="cursor-pointer list-none text-base font-semibold text-slate-900">{row.product_name ?? row.product_id}</summary>
                    <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                      <div><dt className="text-slate-500">Historical chargeable quantity</dt><dd className="font-semibold">{row.historical_chargeable_quantity ?? row.chargeable_quantity}</dd></div>
                      <div><dt className="text-slate-500">Historical free quantity</dt><dd className="font-semibold">{row.historical_free_quantity ?? row.free_quantity}</dd></div>
                      <div><dt className="text-slate-500">Historical supplied value</dt><dd className="font-semibold">GMD {formatMoney(row.historical_supplied_value ?? row.supplied_value)}</dd></div>
                      <div><dt className="text-slate-500">Retrieved</dt><dd className="font-semibold">{row.retrieved_quantity ?? 0} units · GMD {formatMoney(row.retrieved_value)}</dd></div>
                      <div><dt className="text-slate-500">Transferred in</dt><dd className="font-semibold">{row.transferred_in_quantity ?? 0} units · GMD {formatMoney(row.transferred_in_value)}</dd></div>
                      <div><dt className="text-slate-500">Transferred out</dt><dd className="font-semibold">{row.transferred_out_quantity ?? 0} units · GMD {formatMoney(row.transferred_out_value)}</dd></div>
                      <div><dt className="text-slate-500">Net chargeable quantity</dt><dd className="font-semibold">{row.net_chargeable_quantity ?? row.chargeable_quantity}</dd></div>
                      <div><dt className="text-slate-500">Net chargeable value</dt><dd className="font-semibold">GMD {formatMoney(row.net_chargeable_value ?? row.supplied_value)}</dd></div>
                      <div><dt className="text-slate-500">Net free quantity</dt><dd className="font-semibold">{Number(row.net_free_quantity ?? row.free_quantity ?? 0).toLocaleString()}</dd></div>
                      <div><dt className="text-slate-500">Recovered</dt><dd className="font-semibold">GMD {formatMoney(row.allocated_payments)}</dd></div>
                      <div><dt className="text-slate-500">Outstanding</dt><dd className="font-semibold">GMD {formatMoney(row.outstanding_value)}</dd></div>
                      <div><dt className="text-slate-500">Fully paid units</dt><dd className="font-semibold">{row.fully_paid_units}</dd></div>
                      <div><dt className="text-slate-500">Partially paid units</dt><dd className="font-semibold">{row.partially_paid_units}</dd></div>
                      <div><dt className="text-slate-500">Accounted payment value</dt><dd className="font-semibold">GMD {formatMoney(row.accounted_recovered_value)}</dd></div>
                      <div><dt className="text-slate-500">Awaiting accountability</dt><dd className="font-semibold">GMD {formatMoney(row.recovered_awaiting_accountability)}</dd></div>
                      <div><dt className="text-slate-500">Fully accounted units</dt><dd className="font-semibold">{row.fully_accounted_units}</dd></div>
                      <div><dt className="text-slate-500">Partially accounted units</dt><dd className="font-semibold">{row.partially_accounted_units}</dd></div>
                    </dl>
                  </details>
                ))}
              </div>
              {canEditVendor ? <p className="mt-4 text-xs text-slate-500">Administrative payment corrections and accountability transfers are available through the restricted Product Financials actions.</p> : null}
            </>
          ) : null}
        </section> : null}

        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
          <div className="flex items-center justify-between gap-4">
            <div>
          <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Product summary</p>
              <h2 className="mt-2 text-xl font-semibold text-slate-900">Products and balances</h2>
            </div>
          </div>
          {vendorCredit > 0 ? (
            <p className="mt-4 rounded-2xl bg-emerald-50 p-3 text-sm text-emerald-800">
              Vendor credit: <span className="font-semibold">GMD {formatProductSummaryAmount(vendorCredit)}</span>. This credit is separate from product balances.
            </p>
          ) : null}
          {hasProductReconciliation ? (
            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Financial reconciliation</p>
              <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                <div className="flex justify-between gap-3"><dt>Overall vendor balance</dt><dd className="font-semibold">{vendorCredit > 0 ? `GMD ${formatProductSummaryAmount(vendorCredit)} credit` : `GMD ${formatProductSummaryAmount(authoritativeOutstanding)}`}</dd></div>
                <div className="flex justify-between gap-3"><dt>Verified product outstanding</dt><dd className="font-semibold">GMD {formatProductSummaryAmount(verifiedProductOutstanding)}</dd></div>
                {unattributedOutstanding > 0.005 ? <div className="flex justify-between gap-3"><dt>Outstanding not attributed to a product</dt><dd className="font-semibold">GMD {formatProductSummaryAmount(unattributedOutstanding)}</dd></div> : null}
                {productOutstandingExcess > 0.005 ? <div className="flex justify-between gap-3"><dt>Product outstanding above overall balance</dt><dd className="font-semibold">GMD {formatProductSummaryAmount(productOutstandingExcess)}</dd></div> : null}
                {unallocatedHistoricalPayments > 0.005 ? <div className="flex justify-between gap-3"><dt>Unallocated historical payments</dt><dd className="font-semibold">GMD {formatProductSummaryAmount(unallocatedHistoricalPayments)}</dd></div> : null}
                {unresolvedHistoricalQuantity > 0 ? <div className="flex justify-between gap-3"><dt>Unresolved historical quantity</dt><dd className="font-semibold">{unresolvedHistoricalQuantity.toLocaleString()} units</dd></div> : null}
              </dl>
              {unattributedOutstanding > 0.005 ? <p className="mt-3 text-xs text-amber-800">This difference is not an automatic product allocation. Historical or movement records require review.</p> : null}
              {productOutstandingExcess > 0.005 ? <p className="mt-3 text-xs text-amber-800">Product-level corrections exceed the authoritative vendor balance by this amount. Review the adjustment history; no automatic balance change was applied.</p> : null}
            </div>
          ) : null}

          {showInventoryError ? (
            <div className="rounded-3xl bg-rose-50 p-4 text-sm text-rose-700">
              Unable to load vendor inventory. Vendor details are still available.
            </div>
          ) : null}

          {showEmptyInventory && productAccounts.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-slate-50 p-6 text-sm text-slate-700">
              <p className="font-semibold text-slate-900">This vendor has not received any stock yet. Supply stock to begin tracking their obligation.</p>
              <p className="mt-2">Current stock is 0 until a VendorInventory record exists.</p>
              {canOperateVendor ? <div className="mt-4">
                <a
                  href={`/supply?vendorId=${vendor.vendor_id}`}
                  className="inline-flex rounded-3xl bg-sidrah-500 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-sidrah-600"
                >
                  Supply Stock
                </a>
              </div> : null}
            </div>
          ) : null}

          <div className="mt-6 space-y-3">
            {productAccounts.length > 0 ? (
              <>
                {outstandingProductAccounts.map(renderProductAccount)}
                {settledProductAccounts.length > 0 ? (
                  <details className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <summary className="cursor-pointer list-none font-semibold text-slate-900">Settled Products ({settledProductAccounts.length})</summary>
                    <div className="mt-3 space-y-3">{settledProductAccounts.map(renderProductAccount)}</div>
                  </details>
                ) : null}
                {outstandingProductAccounts.length === 0 ? (
                  <p className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">{authoritativeOutstanding > 0.005 ? 'No outstanding product balances are currently attributed to products; the overall vendor balance above remains outstanding.' : 'No outstanding product balances.'}</p>
                ) : null}
              </>
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">No product history records found.</div>
            )}
          </div>
        </section>

        {canEditVendor ? (
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Stock traceability</p>
                <h2 className="mt-2 text-xl font-semibold text-slate-900">Stock movement history</h2>
                <p className="mt-1 text-sm text-slate-600">Transfers, retrievals, and reversal movements for this vendor.</p>
              </div>
            </div>

            {showStockMovementsError ? (
              <div className="mt-4 rounded-3xl bg-rose-50 p-4 text-sm text-rose-700">
                Unable to load stock movements. Vendor details are still available.
              </div>
            ) : null}

            {showEmptyStockMovements ? (
              <div className="mt-4 rounded-3xl border border-slate-200 bg-slate-50 p-6 text-sm text-slate-700">
                No stock movements recorded for this vendor.
              </div>
            ) : null}

            {hasStockMovements ? (
              <div className="mt-6 space-y-3">
                {stockMovements!.map((movement) => {
                      const isStockReversed = Boolean(movement.stock_reversal_id);
                      const typeLabel =
                        isStockReversed
                          ? 'Reversed'
                          : movement.action_type === 'transfer'
                          ? 'Transferred'
                          : movement.action_type === 'reversal'
                            ? 'Reversed'
                            : 'Retrieved';
                      return (
                        <article key={`${movement.operation_id}-${movement.timestamp}`} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="font-semibold text-slate-900">{typeLabel}</p>
                              <p className="mt-1 text-sm text-slate-600">{movement.product_name || 'Product unavailable — historical record'} · {movement.quantity}</p>
                            </div>
                            <p className="text-right text-xs text-slate-500">{new Date(movement.timestamp).toLocaleString()}</p>
                          </div>
                          <p className="mt-3 text-sm text-slate-700">
                            {movement.action_type === 'transfer' ? (
                              sameVendorId(movement.source_vendor_id, vendorId) ? (
                                <>To {movement.destination_vendor_name ?? 'destination not recorded'}</>
                              ) : sameVendorId(movement.destination_vendor_id, vendorId) ? (
                                <>From {movement.source_vendor_name ?? 'source not recorded'}</>
                              ) : (
                                'Transfer destination/source not recorded'
                              )
                            ) : isStockReversed ? (
                              movement.stock_reversal_reason ? `Reversed: ${movement.stock_reversal_reason}` : 'Reversed — original retrieval compensated'
                            ) : movement.action_type === 'reversal' ? (
                              movement.reversal_reason ? `Reversed: ${movement.reversal_reason}` : 'Reversed — original supply undone'
                            ) : (
                              'Retrieved'
                            )}
                          </p>
                          <p className="mt-2 text-xs text-slate-500">Recorded by {movement.admin_name || 'Actor unavailable — historical record'}</p>
                          {movement.action_type === 'retrieval' ? (
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button type="button" onClick={() => { setReversalMovementId(movement.admin_stock_movement_id ?? null); setReversalReason(''); }} className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">View details</button>
                              {canDeleteVendor && !movement.stock_reversal_id ? <button type="button" onClick={() => { setReversalMovementId(movement.admin_stock_movement_id ?? null); setReversalReason(''); }} className="rounded-xl bg-rose-600 px-3 py-2 text-sm font-semibold text-white">Reverse retrieval</button> : null}
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
              </div>
            ) : null}
          </section>
        ) : null}

        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Transaction history</p>
              <h2 className="mt-2 text-xl font-semibold text-slate-900">All visits</h2>
            </div>
          </div>

          <div className="mt-6">
            <TransactionTable
              transactions={transactions ?? []}
              enableAgentReversal={session?.role === 'agent' && canOperateVendor}
              currentSalesRepId={session?.sales_rep_id}
              canAdministrativeReversal={canEditVendor}
              onReversed={() => { void refetchTransactions(); }}
            />
          </div>
        </section>

        {canDeleteVendor ? (
          <section className="rounded-3xl border border-rose-200 bg-white p-5 shadow-soft">
            <button type="button" onClick={requestDelete} disabled={deleteMutation.isPending} className="rounded-2xl border border-rose-200 bg-white px-4 py-3 text-sm font-semibold text-rose-700 disabled:opacity-50">
              {deleteMutation.isPending ? 'Deleting…' : 'Delete Vendor'}
            </button>
            {deleteError ? <p role="alert" className="mt-3 text-sm text-rose-700">{deleteError}</p> : null}
          </section>
        ) : null}
      </div>
      {reversalMovementId ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/40 p-3 sm:items-center">
          <div role="dialog" aria-modal="true" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-3xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4"><div><p className="text-sm uppercase tracking-[0.18em] text-sidrah-500">Stock retrieval</p><h2 className="mt-1 text-xl font-semibold">Details and reversal</h2></div><button type="button" onClick={() => setReversalMovementId(null)} className="rounded-xl border px-3 py-2 text-sm">Close</button></div>
            {reversalPreview.isLoading ? <p className="mt-5 text-sm text-slate-600">Loading retrieval details…</p> : null}
            {reversalPreview.isError ? <p className="mt-5 rounded-2xl bg-rose-50 p-4 text-sm text-rose-700">Unable to load reversal details.</p> : null}
            {reversalPreview.data ? <div className="mt-5 space-y-4 text-sm">
              <div className="grid gap-3 sm:grid-cols-2"><div><span className="text-slate-500">Vendor</span><p className="font-semibold">{reversalPreview.data.vendor_name} ({reversalPreview.data.vendor_id})</p></div><div><span className="text-slate-500">Product</span><p className="font-semibold">{reversalPreview.data.product_name}</p></div><div><span className="text-slate-500">Retrieved</span><p>{reversalPreview.data.quantity} units · GMD {reversalPreview.data.total_value}</p></div><div><span className="text-slate-500">Original valuation</span><p>GMD {reversalPreview.data.unit_value} per unit</p></div></div>
              {!reversalPreview.data.already_reversed ? <div className="rounded-2xl bg-slate-50 p-4"><p className="font-semibold">If reversed</p><p className="mt-1">Vendor balance: GMD {reversalPreview.data.current_balance} → GMD {reversalPreview.data.expected_balance}</p><p>Company stock: {reversalPreview.data.current_company_stock} → {reversalPreview.data.expected_company_stock}</p><p>Vendor stock: {reversalPreview.data.current_vendor_stock} → {reversalPreview.data.expected_vendor_stock}</p><p className="mt-2 text-xs text-slate-600">Payment allocations and accountability evidence are compensated atomically when a disposition exists; no new payment or handover is created.</p></div> : <div className="rounded-2xl bg-slate-100 p-4"><p className="font-semibold">No further stock reversal</p><p className="mt-1">This retrieval is already reversed. Company stock and vendor stock will not be moved again.</p></div>}
              {!reversalPreview.data.already_reversed && reversalPreview.data.disposition?.pending_count > 0 ? <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="font-semibold text-slate-900">Payment disposition restored with this reversal</p><p className="mt-1 text-slate-700">GMD {reversalPreview.data.disposition.disposition_amount} of linked payment allocation changes will be restored atomically when you confirm.</p><p className="mt-1 text-xs text-slate-600">This removes any retained vendor credit and restores the original product allocation and accountability coverage. No separate correction is required.</p></div> : null}
              {reversalPreview.data.already_reversed && reversalPreview.data.disposition?.pending_count > 0 ? <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4"><p className="font-semibold text-amber-900">Payment disposition correction preview</p><p className="mt-1 text-amber-900">GMD {reversalPreview.data.disposition.disposition_amount} of linked payment allocation changes require append-only compensation.</p><p className="mt-1 text-xs text-amber-800">This restores the original obligation allocation and accountability coverage without changing the original retrieval, payment, handover, or audit records.</p>{reversalPreview.data.disposition.dependent_count > 0 ? <p className="mt-2 font-medium text-amber-900">Blocked: later dependent payment or obligation activity was found.</p> : <><p className="mt-2 font-medium text-amber-900">Ready for separate administrator approval.</p><button type="button" disabled={dispositionCompensationMutation.isPending} onClick={() => dispositionCompensationMutation.mutate({ movement_id: reversalPreview.data!.movement_id, reason: 'Restore original payment allocation and accountability coverage following the reversal of Test 7C.1.' }, { onSuccess: () => { void reversalPreview.refetch(); } })} className="mt-3 rounded-2xl bg-amber-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{dispositionCompensationMutation.isPending ? 'Applying correction…' : 'Apply approved disposition correction'}</button>{dispositionCompensationMutation.error ? <p className="mt-2 text-sm text-rose-700">{dispositionCompensationMutation.error.message}</p> : null}</>}</div> : null}
              {reversalPreview.data.dependent_movement_count > 0 ? <p className="rounded-2xl bg-amber-50 p-4 text-amber-800">This retrieval has later stock movements and cannot be reversed safely.</p> : null}
              {reversalPreview.data.already_reversed ? <p className="rounded-2xl bg-slate-100 p-4 text-slate-700">Already reversed{reversalPreview.data.reversal_reason ? `: ${reversalPreview.data.reversal_reason}` : '.'}</p> : null}
              {canDeleteVendor && reversalPreview.data.safe_to_reverse ? <div><label className="block font-medium">Reason for reversal<textarea value={reversalReason} onChange={(event) => setReversalReason(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-3" placeholder="Explain why this retrieval is being reversed." /></label><button type="button" disabled={!reversalReason.trim() || reversalMutation.isPending} onClick={() => reversalMutation.mutate({ movement_id: reversalPreview.data!.movement_id, reason: reversalReason.trim() }, { onSuccess: () => { setReversalMovementId(null); } })} className="mt-3 rounded-2xl bg-rose-600 px-4 py-3 font-semibold text-white disabled:opacity-50">{reversalMutation.isPending ? 'Saving…' : 'Confirm reversal'}</button>{reversalMutation.error ? <p className="mt-2 text-sm text-rose-700">{reversalMutation.error.message}</p> : null}</div> : null}
            </div> : null}
          </div>
        </div>
      ) : null}
      <MobileBottomNav />
    </main>
  );
}
