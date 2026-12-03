import { createHash, randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { getPool, transaction } from '@/lib/db';
import { ReturnableItemsRepository } from '@/repositories/ReturnableItemsRepository';
import { calculateObligationMicros, calculateReceiptMicros, calculateVisitReversalMicros } from '@/lib/returnableItemsMath.mjs';
import { isSourceInCutoverSet, payloadHashesMatch } from '@/lib/returnableSourceEvent.mjs';
import { orderReconciliationSourceEvents, sourceTimestampMicros } from '@/lib/returnableReconciliationOrder.mjs';
import { calculateHistoricalPostingMicros, signedBalanceDeltaMicros } from '@/lib/returnableReconciliationPosting.mjs';

const SCALE = 1_000_000n;
const SCALE_TEXT = '1000000';

export class ReturnableItemsError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message); }
}

function id(prefix: string): string { return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`; }
function sqlNow(): string { return new Date().toISOString().slice(0, 19).replace('T', ' '); }
function text(value: unknown, field: string, required = true): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    if (!required) return null;
    throw new ReturnableItemsError(400, `${field} is required.`);
  }
  return value.trim();
}
function integer(value: unknown, field: string, min = 1): number {
  const result = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(result) || result < min) throw new ReturnableItemsError(400, `${field} must be an integer of at least ${min}.`);
  return result;
}
function quantityMicros(value: unknown, field: string, precision: number, allowZero = true): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') throw new ReturnableItemsError(400, `${field} must be a valid quantity.`);
  const raw = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) throw new ReturnableItemsError(400, `${field} must be a non-negative quantity with at most six decimal places.`);
  const decimals = match[2] ?? '';
  if (decimals.length > precision) throw new ReturnableItemsError(400, `${field} supports at most ${precision} decimal places.`);
  const scaled = BigInt(match[1]) * SCALE + BigInt((decimals + '000000').slice(0, 6));
  if (!allowZero && scaled <= 0n) throw new ReturnableItemsError(400, `${field} must be greater than zero.`);
  return scaled;
}
function fmt(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE;
  const fraction = String(abs % SCALE).padStart(6, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}
function dbMicros(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  return quantityMicros(String(value ?? '0'), 'database quantity', 6);
}
function obligationMicros(productQuantity: number, numerator: string | number, denominator: string | number, precision: number): bigint {
  try { return calculateObligationMicros(productQuantity, numerator, denominator, precision); }
  catch (error) { throw new ReturnableItemsError(409, error instanceof Error ? error.message : 'Invalid obligation rule.'); }
}
async function sourceEvent(connection: PoolConnection, input: { key: string; type: 'visit' | 'delivery_request' | 'admin'; visitId?: string; deliveryId?: string; payload?: unknown }): Promise<{ id: string; inserted: boolean }> {
  const eventId = id('RSE');
  const payloadHash = input.payload === undefined ? null : createHash('sha256').update(JSON.stringify(input.payload)).digest('hex');
  const [result] = await connection.execute<any>(
    `INSERT IGNORE INTO returnable_source_events
      (source_event_id, source_event_key, source_type, visit_id, delivery_id, payload_sha256, processing_status, processed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'processed', ?)`,
    [eventId, input.key, input.type, input.visitId ?? null, input.deliveryId ?? null, payloadHash, sqlNow()],
  );
  if (Number(result.affectedRows) === 1) return { id: eventId, inserted: true };
  const [rows] = await connection.execute<any[]>('SELECT source_event_id, payload_sha256 FROM returnable_source_events WHERE source_event_key = ? LIMIT 1 FOR UPDATE', [input.key]);
  if (!rows[0]) throw new ReturnableItemsError(409, 'The source event could not be reserved safely.');
  if (!payloadHashesMatch(rows[0].payload_sha256, payloadHash)) {
    throw new ReturnableItemsError(409, `Source event ${input.key} was already recorded with a different payload. Use an audited correction.`);
  }
  return { id: String(rows[0].source_event_id), inserted: false };
}
export async function lockReturnableSourceGate(connection: PoolConnection, exclusive = false): Promise<void> {
  const [rows] = await connection.execute<any[]>(
    `SELECT gate_id FROM returnable_source_gate WHERE gate_id = 1 ${exclusive ? 'FOR UPDATE' : 'LOCK IN SHARE MODE'}`,
  );
  if (!rows[0]) throw new ReturnableItemsError(500, 'Returnable source gate is not initialized. Apply the approved schema migration before enabling the module.');
}
async function lockAccount(connection: PoolConnection, vendorId: string, schemeId: string): Promise<bigint> {
  const [existing] = await connection.execute<any[]>(
    'SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id = ? AND scheme_id = ? LIMIT 1', [vendorId, schemeId],
  );
  if (existing[0]) {
    const [locked] = await connection.execute<any[]>(
      'SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id = ? AND scheme_id = ? LIMIT 1 FOR UPDATE', [vendorId, schemeId],
    );
    if (!locked[0]) throw new ReturnableItemsError(500, 'Could not lock the vendor tracking account.');
    return dbMicros(locked[0].current_balance);
  }
  // Use an ordinary read before this insert to avoid taking competing gap locks
  // on an absent account row. INSERT IGNORE serializes concurrent first writers.
  await connection.execute('INSERT IGNORE INTO returnable_vendor_accounts (vendor_id, scheme_id, current_balance) VALUES (?, ?, 0)', [vendorId, schemeId]);
  const [createdOrExisting] = await connection.execute<any[]>(
    'SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id = ? AND scheme_id = ? LIMIT 1 FOR UPDATE', [vendorId, schemeId],
  );
  if (!createdOrExisting[0]) throw new ReturnableItemsError(500, 'Could not lock the vendor tracking account.');
  return dbMicros(createdOrExisting[0].current_balance);
}
async function saveLedger(connection: PoolConnection, row: Record<string, unknown>): Promise<void> {
  await (connection.execute as any)(
    `INSERT INTO returnable_ledger_transactions
      (transaction_id, idempotency_key, vendor_id, scheme_id, scheme_version_id, source_event_id,
       transaction_type, source_visit_id, source_delivery_id, source_product_id, related_transaction_id,
       source_product_quantity, obligation_numerator, product_quantity_denominator, source_quantity,
       actual_received_quantity, applied_quantity, excess_quantity, satisfied_before_reversal, quantity_delta, balance_before,
       balance_after, reason, actor_user_id, occurred_at)
     VALUES (:transaction_id, :idempotency_key, :vendor_id, :scheme_id, :scheme_version_id, :source_event_id,
       :transaction_type, :source_visit_id, :source_delivery_id, :source_product_id, :related_transaction_id,
       :source_product_quantity, :obligation_numerator, :product_quantity_denominator, :source_quantity,
       :actual_received_quantity, :applied_quantity, :excess_quantity, :satisfied_before_reversal, :quantity_delta, :balance_before,
       :balance_after, :reason, :actor_user_id, :occurred_at)`,
    { satisfied_before_reversal: '0', ...row },
  );
  await (connection.execute as any)(
    'UPDATE returnable_vendor_accounts SET current_balance = ?, last_transaction_at = ? WHERE vendor_id = ? AND scheme_id = ?',
    [row.balance_after, row.occurred_at, row.vendor_id, row.scheme_id],
  );
}
async function liabilities(connection: PoolConnection, vendorId: string, schemeId: string, targetId?: string): Promise<Array<{ id: string; remaining: bigint }>> {
  const [rows] = await connection.execute<any[]>(
    `SELECT transaction_id, quantity_delta FROM returnable_ledger_transactions
     WHERE vendor_id = ? AND scheme_id = ? AND quantity_delta > 0 ${targetId ? 'AND transaction_id = ?' : ''}
     ORDER BY occurred_at ASC, transaction_id ASC FOR UPDATE`,
    targetId ? [vendorId, schemeId, targetId] : [vendorId, schemeId],
  );
  const result: Array<{ id: string; remaining: bigint }> = [];
  for (const row of rows) {
    const [usedRows] = await connection.execute<any[]>(
      'SELECT COALESCE(SUM(applied_quantity), 0) AS used FROM returnable_ledger_applications WHERE liability_transaction_id = ?',
      [row.transaction_id],
    );
    const remaining = dbMicros(row.quantity_delta) - dbMicros(usedRows[0]?.used ?? 0);
    if (remaining > 0n) result.push({ id: String(row.transaction_id), remaining });
  }
  return result;
}
async function writeApplications(connection: PoolConnection, debitId: string, targets: Array<{ id: string; amount: bigint }>): Promise<void> {
  for (const target of targets) {
    if (target.amount <= 0n) continue;
    await connection.execute(
      'INSERT INTO returnable_ledger_applications (application_id, debit_transaction_id, liability_transaction_id, applied_quantity) VALUES (?, ?, ?, ?)',
      [id('RLA'), debitId, target.id, fmt(target.amount)],
    );
  }
}
async function currentSchemeRules(connection: PoolConnection, at: string, productId?: string): Promise<any[]> {
  const [rows] = await connection.execute<any[]>(
    `SELECT s.scheme_id, v.scheme_version_id, v.quantity_precision, r.product_id,
            r.obligation_numerator, r.product_quantity_denominator
     FROM returnable_schemes s
     JOIN returnable_accounting_cutovers c ON c.scheme_id = s.scheme_id
     JOIN returnable_scheme_versions v ON v.scheme_id = s.scheme_id AND v.version_status = 'published'
       AND v.effective_from <= ? AND (v.effective_to IS NULL OR v.effective_to > ?)
     JOIN returnable_scheme_product_rules r ON r.scheme_version_id = v.scheme_version_id
     WHERE s.is_active = 1 ${productId ? 'AND r.product_id = ?' : ''}
     ORDER BY s.scheme_id`,
    productId ? [at, at, productId] : [at, at],
  );
  return rows;
}
async function currentScheme(connection: PoolConnection, schemeId: string): Promise<any> {
  const [rows] = await connection.execute<any[]>(
    `SELECT s.scheme_id, v.scheme_version_id, v.quantity_precision, v.scheme_name
     FROM returnable_schemes s JOIN returnable_scheme_versions v ON v.scheme_id = s.scheme_id
     JOIN returnable_accounting_cutovers c ON c.scheme_id = s.scheme_id
     WHERE s.scheme_id = ? AND v.version_status = 'published' AND v.effective_to IS NULL
     ORDER BY v.version_number DESC LIMIT 1`, [schemeId],
  );
  if (!rows[0]) throw new ReturnableItemsError(400, 'The selected returnable scheme has no published version.');
  return rows[0];
}

async function setLegacyCompatibilityScheme(connection: PoolConnection, schemeId: string, actor: string): Promise<void> {
  const [versions] = await connection.execute<any[]>(
    `SELECT quantity_precision FROM returnable_scheme_versions
     WHERE scheme_id = ? AND version_status = 'published' AND effective_to IS NULL
     ORDER BY version_number DESC LIMIT 1`, [schemeId],
  );
  if (!versions[0] || Number(versions[0].quantity_precision) !== 0) {
    throw new ReturnableItemsError(400, 'The legacy-compatible scheme must use whole returned quantities.');
  }
  const [config] = await connection.execute<any[]>(
    'SELECT scheme_id FROM returnable_legacy_scheme_config WHERE config_id = 1 FOR UPDATE',
  );
  if (!config[0]) throw new ReturnableItemsError(500, 'Legacy compatibility configuration is not initialized.');
  if (config[0].scheme_id && String(config[0].scheme_id) !== schemeId) {
    throw new ReturnableItemsError(409, 'A different scheme is already permanently configured for legacy dashboard compatibility.');
  }
  if (!config[0].scheme_id) {
    await connection.execute(
      'UPDATE returnable_legacy_scheme_config SET scheme_id = ?, configured_by = ?, configured_at = NOW() WHERE config_id = 1 AND scheme_id IS NULL',
      [schemeId, actor],
    );
  }
}

export async function recordVisitObligations(connection: PoolConnection, input: { visitId: string; vendorId: string; productId: string; quantity: number; occurredAt: string; actorUserId?: string | null }): Promise<void> {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) return;
  const rules = await currentSchemeRules(connection, input.occurredAt, input.productId);
  for (const rule of rules) {
    const schemeId = String(rule.scheme_id);
    const [historicalRows] = await connection.execute<any[]>(
      `SELECT i.visit_id FROM returnable_reconciliation_items i
       JOIN returnable_reconciliation_batches b ON b.batch_id = i.batch_id AND b.batch_status = 'approved'
       WHERE b.scheme_id = ? AND i.visit_id = ? LIMIT 1`, [schemeId, input.visitId],
    );
    // The approved batch's persisted source set, not second-precision dates,
    // defines which Visits were historical. The shared source gate prevents a
    // Visit commit racing the exclusive approval that freezes this set.
    if (isSourceInCutoverSet(input.visitId, new Set(historicalRows.map((row) => String(row.visit_id))))) continue;
    const amount = obligationMicros(input.quantity, rule.obligation_numerator, rule.product_quantity_denominator, Number(rule.quantity_precision));
    if (amount === 0n) continue;
    const before = await lockAccount(connection, input.vendorId, schemeId);
    const event = await sourceEvent(connection, {
      key: `visit:${input.visitId}:scheme:${schemeId}:obligation`, type: 'visit', visitId: input.visitId,
      payload: { ...input, schemeId, schemeVersionId: String(rule.scheme_version_id), numerator: String(rule.obligation_numerator), denominator: String(rule.product_quantity_denominator) },
    });
    if (!event.inserted) continue;
    const after = before + amount;
    const transactionId = id('RLT');
    await saveLedger(connection, {
      transaction_id: transactionId, idempotency_key: `visit:${input.visitId}:scheme:${schemeId}:obligation`,
      vendor_id: input.vendorId, scheme_id: schemeId, scheme_version_id: rule.scheme_version_id,
      source_event_id: event.id, transaction_type: 'obligation', source_visit_id: input.visitId,
      source_delivery_id: null, source_product_id: input.productId, related_transaction_id: null,
      source_product_quantity: String(input.quantity), obligation_numerator: String(rule.obligation_numerator),
      product_quantity_denominator: String(rule.product_quantity_denominator), source_quantity: fmt(amount),
      actual_received_quantity: '0', applied_quantity: '0', excess_quantity: '0', quantity_delta: fmt(amount),
      balance_before: fmt(before), balance_after: fmt(after), reason: null,
      actor_user_id: input.actorUserId ?? null, occurred_at: input.occurredAt,
    });
  }
}

export async function recordVisitReversal(connection: PoolConnection, input: { visitId: string; actorUserId: string; reason: string; occurredAt: string }): Promise<void> {
  await lockVisitReversalAccounts(connection, input.visitId);
  const event = await sourceEvent(connection, { key: `visit:${input.visitId}:reversal`, type: 'visit', visitId: input.visitId, payload: input });
  if (!event.inserted) return;
  const [originals] = await connection.execute<any[]>(
    `SELECT transaction_id, vendor_id, scheme_id, scheme_version_id, source_event_id,
            source_product_id, source_product_quantity, obligation_numerator,
            product_quantity_denominator, quantity_delta
     FROM returnable_ledger_transactions t WHERE source_visit_id = ? AND (
       transaction_type IN ('obligation', 'historical_obligation') OR
       (transaction_type = 'correction' AND quantity_delta > 0 AND related_transaction_id IN (
         SELECT o.transaction_id FROM returnable_ledger_transactions o
         WHERE o.source_visit_id = ? AND o.transaction_type IN ('obligation', 'historical_obligation')
       ))
     )
     ORDER BY scheme_id, transaction_id FOR UPDATE`, [input.visitId, input.visitId],
  );
  for (const original of originals) {
    const vendorId = String(original.vendor_id);
    const schemeId = String(original.scheme_id);
    const before = await lockAccount(connection, vendorId, schemeId);
    const open = await liabilities(connection, vendorId, schemeId, String(original.transaction_id));
    const remaining = open.reduce((sum, item) => sum + item.remaining, 0n);
    const reversal = calculateVisitReversalMicros(dbMicros(original.quantity_delta), remaining, before);
    const { reversalAmount: amount, satisfiedBeforeReversal, balanceAfter: after } = reversal;
    const reversalId = id('RLT');
    await saveLedger(connection, {
      transaction_id: reversalId, idempotency_key: `visit:${input.visitId}:scheme:${schemeId}:reversal:${original.transaction_id}`,
      vendor_id: vendorId, scheme_id: schemeId, scheme_version_id: original.scheme_version_id,
      source_event_id: event.id, transaction_type: 'reversal', source_visit_id: input.visitId,
      source_delivery_id: null, source_product_id: original.source_product_id,
      related_transaction_id: original.transaction_id, source_product_quantity: original.source_product_quantity,
      obligation_numerator: original.obligation_numerator, product_quantity_denominator: original.product_quantity_denominator,
      source_quantity: String(original.quantity_delta), actual_received_quantity: fmt(reversal.actualReceived), applied_quantity: fmt(amount),
      excess_quantity: fmt(reversal.excessReturned), satisfied_before_reversal: fmt(satisfiedBeforeReversal), quantity_delta: fmt(-amount),
      balance_before: fmt(before), balance_after: fmt(after), reason: input.reason,
      actor_user_id: input.actorUserId, occurred_at: input.occurredAt,
    });
    if (amount > 0n) await writeApplications(connection, reversalId, [{ id: String(original.transaction_id), amount }]);
  }
}

/** Pre-locks accounts before the Visit row is locked by the reversal workflow. */
export async function lockVisitReversalAccounts(connection: PoolConnection, visitId: string): Promise<void> {
  const [accountKeys] = await connection.execute<any[]>(
    `SELECT DISTINCT vendor_id, scheme_id FROM returnable_ledger_transactions
     WHERE source_visit_id = ? AND (
       transaction_type IN ('obligation', 'historical_obligation') OR
       (transaction_type = 'correction' AND quantity_delta > 0 AND related_transaction_id IN (
         SELECT transaction_id FROM returnable_ledger_transactions
         WHERE source_visit_id = ? AND transaction_type IN ('obligation', 'historical_obligation')
       ))
     ) ORDER BY scheme_id, vendor_id`, [visitId, visitId],
  );
  // Global accounting lock order: account rows first, then ledger rows.
  for (const key of accountKeys) await lockAccount(connection, String(key.vendor_id), String(key.scheme_id));
}

export interface ReturnableReceiptInput { scheme_id: string; quantity_received: string | number }

async function postReceiptLedger(connection: PoolConnection, input: {
  vendorId: string; schemeId: string; schemeVersionId: string; sourceEventId: string; idempotencyKey: string;
  deliveryId?: string | null; actorUserId: string; occurredAt: string; actual: bigint; balanceBefore: bigint;
}): Promise<{ transaction_id: string; actual_received_quantity: string; applied_quantity: string; excess_quantity: string; balance_after: string }> {
  const { applied, excess, balanceAfter } = calculateReceiptMicros(input.balanceBefore, input.actual);
  const transactionId = id('RLT');
  await saveLedger(connection, {
    transaction_id: transactionId, idempotency_key: input.idempotencyKey, vendor_id: input.vendorId,
    scheme_id: input.schemeId, scheme_version_id: input.schemeVersionId, source_event_id: input.sourceEventId,
    transaction_type: 'receipt', source_visit_id: null, source_delivery_id: input.deliveryId ?? null,
    source_product_id: null, related_transaction_id: null, source_product_quantity: null,
    obligation_numerator: null, product_quantity_denominator: null, source_quantity: fmt(input.actual),
    actual_received_quantity: fmt(input.actual), applied_quantity: fmt(applied), excess_quantity: fmt(excess),
    quantity_delta: fmt(-applied), balance_before: fmt(input.balanceBefore), balance_after: fmt(balanceAfter),
    reason: null, actor_user_id: input.actorUserId, occurred_at: input.occurredAt,
  });
  if (applied > 0n) {
    const available = await liabilities(connection, input.vendorId, input.schemeId);
    let left = applied;
    const allocations: Array<{ id: string; amount: bigint }> = [];
    for (const item of available) {
      if (!left) break;
      const take = item.remaining < left ? item.remaining : left;
      allocations.push({ id: item.id, amount: take });
      left -= take;
    }
    if (left !== 0n) throw new ReturnableItemsError(409, 'The ledger liabilities do not reconcile to the locked account balance.');
    await writeApplications(connection, transactionId, allocations);
  }
  return { transaction_id: transactionId, actual_received_quantity: fmt(input.actual), applied_quantity: fmt(applied), excess_quantity: fmt(excess), balance_after: fmt(balanceAfter) };
}

export async function recordDeliveryRequestReceipts(connection: PoolConnection, input: { deliveryId: string; vendorId: string; actorUserId: string; receipts: ReturnableReceiptInput[]; occurredAt: string }): Promise<void> {
  if (!input.receipts.length) return;
  const [vendorRows] = await connection.execute<any[]>('SELECT vendor_id FROM vendors WHERE vendor_id = ? LIMIT 1', [input.vendorId]);
  if (!vendorRows[0]) throw new ReturnableItemsError(409, 'The Delivery Request has no valid direct vendor reference; returnable quantities were not recorded.');
  const rawEntries = input.receipts.map((entry) => {
    const schemeId = text(entry?.scheme_id, 'scheme_id') as string;
    return { schemeId, raw: entry.quantity_received };
  }).sort((a, b) => a.schemeId.localeCompare(b.schemeId));
  if (new Set(rawEntries.map((item) => item.schemeId)).size !== rawEntries.length) throw new ReturnableItemsError(400, 'A scheme may be submitted only once per Delivery Request.');
  const [legacyConfig] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_legacy_scheme_config WHERE config_id = 1 LOCK IN SHARE MODE');
  const legacySchemeId = legacyConfig[0]?.scheme_id ? String(legacyConfig[0].scheme_id) : null;
  if (legacySchemeId && !rawEntries.some((entry) => entry.schemeId === legacySchemeId)) {
    throw new ReturnableItemsError(400, 'The configured legacy-compatible scheme must be included in Delivery Request completion.');
  }
  const normalized: Array<{ schemeId: string; actual: bigint; scheme: any }> = [];
  for (const entry of rawEntries) {
    const scheme = await currentScheme(connection, entry.schemeId);
    const actual = quantityMicros(entry.raw, 'quantity_received', Number(scheme.quantity_precision));
    normalized.push({ schemeId: entry.schemeId, actual, scheme });
  }
  const lockedBalances = new Map<string, bigint>();
  for (const entry of normalized) lockedBalances.set(entry.schemeId, await lockAccount(connection, input.vendorId, entry.schemeId));
  const event = await sourceEvent(connection, {
    key: `delivery:${input.deliveryId}:returnables`, type: 'delivery_request', deliveryId: input.deliveryId,
    payload: normalized.map((entry) => ({ scheme_id: entry.schemeId, quantity_received: fmt(entry.actual) })),
  });
  if (!event.inserted) return;
  for (const entry of normalized) {
    const { schemeId, actual, scheme } = entry;
    const before = lockedBalances.get(schemeId)!;
    const posted = await postReceiptLedger(connection, {
      vendorId: input.vendorId, schemeId, schemeVersionId: scheme.scheme_version_id, sourceEventId: event.id,
      idempotencyKey: `delivery:${input.deliveryId}:scheme:${schemeId}:receipt`, deliveryId: input.deliveryId,
      actorUserId: input.actorUserId, occurredAt: input.occurredAt, actual, balanceBefore: before,
    });
    const transactionId = posted.transaction_id;
    const applied = dbMicros(posted.applied_quantity);
    if (legacySchemeId === schemeId) {
      if (Number(scheme.quantity_precision) !== 0 || actual % SCALE !== 0n || actual / SCALE > 4_294_967_295n) {
        throw new ReturnableItemsError(409, 'The configured legacy-compatible scheme must use whole quantities supported by the legacy return table.');
      }
      const [existingLegacy] = await connection.execute<any[]>(
        'SELECT return_id FROM delivery_empty_gallon_returns WHERE delivery_id = ? LIMIT 1 FOR UPDATE', [input.deliveryId],
      );
      if (existingLegacy[0]) throw new ReturnableItemsError(409, 'This Delivery Request already has a legacy return record; it cannot be mirrored twice.');
      const returnId = id('EGR');
      await connection.execute(
        `INSERT INTO delivery_empty_gallon_returns (return_id, delivery_id, quantity_received, recorded_by, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
        [returnId, input.deliveryId, String(actual / SCALE), input.actorUserId, input.occurredAt],
      );
      // Claim the legacy source in the same transaction as its generic ledger
      // row and mirror, so reconciliation cannot attribute it again.
      await connection.execute(
        `INSERT INTO returnable_legacy_return_attributions
         (return_id, scheme_id, delivery_id, attribution_type, batch_id, item_id, ledger_transaction_id, attributed_by, attributed_at)
         VALUES (?, ?, ?, 'live', NULL, NULL, ?, ?, ?)`,
        [returnId, schemeId, input.deliveryId, transactionId, input.actorUserId, input.occurredAt],
      );
    }
  }
}

