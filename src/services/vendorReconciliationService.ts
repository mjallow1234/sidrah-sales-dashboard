import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { getPool, transaction } from '@/lib/db';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';
import { getEffectiveProductBalances } from '@/services/vendorProductReconciliationService';

export type AdjustmentScope = 'vendor' | 'product';
export type AdjustmentField = 'outstanding_balance' | 'cash_received' | 'outstanding_product_balance' | 'supplied_quantity' | 'expected_cash' | 'product_cash_received' | 'attributable_stock_quantity' | 'unresolved_historical_quantity' | 'unresolved_historical_valuation';
export interface AdjustmentInput { vendorId: string; productId?: string | null; scope: AdjustmentScope; fieldName: AdjustmentField; correctedValue: number | string; applyVendorBalance?: boolean; reason: string; operationId?: string; batchReference?: string | null; expectedOriginalValue?: number | string; restoreMissingBalance?: boolean; }

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const money = (value: unknown) => { const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error('Corrected values must be non-negative numbers.'); return n.toFixed(2); };
const now = () => new Date().toISOString().slice(0, 23).replace('T', ' ');
const PRODUCT_FIELDS = new Set<AdjustmentField>(['outstanding_product_balance', 'supplied_quantity', 'expected_cash', 'product_cash_received', 'attributable_stock_quantity', 'unresolved_historical_quantity', 'unresolved_historical_valuation']);

async function withVendorLocks<T>(connection: PoolConnection, vendorIds: string[], callback: () => Promise<T>): Promise<T> {
  const keys = [...new Set(vendorIds)].sort().map((vendorId) => `vendor-reconciliation:${vendorId}`);
  const acquired: string[] = [];
  try {
    for (const key of keys) {
      const [rows] = await connection.query<any[]>('SELECT GET_LOCK(?, 30) AS acquired', [key]);
      if (Number(rows[0]?.acquired ?? 0) !== 1) throw new Error('Another reconciliation is currently being processed for this vendor. Please retry.');
      acquired.push(key);
    }
    return await callback();
  } finally {
    for (const key of acquired.reverse()) {
      try { await connection.query('SELECT RELEASE_LOCK(?)', [key]); } catch { /* preserve the original operation result */ }
    }
  }
}

async function historicalProductCurrentValue(connection: PoolConnection, vendorId: string, productId: string, fieldName: AdjustmentField): Promise<number> {
  const [inventoryRows] = await connection.query<any[]>(
    `SELECT vi.total_stock_received, vi.current_stock, vi.average_unit_value,
            p.product_id, p.default_unit_price
       FROM vendor_inventory vi LEFT JOIN products p ON p.product_id=vi.product_id
      WHERE vi.vendor_id=? AND vi.product_id=? LIMIT 1`, [vendorId, productId],
  );
  const [historyRows] = await connection.query<any[]>(
    `SELECT product_id FROM visit_logs WHERE vendor_id=? AND product_id=? LIMIT 1`, [vendorId, productId],
  );
  if (!inventoryRows[0] && !historyRows[0]) throw new Error('The selected product has no historical record for this vendor.');
  const inventory = inventoryRows[0] ?? {};
  const quantity = Number(inventory.total_stock_received ?? 0);
  const unitValue = Number(inventory.average_unit_value ?? 0) > 0
    ? Number(inventory.average_unit_value)
    : Number(inventory.default_unit_price ?? 0);
  const expectedCash = unitValue > 0 ? quantity * unitValue : 0;
  if (fieldName === 'supplied_quantity' || fieldName === 'attributable_stock_quantity') return quantity;
  if (fieldName === 'expected_cash' || fieldName === 'unresolved_historical_valuation') return expectedCash;
  if (fieldName === 'unresolved_historical_quantity') return unitValue > 0 ? 0 : quantity;
  if (fieldName === 'outstanding_product_balance') return expectedCash;
  if (fieldName === 'product_cash_received') return 0;
  throw new Error('Unsupported historical product adjustment field.');
}

