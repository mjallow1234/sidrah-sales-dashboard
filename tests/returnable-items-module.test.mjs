import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { calculateObligationMicros, calculateReceiptMicros, calculateVisitReversalMicros } from '../src/lib/returnableItemsMath.mjs';
import { isSourceInCutoverSet, payloadHashesMatch } from '../src/lib/returnableSourceEvent.mjs';
import { orderReconciliationSourceEvents, sourceTimestampMicros } from '../src/lib/returnableReconciliationOrder.mjs';
import { calculateHistoricalPostingMicros, signedBalanceDeltaMicros } from '../src/lib/returnableReconciliationPosting.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const migration = read('db/migrations/0049_create_returnable_items_module.sql');
const migration50 = read('db/migrations/0050_returnable_cutovers_and_legacy_integrity.sql').replace(/\r\n/g, '\n');
const ledger = read('src/services/returnableItemsService.ts');
const visit = read('src/services/visitService.ts');
const supply = read('src/services/supplyService.ts');
const reversal = read('src/services/adminStockService.ts');
const delivery = read('src/services/deliveryService.ts');
const deliveryRepo = read('src/repositories/DeliveryRepository.ts');
const accountRepo = read('src/repositories/ReturnableItemsRepository.ts');
const schemeManager = read('src/components/returnables/returnable-scheme-manager.tsx');
const schemesRoute = read('src/app/api/returnables/schemes/route.ts');
const accountDetail = read('src/components/returnables/returnable-account-detail.tsx');
const adminAdjustments = read('src/components/returnables/returnable-admin-adjustments.tsx');
const auth = read('src/lib/authorization.ts');
const middleware = read('src/middleware.ts');
const route = read('src/app/api/returnables/accounts/route.ts');
const details = read('src/components/deliveries/delivery-details.tsx');
const reconciliation = read('src/app/api/returnables/reconciliation/[batchId]/approve/route.ts');

test('migration creates generic versioned scheme, account, source, ledger, application and reconciliation entities', () => {
  for (const table of ['returnable_schemes', 'returnable_scheme_versions', 'returnable_scheme_product_rules', 'returnable_vendor_accounts', 'returnable_source_events', 'returnable_ledger_transactions', 'returnable_ledger_applications', 'returnable_reconciliation_batches', 'returnable_reconciliation_items']) {
    assert.match(migration, new RegExp(`CREATE TABLE ${table}\\s*\\(`));
  }
  assert.match(migration, /UNIQUE KEY ux_returnable_source_event_key/);
  assert.match(migration, /UNIQUE KEY ux_returnable_ledger_idempotency/);
  assert.match(migration, /DECIMAL\(18,6\)/);
  assert.match(migration, /REFERENCES visit_logs \(visit_id\)/);
  assert.match(migration, /REFERENCES deliveries \(delivery_id\)/);
});

test('Returnables permissions are registered for the existing audited permission controls', () => {
  for (const permission of [
    'returnables.balances.view',
    'returnables.returns.record',
    'returnables.history.view',
    'returnables.adjustments.manage',
    'returnables.schemes.manage',
    'returnables.reconciliation.manage',
  ]) assert.ok(migration.includes(`'${permission}'`), `migration 0049 must register ${permission}`);
});