export async function recordIndependentReturn(input: { vendorId: string; schemeId: string; actorUserId: string; quantityReceived: unknown; operationId: unknown }) {
  const vendorId = text(input.vendorId, 'vendor_id') as string;
  const schemeId = text(input.schemeId, 'scheme_id') as string;
  const actorUserId = text(input.actorUserId, 'actor_user_id') as string;
  const operationId = text(input.operationId, 'operation_id') as string;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)) {
    throw new ReturnableItemsError(400, 'operation_id must be a valid UUID.');
  }
  return transaction(async (connection) => {
    const [vendorRows] = await connection.execute<any[]>('SELECT vendor_id FROM vendors WHERE vendor_id = ? LIMIT 1', [vendorId]);
    if (!vendorRows[0]) throw new ReturnableItemsError(404, 'Vendor was not found.');
    const scheme = await currentScheme(connection, schemeId);
    const actual = quantityMicros(input.quantityReceived, 'quantity_received', Number(scheme.quantity_precision), false);
    const before = await lockAccount(connection, vendorId, schemeId);
    const occurredAt = sqlNow();
    const eventKey = `independent-return:${operationId}`;
    const event = await sourceEvent(connection, {
      key: eventKey,
      type: 'admin',
      payload: { operation_id: operationId, vendor_id: vendorId, scheme_id: schemeId, quantity_received: fmt(actual), actor_user_id: actorUserId },
    });
    const idempotencyKey = `independent-return:${operationId}:receipt`;
    if (!event.inserted) {
      const [existing] = await connection.execute<any[]>(
        'SELECT transaction_id, actual_received_quantity, applied_quantity, excess_quantity, balance_after FROM returnable_ledger_transactions WHERE idempotency_key = ? AND vendor_id = ? AND scheme_id = ? LIMIT 1 FOR UPDATE',
        [idempotencyKey, vendorId, schemeId],
      );
      if (!existing[0]) throw new ReturnableItemsError(409, 'The return operation exists but its ledger entry cannot be found. An administrator must review this account.');
      return { ...existing[0], replayed: true };
    }
    const posted = await postReceiptLedger(connection, {
      vendorId, schemeId, schemeVersionId: scheme.scheme_version_id, sourceEventId: event.id,
      idempotencyKey, actorUserId, occurredAt, actual, balanceBefore: before,
    });
    return { ...posted, replayed: false };
  });
}