async function currentValue(connection: PoolConnection, input: Pick<AdjustmentInput, 'vendorId' | 'productId' | 'scope' | 'fieldName'>): Promise<number> {
  if (input.scope === 'vendor') {
    const [rows] = await connection.query<any[]>('SELECT balance_owed, cash_collected FROM vendor_balances WHERE vendor_id=? LIMIT 1 FOR UPDATE', [input.vendorId]);
    if (!rows[0]) throw new Error('Vendor balance record was not found.');
    if (input.fieldName === 'outstanding_balance') return Number(rows[0].balance_owed);
    if (input.fieldName === 'cash_received') return Number(rows[0].cash_collected);
    throw new Error('This field is not a vendor-level adjustment.');
  }
  if (!input.productId || !PRODUCT_FIELDS.has(input.fieldName)) throw new Error('A product and valid product adjustment field are required.');
  // Serialize product corrections for a vendor.  Without a shared row lock,
  // two confirmations can both read the same effective product value and
  // independently pass stale-preview validation.
  const [vendorLock] = await connection.query<any[]>('SELECT vendor_id FROM vendors WHERE vendor_id=? LIMIT 1 FOR UPDATE', [input.vendorId]);
  if (!vendorLock[0]) throw new Error('Vendor was not found.');
  if (input.fieldName === 'outstanding_product_balance') {
    // Product Summary and Record Visit already use the shared effective
    // reconciliation engine. Reuse its pre-adjustment result here so an
    // inventory-only fallback cannot disagree with visit history, retrievals,
    // transfers, or historical valuation policy.
    const effectiveRows = await getEffectiveProductBalances(connection, input.vendorId, undefined, false);
    const effectiveRow = effectiveRows.find((item) => String(item.product_id) === String(input.productId));
    if (effectiveRow) {
      const [adjustmentRows] = await connection.query<any[]>(
        `SELECT adjustment_difference FROM vendor_reconciliation_adjustments
          WHERE vendor_id=? AND product_id=? AND field_name=? FOR UPDATE`,
        [input.vendorId, input.productId, input.fieldName],
      );
      return Number((Number(effectiveRow.outstanding_value) + adjustmentRows.reduce((total, row) => total + Number(row.adjustment_difference ?? 0), 0)).toFixed(2));
    }
  }
  const rows = await new ProductFinancialTrackingRepository(connection).productSummary(input.vendorId);
  const row = rows.find((item) => String(item.product_id) === String(input.productId));
  const base = row
    ? input.fieldName === 'outstanding_product_balance' ? Number(row.outstanding_value)
      : input.fieldName === 'supplied_quantity' || input.fieldName === 'attributable_stock_quantity' ? Number(row.net_chargeable_quantity ?? 0) + Number(row.net_free_quantity ?? 0)
        : input.fieldName === 'expected_cash' ? Number(row.net_chargeable_value ?? row.supplied_value ?? 0)
          : input.fieldName === 'product_cash_received' ? Number(row.allocated_payments ?? 0)
            : input.fieldName === 'unresolved_historical_quantity' ? 0
              : Number(row.net_chargeable_value ?? row.supplied_value ?? 0)
    : await historicalProductCurrentValue(connection, input.vendorId, input.productId, input.fieldName);
  // Read the append-only adjustment rows as locking reads.  An aggregate
  // consistent read can retain a pre-commit snapshot under REPEATABLE READ,
  // allowing a concurrent confirmation to pass stale-value validation.
  const [adjustments] = await connection.query<any[]>(
    `SELECT adjustment_difference
       FROM vendor_reconciliation_adjustments
      WHERE vendor_id=? AND product_id=? AND field_name=?
      FOR UPDATE`,
    [input.vendorId, input.productId, input.fieldName],
  );
  const delta = adjustments.reduce((total, adjustment) => total + Number(adjustment.adjustment_difference ?? 0), 0);
  return Number((base + delta).toFixed(2));
}

