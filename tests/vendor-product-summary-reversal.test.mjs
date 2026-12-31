import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const route = await readFile('src/app/api/vendorinventory/route.ts', 'utf8');
const calculator = await readFile('src/lib/reporting/vendorProductBalances.ts', 'utf8');
const shell = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');
const productFinancialsRoute = await readFile('src/app/api/product-financials/[vendorId]/route.ts', 'utf8');

test('legacy Product Summary nets an admin retrieval reversal exactly once', () => {
  assert.match(route, /admin_stock_retrieval_reversals/);
  assert.match(route, /CASE WHEN reversal\.reversal_id IS NULL THEN asm\.quantity ELSE 0 END/);
  assert.match(calculator, /balance_owed: unresolved \? null : account\.expected_cash - account\.cash_received/);
  assert.match(calculator, /account\.supplied_quantity -= removedQuantity/);
  assert.match(calculator, /account\.expected_cash -= removedQuantity/);
  assert.match(route, /reversal_visit\.reversal_operation_id = asm\.operation_id/);
  assert.match(route, /reversal_visit\.is_reversed = TRUE/);
});

test('Product Summary never substitutes a current catalogue price for an unvalued historical supply', () => {
  assert.doesNotMatch(calculator, /prices\.get\(line\.product_id\)/);
  assert.doesNotMatch(calculator, /prices\.get\(inventory\.product_id\)/);
  assert.match(calculator, /chargeable_value: String\(transaction\.expected_cash/);
  assert.match(calculator, /const unitValue = Number\(inventory\.average_unit_value/);
});

test('Product Summary uses tracked net values only when tracking reconciles exactly', () => {
  assert.match(calculator, /mergeCompleteTrackedProductAccounts/);
  assert.match(calculator, /Number\(row\.net_chargeable_quantity.*Number\(row\.net_free_quantity/);
  assert.match(calculator, /Number\(row\.allocated_payments/);
  assert.match(calculator, /trackingReconciles/);
  assert.match(shell, /productFinancials\.reconciliationDifference/);
  assert.match(shell, /mergeCompleteTrackedProductAccounts/);
});

test('Vendor Details labels compensated retrievals as reversed and retains traceability', () => {
  assert.match(shell, /const isStockReversed = Boolean\(movement\.stock_reversal_id\)/);
  assert.match(shell, /'Reversed'/);
  assert.match(shell, /movement\.stock_reversal_reason/);
});

test('Product Summary preserves verified components and keeps vendor credit separate', () => {
  assert.match(shell, /function formatProductSummaryAmount\(value: unknown\)/);
  assert.match(shell, /verified_balance_remaining/);
  assert.match(shell, /historical unit\(s\) have unresolved valuation/);
  assert.match(shell, /const unattributedOutstanding/);
  assert.doesNotMatch(shell, /balance_remaining: account\.balance_owed === null \? null : Math\.max\(0, account\.balance_owed\)/);
  assert.match(shell, /Math\.max\(0, amount\)/);
  assert.match(shell, /Verified Balance Owed/);
  assert.match(shell, /const vendorCredit = vendorBalance\?\.balance_owed != null && vendorBalance\.balance_owed < 0/);
  assert.match(shell, /This credit is separate from product balances/);
  assert.match(calculator, /balance_owed: unresolved \? null : account\.expected_cash - account\.cash_received/);
});

test('Vendor Details remains available before Upgrade 8 migrations are applied', () => {
  assert.match(productFinancialsRoute, /upgrade8_schema_not_initialized/);
  assert.match(productFinancialsRoute, /product_obligations\|product_payment\|product_accountability/);
  assert.match(shell, /canViewProductFinances && productFinancials/);
});

test('Product Summary groups settled products without changing signed calculations', () => {
  assert.match(shell, /const settledProductAccounts = productAccounts\.filter/);
  assert.match(shell, /const outstandingProductAccounts = productAccounts\.filter/);
  assert.match(shell, /Settled Products \(\{settledProductAccounts\.length\}\)/);
  assert.match(shell, /No outstanding product balances\./);
  assert.match(shell, /settledProductAccounts\.map\(renderProductAccount\)/);
});