async function applyAccountDelta(connection: PoolConnection, input: { vendorId: string; schemeId: string; versionId?: string | null; sourceEventId: string; type: string; key: string; delta: bigint; sourceQuantity: bigint; actorUserId: string; reason: string; occurredAt: string; liabilityTargetId?: string; relatedTransactionId?: string | null }): Promise<any> {
  const before = await lockAccount(connection, input.vendorId, input.schemeId);
  if (input.delta < 0n && -input.delta > before) throw new ReturnableItemsError(400, 'The adjustment cannot reduce the outstanding balance below zero.');
  const after = before + input.delta;
  const txId = id('RLT');
  await saveLedger(connection, {
    transaction_id: txId, idempotency_key: input.key, vendor_id: input.vendorId,
    scheme_id: input.schemeId, scheme_version_id: input.versionId ?? null,
    source_event_id: input.sourceEventId, transaction_type: input.type,
    source_visit_id: null, source_delivery_id: null, source_product_id: null,
    related_transaction_id: input.relatedTransactionId ?? null, source_product_quantity: null, obligation_numerator: null,
    product_quantity_denominator: null, source_quantity: fmt(input.sourceQuantity),
    actual_received_quantity: '0', applied_quantity: fmt(input.delta < 0n ? -input.delta : 0n),
    excess_quantity: '0', quantity_delta: fmt(input.delta), balance_before: fmt(before),
    balance_after: fmt(after), reason: input.reason, actor_user_id: input.actorUserId,
    occurred_at: input.occurredAt,
  });
  if (input.delta < 0n) {
    const available = await liabilities(connection, input.vendorId, input.schemeId, input.liabilityTargetId);
    let left = -input.delta;
    const allocations: Array<{ id: string; amount: bigint }> = [];
    for (const item of available) {
      if (!left) break;
      const take = item.remaining < left ? item.remaining : left;
      allocations.push({ id: item.id, amount: take });
      left -= take;
    }
    if (left) throw new ReturnableItemsError(409, 'The ledger liabilities do not reconcile to the locked account balance.');
    await writeApplications(connection, txId, allocations);
  }
  return { transaction_id: txId, balance_before: fmt(before), balance_after: fmt(after) };
}

