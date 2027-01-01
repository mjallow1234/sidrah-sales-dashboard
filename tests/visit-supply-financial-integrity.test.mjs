import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assertVisitSnapshotFieldsUnchanged,
  nonNegativeInteger,
  nonNegativeMoney,
  requiredText,
} from '../src/lib/visitSupplyInput.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('generic Visit updates reject quantity and price/value snapshot changes before SQL execution', () => {
  for (const update of [
    { stock_added: 4 },
    { unit_price: '5.00' },
    { expected_cash: '20.00' },
  ]) {
    assert.throws(() => assertVisitSnapshotFieldsUnchanged(update), (error) => {
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, 'IMMUTABLE_VISIT_SNAPSHOT');
      return true;
    });
  }
  assert.doesNotThrow(() => assertVisitSnapshotFieldsUnchanged({ notes: 'Correct spelling only' }));

  const repository = read('src/repositories/VisitRepository.ts');
  assert.match(repository, /assertVisitSnapshotFieldsUnchanged\(updates/);
  assert.doesNotMatch(repository, /parts\.push\('stock_added = \?'/);
  assert.ok(repository.indexOf('assertVisitSnapshotFieldsUnchanged(updates') < repository.indexOf('const parts: string[]'));
});

test('Visit required fields, non-negative integer stock, and decimal cash are validated', () => {
  assert.equal(requiredText('  V001 ', 'vendor_id'), 'V001');
  assert.equal(requiredText('P001', 'product_id'), 'P001');
  assert.equal(requiredText('Cash', 'payment_method'), 'Cash');
  for (const [value, field] of [[undefined, 'vendor_id'], ['', 'product_id'], ['  ', 'payment_method']]) {
    assert.throws(() => requiredText(value, field), /is required/);
  }

  assert.equal(nonNegativeInteger(0, 'stock_added'), 0);
  assert.equal(nonNegativeInteger('12', 'stock_added'), 12);
  for (const value of [-1, 1.5, 2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY, 'abc', '']) {
    assert.throws(() => nonNegativeInteger(value, 'stock_added'), /whole number/);
  }

  assert.equal(nonNegativeMoney(1.1, 'cash_collected'), '1.10');
  assert.equal(nonNegativeMoney('1.15', 'cash_collected'), '1.15');
  assert.equal(nonNegativeMoney(0, 'cash_collected'), '0.00');
  for (const value of [-0.01, '1.001', 'not-money', '', '10000000000000000.00', Number.NaN]) {
    assert.throws(() => nonNegativeMoney(value, 'cash_collected'), /must be/);
  }
});

test('Supply quantity must be a positive whole number matching the Visit stock_added column', () => {
  const service = read('src/services/supplyService.ts');
  assert.match(service, /nonNegativeInteger\(value, 'quantity', \{ allowZero: false \}\)/);
  assert.equal(nonNegativeInteger(3, 'quantity', { allowZero: false }), 3);
  for (const value of [0, -1, 2.5, 'bad']) {
    assert.throws(() => nonNegativeInteger(value, 'quantity', { allowZero: false }));
  }
  assert.match(read('db/migrations/0001_create_schema.sql'), /stock_added INT NOT NULL/);
});

test('Visit and Supply creation capture the locked product price and persist matching snapshots', () => {
  const visit = read('src/services/visitService.ts');
  const supply = read('src/services/supplyService.ts');
  const product = read('src/services/productService.ts');
  assert.match(visit, /requiredText\(payload\.vendor_id, 'vendor_id'\)/);
  assert.match(visit, /requestedProductId = typeof payload\.product_id === 'string'/);
  assert.match(visit, /restock-only|general vendor payment|productId = requestedProductId/);
  assert.match(visit, /requiredText\(payload\.payment_method, 'payment_method'\)/);
  assert.match(visit, /nonNegativeInteger\(payload\.stock_added, 'stock_added'\)/);
  assert.match(visit, /nonNegativeMoney\(payload\.cash_collected, 'cash_collected'\)/);
  assert.match(visit, /SELECT product_id, default_unit_price FROM products WHERE product_id = \? FOR UPDATE/);
  assert.match(visit, /expected_cash: visitExpectedCashSnapshot/);
  assert.match(visit, /unit_price: unitPriceSnapshot/);

  assert.match(supply, /SELECT product_id, default_unit_price FROM products WHERE product_id = \? LIMIT 1 FOR UPDATE/);
  assert.match(supply, /expected_cash: visitExpectedCashSnapshot/);
  assert.match(supply, /unit_price: unitPriceSnapshot/);
  assert.match(product, /return transaction\(async \(connection\)/);
  assert.match(product, /getUnitPriceForUpdate\(productId\)/);
});

test('candidate keeps the release exclusions and report valuation protects saved snapshots', () => {
  const migrations = fs.readdirSync(new URL('../db/migrations/', import.meta.url));
  assert.ok(migrations.some((name) => name.startsWith('0053_')));
  assert.ok(migrations.some((name) => name.startsWith('0054_')));
  assert.ok(migrations.some((name) => name.startsWith('0058_')));
  assert.match(read('src/services/visitService.ts'), /returnableItemsService/);
  assert.match(read('src/services/supplyService.ts'), /returnableItemsService/);
  assert.match(read('src/repositories/reports/FinancialReportsRepository.ts'), /visit_price_valuation_snapshots/);
  assert.match(read('src/repositories/reports/FinancialReportsRepository.ts'), /expected_cash/);
});
