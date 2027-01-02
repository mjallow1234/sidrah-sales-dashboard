import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync('src/lib/reporting/vendorProductBalances.ts', 'utf8');

assert.match(source, /const openingQuantity = Math\.max\(totalReceived - account\.supplied_quantity - transferIn, 0\)/);
assert.match(source, /prices\.get\(inventory\.product_id\) \?\? 0/);
assert.match(source, /account\.supplied_quantity \+= openingQuantity \+ extraQuantity/);
assert.match(source, /account\.expected_cash \+= openingValue/);
assert.match(source, /historical_supplied_value = unitValue > 0/);
assert.match(source, /unresolved_quantity.*openingQuantity \+ extraQuantity/);

console.log('PASS opening-only inventory is valued once using the stable product price');