export async function createAdministrativeAdjustment(input: { vendorId: string; schemeId: string; actorUserId: string; delta: unknown; reason: unknown; opening?: boolean; operationId?: unknown; correctionOf?: unknown }) {
  const reason = text(input.reason, 'reason') as string;
  if (reason.length < 5 || reason.length > 2000) throw new ReturnableItemsError(400, 'reason must contain between 5 and 2000 characters.');
  const operationId = (text(input.operationId, 'operation_id') as string).toLowerCase();
  if (operationId.length > 128) throw new ReturnableItemsError(400, 'operation_id is too long.');
  const schemeId = text(input.schemeId, 'scheme_id') as string;
  const vendorId = text(input.vendorId, 'vendor_id') as string;
  const correctionOf = input.correctionOf ? text(input.correctionOf, 'correction_of') as string : null;
  if (correctionOf) throw new ReturnableItemsError(400, 'Use the Correct transaction action to record original and corrected quantities safely.');
  const delta = typeof input.delta === 'string' || typeof input.delta === 'number' ? String(input.delta) : '';
  const isNegative = delta.startsWith('-');
  const magnitude = quantityMicros(isNegative ? delta.slice(1) : delta, 'quantity_delta', 6);
  if (input.opening && isNegative) throw new ReturnableItemsError(400, 'An opening balance cannot be negative.');
  const signed = isNegative ? -magnitude : magnitude;
  return transaction(async (connection) => {
    await lockReturnableSourceGate(connection);
    const stamp = sqlNow();
    const scheme = await currentScheme(connection, schemeId);
    if (magnitude % (10n ** BigInt(6 - Number(scheme.quantity_precision))) !== 0n) throw new ReturnableItemsError(400, 'Adjustment exceeds the scheme quantity precision.');
    await lockAccount(connection, vendorId, schemeId);
    const event = await sourceEvent(connection, { key: `admin:${operationId}`, type: 'admin', payload: { vendorId, schemeId, delta: fmt(signed), reason } });
    if (!event.inserted) throw new ReturnableItemsError(409, 'This adjustment operation has already been processed.');
    if (input.opening) {
      await lockAccount(connection, vendorId, schemeId);
      const [existing] = await connection.execute<any[]>('SELECT transaction_id FROM returnable_ledger_transactions WHERE vendor_id = ? AND scheme_id = ? LIMIT 1 FOR UPDATE', [vendorId, schemeId]);
      if (existing.length) throw new ReturnableItemsError(409, 'An opening balance has already been established for this vendor and scheme. Use an adjustment instead.');
    }
    const result = await applyAccountDelta(connection, {
      vendorId, schemeId, versionId: scheme.scheme_version_id, sourceEventId: event.id,
      type: input.opening ? 'opening_balance' : 'adjustment', key: `admin:${operationId}:ledger`,
      delta: signed, sourceQuantity: magnitude, actorUserId: input.actorUserId, reason, occurredAt: stamp,
    });
    return result;
  });
}

/**
 * Corrects one original supply obligation or return by appending an immutable
 * compensating ledger row. The account row serializes corrections with every
 * other ledger writer; the original row lock and related-row check serialize
 * attempts to correct the same source transaction.
 */
export async function correctReturnableTransaction(input: {
  vendorId: string; schemeId: string; transactionId: string; actorUserId: string;
  correctedQuantity: unknown; reason: unknown; operationId: unknown;
}) {
  const vendorId = text(input.vendorId, 'vendor_id') as string;
  const schemeId = text(input.schemeId, 'scheme_id') as string;
  const transactionId = text(input.transactionId, 'transaction_id') as string;
  const actorUserId = text(input.actorUserId, 'actor_user_id') as string;
  const reason = text(input.reason, 'reason') as string;
  if (reason.length < 5 || reason.length > 2000) throw new ReturnableItemsError(400, 'reason must contain between 5 and 2000 characters.');
  const operationId = (text(input.operationId, 'operation_id') as string).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) {
    throw new ReturnableItemsError(400, 'operation_id must be a valid UUID.');
  }
  const operationKey = `returnable-correction:${operationId}`;
  return transaction(async (connection) => {
    await lockReturnableSourceGate(connection);
    const balanceBefore = await lockAccount(connection, vendorId, schemeId);
    const [originalRows] = await connection.execute<any[]>(
      `SELECT t.transaction_id, t.transaction_type, t.scheme_version_id, t.source_visit_id,
              t.source_delivery_id, t.source_product_id, t.source_product_quantity,
              t.obligation_numerator, t.product_quantity_denominator, t.source_quantity,
              t.actual_received_quantity, t.applied_quantity, t.balance_before, t.quantity_delta,
              v.quantity_precision
       FROM returnable_ledger_transactions t
       JOIN returnable_scheme_versions v ON v.scheme_version_id = t.scheme_version_id
       WHERE t.transaction_id = ? AND t.vendor_id = ? AND t.scheme_id = ?
       LIMIT 1 FOR UPDATE`, [transactionId, vendorId, schemeId],
    );
    const original = originalRows[0];
    if (!original) throw new ReturnableItemsError(404, 'The transaction to correct was not found for this account or has no versioned scheme rules.');
    const type = String(original.transaction_type);
    const isObligation = type === 'obligation' || type === 'historical_obligation';
    const isReceipt = type === 'receipt' || type === 'historical_receipt';
    if (!isObligation && !isReceipt) throw new ReturnableItemsError(400, 'Only supply obligations and return receipts can be corrected.');
    const precision = Number(original.quantity_precision);
    const corrected = quantityMicros(input.correctedQuantity, 'corrected_quantity', precision);
    const oldQuantity = isObligation
      ? dbMicros(original.quantity_delta)
      : dbMicros(original.actual_received_quantity ?? original.source_quantity);
    if (corrected === oldQuantity) throw new ReturnableItemsError(400, 'The corrected quantity must differ from the original quantity.');

    const event = await sourceEvent(connection, {
      key: `admin:${operationKey}`, type: 'admin',
      payload: { vendor_id: vendorId, scheme_id: schemeId, transaction_id: transactionId, corrected_quantity: fmt(corrected), reason, actor_user_id: actorUserId },
    });
    if (!event.inserted) {
      const [existing] = await connection.execute<any[]>(
        `SELECT transaction_id, source_quantity, quantity_delta, balance_before, balance_after, related_transaction_id
         FROM returnable_ledger_transactions WHERE idempotency_key = ? AND vendor_id = ? AND scheme_id = ? LIMIT 1 FOR UPDATE`,
        [operationKey, vendorId, schemeId],
      );
      if (!existing[0]) throw new ReturnableItemsError(409, 'The correction request exists but its ledger entry cannot be found. An administrator must review this account.');
      return { ...existing[0], replayed: true };
    }

    const [priorCorrections] = await connection.execute<any[]>(
      `SELECT transaction_id FROM returnable_ledger_transactions
       WHERE related_transaction_id = ? AND transaction_type = 'correction' LIMIT 1 FOR UPDATE`, [transactionId],
    );
    if (priorCorrections.length) throw new ReturnableItemsError(409, 'This transaction already has a correction. Further changes require an administrator to review the ledger.');

    if (isObligation) {
      const [reversals] = await connection.execute<any[]>(
        `SELECT transaction_id FROM returnable_ledger_transactions
         WHERE related_transaction_id = ? AND transaction_type = 'reversal' LIMIT 1 FOR UPDATE`, [transactionId],
      );
      if (reversals.length) throw new ReturnableItemsError(409, 'A reversed supply obligation cannot be corrected safely.');
      const [usedRows] = await connection.execute<any[]>(
        'SELECT COALESCE(SUM(applied_quantity), 0) AS used FROM returnable_ledger_applications WHERE liability_transaction_id = ?', [transactionId],
      );
      const alreadyApplied = dbMicros(usedRows[0]?.used ?? 0);
      if (corrected < alreadyApplied) {
        throw new ReturnableItemsError(409, 'The corrected obligation cannot be less than the quantity already returned. Correct related return transactions first.');
      }
    }

    const oldApplied = isReceipt ? dbMicros(original.applied_quantity) : 0n;
    const correctedApplied = isReceipt
      ? (corrected < dbMicros(original.balance_before) ? corrected : dbMicros(original.balance_before))
      : 0n;
    const delta = isObligation ? corrected - oldQuantity : oldApplied - correctedApplied;
    if (balanceBefore + delta < 0n) throw new ReturnableItemsError(409, 'This correction would reduce the outstanding balance below zero.');

    const stamp = sqlNow();
    const correctionId = id('RLT');
    const effect = delta < 0n ? -delta : delta;
    const balanceAfter = balanceBefore + delta;
    await saveLedger(connection, {
      transaction_id: correctionId, idempotency_key: operationKey, vendor_id: vendorId, scheme_id: schemeId,
      scheme_version_id: original.scheme_version_id, source_event_id: event.id,
      transaction_type: 'correction', source_visit_id: isObligation ? original.source_visit_id : null,
      source_delivery_id: isReceipt ? original.source_delivery_id : null,
      source_product_id: original.source_product_id, related_transaction_id: transactionId,
      source_product_quantity: original.source_product_quantity, obligation_numerator: original.obligation_numerator,
      product_quantity_denominator: original.product_quantity_denominator,
      source_quantity: fmt(corrected), actual_received_quantity: isReceipt ? fmt(corrected) : '0',
      applied_quantity: fmt(effect), excess_quantity: isReceipt ? fmt(corrected - correctedApplied) : '0',
      quantity_delta: fmt(delta), balance_before: fmt(balanceBefore), balance_after: fmt(balanceAfter),
      reason, actor_user_id: actorUserId, occurred_at: stamp,
    });

    if (isObligation && delta < 0n) {
      await writeApplications(connection, correctionId, [{ id: transactionId, amount: -delta }]);
    } else if (isReceipt && delta > 0n) {
      // Releasing a previously consumed liability is represented by a signed
      // compensating application; the immutable original application remains.
      const [applications] = await connection.execute<any[]>(
        `SELECT a.liability_transaction_id, a.applied_quantity, l.occurred_at,
                EXISTS(SELECT 1 FROM returnable_ledger_transactions r
                       WHERE r.related_transaction_id = l.transaction_id AND r.transaction_type = 'reversal') AS has_reversal
         FROM returnable_ledger_applications a
         JOIN returnable_ledger_transactions l ON l.transaction_id = a.liability_transaction_id
         WHERE a.debit_transaction_id = ? AND a.applied_quantity > 0
         ORDER BY l.occurred_at DESC, l.transaction_id DESC FOR UPDATE`, [transactionId],
      );
      let left = delta;
      for (const application of applications) {
        if (left <= 0n) break;
        if (Number(application.has_reversal)) throw new ReturnableItemsError(409, 'This return has been used in a supply reversal and cannot be corrected safely.');
        const available = dbMicros(application.applied_quantity);
        const release = available < left ? available : left;
        await connection.execute(
          'INSERT INTO returnable_ledger_applications (application_id, debit_transaction_id, liability_transaction_id, applied_quantity) VALUES (?, ?, ?, ?)',
          [id('RLA'), correctionId, application.liability_transaction_id, fmt(-release)],
        );
        left -= release;
      }
      if (left !== 0n) throw new ReturnableItemsError(409, 'The original receipt applications do not reconcile to the corrected quantity.');
    } else if (isReceipt && delta < 0n) {
      const available = await liabilities(connection, vendorId, schemeId);
      let left = -delta;
      const allocations: Array<{ id: string; amount: bigint }> = [];
      for (const liability of available) {
        if (left <= 0n) break;
        const take = liability.remaining < left ? liability.remaining : left;
        allocations.push({ id: liability.id, amount: take });
        left -= take;
      }
      if (left !== 0n) throw new ReturnableItemsError(409, 'The corrected return exceeds the currently available outstanding obligations.');
      await writeApplications(connection, correctionId, allocations);
    }
    return {
      transaction_id: correctionId, related_transaction_id: transactionId,
      original_quantity: fmt(oldQuantity), corrected_quantity: fmt(corrected),
      quantity_delta: fmt(delta), balance_before: fmt(balanceBefore), balance_after: fmt(balanceAfter), replayed: false,
    };
  });
}

