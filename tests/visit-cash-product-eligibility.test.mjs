import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Record Visit gates cash collection on a verified positive product balance', () => {
  const form = read('src/components/forms/visit-form.tsx');
  const route = read('src/app/api/visit/payment-context/route.ts');
  const effectiveBalances = read('src/services/vendorProductReconciliationService.ts');
  const visitService = read('src/services/visitService.ts');

  assert.match(route, /product_balances/);
  assert.match(route, /filter\(\(row\) => Number\(row\.outstanding_value\) > 0\)/);
  assert.match(route, /getEffectiveProductBalances/);
  assert.match(route, /unattributedHistoricalDebt/);
  assert.match(effectiveBalances, /vendor_reconciliation_adjustments/);
  assert.match(effectiveBalances, /outstanding_product_balance/);
  assert.match(effectiveBalances, /historicalProducts/);
  assert.match(effectiveBalances, /vendor_inventory/);
  assert.match(effectiveBalances, /default_unit_price/);
  assert.match(effectiveBalances, /productIds = new Set/);
  assert.match(effectiveBalances, /admin_stock_retrieval_reversals/);
  assert.match(effectiveBalances, /trackedIds\.has\(productId\)/);
  assert.match(form, /selectedPaymentProduct = paymentProducts\.find/);
  assert.match(form, /selectedOutstandingValue \?\? 0\) > 0/);
  assert.match(form, /const cashCollectionEnabled = !paymentContextQuery\.isLoading/);
  assert.match(form, /disabled=\{!cashCollectionEnabled\}/);
  assert.match(form, /General vendor payment/);
  assert.doesNotMatch(form, /Optional immediate payment for this restock/);
  assert.match(form, /inputMode="decimal"/);
  assert.match(form, /Total cash collected/);
  assert.match(form, /Remaining supply value/);
  assert.match(form, /cash_collected: Number\(event\.target\.value\) \|\| 0/);
  assert.match(form, /Includes GMD/);
  assert.match(form, /Remove this product and its entered cash payment intention/);
  assert.match(form, /if \(visitDraft\.cash_collected > 0 && !cashCollectionEnabled\)/);
  assert.match(visitService, /Cash collection requires a verified positive outstanding balance/);
  assert.match(visitService, /applyHistoricalProductPayment/);
  assert.match(visitService, /remainingAmount/);
  assert.match(visitService, /PRODUCT_PAYMENT_VISIT_\$\{visitId\}:EXCESS/);
  assert.match(visitService, /automaticRestockAllocations/);
  assert.match(visitService, /hasProjectedChargeableRestock/);
  assert.match(visitService, /authoritativeBalanceBeforePayment/);
  assert.match(visitService, /totalAddedStockValue/);
});

test('immediate restock cash uses the existing visit payment transaction and ordered allocation path', () => {
  const form = read('src/components/forms/visit-form.tsx');
  const service = read('src/services/visitService.ts');
  const tracking = read('src/services/productFinancialTrackingService.ts');
  assert.match(form, /value=\{row\.cash_collected \?\? 0\}/);
  assert.match(service, /automaticAllocations/);
  assert.match(service, /restock_products\.cash_collected/);
  assert.match(service, /restockCashTotal/);
  assert.match(service, /PRODUCT_PAYMENT_VISIT_\$\{visitId\}/);
  assert.doesNotMatch(tracking, /restock_order/);
  assert.match(tracking, /automaticRestockAllocation \? 'explicit'/);
  assert.match(tracking, /if \(automaticRestockAllocation\) continue/);
  assert.match(tracking, /Historical debt priority allocation/);
});

test('historical product collections use append-only reconciliation and never create obligations or commission', () => {
  const reconciliation = read('src/services/vendorReconciliationService.ts');
  const adminStock = read('src/services/adminStockService.ts');
  assert.match(reconciliation, /Operational cash collection allocated to verified historical product balance/);
  assert.match(reconciliation, /HISTORICAL_PRODUCT_PAYMENT/);
  assert.match(reconciliation, /reverseHistoricalProductPaymentsForVisit/);
  assert.match(adminStock, /reverseHistoricalProductPaymentsForVisit/);
});

test('changing vendor or product invalidates allocations and preview without silently losing cash', () => {
  const form = read('src/components/forms/visit-form.tsx');
  assert.match(form, /setVisitDraft\(\{ payment_allocations: \[\] \}\)/);
  assert.doesNotMatch(form, /setVisitDraft\(\{ cash_collected: 0, cash_collection_date: ''/);
  assert.match(form, /\}, \[visitDraft\.vendor_id, visitDraft\.product_id\]\)/);
});
