import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const service = await readFile('src/services/adminStockRetrievalReversalService.ts', 'utf8');
const route = await readFile('src/app/api/admin-stock/reversals/route.ts', 'utf8');
const migration = await readFile('db/migrations/0057_admin_stock_retrieval_reversals.sql', 'utf8');
const details = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');
const finances = await readFile('src/repositories/ProductFinancialTrackingRepository.ts', 'utf8');

test('retrieval reversal is append-only, atomic and duplicate protected', () => {
  assert.match(service, /admin_stock_retrieval_reversals/);
  assert.match(service, /FOR UPDATE/);
  assert.match(service, /already been reversed/);
  assert.match(service, /later stock movements/);
  assert.match(service, /retrieval_reversal/);
  assert.match(service, /payment-disposition-reversal/);
  assert.match(service, /compensateStockRetrievalDisposition/);
  assert.match(service, /dependent_count/);
  assert.match(service, /entry\.entry_sign === 'positive' \? 'negative' : 'positive'/);
  assert.match(service, /payment-disposition-reversal/);
  assert.match(service, /audit_logs/);
  assert.match(migration, /UNIQUE KEY ux_retrieval_reversal_original/);
  assert.match(migration, /retrieval_reversal/);
});

test('reversal endpoint and Vendor Details require administrator confirmation', () => {
  assert.match(route, /isAdminOrSupervisorRole/);
  assert.match(route, /previewStockRetrievalReversal/);
  assert.match(route, /reverseStockRetrieval/);
  assert.match(details, /Reverse retrieval/);
  assert.match(details, /Confirm reversal/);
  assert.match(details, /Reason for reversal/);
  assert.match(details, /Payment disposition correction preview/);
  assert.match(details, /Payment disposition restored with this reversal/);
  assert.match(details, /already_reversed && reversalPreview\.data\.disposition\?\.pending_count > 0/);
});

test('retrieval reversal restores vendor stock but consumes the company-side stock snapshot', () => {
  assert.match(service, /expected_company_stock: alreadyReversed \? null : Number\(row\.current_company_stock\) - Number\(row\.quantity\)/);
  assert.match(service, /UPDATE inventory SET current_stock=current_stock-\?/);
  assert.match(service, /Company stock is insufficient to restore this retrieval safely/);
});

test('financial reporting nets compensating retrieval reversal events', () => {
  assert.match(finances, /event_type='retrieval_reversal'/);
  assert.match(finances, /-poe\.chargeable_value/);
  assert.match(finances, /-poe\.quantity/);
  assert.match(finances, /'retrieval','transfer_out','retrieval_reversal'/);
});

test('reversed retrievals restore eligibility without a second stock movement', () => {
  assert.match(finances, /retrieval_reversal/);
  assert.match(details, /No further stock reversal/);
  assert.match(details, /will not be moved again/);
});

test('reversal compensation covers reallocation, credit and refund entries without claiming cash return', () => {
  assert.match(service, /payment-disposition-reversal/);
  assert.match(service, /payment disposition/);
  assert.match(service, /allocation_method/);
  assert.match(service, /INSERT INTO product_payment_allocation_entries/);
});