export async function listReturnableAccounts(input: { admin: boolean; query?: string; schemeId?: string; page?: number; pageSize?: number }) {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(input.page) || 1)));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(input.pageSize) || 25)));
  return new ReturnableItemsRepository(getPool()).listAccounts({ ...input, page, pageSize });
}
export async function getReturnableManagementOverview() {
  return new ReturnableItemsRepository(getPool()).getManagementOverview();
}
export async function getReturnableAccountHistory(vendorId: string, schemeId: string, page = 1, pageSize = 50) {
  const repo = new ReturnableItemsRepository(getPool());
  const normalizedPage = Math.max(1, Math.floor(Number(page) || 1));
  const normalizedPageSize = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 50)));
  const [vendor, history, account, ledgerBalance] = await Promise.all([
    getPool().execute<any[]>('SELECT vendor_id, secondary_vendor_id, vendor_name, location FROM vendors WHERE vendor_id = ? LIMIT 1', [vendorId]),
    repo.listTransactions(vendorId, schemeId, normalizedPage, normalizedPageSize),
    getPool().execute<any[]>(`SELECT s.scheme_id, s.is_active, sv.scheme_name, sv.returned_item_name, sv.returned_quantity_unit, sv.quantity_precision,
      COALESCE(a.current_balance, 0) AS current_balance FROM returnable_schemes s
      LEFT JOIN returnable_scheme_versions sv ON sv.scheme_id=s.scheme_id AND sv.version_status='published' AND sv.effective_to IS NULL
      LEFT JOIN returnable_vendor_accounts a ON a.scheme_id=s.scheme_id AND a.vendor_id=? WHERE s.scheme_id=? LIMIT 1`, [vendorId, schemeId]),
    repo.getLedgerBalance(vendorId, schemeId),
  ]);
  if (!(vendor[0] as any[])[0]) throw new ReturnableItemsError(404, 'Vendor was not found.');
  if (!(account[0] as any[])[0]) throw new ReturnableItemsError(404, 'Tracking scheme was not found.');
  const currentAccount = (account[0] as any[])[0];
  currentAccount.calculated_balance = ledgerBalance;
  currentAccount.reconciles = dbMicros(currentAccount.current_balance) === dbMicros(ledgerBalance);
  return { vendor: (vendor[0] as any[])[0], account: currentAccount, ...history };
}
export async function listReturnableSchemes(includeInactive = false) { return new ReturnableItemsRepository(getPool()).listSchemes(includeInactive); }
export async function listReturnableSchemeVersions(schemeId: string) {
  const [rows] = await getPool().execute<any[]>(
    `SELECT v.*, r.product_id, r.obligation_numerator, r.product_quantity_denominator, p.product_name, p.sku
     FROM returnable_scheme_versions v
     LEFT JOIN returnable_scheme_product_rules r ON r.scheme_version_id = v.scheme_version_id
     LEFT JOIN products p ON p.product_id = r.product_id
     WHERE v.scheme_id = ? ORDER BY v.version_number DESC, r.product_id`, [schemeId],
  );
  const versions = new Map<string, any>();
  for (const row of rows) {
    const key = String(row.scheme_version_id);
    if (!versions.has(key)) versions.set(key, { scheme_version_id: key, version_number: Number(row.version_number), scheme_name: String(row.scheme_name), description: row.description, issued_item_name: String(row.issued_item_name), returned_item_name: String(row.returned_item_name), issued_quantity_unit: String(row.issued_quantity_unit), returned_quantity_unit: String(row.returned_quantity_unit), quantity_precision: Number(row.quantity_precision), version_status: String(row.version_status), effective_from: row.effective_from, effective_to: row.effective_to, rules: [] });
    if (row.product_id) versions.get(key).rules.push({ product_id: String(row.product_id), product_name: String(row.product_name), sku: String(row.sku), obligation_numerator: String(row.obligation_numerator), product_quantity_denominator: String(row.product_quantity_denominator) });
  }
  return [...versions.values()];
}

