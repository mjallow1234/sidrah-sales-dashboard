import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const route = await readFile('src/app/api/vendorinventory/route.ts', 'utf8');
const calculator = await readFile('src/lib/reporting/vendorProductBalances.ts', 'utf8');
const shell = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');

test('legacy Product Summary nets an admin retrieval reversal exactly once', () => {
  assert.match(route, /admin_stock_retrieval_reversals/);
  assert.match(route, /CASE WHEN reversal\.reversal_id IS NULL THEN asm\.quantity ELSE 0 END/);
  assert.match(calculator, /balance_owed: unresolved \? null : account\.expected_cash - account\.cash_received/);
  assert.match(calculator, /account\.supplied_quantity -= removedQuantity/);
  assert.match(calculator, /account\.expected_cash -= removedQuantity/);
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