async function applyVendorBalanceEffect(connection: PoolConnection, input: AdjustmentInput, difference: number, actorUserId: string, missingBalance = false): Promise<void> {
  if (input.scope === 'vendor') {
    if (input.fieldName === 'outstanding_balance') {
      if (input.restoreMissingBalance) await connection.execute('DELETE FROM vendor_balances WHERE vendor_id=?', [input.vendorId]);
      else if (missingBalance) await connection.execute('INSERT INTO vendor_balances (vendor_id,total_expected_cash,cash_collected,balance_owed,date_created,last_updated,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?)', [input.vendorId, input.correctedValue, 0, input.correctedValue, now().slice(0, 10), now(), actorUserId, actorUserId]);
      else await connection.execute('UPDATE vendor_balances SET balance_owed=?, updated_by=?, last_updated=? WHERE vendor_id=?', [input.correctedValue, actorUserId, now(), input.vendorId]);
    }
    else if (input.fieldName === 'cash_received') await connection.execute('UPDATE vendor_balances SET cash_collected=?, balance_owed=total_expected_cash-? WHERE vendor_id=?', [input.correctedValue, input.correctedValue, input.vendorId]);
    return;
  }
  if (!input.applyVendorBalance) return;
  if (input.fieldName === 'outstanding_product_balance' || input.fieldName === 'expected_cash' || input.fieldName === 'supplied_quantity') await connection.execute('UPDATE vendor_balances SET balance_owed=balance_owed+? WHERE vendor_id=?', [difference, input.vendorId]);
  else if (input.fieldName === 'product_cash_received') await connection.execute('UPDATE vendor_balances SET cash_collected=cash_collected+?, balance_owed=balance_owed-? WHERE vendor_id=?', [difference, difference, input.vendorId]);
}