function normalizeScheme(payload: any) {
  const name = text(payload.scheme_name, 'scheme_name') as string;
  const issued = text(payload.issued_item_name, 'issued_item_name') as string;
  const returned = text(payload.returned_item_name, 'returned_item_name') as string;
  const issuedUnit = text(payload.issued_quantity_unit, 'issued_quantity_unit') as string;
  const returnedUnit = text(payload.returned_quantity_unit, 'returned_quantity_unit') as string;
  const precision = integer(payload.quantity_precision ?? 0, 'quantity_precision', 0);
  if (precision > 6) throw new ReturnableItemsError(400, 'quantity_precision cannot exceed six decimal places.');
  if (!Array.isArray(payload.rules) || payload.rules.length === 0) throw new ReturnableItemsError(400, 'At least one eligible product rule is required.');
  const rules = payload.rules.map((rule: any) => ({
    productId: text(rule.product_id, 'product_id') as string,
    numerator: integer(rule.obligation_numerator, 'obligation_numerator'),
    denominator: integer(rule.product_quantity_denominator, 'product_quantity_denominator'),
  })).sort((a: any, b: any) => a.productId.localeCompare(b.productId));
  if (new Set(rules.map((rule: any) => rule.productId)).size !== rules.length) throw new ReturnableItemsError(400, 'Each product can have only one rule per scheme version.');
  return { name, issued, returned, issuedUnit, returnedUnit, precision, description: text(payload.description, 'description', false), rules };
}
async function writeRules(connection: PoolConnection, versionId: string, rules: Array<{ productId: string; numerator: number; denominator: number }>) {
  for (const rule of rules) {
    const [products] = await connection.execute<any[]>('SELECT product_id FROM products WHERE product_id = ? AND active = 1 LIMIT 1', [rule.productId]);
    if (!products[0]) throw new ReturnableItemsError(400, `Eligible product ${rule.productId} is missing or inactive.`);
    await connection.execute(
      `INSERT INTO returnable_scheme_product_rules (rule_id, scheme_version_id, product_id, obligation_numerator, product_quantity_denominator)
       VALUES (?, ?, ?, ?, ?)`, [id('RSR'), versionId, rule.productId, rule.numerator, rule.denominator],
    );
  }
}
export async function createReturnableScheme(payload: unknown, actor: string) {
  const config = normalizeScheme(payload);
  const schemeId = id('RSC');
  const versionId = id('RSV');
  const now = sqlNow();
  await transaction(async (connection) => {
    await connection.execute('INSERT INTO returnable_schemes (scheme_id, is_active, created_by, updated_by) VALUES (?, 1, ?, ?)', [schemeId, actor, actor]);
    await connection.execute(
      `INSERT INTO returnable_scheme_versions
       (scheme_version_id, scheme_id, version_number, scheme_name, description, issued_item_name, returned_item_name,
        issued_quantity_unit, returned_quantity_unit, quantity_precision, version_status, effective_from, created_by, published_by, published_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`,
      [versionId, schemeId, config.name, config.description, config.issued, config.returned, config.issuedUnit, config.returnedUnit, config.precision, now, actor, actor, now],
    );
    await writeRules(connection, versionId, config.rules);
    if ((payload as any)?.legacy_compatibility === true) await setLegacyCompatibilityScheme(connection, schemeId, actor);
  });
  return (await listReturnableSchemes(true)).find((scheme) => scheme.scheme_id === schemeId);
}
export async function updateReturnableScheme(schemeId: string, payload: unknown, actor: string) {
  const body = payload as any;
  const schemeIdValue = text(schemeId, 'scheme_id') as string;
  if (body?.is_active !== undefined && !Object.prototype.hasOwnProperty.call(body, 'scheme_name')) {
    const normalized = body.is_active === true || body.is_active === 1 || body.is_active === '1';
    return transaction(async (connection) => {
      const [locked] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_schemes WHERE scheme_id = ? FOR UPDATE', [schemeIdValue]);
      if (!locked[0]) throw new ReturnableItemsError(404, 'Scheme was not found.');
      if (body.legacy_compatibility === true) await setLegacyCompatibilityScheme(connection, schemeIdValue, actor);
      if (body.legacy_compatibility === false) {
        const [legacy] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_legacy_scheme_config WHERE config_id = 1 FOR UPDATE');
        if (legacy[0]?.scheme_id && String(legacy[0].scheme_id) === schemeIdValue) throw new ReturnableItemsError(409, 'Legacy compatibility assignment is permanent and cannot be removed.');
      }
      await connection.execute('UPDATE returnable_schemes SET is_active = ?, updated_by = ? WHERE scheme_id = ?', [normalized ? 1 : 0, actor, schemeIdValue]);
      return { scheme_id: schemeIdValue, is_active: normalized };
    });
  }
  const config = normalizeScheme(body);
  const now = sqlNow();
  const versionId = id('RSV');
  await transaction(async (connection) => {
    const [rows] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_schemes WHERE scheme_id = ? FOR UPDATE', [schemeIdValue]);
    if (!rows[0]) throw new ReturnableItemsError(404, 'Scheme was not found.');
    const [versions] = await connection.execute<any[]>('SELECT COALESCE(MAX(version_number), 0) AS max_version FROM returnable_scheme_versions WHERE scheme_id = ?', [schemeIdValue]);
    const version = Number(versions[0]?.max_version ?? 0) + 1;
    await connection.execute("UPDATE returnable_scheme_versions SET effective_to = ?, version_status = 'retired' WHERE scheme_id = ? AND version_status = 'published' AND effective_to IS NULL", [now, schemeIdValue]);
    await connection.execute(
      `INSERT INTO returnable_scheme_versions
       (scheme_version_id, scheme_id, version_number, scheme_name, description, issued_item_name, returned_item_name,
        issued_quantity_unit, returned_quantity_unit, quantity_precision, version_status, effective_from, created_by, published_by, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`,
      [versionId, schemeIdValue, version, config.name, config.description, config.issued, config.returned, config.issuedUnit, config.returnedUnit, config.precision, now, actor, actor, now],
    );
    await writeRules(connection, versionId, config.rules);
    if (body.is_active !== undefined) await connection.execute('UPDATE returnable_schemes SET is_active = ?, updated_by = ? WHERE scheme_id = ?', [body.is_active ? 1 : 0, actor, schemeIdValue]);
    if (body.legacy_compatibility === true) await setLegacyCompatibilityScheme(connection, schemeIdValue, actor);
    if (body.legacy_compatibility === false) {
      const [legacy] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_legacy_scheme_config WHERE config_id = 1 FOR UPDATE');
      if (legacy[0]?.scheme_id && String(legacy[0].scheme_id) === schemeIdValue) throw new ReturnableItemsError(409, 'Legacy compatibility assignment is permanent and cannot be removed.');
    }
  });
  return (await listReturnableSchemes(true)).find((scheme) => scheme.scheme_id === schemeIdValue);
}

export async function listReturnableProducts() {
  const [rows] = await getPool().execute<any[]>("SELECT product_id, sku, product_name, unit FROM products WHERE active = 1 ORDER BY product_name");
  return rows;
}

async function queryRows<T = any>(executor: any, sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await executor.execute(sql, params);
  return rows as T[];
}

export async function previewReturnableReconciliation(schemeId: string, versionId: string, includeLegacyReturns = false, executor: any = getPool(), lockSources = false) {
  const versionRows = await queryRows<any>(executor,
    `SELECT scheme_version_id, scheme_id, version_number, scheme_name, quantity_precision FROM returnable_scheme_versions
     WHERE scheme_version_id = ? AND scheme_id = ?`, [versionId, schemeId],
  );
  if (!versionRows[0]) throw new ReturnableItemsError(404, 'Selected scheme version was not found.');
  const rules = await queryRows<any>(executor,
    'SELECT product_id, obligation_numerator, product_quantity_denominator FROM returnable_scheme_product_rules WHERE scheme_version_id = ?', [versionId],
  );
  const ruleMap = new Map(rules.map((rule) => [String(rule.product_id), rule]));
  const visits = await queryRows<any>(executor,
    `SELECT vl.visit_id, vl.vendor_id, vl.product_id, vl.stock_added, vl.timestamp, vl.date, vl.is_reversed,
            v.vendor_name, p.product_name
     FROM visit_logs vl LEFT JOIN vendors v ON v.vendor_id = vl.vendor_id LEFT JOIN products p ON p.product_id = vl.product_id
     WHERE COALESCE(vl.stock_added, 0) > 0 ORDER BY vl.vendor_id, vl.visit_id ${lockSources ? 'FOR UPDATE' : ''}`,
  );
  const visitItems = visits.map((row) => {
    const rule = ruleMap.get(String(row.product_id));
    let quantity = '0'; let exception: string | null = null;
    if (!row.vendor_id) exception = 'missing_vendor';
    else if (sourceTimestampMicros(row.timestamp) === null) exception = 'invalid_source_timestamp';
    else if (!row.product_id || !row.product_name) exception = 'missing_product';
    else if (Number(row.is_reversed)) exception = 'reversed_source';
    else if (!rule) exception = 'product_eligibility_unverified';
    else {
      try { quantity = fmt(obligationMicros(Number(row.stock_added), rule.obligation_numerator, rule.product_quantity_denominator, Number(versionRows[0].quantity_precision))); }
      catch { exception = 'invalid_rule_or_precision'; }
    }
    return { source_type: 'visit', source_key: `visit:${row.visit_id}`, visit_id: row.visit_id, delivery_id: null, legacy_return_id: null, vendor_id: row.vendor_id, vendor_name: row.vendor_name, product_id: row.product_id, product_name: row.product_name, source_quantity: String(row.stock_added), source_occurred_at: row.timestamp, proposed_quantity: Number(row.is_reversed) ? '0' : quantity, exception_code: exception, exception_detail: exception === 'invalid_source_timestamp' ? 'The source timestamp is missing or invalid, so this event cannot be safely ordered.' : exception ? 'Requires administrative review before posting.' : null };
  });
  const legacyReturns = await queryRows<any>(executor,
    `SELECT r.return_id, r.delivery_id, r.quantity_received, r.recorded_at, d.vendor_id, d.status, v.vendor_name,
            a.scheme_id AS attributed_scheme_id, a.attribution_type
     FROM delivery_empty_gallon_returns r JOIN deliveries d ON d.delivery_id = r.delivery_id
     LEFT JOIN vendors v ON v.vendor_id = d.vendor_id
     LEFT JOIN returnable_legacy_return_attributions a ON a.return_id = r.return_id
     ORDER BY d.vendor_id, r.return_id ${lockSources ? 'FOR UPDATE' : ''}`,
  );
  const returnItems = legacyReturns.map((row) => {
    const assignedScheme = row.attributed_scheme_id ? String(row.attributed_scheme_id) : null;
    const eligible = includeLegacyReturns && !assignedScheme && Boolean(row.vendor_id) && String(row.status) === 'delivered';
    const timestampInvalid = sourceTimestampMicros(row.recorded_at) === null;
    return {
      source_type: 'delivery_request', source_key: `legacy-return:${row.return_id}`, visit_id: null,
       delivery_id: row.delivery_id, legacy_return_id: row.return_id, attributed_scheme_id: assignedScheme, attribution_type: row.attribution_type ?? null, vendor_id: row.vendor_id, vendor_name: row.vendor_name,
      product_id: null, product_name: null, source_quantity: String(row.quantity_received),
      source_occurred_at: row.recorded_at, proposed_quantity: eligible ? '0' : '0',
      actual_receipt_quantity: eligible ? String(row.quantity_received) : '0',
       exception_code: assignedScheme ? 'legacy_return_already_attributed' : !row.vendor_id ? 'missing_vendor' : String(row.status) !== 'delivered' ? 'delivery_not_completed' : !includeLegacyReturns ? 'legacy_scheme_unconfirmed' : eligible && timestampInvalid ? 'invalid_source_timestamp' : null,
        exception_detail: assignedScheme ? `This ${row.attribution_type ?? 'existing'} legacy return is already attributed to scheme ${assignedScheme} and cannot be reassigned.` : eligible && timestampInvalid ? 'The source timestamp is missing or invalid, so this event cannot be safely ordered.' : !includeLegacyReturns ? 'Legacy return data is not automatically assigned to a generic scheme. Explicit administrator selection is required.' : null,
    };
  });
  // Simulate the agreed running accounting order. Receipts consume only the
  // balance available at their time; excess quantities never reduce later obligations.
  const items = orderReconciliationSourceEvents([...visitItems, ...returnItems]);
  const balances = new Map<string, bigint>();
  for (const item of items) {
    if (item.exception_code || !item.vendor_id) continue;
    const before = balances.get(String(item.vendor_id)) ?? 0n;
    if (item.source_type === 'visit') {
      const amount = dbMicros(item.proposed_quantity);
      balances.set(String(item.vendor_id), before + amount);
    } else {
      const actual = dbMicros((item as any).actual_receipt_quantity ?? 0);
      const applied = actual < before ? actual : before;
      item.proposed_quantity = fmt(-applied);
      (item as any).applied_quantity = fmt(applied);
      (item as any).excess_quantity = fmt(actual - applied);
      balances.set(String(item.vendor_id), before - applied);
    }
  }
  const proposedBalances = [...balances.entries()].map(([vendor_id, quantity]) => ({ vendor_id, balance: fmt(quantity) }));
  return { scheme: versionRows[0], items, proposedBalances, summary: { visits: visitItems.length, legacy_returns: returnItems.length, exceptions: items.filter((item) => item.exception_code).length } };
}

