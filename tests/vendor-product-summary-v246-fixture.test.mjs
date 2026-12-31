import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const inventoryRoute = await readFile('src/app/api/vendorinventory/route.ts', 'utf8');
const calculator = await readFile('src/lib/reporting/vendorProductBalances.ts', 'utf8');

function effectiveRetrievalQuantity(movements, reversedVisitOperationIds) {
  return movements
    .filter((movement) => movement.movement_type === 'retrieval')
    .filter((movement) => !movement.reversal_id)
    .filter((movement) => !reversedVisitOperationIds.has(movement.operation_id))
    .reduce((sum, movement) => sum + movement.quantity, 0);
}

test('V246 fixture: a visit-reversal retrieval is not deducted twice', () => {
  const movements = [
    { movement_type: 'retrieval', operation_id: 'REV_31ffbc041ffa4d55', quantity: 1000, reversal_id: null },
    { movement_type: 'retrieval', operation_id: 'REV_20dd2d05652d4e70', quantity: 4, reversal_id: null },
  ];
  const reversedVisitOperationIds = new Set(['REV_31ffbc041ffa4d55', 'REV_20dd2d05652d4e70']);
  assert.equal(effectiveRetrievalQuantity(movements, reversedVisitOperationIds), 0);
  assert.equal(9 - effectiveRetrievalQuantity(movements, reversedVisitOperationIds), 9);
  assert.match(inventoryRoute, /reversal_visit\.reversal_operation_id = asm\.operation_id/);
  assert.match(inventoryRoute, /reversal_visit\.is_reversed = TRUE/);
});

test('V246 fixture: an ordinary retrieval remains effective', () => {
  const movements = [
    { movement_type: 'retrieval', operation_id: 'ADMIN_RETRIEVAL_1', quantity: 2, reversal_id: null },
  ];
  assert.equal(effectiveRetrievalQuantity(movements, new Set()), 2);
  assert.match(calculator, /account\.supplied_quantity -= removedQuantity/);
});