async function insertAdjustment(connection: PoolConnection, input: AdjustmentInput, actorUserId: string, correctionType: 'correction' | 'reversal' = 'correction', reversalOfId: string | null = null, forcedOriginal?: number): Promise<any> {
  if (!input.reason?.trim() || input.reason.trim().length < 3) throw new Error('A correction reason of at least three characters is required.');
  if (input.operationId) {
    const [existing] = await connection.query<any[]>('SELECT adjustment_id, adjustment_reference, original_value, corrected_value, adjustment_difference, status FROM vendor_reconciliation_adjustments WHERE operation_id=? LIMIT 1', [input.operationId]);
    if (existing[0]) return existing[0];
  }
  const correctedValue = Number(money(input.correctedValue));
  let missingBalance = false;
  let originalValue = forcedOriginal;
  if (originalValue === undefined) {
    try { originalValue = await currentValue(connection, input); } catch (error) {
      if (input.scope === 'vendor' && input.fieldName === 'outstanding_balance' && error instanceof Error && error.message.includes('Vendor balance record was not found')) { originalValue = 0; missingBalance = true; }
      else throw error;
    }
  }
  if (input.expectedOriginalValue !== undefined && input.expectedOriginalValue !== null && Math.abs(originalValue - Number(input.expectedOriginalValue)) > 0.005) {
    throw new Error('The record changed after preview; refresh the current value and preview the correction again.');
  }
  const difference = Number((correctedValue - originalValue).toFixed(2));
  if (difference === 0) throw new Error('The corrected value is unchanged; no adjustment is necessary.');
  const adjustmentId = id('VRA'); const reference = `VRA-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${adjustmentId.slice(-8).toUpperCase()}`;
  await connection.execute(`INSERT INTO vendor_reconciliation_adjustments
    (adjustment_id,adjustment_reference,batch_reference,vendor_id,product_id,scope,field_name,correction_type,original_value,corrected_value,adjustment_difference,apply_vendor_balance,reason,related_effects,reversal_of_id,operation_id,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [adjustmentId, reference, input.batchReference ?? null, input.vendorId, input.productId ?? null, input.scope, input.fieldName, correctionType, originalValue.toFixed(2), correctedValue.toFixed(2), difference.toFixed(2), input.applyVendorBalance === true, input.reason.trim(), JSON.stringify({ historical: true, physical_stock_movement: false, commission_generated: false, original_value_status: input.restoreMissingBalance ? 'restored_missing_balance' : (missingBalance ? 'missing_balance_record' : 'confirmed') }), reversalOfId, input.operationId ?? id('VRAOP'), actorUserId, now()]);
  await applyVendorBalanceEffect(connection, input, difference, actorUserId, missingBalance);
  await connection.execute(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [id('AUD'), now(), '/api/vendor-adjustments', 'POST', actorUserId, 'success', JSON.stringify({ adjustment_id: adjustmentId, reference, vendor_id: input.vendorId, product_id: input.productId ?? null, field_name: input.fieldName, reason: input.reason })]);
  return { adjustment_id: adjustmentId, adjustment_reference: reference, original_value: originalValue.toFixed(2), corrected_value: correctedValue.toFixed(2), adjustment_difference: difference.toFixed(2), status: 'applied' };
}

export async function createAdjustment(input: AdjustmentInput, actorUserId: string) {
  return transaction(async (connection) => withVendorLocks(connection, [input.vendorId], () => insertAdjustment(connection, input, actorUserId)));
}

export async function createBulkAdjustments(inputs: Array<AdjustmentInput>, actorUserId: string, batchReference = `VRB-${Date.now()}`) {
  if (!inputs.length) throw new Error('At least one adjustment is required.');
  const effectiveBatchReference = batchReference.trim() || `VRB-${Date.now()}`;
  return transaction(async (connection) => withVendorLocks(connection, inputs.map((input) => input.vendorId), async () => { const results = []; for (const input of inputs) results.push(await insertAdjustment(connection, { ...input, batchReference: effectiveBatchReference }, actorUserId)); return { batch_reference: effectiveBatchReference, adjustments: results }; }));
}

export async function reverseAdjustment(adjustmentId: string, reason: string, actorUserId: string, operationId?: string) {
  return transaction(async (connection) => {
    const [rows] = await connection.query<any[]>('SELECT * FROM vendor_reconciliation_adjustments WHERE adjustment_id=? LIMIT 1 FOR UPDATE', [adjustmentId]);
    const original = rows[0]; if (!original) throw new Error('Adjustment was not found.');
    return withVendorLocks(connection, [original.vendor_id], async () => {
    const [reversals] = await connection.query<any[]>('SELECT adjustment_id FROM vendor_reconciliation_adjustments WHERE reversal_of_id=? LIMIT 1', [adjustmentId]);
    if (reversals[0]) return reversals[0];
    const relatedEffects = typeof original.related_effects === 'string' ? JSON.parse(original.related_effects) : (original.related_effects ?? {});
    const restoresMissingBalance = original.scope === 'vendor' && original.field_name === 'outstanding_balance' && relatedEffects.original_value_status === 'missing_balance_record';
    const effective = await currentValue(connection, { vendorId: original.vendor_id, productId: original.product_id, scope: original.scope, fieldName: original.field_name });
    if (Math.abs(effective - Number(original.corrected_value)) > 0.005) throw new Error('This adjustment has subsequent corrections and cannot be reversed automatically. Review the later history first.');
    if (restoresMissingBalance) {
      const [dependentAdjustments] = await connection.query<any[]>('SELECT adjustment_id FROM vendor_reconciliation_adjustments WHERE vendor_id=? AND created_at>? LIMIT 1', [original.vendor_id, original.created_at]);
      const [dependentVisits] = await connection.query<any[]>('SELECT visit_id FROM visit_logs WHERE vendor_id=? AND (timestamp>? OR date_created>?) LIMIT 1', [original.vendor_id, original.created_at, original.created_at]);
      const [dependentInventory] = await connection.query<any[]>('SELECT vendor_inventory_id FROM vendor_inventory WHERE vendor_id=? AND updated_at>? LIMIT 1', [original.vendor_id, original.created_at]);
      if (dependentAdjustments[0] || dependentVisits[0] || dependentInventory[0]) throw new Error('The initialized balance has subsequent financial activity and cannot be restored to an unavailable state automatically.');
    }
    return insertAdjustment(connection, { vendorId: original.vendor_id, productId: original.product_id, scope: original.scope, fieldName: original.field_name, correctedValue: restoresMissingBalance ? 0 : Number(original.original_value), applyVendorBalance: Boolean(original.apply_vendor_balance), reason, operationId: operationId ?? id('VRR'), batchReference: original.batch_reference, restoreMissingBalance: restoresMissingBalance }, actorUserId, 'reversal', adjustmentId, Number(original.corrected_value));
    });
  });
}

export async function previewReversal(adjustmentId: string) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.query<any[]>('SELECT * FROM vendor_reconciliation_adjustments WHERE adjustment_id=? LIMIT 1', [adjustmentId]);
    const original = rows[0];
    if (!original) throw new Error('Adjustment was not found.');
    if (original.correction_type === 'reversal') throw new Error('Reversal records cannot be reversed directly.');
    const [reversals] = await connection.query<any[]>('SELECT adjustment_reference FROM vendor_reconciliation_adjustments WHERE reversal_of_id=? LIMIT 1', [adjustmentId]);
    if (reversals[0]) throw new Error(`This adjustment was already reversed by ${reversals[0].adjustment_reference}.`);
    const relatedEffects = typeof original.related_effects === 'string' ? JSON.parse(original.related_effects) : (original.related_effects ?? {});
    const restoresMissingBalance = original.scope === 'vendor' && original.field_name === 'outstanding_balance' && relatedEffects.original_value_status === 'missing_balance_record';
    const effective = await currentValue(connection, { vendorId: original.vendor_id, productId: original.product_id, scope: original.scope, fieldName: original.field_name });
    if (Math.abs(effective - Number(original.corrected_value)) > 0.005) throw new Error('This adjustment has subsequent corrections and cannot be reversed automatically. Review the later history first.');
    if (restoresMissingBalance) {
      const [dependentAdjustments] = await connection.query<any[]>('SELECT adjustment_id FROM vendor_reconciliation_adjustments WHERE vendor_id=? AND created_at>? LIMIT 1', [original.vendor_id, original.created_at]);
      const [dependentVisits] = await connection.query<any[]>('SELECT visit_id FROM visit_logs WHERE vendor_id=? AND (timestamp>? OR date_created>?) LIMIT 1', [original.vendor_id, original.created_at, original.created_at]);
      const [dependentInventory] = await connection.query<any[]>('SELECT vendor_inventory_id FROM vendor_inventory WHERE vendor_id=? AND updated_at>? LIMIT 1', [original.vendor_id, original.created_at]);
      if (dependentAdjustments[0] || dependentVisits[0] || dependentInventory[0]) throw new Error('The initialized balance has subsequent financial activity and cannot be restored to an unavailable state automatically.');
    }
    const restored = Number(original.original_value);
    return { adjustment_id: original.adjustment_id, adjustment_reference: original.adjustment_reference, current_value: effective.toFixed(2), restored_value: restoresMissingBalance ? null : restored.toFixed(2), difference: (restoresMissingBalance ? -effective : restored - effective).toFixed(2), value_status: restoresMissingBalance ? 'missing_balance_record' : 'confirmed', apply_vendor_balance: Boolean(original.apply_vendor_balance), safe: true, financial_effect: restoresMissingBalance ? 'The initialized authoritative vendor balance record will be removed, restoring the original unavailable state. No stock, cash, product obligation, accountability or commission records will change.' : original.apply_vendor_balance ? 'The overall vendor balance will be restored by the same signed difference.' : 'The overall vendor balance will remain unchanged.' };
  } finally { connection.release(); }
}

export async function listAdjustments(filters: { vendorId?: string; productId?: string; search?: string } = {}) {
  const clauses = ['1=1']; const params: any[] = [];
  if (filters.vendorId) { clauses.push('a.vendor_id=?'); params.push(filters.vendorId); }
  if (filters.productId) { clauses.push('a.product_id=?'); params.push(filters.productId); }
  if (filters.search) { clauses.push('(a.adjustment_reference LIKE ? OR v.vendor_name LIKE ? OR a.reason LIKE ?)'); const term = `%${filters.search}%`; params.push(term, term, term); }
  const [rows] = await getPool().query<any[]>(`SELECT a.*,v.vendor_name,p.product_name,u.name AS created_by_name,rv.adjustment_reference AS reversed_by_reference FROM vendor_reconciliation_adjustments a JOIN vendors v ON v.vendor_id=a.vendor_id LEFT JOIN products p ON p.product_id=a.product_id LEFT JOIN app_users u ON u.user_id=a.created_by LEFT JOIN (SELECT reversal_of_id, MAX(adjustment_reference) AS adjustment_reference FROM vendor_reconciliation_adjustments WHERE reversal_of_id IS NOT NULL GROUP BY reversal_of_id) rv ON rv.reversal_of_id=a.adjustment_id WHERE ${clauses.join(' AND ')} ORDER BY a.created_at DESC`, params);
  return rows;
}

export async function previewAdjustment(input: AdjustmentInput) {
  const connection = await getPool().getConnection(); try { let original: number | null = null; let valueStatus = 'confirmed'; try { original = await currentValue(connection, input); } catch (error) { if (input.scope === 'vendor' && input.fieldName === 'outstanding_balance' && error instanceof Error && error.message.includes('Vendor balance record was not found')) valueStatus = 'missing_balance_record'; else throw error; } const corrected = Number(money(input.correctedValue)); return { original_value: original === null ? null : original.toFixed(2), value_status: valueStatus, corrected_value: corrected.toFixed(2), adjustment_difference: original === null ? null : (corrected - original).toFixed(2), apply_vendor_balance: input.applyVendorBalance === true, financial_effect: original === null ? 'No vendor balance record exists. Confirmation will initialize one atomically at the corrected value and record the missing baseline in the audit trail.' : input.scope === 'product' && input.applyVendorBalance ? 'Vendor balance will change by the product correction.' : 'Vendor balance will remain unchanged.' }; } finally { connection.release(); }
}

/**
 * Applies a cash collection to an already verified historical product balance.
 * This is an append-only reconciliation entry, not a synthetic supply,
 * obligation, stock movement or commission event.
 */
export async function applyHistoricalProductPayment(connection: PoolConnection, input: {
  vendorId: string;
  productId: string;
  amount: string | number;
  operationId: string;
  actorUserId: string;
}): Promise<{ applied: string; adjustment_id?: string }> {
  const rows = await getEffectiveProductBalances(connection, input.vendorId);
  const row = rows.find((candidate) => candidate.product_id === input.productId);
  const amount = Math.max(0, Number(input.amount));
  if (!row || amount <= 0 || Number(row.outstanding_value) <= 0 || Number(row.tracked_outstanding_value) > 0) {
    return { applied: '0.00' };
  }
  const applied = Math.min(amount, Number(row.outstanding_value));
  const result = await insertAdjustment(connection, {
    vendorId: input.vendorId,
    productId: input.productId,
    scope: 'product',
    fieldName: 'outstanding_product_balance',
    correctedValue: Number(row.outstanding_value) - applied,
    applyVendorBalance: false,
    reason: 'Operational cash collection allocated to verified historical product balance.',
    operationId: `${input.operationId}:historical-product:${input.productId}`,
  }, input.actorUserId);
  return { applied: applied.toFixed(2), adjustment_id: result.adjustment_id };
}

/** Restores historical product allocation when its visit is reversed. */
export async function reverseHistoricalProductPaymentsForVisit(connection: PoolConnection, input: { visitId: string; operationId: string; actorUserId: string; reason: string }): Promise<void> {
  let rows: any[];
  try {
    const [result] = await connection.query<any[]>(
      `SELECT * FROM vendor_reconciliation_adjustments
        WHERE operation_id LIKE ? AND correction_type='correction' AND reversal_of_id IS NULL
        ORDER BY created_at ASC FOR UPDATE`,
      [`HISTORICAL_PRODUCT_PAYMENT:${input.visitId}:historical-product:%`],
    );
    rows = result;
  } catch (error) {
    if (String((error as { code?: string })?.code ?? '').includes('NO_SUCH_TABLE')) return;
    throw error;
  }
  for (const original of rows) {
    const [existing] = await connection.query<any[]>(
      'SELECT adjustment_id FROM vendor_reconciliation_adjustments WHERE reversal_of_id=? LIMIT 1',
      [original.adjustment_id],
    );
    if (existing[0]) continue;
    const effective = await getEffectiveProductBalances(connection, String(original.vendor_id));
    const current = effective.find((candidate) => String(candidate.product_id) === String(original.product_id));
    if (!current || Math.abs(Number(current.outstanding_value) - Number(original.corrected_value)) > 0.005) {
      throw new Error('The historical product allocation has subsequent corrections and cannot be restored automatically. Review the later history first.');
    }
    await insertAdjustment(connection, {
      vendorId: String(original.vendor_id),
      productId: original.product_id == null ? null : String(original.product_id),
      scope: String(original.scope) as AdjustmentScope,
      fieldName: String(original.field_name) as AdjustmentField,
      correctedValue: Number(original.original_value),
      applyVendorBalance: false,
      reason: `Restore historical product allocation after visit reversal: ${input.reason}`,
      operationId: `${input.operationId}:historical-product-reversal:${original.adjustment_id}`,
    }, input.actorUserId, 'reversal', String(original.adjustment_id), Number(original.corrected_value));
  }
}