export async function createReconciliationPreview(schemeId: string, versionId: string, actor: string, reason: unknown, includeLegacyReturns = false) {
  const normalizedReason = text(reason, 'reason') as string;
  const batchId = id('RRB');
  return transaction(async (connection) => {
    await lockReturnableSourceGate(connection);
    const [cutovers] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_accounting_cutovers WHERE scheme_id = ? LIMIT 1 LOCK IN SHARE MODE', [schemeId]);
    if (cutovers.length) throw new ReturnableItemsError(409, 'Historical reconciliation is already closed for this scheme.');
    const [schemeRows] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_schemes WHERE scheme_id = ? LOCK IN SHARE MODE', [schemeId]);
    if (!schemeRows[0]) throw new ReturnableItemsError(404, 'Scheme was not found.');
    const [versionRows] = await connection.execute<any[]>('SELECT scheme_version_id FROM returnable_scheme_versions WHERE scheme_version_id = ? AND scheme_id = ? LOCK IN SHARE MODE', [versionId, schemeId]);
    if (!versionRows[0]) throw new ReturnableItemsError(404, 'Scheme version was not found.');
    const preview = await previewReturnableReconciliation(schemeId, versionId, includeLegacyReturns, connection);
    const fingerprint = createHash('sha256').update(JSON.stringify(preview.items)).digest('hex');
    await connection.execute(
      `INSERT INTO returnable_reconciliation_batches
       (batch_id, scheme_id, scheme_version_id, batch_status, source_fingerprint, source_record_count, exception_count, preview_reason, include_legacy_returns, created_by)
       VALUES (?, ?, ?, 'preview', ?, ?, ?, ?, ?, ?)`,
      [batchId, schemeId, versionId, fingerprint, preview.items.length, preview.summary.exceptions, normalizedReason, includeLegacyReturns ? 1 : 0, actor],
    );
    for (const item of preview.items) {
      await connection.execute(
        `INSERT INTO returnable_reconciliation_items
         (item_id, batch_id, source_type, source_key, vendor_id, visit_id, delivery_id, legacy_return_id, product_id, source_quantity, source_occurred_at, proposed_quantity, exception_code, exception_detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id('RRI'), batchId, item.source_type, item.source_key, item.vendor_id, item.visit_id, item.delivery_id, item.legacy_return_id ?? null, item.product_id, item.source_quantity, item.source_occurred_at, item.proposed_quantity, item.exception_code, item.exception_detail],
      );
    }
    return { batch_id: batchId, reason: normalizedReason, ...preview };
  });
}

export async function listReconciliationBatches(page = 1, pageSize = 25) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safeSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 25)));
  const [rows] = await getPool().execute<any[]>(
    `SELECT b.batch_id, b.scheme_id, b.scheme_version_id, b.batch_status, b.source_record_count,
            b.exception_count, b.preview_reason, b.created_at, b.reviewed_at, b.review_reason,
            v.scheme_name, v.quantity_precision, v.returned_quantity_unit, COALESCE(c.name, c.username) AS created_by_name,
            COALESCE(r.name, r.username) AS reviewed_by_name
     FROM returnable_reconciliation_batches b
     LEFT JOIN returnable_scheme_versions v ON v.scheme_version_id = b.scheme_version_id
     LEFT JOIN app_users c ON c.user_id = b.created_by
     LEFT JOIN app_users r ON r.user_id = b.reviewed_by
     ORDER BY b.created_at DESC, b.batch_id DESC LIMIT ? OFFSET ?`,
    [String(safeSize), String((safePage - 1) * safeSize)],
  );
  const [count] = await getPool().execute<any[]>('SELECT COUNT(*) AS total FROM returnable_reconciliation_batches');
  return { items: rows, total: Number(count[0]?.total ?? 0) };
}

export async function getReconciliationBatch(batchId: string) {
  const [batches] = await getPool().execute<any[]>(
    `SELECT b.*, v.scheme_name, v.quantity_precision, v.returned_quantity_unit, COALESCE(c.name, c.username) AS created_by_name,
            COALESCE(r.name, r.username) AS reviewed_by_name
     FROM returnable_reconciliation_batches b
     LEFT JOIN returnable_scheme_versions v ON v.scheme_version_id = b.scheme_version_id
     LEFT JOIN app_users c ON c.user_id = b.created_by
     LEFT JOIN app_users r ON r.user_id = b.reviewed_by
     WHERE b.batch_id = ? LIMIT 1`, [batchId],
  );
  const batch = batches[0];
  if (!batch) throw new ReturnableItemsError(404, 'Reconciliation batch was not found.');
  const [items] = await getPool().execute<any[]>(
    'SELECT * FROM returnable_reconciliation_items WHERE batch_id = ? ORDER BY source_occurred_at, source_key', [batchId],
  );
  const balances = new Map<string, bigint>();
  for (const item of items) {
    if (!item.vendor_id || item.exception_code) continue;
    const delta = signedBalanceDeltaMicros(item.proposed_quantity);
    balances.set(String(item.vendor_id), (balances.get(String(item.vendor_id)) ?? 0n) + delta);
  }
  const normalizedItems = items.map((item) => {
    const delta = signedBalanceDeltaMicros(item.proposed_quantity);
    const actual = item.source_type === 'delivery_request' && !item.exception_code ? dbMicros(item.source_quantity) : 0n;
    const applied = item.source_type === 'delivery_request' ? -delta : 0n;
    return { ...item, actual_receipt_quantity: fmt(actual), applied_quantity: fmt(applied), excess_quantity: fmt(actual - applied) };
  });
  return {
    ...batch,
    items: normalizedItems,
    proposedBalances: [...balances].map(([vendor_id, quantity]) => ({ vendor_id, balance: fmt(quantity) })),
    summary: { visits: items.filter((item) => item.source_type === 'visit').length, legacy_returns: items.filter((item) => item.source_type === 'delivery_request').length, exceptions: items.filter((item) => item.exception_code).length },
  };
}

export async function approveReconciliation(batchId: string, actor: string, reason: unknown, acknowledgeExceptions = false) {
  const normalizedReason = text(reason, 'reason') as string;
  if (normalizedReason.length < 5) throw new ReturnableItemsError(400, 'reason must contain at least five characters.');
  return transaction(async (connection) => {
    // Exclusive source gate establishes an immutable boundary: all Visit and
    // Supply source transactions hold a shared gate until commit.
    await lockReturnableSourceGate(connection, true);
    const [batches] = await connection.execute<any[]>('SELECT * FROM returnable_reconciliation_batches WHERE batch_id = ? FOR UPDATE', [batchId]);
    const batch = batches[0];
    if (!batch) throw new ReturnableItemsError(404, 'Reconciliation batch was not found.');
    if (batch.batch_status !== 'preview') throw new ReturnableItemsError(409, 'This reconciliation batch has already been reviewed.');
    const [cutovers] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_accounting_cutovers WHERE scheme_id = ? LIMIT 1 FOR UPDATE', [batch.scheme_id]);
    if (cutovers.length) throw new ReturnableItemsError(409, 'A historical accounting cutover already exists for this scheme.');
    const [schemeRows] = await connection.execute<any[]>('SELECT scheme_id FROM returnable_schemes WHERE scheme_id = ? FOR UPDATE', [batch.scheme_id]);
    if (!schemeRows[0]) throw new ReturnableItemsError(404, 'Scheme was not found.');
    const [accountVendors] = await connection.execute<any[]>(
      'SELECT DISTINCT vendor_id FROM returnable_reconciliation_items WHERE batch_id = ? AND exception_code IS NULL AND vendor_id IS NOT NULL ORDER BY vendor_id', [batchId],
    );
    // All account locks precede source/ledger row locks throughout accounting.
    for (const row of accountVendors) await lockAccount(connection, String(row.vendor_id), String(batch.scheme_id));
    if (Number(batch.exception_count) > 0 && !acknowledgeExceptions) throw new ReturnableItemsError(400, 'Review the flagged source rows and explicitly acknowledge excluding them before approval.');
    const freshPreview = await previewReturnableReconciliation(String(batch.scheme_id), String(batch.scheme_version_id), Boolean(batch.include_legacy_returns), connection, true);
    const freshFingerprint = createHash('sha256').update(JSON.stringify(freshPreview.items)).digest('hex');
    if (freshFingerprint !== String(batch.source_fingerprint) || freshPreview.items.length !== Number(batch.source_record_count)) {
      throw new ReturnableItemsError(409, 'Source data changed after this preview. Create and review a fresh preview before approval.');
    }
    const [items] = await connection.execute<any[]>(
      'SELECT * FROM returnable_reconciliation_items WHERE batch_id = ? AND exception_code IS NULL ORDER BY source_occurred_at, source_key FOR UPDATE', [batchId],
    );
    const [prior] = await connection.execute<any[]>(
      `SELECT t.vendor_id FROM returnable_ledger_transactions t
       JOIN returnable_reconciliation_items i ON i.batch_id = ? AND (i.visit_id = t.source_visit_id OR i.delivery_id = t.source_delivery_id)
       WHERE t.scheme_id = ? LIMIT 1 FOR UPDATE`, [batchId, batch.scheme_id],
    );
    if (prior.length) throw new ReturnableItemsError(409, 'A source record in this reconciliation already has a posted ledger transaction. Rebuild the preview and review it before approval.');
    const [existingAccounts] = await connection.execute<any[]>(
      `SELECT a.vendor_id FROM returnable_vendor_accounts a
       JOIN (SELECT DISTINCT vendor_id FROM returnable_reconciliation_items WHERE batch_id = ? AND exception_code IS NULL) i ON i.vendor_id = a.vendor_id
       WHERE a.scheme_id = ? AND (a.current_balance <> 0 OR EXISTS (SELECT 1 FROM returnable_ledger_transactions t WHERE t.vendor_id = a.vendor_id AND t.scheme_id = a.scheme_id))
       FOR UPDATE`, [batchId, batch.scheme_id],
    );
    if (existingAccounts.length) throw new ReturnableItemsError(409, `Vendor ${existingAccounts[0].vendor_id} already has account history; historical opening reconciliation cannot overwrite it.`);
    const [rules] = await connection.execute<any[]>(
      'SELECT product_id, obligation_numerator, product_quantity_denominator FROM returnable_scheme_product_rules WHERE scheme_version_id = ?', [batch.scheme_version_id],
    );
    const ruleMap = new Map(rules.map((rule) => [String(rule.product_id), rule]));
    const approvalEvent = await sourceEvent(connection, { key: `reconciliation:${batchId}:approval`, type: 'admin', payload: { batchId, fingerprint: batch.source_fingerprint } });
    if (!approvalEvent.inserted) throw new ReturnableItemsError(409, 'This reconciliation approval has already been posted.');
    for (const item of items) {
      if (!item.vendor_id) throw new ReturnableItemsError(409, 'An approved reconciliation item is missing its vendor.');
      const vendorId = String(item.vendor_id);
      const sourceType = String(item.source_type);
      const visitId = sourceType === 'visit' ? String(item.visit_id) : undefined;
      const deliveryId = sourceType === 'delivery_request' ? String(item.delivery_id) : undefined;
      const eventKey = `reconciliation:${batchId}:item:${createHash('sha256').update(String(item.source_key)).digest('hex')}`;
      const event = await sourceEvent(connection, { key: eventKey, type: sourceType === 'visit' ? 'visit' : 'delivery_request', visitId, deliveryId, payload: { batchId, sourceKey: item.source_key } });
      if (!event.inserted) throw new ReturnableItemsError(409, `Source item ${item.source_key} has already been posted.`);
      const before = await lockAccount(connection, vendorId, String(batch.scheme_id));
      const transactionId = id('RLT');
      const isVisit = sourceType === 'visit';
      let posting: ReturnType<typeof calculateHistoricalPostingMicros>;
      try {
        posting = calculateHistoricalPostingMicros({
          sourceType: isVisit ? 'visit' : 'delivery_request',
          sourceQuantity: item.source_quantity,
          proposedQuantity: item.proposed_quantity,
          balanceBefore: fmt(before),
        });
      } catch (error) {
        throw new ReturnableItemsError(409, error instanceof Error ? error.message : `Invalid historical source item ${item.source_key}.`);
      }
      const { actualReceived: actual, applied, excess, delta, after } = posting;
      const rule = item.product_id ? ruleMap.get(String(item.product_id)) : undefined;
      const [ledgerResult] = await connection.execute<any>(
        `INSERT INTO returnable_ledger_transactions
          (transaction_id, idempotency_key, vendor_id, scheme_id, scheme_version_id, source_event_id,
           transaction_type, source_visit_id, source_delivery_id, source_product_id, related_transaction_id,
           source_product_quantity, obligation_numerator, product_quantity_denominator, source_quantity,
           actual_received_quantity, applied_quantity, excess_quantity, quantity_delta, balance_before,
           balance_after, reason, actor_user_id, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [transactionId, `reconciliation:${batchId}:${createHash('sha256').update(String(item.source_key)).digest('hex')}`,
          vendorId, batch.scheme_id, batch.scheme_version_id, event.id, isVisit ? 'historical_obligation' : 'historical_receipt', visitId ?? null,
          deliveryId ?? null, isVisit ? item.product_id : null, isVisit ? item.source_quantity : null,
          isVisit ? rule?.obligation_numerator ?? null : null, isVisit ? rule?.product_quantity_denominator ?? null : null,
          item.source_quantity, fmt(actual),
          fmt(applied), fmt(excess), fmt(delta), fmt(before), fmt(after), normalizedReason, actor, item.source_occurred_at ?? sqlNow()],
      );
      if (Number(ledgerResult.affectedRows) !== 1) throw new ReturnableItemsError(500, `Could not post source item ${item.source_key}.`);
      await connection.execute('UPDATE returnable_vendor_accounts SET current_balance = ?, last_transaction_at = ? WHERE vendor_id = ? AND scheme_id = ?', [fmt(after), item.source_occurred_at ?? sqlNow(), vendorId, batch.scheme_id]);
      if (!isVisit && applied > 0n) {
        const available = await liabilities(connection, vendorId, String(batch.scheme_id));
        let left = applied;
        const allocations: Array<{ id: string; amount: bigint }> = [];
        for (const liability of available) { if (!left) break; const take = liability.remaining < left ? liability.remaining : left; allocations.push({ id: liability.id, amount: take }); left -= take; }
        if (left !== 0n) throw new ReturnableItemsError(409, 'Reconciliation ledger liabilities failed to reconcile.');
        await writeApplications(connection, transactionId, allocations);
      }
      await connection.execute('UPDATE returnable_reconciliation_items SET approved_transaction_id = ? WHERE item_id = ?', [transactionId, item.item_id]);
      if (!isVisit && item.legacy_return_id) {
        await connection.execute(
          `INSERT INTO returnable_legacy_return_attributions
           (return_id, scheme_id, delivery_id, attribution_type, batch_id, item_id, ledger_transaction_id, attributed_by, attributed_at)
           VALUES (?, ?, ?, 'historical', ?, ?, ?, ?, ?)`,
          [item.legacy_return_id, batch.scheme_id, deliveryId, batchId, item.item_id, transactionId, actor, sqlNow()],
        );
      }
    }
    const [clockRows] = await connection.execute<any[]>('SELECT UTC_TIMESTAMP() AS cutoff_at');
    const cutoffAt = clockRows[0].cutoff_at;
    await connection.execute(
      "UPDATE returnable_reconciliation_batches SET batch_status = 'approved', source_cutoff_at = ?, reviewed_by = ?, reviewed_at = ?, review_reason = ? WHERE batch_id = ?",
      [cutoffAt, actor, sqlNow(), normalizedReason, batchId],
    );
    await connection.execute(
      `INSERT INTO returnable_accounting_cutovers
       (scheme_id, batch_id, source_fingerprint, source_record_count, cutoff_at, activated_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [batch.scheme_id, batchId, batch.source_fingerprint, batch.source_record_count, cutoffAt, actor],
    );
    return { batch_id: batchId, approved_items: items.length };
  });
}
