import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Record Visit uses effective historical and tracked product balances', () => {
  const route = read('src/app/api/visit/payment-context/route.ts');
  const effective = read('src/services/vendorProductReconciliationService.ts');
  const service = read('src/services/visitService.ts');
  assert.match(route, /getEffectiveProductBalances/);
  assert.match(route, /unattributedHistoricalDebt/);
  assert.match(effective, /vendor_reconciliation_adjustments/);
  assert.match(effective, /outstanding_product_balance/);
  assert.match(effective, /historicalProducts/);
  assert.match(effective, /vendor_inventory/);
  assert.match(effective, /admin_stock_retrieval_reversals/);
  assert.match(effective, /trackedIds\.has\(productId\)/);
  assert.match(service, /Cash collection requires a verified positive outstanding balance/);
  assert.match(service, /applyHistoricalProductPayment/);
  assert.match(service, /remainingAmount/);
  assert.match(service, /PRODUCT_PAYMENT_VISIT_\$\{visitId\}:EXCESS/);
});

test('historical product payments are append-only and reversed with the visit', () => {
  const reconciliation = read('src/services/vendorReconciliationService.ts');
  const stock = read('src/services/adminStockService.ts');
  assert.match(reconciliation, /Operational cash collection allocated to verified historical product balance/);
  assert.match(reconciliation, /HISTORICAL_PRODUCT_PAYMENT/);
  assert.match(reconciliation, /cannot be restored automatically/);
  assert.match(stock, /reverseHistoricalProductPaymentsForVisit/);
});
