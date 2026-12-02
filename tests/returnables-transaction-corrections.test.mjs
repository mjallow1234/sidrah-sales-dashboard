import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('corrections append an audited ledger entry and never update the original transaction', () => {
  const service = read('src/services/returnableItemsService.ts');
  const correction = service.slice(service.indexOf('export async function correctReturnableTransaction'), service.indexOf('export async function listReturnableAccounts'));
  assert.match(correction, /transaction_type: 'correction'/);
  assert.match(correction, /related_transaction_id: transactionId/);
  assert.match(correction, /actor_user_id: actorUserId/);
  assert.match(correction, /reason, actor_user_id: actorUserId, occurred_at: stamp/);
  assert.match(correction, /LIMIT 1 FOR UPDATE/);
  assert.match(correction, /priorCorrections.length/);
  assert.doesNotMatch(correction, /UPDATE returnable_ledger_transactions|DELETE FROM returnable_ledger_transactions/);
});

test('receipt corrections compensate immutable liability applications and respect no-credit balance rules', () => {
  const service = read('src/services/returnableItemsService.ts');
  const correction = service.slice(service.indexOf('export async function correctReturnableTransaction'), service.indexOf('export async function listReturnableAccounts'));
  assert.match(correction, /oldApplied - correctedApplied/);
  assert.match(correction, /fmt\(-release\)/);
  assert.match(correction, /The corrected return exceeds the currently available outstanding obligations/);
  assert.match(correction, /balanceBefore \+ delta < 0n/);
});

test('Visit reversal includes added positive obligation corrections while negative corrections consume original liability', () => {
  const service = read('src/services/returnableItemsService.ts');
  const reversal = service.slice(service.indexOf('export async function recordVisitReversal'), service.indexOf('export interface ReturnableReceiptInput'));
  assert.match(reversal, /transaction_type = 'correction' AND quantity_delta > 0/);
  assert.match(reversal, /related_transaction_id IN/);
  assert.match(reversal, /liabilities\(connection, vendorId, schemeId, String\(original\.transaction_id\)\)/);
});

test('correction endpoint requires administrator adjustment permission and authenticated actor', () => {
  const route = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/transactions/[transactionId]/correction/route.ts');
  assert.match(route, /requirePermission\(request, 'returnables\.adjustments\.manage'\)/);
  assert.match(route, /!isAdminRole\(session\.role\) \|\| !session\.userId/);
  assert.match(route, /actorUserId: session\.userId/);
});

test('generic manual adjustments cannot bypass the audited quantity correction flow', () => {
  const service = read('src/services/returnableItemsService.ts');
  const adjustment = service.slice(service.indexOf('export async function createAdministrativeAdjustment'), service.indexOf('export async function correctReturnableTransaction'));
  assert.match(adjustment, /if \(correctionOf\) throw new ReturnableItemsError/);
  assert.match(adjustment, /Correct transaction action/);
});
