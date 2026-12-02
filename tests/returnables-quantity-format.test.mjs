import test from 'node:test';
import assert from 'node:assert/strict';
import { formatReturnableQuantity, isReturnableQuantityValid } from '../src/lib/returnableQuantityFormat.mjs';
import { calculateReceiptMicros } from '../src/lib/returnableItemsMath.mjs';

test('formats zero-precision scheme quantities without trailing decimals', () => {
  assert.equal(formatReturnableQuantity('5.000000', 0), '5');
  assert.equal(formatReturnableQuantity('3.000000', 0), '3');
  assert.equal(formatReturnableQuantity('8.000000', 0), '8');
});

test('formats decimal scheme quantities without insignificant zeroes', () => {
  assert.equal(formatReturnableQuantity('1.250000', 2), '1.25');
  assert.equal(formatReturnableQuantity('1.000000', 2), '1');
});

test('does not round unexpected nonzero precision away', () => {
  assert.equal(formatReturnableQuantity('1.250001', 2), '1.250001');
});

test('validates inputs against configured scheme precision', () => {
  assert.equal(isReturnableQuantityValid('5', 0), true);
  assert.equal(isReturnableQuantityValid('5.5', 0), false);
  assert.equal(isReturnableQuantityValid('1.25', 2), true);
  assert.equal(isReturnableQuantityValid('1.250', 2), false);
  assert.equal(isReturnableQuantityValid('-1.25', 2), false);
  assert.equal(isReturnableQuantityValid('-1.25', 2, { allowNegative: true }), true);
  assert.equal(isReturnableQuantityValid('0', 0, { allowZero: false }), false);
});

test('display formatting does not change exact balance arithmetic or stored decimal text', () => {
  const stored = '1.250000';
  const receipt = calculateReceiptMicros(5_000_000n, 1_250_000n);
  assert.equal(formatReturnableQuantity(stored, 2), '1.25');
  assert.equal(stored, '1.250000');
  assert.deepEqual(receipt, { actual: 1_250_000n, applied: 1_250_000n, excess: 0n, balanceAfter: 3_750_000n });
});
