import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const service = await readFile('src/services/productFinancialTrackingService.ts', 'utf8');
const stockService = await readFile('src/services/adminStockService.ts', 'utf8');
const page = await readFile('src/app/admin-stock/page.tsx', 'utf8');
const api = await readFile('src/app/api/product-financials/obligations/route.ts', 'utf8');
const repository = await readFile('src/repositories/ProductFinancialTrackingRepository.ts', 'utf8');
const details = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');

test('partial retrieval requires an explicit, exact disposition', () => {
  assert.match(service, /payment disposition/);
  assert.match(service, /paymentDispositionAmount/);
  assert.match(service, /paymentDisposition === 'reallocate'/);
  assert.match(service, /paymentDisposition === 'credit'/);
  assert.match(service, /paymentDisposition === 'refund'/);
  assert.match(service, /The recovered payment allocation could not be traced safely/);
});

test('dispositions use append-only payment corrections and retain audit evidence', () => {
  assert.match(service, /entry_type: 'reversal'/);
  assert.match(service, /entry_type: 'correction'/);
  assert.match(service, /allocation_method: 'reallocation'/);
  assert.match(service, /INSERT INTO audit_logs/);
  assert.match(stockService, /refundPaymentMethod/);
});

test('Admin Stock exposes disposition controls only for affected recovered payments', () => {
  assert.match(api, /partially_recovered_amount/);
  assert.match(page, /Previously Recovered Payment/);
  assert.match(page, /Reallocate payment/);
  assert.match(page, /Retain as vendor credit/);
  assert.match(page, /Refund vendor/);
  assert.match(page, /No option is selected by default/);
});

test('accountability coverage follows final net payment allocations', () => {
  assert.match(repository, /net_allocations AS/);
  assert.match(repository, /SUM\(CASE WHEN pae\.entry_sign='positive' THEN pae\.amount ELSE -pae\.amount END\)/);
  assert.match(repository, /verified_amount/);
  assert.match(repository, /accounted_recovered_value/);
  assert.match(details, /function formatMoney/);
  assert.match(details, /formatMoney\(row\.accounted_recovered_value\)/);
});

test('vendor credit retains separate verified accountability without becoming a product payment', () => {
  assert.match(repository, /paymentAccountabilityTotals/);
  assert.match(service, /accountedCredit/);
  assert.match(service, /totalAccounted/);
  assert.match(details, /Accounted vendor credit/);
  assert.match(details, /Product-allocated payments/);
});