test('standard Visits and Supply stock additions post obligations in their source transaction', () => {
  assert.match(visit, /recordVisitObligations\(connection/);
  assert.match(supply, /recordVisitObligations\(connection/);
  assert.match(ledger, /FROM returnable_scheme_product_rules|JOIN returnable_scheme_product_rules/);
  assert.match(ledger, /effective_from <= \? AND \(v\.effective_to IS NULL OR v\.effective_to > \?\)/);
  assert.match(ledger, /visit:\$\{input\.visitId\}:scheme:\$\{schemeId\}:obligation/);
  assert.match(visit, /await lockReturnableSourceGate\(connection\)/);
  assert.match(supply, /await lockReturnableSourceGate\(connection\)/);
  assert.ok(visit.indexOf('await lockReturnableSourceGate(connection)') < visit.indexOf('await createJournalEntry'));
  assert.ok(supply.indexOf('await lockReturnableSourceGate(connection)') < supply.indexOf('await journal(\'begin\''));
});

test('Visit reversal appends one compensating event and keeps source transactions', () => {
  assert.match(reversal, /recordVisitReversal\(connection/);
  assert.match(ledger, /visit:\$\{input\.visitId\}:reversal/);
  assert.match(ledger, /transaction_type IN \('obligation', 'historical_obligation'\)/);
  assert.match(ledger, /transaction_type: 'reversal'/);
  assert.match(ledger, /related_transaction_id: original\.transaction_id/);
  assert.match(ledger, /if \(!event\.inserted\) return/);
});

test('receipt math records actual, applied, and excess without creating credits', () => {
  assert.match(ledger, /calculateReceiptMicros\(input\.balanceBefore, input\.actual\)/);
  const { actual, applied, excess, balanceAfter } = calculateReceiptMicros(4_000_000n, 7_000_000n);
  assert.equal(actual, 7_000_000n);
  assert.equal(applied, 4_000_000n);
  assert.equal(excess, 3_000_000n);
  assert.equal(balanceAfter, 0n);
  const partial = calculateReceiptMicros(10_000_000n, 4_000_000n);
  assert.equal(partial.balanceAfter, 6_000_000n);
  assert.equal(partial.excess, 0n);
  assert.match(ledger, /actual_received_quantity: fmt\(input\.actual\)/);
  assert.match(ledger, /applied_quantity: fmt\(applied\)/);
  assert.match(ledger, /excess_quantity: fmt\(excess\)/);
  assert.match(migration, /CHECK \(current_balance >= 0\)/);
});

test('historical posting keeps physical quantities positive and uses transaction direction for balances', () => {
  const obligation = calculateHistoricalPostingMicros({
    sourceType: 'visit', sourceQuantity: '10', proposedQuantity: '10', balanceBefore: '0',
  });
  assert.deepEqual(obligation, {
    actualReceived: 0n, applied: 0n, excess: 0n, delta: 10_000_000n, after: 10_000_000n,
  });

  const partial = calculateHistoricalPostingMicros({
    sourceType: 'delivery_request', sourceQuantity: '4', proposedQuantity: '-4', balanceBefore: '10',
  });
  assert.deepEqual(partial, {
    actualReceived: 4_000_000n, applied: 4_000_000n, excess: 0n, delta: -4_000_000n, after: 6_000_000n,
  });

  const excess = calculateHistoricalPostingMicros({
    sourceType: 'delivery_request', sourceQuantity: '100', proposedQuantity: '-6', balanceBefore: '6',
  });
  assert.deepEqual(excess, {
    actualReceived: 100_000_000n, applied: 6_000_000n, excess: 94_000_000n, delta: -6_000_000n, after: 0n,
  });
  assert.equal(signedBalanceDeltaMicros('-6'), -6_000_000n);

  assert.throws(() => calculateHistoricalPostingMicros({
    sourceType: 'delivery_request', sourceQuantity: '-4', proposedQuantity: '-4', balanceBefore: '10',
  }), /non-negative quantity/);
  assert.throws(() => calculateHistoricalPostingMicros({
    sourceType: 'delivery_request', sourceQuantity: '4', proposedQuantity: '-3', balanceBefore: '10',
  }), /allocation changed/);
  assert.throws(() => calculateHistoricalPostingMicros({
    sourceType: 'visit', sourceQuantity: '10', proposedQuantity: '-10', balanceBefore: '10',
  }), /cannot reduce/);

  const approvalService = ledger.slice(ledger.indexOf('export async function approveReconciliation'));
  assert.match(approvalService, /calculateHistoricalPostingMicros\(/);
  assert.doesNotMatch(approvalService, /dbMicros\(item\.proposed_quantity\)/);
  assert.match(ledger, /signedBalanceDeltaMicros\(item\.proposed_quantity\)/);
});

test('reconciliation orders Date objects by instant, not weekday-prefixed strings', () => {
  const obligation = {
    source_type: 'visit', source_key: 'visit:V-1', visit_id: 'V-1',
    source_occurred_at: new Date('2026-11-08T12:00:00.000Z'), proposed_quantity: '2',
  };
  const returnEvent = {
    source_type: 'delivery_request', source_key: 'legacy-return:R-1', legacy_return_id: 'R-1',
    source_occurred_at: new Date('2026-11-09T12:00:00.000Z'), actual_receipt_quantity: '2',
  };

  // String(Date) sorts "Mon ..." before "Sun ..." even though Monday is later.
  assert.ok(String(returnEvent.source_occurred_at).localeCompare(String(obligation.source_occurred_at)) < 0);
  const ordered = orderReconciliationSourceEvents([returnEvent, obligation]);
  assert.deepEqual(ordered.map((event) => event.source_key), ['visit:V-1', 'legacy-return:R-1']);

  let outstanding = 0n;
  let applied = 0n;
  let excess = 0n;
  for (const event of ordered) {
    if (event.source_type === 'visit') outstanding += 2_000_000n;
    else {
      const result = calculateReceiptMicros(outstanding, 2_000_000n);
      outstanding = result.balanceAfter;
      applied += result.applied;
      excess += result.excess;
    }
  }
  assert.equal(applied, 2_000_000n);
  assert.equal(excess, 0n);
  assert.equal(outstanding, 0n);
  assert.match(ledger, /orderReconciliationSourceEvents\(\[\.\.\.visitItems, \.\.\.returnItems\]\)/);
});

test('reconciliation parses MySQL timestamps and ISO offsets as the same chronological instant', () => {
  const mysqlDateTime = '2026-11-08 12:00:00.250000';
  const isoOffset = '2026-11-08T13:00:00.250000+01:00';
  assert.equal(sourceTimestampMicros(mysqlDateTime), sourceTimestampMicros(isoOffset));

  const ordered = orderReconciliationSourceEvents([
    { source_type: 'delivery_request', source_key: 'legacy-return:R-1', legacy_return_id: 'R-1', source_occurred_at: isoOffset },
    { source_type: 'visit', source_key: 'visit:V-1', visit_id: 'V-1', source_occurred_at: mysqlDateTime },
  ]);
  assert.deepEqual(ordered.map((event) => event.source_type), ['visit', 'delivery_request']);
});

test('equal reconciliation timestamps use stable source type and source ID ordering', () => {
  const timestamp = new Date('2026-11-08T12:00:00.000Z');
  const events = [
    { source_type: 'delivery_request', source_key: 'legacy-return:R-2', legacy_return_id: 'R-2', source_occurred_at: timestamp },
    { source_type: 'visit', source_key: 'visit:V-2', visit_id: 'V-2', source_occurred_at: timestamp },
    { source_type: 'delivery_request', source_key: 'legacy-return:R-1', legacy_return_id: 'R-1', source_occurred_at: timestamp },
    { source_type: 'visit', source_key: 'visit:V-1', visit_id: 'V-1', source_occurred_at: timestamp },
  ];
  const expected = ['visit:V-1', 'visit:V-2', 'legacy-return:R-1', 'legacy-return:R-2'];
  assert.deepEqual(orderReconciliationSourceEvents(events).map((event) => event.source_key), expected);
  assert.deepEqual(orderReconciliationSourceEvents([...events].reverse()).map((event) => event.source_key), expected);
});

test('invalid or missing reconciliation timestamps are explicit and sort after valid events', () => {
  const events = [
    { source_type: 'visit', source_key: 'visit:missing', visit_id: 'missing', source_occurred_at: null },
    { source_type: 'delivery_request', source_key: 'legacy-return:bad', legacy_return_id: 'bad', source_occurred_at: 'not a timestamp' },
    { source_type: 'visit', source_key: 'visit:invalid-date', visit_id: 'invalid-date', source_occurred_at: new Date(Number.NaN) },
    { source_type: 'visit', source_key: 'visit:valid', visit_id: 'valid', source_occurred_at: '2026-11-08 12:00:00' },
  ];
  assert.equal(sourceTimestampMicros(null), null);
  assert.equal(sourceTimestampMicros('not a timestamp'), null);
  assert.equal(sourceTimestampMicros(new Date(Number.NaN)), null);
  const ordered = orderReconciliationSourceEvents(events);
  assert.equal(ordered[0].source_key, 'visit:valid');
  assert.deepEqual(ordered.slice(1).map((event) => event.source_key), ['visit:invalid-date', 'visit:missing', 'legacy-return:bad']);
  assert.match(ledger, /invalid_source_timestamp/);
});

test('chronological reconciliation preserves partial return and no-credit excess rules', () => {
  const events = orderReconciliationSourceEvents([
    { source_type: 'visit', source_key: 'visit:later', visit_id: 'later', source_occurred_at: '2026-11-11 12:00:00', proposed_quantity: '1' },
    { source_type: 'delivery_request', source_key: 'legacy-return:partial', legacy_return_id: 'partial', source_occurred_at: '2026-11-09 12:00:00', actual_receipt_quantity: '4' },
    { source_type: 'visit', source_key: 'visit:first', visit_id: 'first', source_occurred_at: '2026-11-08 12:00:00', proposed_quantity: '10' },
    { source_type: 'delivery_request', source_key: 'legacy-return:excess', legacy_return_id: 'excess', source_occurred_at: '2026-11-10 12:00:00', actual_receipt_quantity: '7' },
  ]);
  let outstanding = 0n;
  const receipts = [];
  for (const event of events) {
    if (event.source_type === 'visit') outstanding += BigInt(event.proposed_quantity) * 1_000_000n;
    else {
      const result = calculateReceiptMicros(outstanding, BigInt(event.actual_receipt_quantity) * 1_000_000n);
      receipts.push(result);
      outstanding = result.balanceAfter;
    }
  }
  assert.deepEqual(receipts.map(({ applied, excess }) => [applied, excess]), [[4_000_000n, 0n], [6_000_000n, 1_000_000n]]);
  assert.equal(outstanding, 1_000_000n);
  // The one excess unit does not offset the later one-unit obligation.
  assert.equal(events.at(-1).source_key, 'visit:later');
});

test('product-specific ratios use exact integer arithmetic and precision validation', () => {
  assert.equal(calculateObligationMicros(5, 2, 1, 0), 10_000_000n);
  assert.equal(calculateObligationMicros(3, 1, 2, 1), 1_500_000n);
  assert.throws(() => calculateObligationMicros(1, 1, 3, 6), /not exact/);
  assert.throws(() => calculateObligationMicros(1, 1, 2, 0), /exceeds scheme precision/);
  assert.throws(() => calculateObligationMicros(1, 0, 1, 0), /Invalid ratio/);
});

test('delivery receipt writes share the locked completion transaction and generic mode preserves legacy rows', () => {
  assert.match(delivery, /recordDeliveryRequestReceipts\(connection/);
  assert.match(deliveryRepo, /lockDelivery\(deliveryId\)/);
  assert.match(deliveryRepo, /if \(beforeComplete\) await beforeComplete\(current\)/);
  assert.match(deliveryRepo, /recordLegacyReturn = true/);
  assert.match(deliveryRepo, /if \(recordLegacyReturn\)/);
  assert.match(delivery, /receipts === undefined \|\| receipts\.length === 0/);
  assert.match(delivery, /receipts\.length > 0/);
  assert.match(details, /canUseReturnableWorkflow \? \{ returnableReceipts:/);
  assert.match(delivery, /lockReturnableSourceGate\(connection\)/);
  assert.match(ledger, /returnable_legacy_scheme_config/);
  assert.match(ledger, /delivery_empty_gallon_returns \(return_id, delivery_id, quantity_received, recorded_by, recorded_at\)/);
  assert.match(ledger, /A different scheme is already permanently configured/);
  assert.match(details, /Current outstanding:/);
});

test('supervisors keep ordinary completion while direct generic receipts require the narrow server permission', () => {
  const route = read('src/app/api/deliveries/[deliveryId]/deliver/route.ts');
  assert.match(details, /canUseReturnableWorkflow \? \{ returnableReceipts:/);
  assert.match(route, /Object\.prototype\.hasOwnProperty\.call\(payload \?\? \{\}, 'returnable_receipts'\)/);
  assert.match(route, /if \(hasReturnableReceipts\)[\s\S]*requirePermission\(request, 'returnables\.returns\.record'\)/);
  assert.match(route, /payload\?\.empty_gallons_received, payload\?\.returnable_receipts/);
  const supervisorCeiling = auth.match(/supervisor: \[([^\]]*)\]/s)?.[1] ?? '';
  const deliveryCeiling = auth.match(/delivery: \[([^\]]*)\]/s)?.[1] ?? '';
  assert.doesNotMatch(supervisorCeiling, /returnablesReturnsRecord/);
  assert.match(deliveryCeiling, /returnablesReturnsRecord/);
});

test('deactivated schemes stop obligations but keep outstanding accounts visible and receivable', () => {
  assert.match(ledger, /WHERE s\.is_active = 1/);
  assert.doesNotMatch(ledger.slice(ledger.indexOf('async function currentScheme('), ledger.indexOf('export async function recordVisitObligations')), /s\.is_active = 1/);
  assert.match(accountRepo, /JOIN returnable_schemes s ON 1 = 1/);
  assert.match(schemesRoute, /const includeInactive = !isAdminRole\(session\.role\)/);
});

test('administrator adjustment area compares cached balance with the ledger source of truth', () => {
  assert.match(accountRepo, /COALESCE\(SUM\(quantity_delta\), 0\) AS ledger_balance/);
  assert.match(ledger, /dbMicros\(currentAccount\.current_balance\) === dbMicros\(ledgerBalance\)/);
  assert.match(adminAdjustments, /does not match ledger balance/);
});

test('receipt source requires a direct vendor reference and event keys are idempotent', () => {
  assert.match(ledger, /SELECT vendor_id FROM vendors WHERE vendor_id = \?/);
  assert.match(ledger, /delivery:\$\{input\.deliveryId\}:returnables/);
  assert.match(ledger, /if \(!event\.inserted\) return/);
  assert.match(migration, /UNIQUE KEY ux_returnable_source_event_key/);
});

test('administrative adjustment requires reason, authenticated actor, and protects opening history', () => {
  assert.match(ledger, /reason must contain between 5 and 2000 characters/);
  assert.match(ledger, /actorUserId: input\.actorUserId/);
  assert.match(ledger, /opening_balance/);
  assert.match(ledger, /An opening balance has already been established/);
  assert.match(ledger, /Use the Correct transaction action to record original and corrected quantities safely/);
  assert.doesNotMatch(ledger, /UPDATE returnable_ledger_transactions SET related_transaction_id/);
});

test('delivery roles receive balance, history and return permissions while administration stays admin-only', () => {
  assert.match(auth, /delivery: \[[^\]]*returnablesBalancesView, ACCESS_CATALOG\.returnablesHistoryView, ACCESS_CATALOG\.returnablesReturnsRecord\]/s);
  assert.match(auth, /returnables\.adjustments\.manage/);
  assert.match(auth, /returnables\.history\.view/);
  assert.match(auth, /returnables\.schemes\.manage/);
  assert.match(middleware, /isReturnablesApi/);
  assert.match(route, /requirePermission\(request, 'returnables\.balances\.view'\)/);
  assert.match(reconciliation, /requirePermission\(request, 'returnables\.reconciliation\.manage'\)/);
});

test('reconciliation is fingerprinted, exception-aware, source-linked, and single-approval', () => {
  assert.match(ledger, /source_fingerprint/);
  assert.match(ledger, /freshFingerprint !== String\(batch\.source_fingerprint\)/);
  assert.match(ledger, /acknowledgeExceptions/);
  assert.match(ledger, /exception_code IS NULL/);
  assert.match(ledger, /historical_obligation/);
  assert.match(ledger, /historical_receipt/);
  assert.match(ledger, /approved_transaction_id = \?/);
  assert.match(ledger, /batch_status = 'approved'/);
  assert.match(ledger, /lockReturnableSourceGate\(connection, true\)/);
  assert.match(ledger, /returnable_accounting_cutovers/);
  assert.match(ledger, /source_cutoff_at = \?/);
  assert.ok(ledger.indexOf('lockReturnableSourceGate(connection, true)') < ledger.indexOf("SELECT * FROM returnable_reconciliation_batches WHERE batch_id = ? FOR UPDATE"));
  assert.ok(ledger.indexOf('for (const row of accountVendors) await lockAccount') < ledger.indexOf('previewReturnableReconciliation(String(batch.scheme_id)'));
});

test('Returnables shared row locks use MariaDB-compatible syntax without weakening lock semantics', () => {
  assert.doesNotMatch(ledger, /\bFOR SHARE\b/i);
  assert.equal((ledger.match(/\bLOCK IN SHARE MODE\b/gi) ?? []).length, 5);
  assert.match(ledger, /returnable_source_gate WHERE gate_id = 1 \$\{exclusive \? 'FOR UPDATE' : 'LOCK IN SHARE MODE'\}/);
  assert.match(ledger, /returnable_accounting_cutovers WHERE scheme_id = \? LIMIT 1 LOCK IN SHARE MODE/);
  assert.match(ledger, /returnable_schemes WHERE scheme_id = \? LOCK IN SHARE MODE/);
  assert.match(ledger, /returnable_scheme_versions WHERE scheme_version_id = \? AND scheme_id = \? LOCK IN SHARE MODE/);
});

test('legacy source attribution is globally unique and reports existing assignment conflicts', () => {
  assert.match(migration50, /PRIMARY KEY \(return_id\)/);
  assert.match(migration50, /returnable_legacy_return_attributions/);
  assert.match(ledger, /a\.scheme_id AS attributed_scheme_id/);
  assert.match(ledger, /legacy_return_already_attributed/);
  assert.match(ledger, /INSERT INTO returnable_legacy_return_attributions/);
  assert.match(migration50, /FOREIGN KEY \(batch_id, scheme_id\)/);
  assert.match(migration50, /FOREIGN KEY \(ledger_transaction_id, scheme_id\)/);
  assert.match(migration50, /FOREIGN KEY \(item_id, batch_id, return_id, delivery_id\) REFERENCES returnable_reconciliation_items \(item_id, batch_id, legacy_return_id, delivery_id\)/);
});

test('live compatibility mirrors claim the legacy return globally and reconciliation cannot reassign it', () => {
  const liveWriter = ledger.slice(ledger.indexOf('export async function recordDeliveryRequestReceipts'), ledger.indexOf('async function applyAccountDelta'));
  const preview = ledger.slice(ledger.indexOf('const legacyReturns ='), ledger.indexOf('// Simulate the agreed running accounting order'));
  assert.match(liveWriter, /INSERT INTO delivery_empty_gallon_returns/);
  assert.match(liveWriter, /INSERT INTO returnable_legacy_return_attributions[\s\S]*'live', NULL, NULL/);
  assert.match(liveWriter, /transactionId, input\.actorUserId, input\.occurredAt/);
  assert.match(migration50, /PRIMARY KEY \(return_id\)/);
  assert.match(preview, /LEFT JOIN returnable_legacy_return_attributions a ON a\.return_id = r\.return_id/);
  assert.match(preview, /assignedScheme \? 'legacy_return_already_attributed'/);
  assert.match(preview, /cannot be reassigned/);
  assert.match(migration50, /UNIQUE KEY ux_returnable_legacy_return_delivery \(return_id, delivery_id\)/);
  assert.match(migration50, /UNIQUE KEY ux_returnable_legacy_attribution_ledger \(ledger_transaction_id\)/);
});

test('cutover ownership is based on an immutable source-ID set, including same-second events', () => {
  const approvedHistoricalIds = new Set(['visit-100', 'visit-101']);
  // All three source events may have the same whole-second timestamp. The
  // persisted approved set, not timestamp precision, determines ownership.
  const timestamp = '2026-11-07 12:00:00';
  const events = [
    { id: 'visit-100', timestamp, position: 'immediately-before-preview' },
    { id: 'visit-101', timestamp, position: 'during-cutover-second' },
    { id: 'visit-102', timestamp, position: 'after-cutover-commit' },
  ];
  assert.deepEqual(events.map((event) => isSourceInCutoverSet(event.id, approvedHistoricalIds)), [true, true, false]);
  assert.match(ledger, /SELECT i\.visit_id FROM returnable_reconciliation_items i[\s\S]*b\.batch_status = 'approved'[\s\S]*i\.visit_id = \?/);
  assert.doesNotMatch(ledger.slice(ledger.indexOf('export async function recordVisitObligations'), ledger.indexOf('export async function recordVisitReversal')), /cutoff_at\s*[<>]=?/);
  assert.match(ledger, /lockReturnableSourceGate\(connection, true\)/);
  assert.match(migration50, /source_fingerprint CHAR\(64\)/);
  assert.match(migration50, /PRIMARY KEY \(scheme_id\)/);
});

test('migration 0050 adds referenced unique indexes before composite foreign keys', () => {
  const indexAlter = migration50.indexOf('ALTER TABLE returnable_ledger_transactions\n  ADD COLUMN satisfied_before_reversal');
  const compositeAlter = migration50.indexOf('ALTER TABLE returnable_ledger_transactions\n  DROP FOREIGN KEY fk_returnable_ledger_version');
  assert.ok(indexAlter >= 0 && compositeAlter > indexAlter);
  assert.ok(migration50.indexOf('ADD UNIQUE KEY ux_returnable_ledger_scope_transaction') < compositeAlter);
  assert.ok(migration50.indexOf('ADD UNIQUE KEY ux_returnable_ledger_scheme_transaction') < compositeAlter);
  assert.ok(migration50.indexOf('ADD UNIQUE KEY ux_returnable_ledger_delivery_scope') < compositeAlter);
  assert.match(migration50, /FOREIGN KEY \(scheme_version_id, scheme_id\)/);
  assert.match(migration50, /FOREIGN KEY \(vendor_id, scheme_id, related_transaction_id\)/);
});

test('source-event replays compare payload hashes and Visit stock additions cannot be silently edited', () => {
  const visitRepo = read('src/repositories/VisitRepository.ts');
  assert.match(ledger, /SELECT source_event_id, payload_sha256/);
  assert.match(ledger, /payload_sha256.*payloadHash/);
  assert.match(ledger, /different payload\. Use an audited correction/);
  assert.match(visitRepo, /stock_added changes require an audited returnable accounting correction/);
  assert.doesNotMatch(visitRepo, /parts\.push\('stock_added = \?'\)/);
  assert.equal(payloadHashesMatch('same-hash', 'same-hash'), true);
  assert.equal(payloadHashesMatch(null, null), true);
  assert.equal(payloadHashesMatch('old-hash', 'changed-hash'), false);
});

test('Visit reversals separate satisfied liability from physical returns', () => {
  const noneSatisfied = calculateVisitReversalMicros(10_000_000n, 10_000_000n, 10_000_000n);
  assert.equal(noneSatisfied.reversalAmount, 10_000_000n);
  assert.equal(noneSatisfied.satisfiedBeforeReversal, 0n);
  const partial = calculateVisitReversalMicros(10_000_000n, 6_000_000n, 6_000_000n);
  assert.equal(partial.reversalAmount, 6_000_000n);
  assert.equal(partial.satisfiedBeforeReversal, 4_000_000n);
  const full = calculateVisitReversalMicros(10_000_000n, 0n, 0n);
  assert.equal(full.reversalAmount, 0n);
  assert.equal(full.satisfiedBeforeReversal, 10_000_000n);
  assert.equal(full.actualReceived, 0n);
  assert.equal(full.excessReturned, 0n);
  assert.match(ledger, /excess_quantity: fmt\(reversal\.excessReturned\)/);
  assert.match(ledger, /satisfied_before_reversal: fmt\(satisfiedBeforeReversal\)/);
  assert.match(ledger, /visit:\$\{input\.visitId\}:scheme:\$\{schemeId\}:reversal:/);
});

test('migration 0050 enforces scheme/version and correction scope; ledger rows are not updated by service code', () => {
  assert.match(migration50, /FOREIGN KEY \(scheme_version_id, scheme_id\)/);
  assert.match(migration50, /FOREIGN KEY \(vendor_id, scheme_id, related_transaction_id\)/);
  assert.doesNotMatch(ledger, /UPDATE returnable_ledger_transactions/);
  assert.doesNotMatch(ledger, /DELETE FROM returnable_ledger_transactions/);
});

test('all live accounting writers lock the account before reserving source events or locking ledger liabilities', () => {
  const obligation = ledger.slice(ledger.indexOf('export async function recordVisitObligations'), ledger.indexOf('export async function recordVisitReversal'));
  const receipt = ledger.slice(ledger.indexOf('export async function recordDeliveryRequestReceipts'), ledger.indexOf('async function applyAccountDelta'));
  const adjustment = ledger.slice(ledger.indexOf('export async function createAdministrativeAdjustment'), ledger.indexOf('export async function listReturnableAccounts'));
  assert.ok(obligation.indexOf('lockAccount(') < obligation.indexOf('sourceEvent('));
  assert.ok(receipt.indexOf('lockAccount(') < receipt.indexOf('sourceEvent('));
  assert.ok(adjustment.indexOf('lockAccount(') < adjustment.indexOf('sourceEvent('));
  assert.match(ledger, /ORDER BY occurred_at ASC, transaction_id ASC FOR UPDATE/);
  assert.match(supply, /lockReturnableSourceGate\(connection\)/);
});

test('source quantities use Visits, not Delivery Request ordered product quantities', () => {
  assert.match(ledger, /FROM visit_logs vl/);
  assert.match(ledger, /vl\.stock_added/);
  assert.doesNotMatch(ledger, /JSON_TABLE\(\s*d\.items/);
});

test('tracking scheme form explains fields and previews configured ratios without choosing a default', () => {
  for (const placeholder of [
    'Give this tracking scheme a name',
    'What item does the vendor receive?',
    'What item should the vendor return?',
    'e.g. containers, pieces, litres',
    'e.g. empty containers, pieces, litres',
    'Explain how this tracking scheme works (optional).',
  ]) assert.ok(schemeManager.includes(placeholder), `missing placeholder: ${placeholder}`);
  assert.match(schemeManager, /Controls the number of decimal places allowed in quantities/);
  assert.match(schemeManager, /Example only, not a default/);
  assert.match(schemeManager, /Eligible product/);
  assert.match(schemeManager, /The number of returnable items owed/);
  assert.match(schemeManager, /The product quantity that creates that obligation/);
  assert.match(schemeManager, /ratioPreview\(rule\)/);
  assert.match(schemeManager, /obligation_numerator: '', product_quantity_denominator: ''/);
});

test('Returnables paginated prepared statements bind MySQL LIMIT and OFFSET as integer strings', () => {
  assert.match(accountRepo, /limit: String\(options\.pageSize\), offset: String\(\(options\.page - 1\) \* options\.pageSize\)/);
  assert.match(accountRepo, /limit: String\(pageSize\), offset: String\(\(page - 1\) \* pageSize\)/);
  assert.match(ledger, /\[String\(safeSize\), String\(\(safePage - 1\) \* safeSize\)\]/);
});
