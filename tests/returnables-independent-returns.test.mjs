import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { calculateReceiptMicros } from '../src/lib/returnableItemsMath.mjs';
import { ACCESS_CATALOG, roleAllowsAccess } from '../src/lib/authorization.ts';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('independent receipt math handles full, partial and excess quantities without credits', () => {
  assert.deepEqual(calculateReceiptMicros(5_000_000n, 5_000_000n), { actual: 5_000_000n, applied: 5_000_000n, excess: 0n, balanceAfter: 0n });
  assert.deepEqual(calculateReceiptMicros(10_000_000n, 4_000_000n), { actual: 4_000_000n, applied: 4_000_000n, excess: 0n, balanceAfter: 6_000_000n });
  assert.deepEqual(calculateReceiptMicros(6_000_000n, 9_000_000n), { actual: 9_000_000n, applied: 6_000_000n, excess: 3_000_000n, balanceAfter: 0n });
});

test('independent and Delivery Request receipts share one immutable ledger posting helper', () => {
  const service = read('src/services/returnableItemsService.ts');
  const helper = service.slice(service.indexOf('async function postReceiptLedger'), service.indexOf('export async function recordDeliveryRequestReceipts'));
  const delivery = service.slice(service.indexOf('export async function recordDeliveryRequestReceipts'), service.indexOf('export async function recordIndependentReturn'));
  const standalone = service.slice(service.indexOf('export async function recordIndependentReturn'), service.indexOf('async function applyAccountDelta'));
  assert.match(helper, /calculateReceiptMicros\(input\.balanceBefore, input\.actual\)/);
  assert.match(helper, /actual_received_quantity: fmt\(input\.actual\)/);
  assert.match(helper, /excess_quantity: fmt\(excess\)/);
  assert.match(helper, /await writeApplications\(connection, transactionId, allocations\)/);
  assert.match(delivery, /postReceiptLedger\(connection/);
  assert.match(standalone, /postReceiptLedger\(connection/);
});

test('independent returns are transactionally locked, positive, audited and idempotent', () => {
  const service = read('src/services/returnableItemsService.ts');
  const route = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/returns/route.ts');
  const implementation = service.slice(service.indexOf('export async function recordIndependentReturn'), service.indexOf('async function applyAccountDelta'));
  assert.match(implementation, /return transaction\(async \(connection\)/);
  assert.match(implementation, /quantityMicros\(input\.quantityReceived, 'quantity_received', Number\(scheme\.quantity_precision\), false\)/);
  assert.match(implementation, /await lockAccount\(connection, vendorId, schemeId\)/);
  assert.match(implementation, /key: eventKey,[\s\S]*type: 'admin'/);
  assert.match(implementation, /actor_user_id: actorUserId/);
  assert.match(implementation, /replayed: true/);
  assert.match(implementation, /replayed: false/);
  assert.match(route, /requirePermission\(request, 'returnables\.returns\.record'\)/);
});

test('only delivery staff and administrators have the return-record capability', () => {
  assert.equal(roleAllowsAccess('delivery', ACCESS_CATALOG.returnablesReturnsRecord), true);
  assert.equal(roleAllowsAccess('admin', ACCESS_CATALOG.returnablesReturnsRecord), true);
  assert.equal(roleAllowsAccess('super_admin', ACCESS_CATALOG.returnablesReturnsRecord), true);
  assert.equal(roleAllowsAccess('agent', ACCESS_CATALOG.returnablesReturnsRecord), false);
});

test('return form previews exact balance effects and retains the operation key for retries', () => {
  const ui = read('src/components/returnables/returnable-account-detail.tsx');
  assert.match(ui, /Quantity physically received/);
  assert.match(ui, /calculateReceiptMicros\(currentMicros, receivedMicros\)/);
  assert.match(ui, /Outstanding after return/);
  assert.match(ui, /Extra received:[\s\S]*no credit is created/);
  assert.match(ui, /sessionStorage\.setItem\(storageKey/);
  assert.match(ui, /operation_id: opId/);
  assert.match(ui, /Retry same return/);
});
