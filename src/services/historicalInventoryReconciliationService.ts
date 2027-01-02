import { randomUUID } from 'node:crypto';
import { getPool, transaction } from '@/lib/db';

type Scope = 'vendor' | 'company';

function required(value: unknown, name: string): string {
  const result = String(value ?? '').trim();
  if (!result) throw new Error(`${name} is required.`);
  return result;
}

function quantity(value: unknown, name: string): number {
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0) throw new Error(`${name} must be zero or greater.`);
  return result;
}

function reason(value: unknown): string {
  const result = required(value, 'An administrative reason');
  if (result.length < 3) throw new Error('An administrative reason of at least three characters is required.');
  return result;
}

function reference(prefix: string, id: string) {
  return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${id.slice(-8).toUpperCase()}`;
}

async function physicalCurrent(connection: any, scope: Scope, vendorId: string | null, productId: string) {
  if (scope === 'company') {
    const [rows] = await connection.query('SELECT * FROM factory_inventory WHERE product_id=? LIMIT 1 FOR UPDATE', [productId]);
    if (!rows[0]) throw new Error('Company inventory record was not found; the physical quantity is unavailable.');
    return { quantity: Number(rows[0].current_quantity), vendor_quantity: null, company_quantity: Number(rows[0].current_quantity) };
  }
  const [vendorRows] = await connection.query('SELECT * FROM vendor_inventory WHERE vendor_id=? AND product_id=? LIMIT 1 FOR UPDATE', [vendorId, productId]);
  const [legacyRows] = await connection.query('SELECT * FROM inventory WHERE vendor_id=? AND product_id=? LIMIT 1 FOR UPDATE', [vendorId, productId]);
  if (!vendorRows[0] || !legacyRows[0]) throw new Error('Vendor inventory record was not found; the physical quantity is unavailable.');
  if (Number(vendorRows[0].current_stock) !== Number(legacyRows[0].current_stock)) {
    throw new Error('Vendor inventory records disagree; reconcile the physical quantity before applying an adjustment.');
  }
  return { quantity: Number(vendorRows[0].current_stock), vendor_quantity: Number(vendorRows[0].current_stock), company_quantity: null };
}

async function writePhysical(connection: any, input: { scope: Scope; vendorId: string | null; productId: string; correctedQuantity: number }) {
  if (input.scope === 'company') {
    await connection.execute('UPDATE factory_inventory SET current_quantity=?, updated_at=NOW(6) WHERE product_id=?', [input.correctedQuantity, input.productId]);
    return;
  }
  await connection.execute('UPDATE vendor_inventory SET current_stock=?, updated_at=NOW() WHERE vendor_id=? AND product_id=?', [input.correctedQuantity, input.vendorId, input.productId]);
  await connection.execute('UPDATE inventory SET current_stock=?, last_updated=NOW() WHERE vendor_id=? AND product_id=?', [input.correctedQuantity, input.vendorId, input.productId]);
}

export async function previewPhysicalInventory(input: { scope: Scope; vendorId?: string | null; productId: string }) {
  const connection = await getPool().getConnection();
  try {
    const current = await physicalCurrent(connection, input.scope, input.vendorId ?? null, required(input.productId, 'Product'));
    return { scope: input.scope, vendor_id: input.vendorId ?? null, product_id: input.productId, current_quantity: current.quantity, vendor_quantity: current.vendor_quantity, company_quantity: current.company_quantity, financial_effect: 'Physical quantity only. Vendor debt, cash, obligations, accountability, revenue and commission remain unchanged.' };
  } finally { connection.release(); }
}

export async function createPhysicalInventoryAdjustment(input: { scope: Scope; vendorId?: string | null; productId: string; correctedQuantity: number; originalQuantity: number; reason: string; operationId?: string }, actorUserId: string) {
  const scope = input.scope;
  const vendorId = scope === 'vendor' ? required(input.vendorId, 'Vendor') : null;
  const productId = required(input.productId, 'Product');
  const corrected = quantity(input.correctedQuantity, 'Corrected quantity');
  const why = reason(input.reason);
  const operationId = String(input.operationId ?? `PIA_${randomUUID()}`);
  return transaction(async (connection) => {
    const [existing] = await connection.query('SELECT * FROM inventory_reconciliation_adjustments WHERE operation_id=? LIMIT 1', [operationId]) as any;
    if (existing[0]) return existing[0];
    const current = await physicalCurrent(connection, scope, vendorId, productId);
    if (Math.abs(current.quantity - Number(input.originalQuantity)) > 0.001) throw new Error('The recorded physical quantity changed after preview. Generate a fresh preview.');
    if (current.quantity === corrected) throw new Error('The corrected physical quantity is unchanged.');
    const id = randomUUID();
    const ref = reference('PIA', id);
    await connection.execute(`INSERT INTO inventory_reconciliation_adjustments
      (adjustment_id,adjustment_reference,scope,vendor_id,product_id,original_quantity,corrected_quantity,quantity_difference,reason,operation_id,created_by,related_effects)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [id, ref, scope, vendorId, productId, current.quantity, corrected, corrected - current.quantity, why, operationId, actorUserId, JSON.stringify({ financial_effect: false, vendor_balance_changed: false, commission_generated: false })]);
    await writePhysical(connection, { scope, vendorId, productId, correctedQuantity: corrected });
    return { adjustment_id: id, adjustment_reference: ref, original_quantity: current.quantity, corrected_quantity: corrected, quantity_difference: corrected - current.quantity };
  });
}

export async function reversePhysicalInventoryAdjustment(adjustmentId: string, reversalReason: string, actorUserId: string, operationId?: string) {
  const why = reason(reversalReason); const op = operationId ?? `PIAR_${randomUUID()}`;
  return transaction(async (connection) => {
    const [rows] = await connection.query('SELECT * FROM inventory_reconciliation_adjustments WHERE adjustment_id=? LIMIT 1 FOR UPDATE', [required(adjustmentId, 'Adjustment')]) as any;
    const original = rows[0]; if (!original) throw new Error('Physical inventory adjustment was not found.');
    if (original.correction_type === 'reversal') throw new Error('A reversal record cannot be reversed directly.');
    const [reversals] = await connection.query('SELECT adjustment_id FROM inventory_reconciliation_adjustments WHERE reversal_of_id=? LIMIT 1', [adjustmentId]) as any;
    if (reversals[0]) return reversals[0];
    const current = await physicalCurrent(connection, original.scope, original.vendor_id, original.product_id);
    if (Math.abs(current.quantity - Number(original.corrected_quantity)) > 0.001) throw new Error('Subsequent physical activity makes this reversal unsafe.');
    const [later] = await connection.query<any[]>('SELECT adjustment_id FROM inventory_reconciliation_adjustments WHERE adjustment_id<>? AND scope=? AND ((vendor_id=? AND product_id=?) OR (vendor_id IS NULL AND product_id=?)) AND created_at>? LIMIT 1', [adjustmentId, original.scope, original.vendor_id, original.product_id, original.product_id, original.created_at]);
    if (later[0]) throw new Error('A subsequent physical correction exists; reversal is unsafe.');
    const id = randomUUID(); const ref = reference('PIAR', id);
    await connection.execute(`INSERT INTO inventory_reconciliation_adjustments
      (adjustment_id,adjustment_reference,scope,vendor_id,product_id,original_quantity,corrected_quantity,quantity_difference,reason,correction_type,reversal_of_id,operation_id,created_by,related_effects)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id, ref, original.scope, original.vendor_id, original.product_id, original.corrected_quantity, original.original_quantity, Number(original.original_quantity) - Number(original.corrected_quantity), why, 'reversal', adjustmentId, op, actorUserId, JSON.stringify({ restores_original_quantity: true, financial_effect: false })]);
    await writePhysical(connection, { scope: original.scope, vendorId: original.vendor_id, productId: original.product_id, correctedQuantity: Number(original.original_quantity) });
    return { adjustment_id: id, adjustment_reference: ref, reversal_of_id: adjustmentId, corrected_quantity: Number(original.original_quantity) };
  });
}

async function movementState(connection: any, movementId: string, lock = false) {
  const [rows] = await connection.query(`SELECT * FROM admin_stock_movements WHERE admin_stock_movement_id=? LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [movementId]) as any;
  const movement = rows[0];
  if (!movement) throw new Error('The original stock movement was not found.');
  if (movement.movement_type !== 'retrieval') throw new Error('Historical stock movement correction currently supports retrievals only.');
  const [corrections] = await connection.query('SELECT * FROM historical_stock_movement_corrections WHERE original_movement_id=? ORDER BY created_at, correction_id', [movementId]) as any;
  const currentQuantity = Number(movement.quantity) + corrections.reduce((sum: number, row: any) => sum + Number(row.quantity_difference), 0);
  const active = corrections.find((row: any) => row.correction_type === 'correction' && !corrections.some((candidate: any) => candidate.reversal_of_id === row.correction_id));
  return { movement, corrections, currentQuantity, active };
}

async function ensureMovementSafe(connection: any, state: any, ignoreBefore?: Date) {
  const [dependent] = await connection.query(`SELECT admin_stock_movement_id FROM admin_stock_movements
    WHERE product_id=? AND (source_vendor_id=? OR destination_vendor_id=?) AND admin_stock_movement_id<>? AND created_at>? LIMIT 1`, [state.movement.product_id, state.movement.source_vendor_id, state.movement.source_vendor_id, state.movement.admin_stock_movement_id, ignoreBefore ?? state.movement.created_at]) as any;
  if (dependent[0]) throw new Error('A subsequent dependent stock movement exists; automatic correction is unsafe.');
}

export async function previewHistoricalStockMovementCorrection(movementId: string, correctedQuantity: number) {
  const connection = await getPool().getConnection();
  try {
    const state = await movementState(connection, required(movementId, 'Original movement'));
    const corrected = quantity(correctedQuantity, 'Corrected quantity');
    if (corrected > Number(state.movement.quantity)) throw new Error('A retrieval correction cannot exceed the original quantity.');
    if (state.active) throw new Error('This movement already has an active correction. Reverse it before creating another correction.');
    await ensureMovementSafe(connection, state);
    const [balanceRows] = await connection.query<any[]>('SELECT balance_owed FROM vendor_balances WHERE vendor_id=? LIMIT 1', [state.movement.source_vendor_id]);
    const balance = balanceRows[0]?.balance_owed == null ? null : Number(balanceRows[0].balance_owed);
    const financialDifference = (Number(state.movement.quantity) - corrected) * Number(state.movement.unit_value);
    return { movement_id: movementId, vendor_id: state.movement.source_vendor_id, product_id: state.movement.product_id, original_quantity: Number(state.movement.quantity), current_effective_quantity: state.currentQuantity, corrected_quantity: corrected, original_unit_value: Number(state.movement.unit_value), quantity_difference: corrected - state.currentQuantity, financial_difference: financialDifference, current_vendor_balance: balance, expected_vendor_balance: balance == null ? null : balance + financialDifference, safe: true, financial_effect: 'Vendor balance changes by the signed movement correction. No company stock, supply, payment, obligation, accountability or commission record is created.' };
  } finally { connection.release(); }
}

export async function createHistoricalStockMovementCorrection(input: { movementId: string; correctedQuantity: number; originalQuantity: number; originalVendorBalance?: number | null; reason: string; operationId?: string }, actorUserId: string) {
  const why = reason(input.reason);
  const operationId = String(input.operationId ?? `HSMC_${randomUUID()}`);
  return transaction(async (connection) => {
    const [existing] = await connection.query<any[]>('SELECT * FROM historical_stock_movement_corrections WHERE operation_id=? LIMIT 1', [operationId]);
    if (existing[0]) return existing[0];
    const state = await movementState(connection, required(input.movementId, 'Original movement'), true);
    const corrected = quantity(input.correctedQuantity, 'Corrected quantity');
    if (state.active) throw new Error('This movement already has an active correction.');
    if (Math.abs(state.currentQuantity - Number(input.originalQuantity)) > 0.001) throw new Error('The effective movement quantity changed after preview. Generate a fresh preview.');
    if (corrected > Number(state.movement.quantity) || corrected === state.currentQuantity) throw new Error('The corrected movement quantity is invalid or unchanged.');
    await ensureMovementSafe(connection, state);
    const [balanceRows] = await connection.query<any[]>('SELECT * FROM vendor_balances WHERE vendor_id=? LIMIT 1 FOR UPDATE', [state.movement.source_vendor_id]);
    const balance = balanceRows[0];
    if (!balance) throw new Error('Vendor balance record was not found; movement correction cannot safely change the authoritative balance.');
    if (input.originalVendorBalance != null && Math.abs(Number(balance.balance_owed) - Number(input.originalVendorBalance)) > 0.005) throw new Error('The vendor balance changed after preview. Generate a fresh preview.');
    const difference = (Number(state.movement.quantity) - corrected) * Number(state.movement.unit_value);
    const id = randomUUID(); const ref = reference('HSMC', id);
    await connection.execute(`INSERT INTO historical_stock_movement_corrections
      (correction_id,correction_reference,original_movement_id,operation_id,vendor_id,product_id,original_quantity,current_effective_quantity,corrected_quantity,original_unit_value,quantity_difference,financial_difference,current_vendor_balance,expected_vendor_balance,reason,created_by,related_effects)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id, ref, input.movementId, operationId, state.movement.source_vendor_id, state.movement.product_id, state.movement.quantity, state.currentQuantity, corrected, state.movement.unit_value, corrected - state.currentQuantity, difference, balance.balance_owed, Number(balance.balance_owed) + difference, why, actorUserId, JSON.stringify({ company_inventory_changed: false, financial_only_compensation: true, source_movement_preserved: true })]);
    await connection.execute('UPDATE vendor_balances SET total_expected_cash=total_expected_cash+?, balance_owed=balance_owed+?, last_updated=NOW() WHERE vendor_id=?', [difference, difference, state.movement.source_vendor_id]);
    return { correction_id: id, correction_reference: ref, original_movement_id: input.movementId, original_quantity: Number(state.movement.quantity), corrected_quantity: corrected, quantity_difference: corrected - state.currentQuantity, financial_difference: difference, expected_vendor_balance: Number(balance.balance_owed) + difference };
  });
}

export async function reverseHistoricalStockMovementCorrection(correctionId: string, reversalReason: string, actorUserId: string, operationId?: string) {
  const why = reason(reversalReason); const op = operationId ?? `HSMCR_${randomUUID()}`;
  return transaction(async (connection) => {
    const [rows] = await connection.query<any[]>('SELECT * FROM historical_stock_movement_corrections WHERE correction_id=? LIMIT 1 FOR UPDATE', [required(correctionId, 'Correction')]);
    const original = rows[0]; if (!original) throw new Error('Historical stock correction was not found.');
    if (original.correction_type === 'reversal') throw new Error('A reversal record cannot be reversed directly.');
    const [reversals] = await connection.query<any[]>('SELECT correction_id FROM historical_stock_movement_corrections WHERE reversal_of_id=? LIMIT 1', [correctionId]);
    if (reversals[0]) return reversals[0];
    const state = await movementState(connection, original.original_movement_id, true);
    if (Math.abs(state.currentQuantity - Number(original.corrected_quantity)) > 0.001) throw new Error('Subsequent movement correction exists; reversal is unsafe.');
    await ensureMovementSafe(connection, state, original.created_at);
    const [balanceRows] = await connection.query<any[]>('SELECT * FROM vendor_balances WHERE vendor_id=? LIMIT 1 FOR UPDATE', [original.vendor_id]);
    if (!balanceRows[0]) throw new Error('Vendor balance record was not found; reversal is unsafe.');
    const difference = -Number(original.financial_difference); const id = randomUUID(); const ref = reference('HSMCR', id);
    await connection.execute(`INSERT INTO historical_stock_movement_corrections
      (correction_id,correction_reference,original_movement_id,operation_id,vendor_id,product_id,original_quantity,current_effective_quantity,corrected_quantity,original_unit_value,quantity_difference,financial_difference,current_vendor_balance,expected_vendor_balance,reason,correction_type,reversal_of_id,created_by,related_effects)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id, ref, original.original_movement_id, op, original.vendor_id, original.product_id, original.original_quantity, state.currentQuantity, original.original_quantity, original.original_unit_value, Number(original.original_quantity) - state.currentQuantity, difference, balanceRows[0].balance_owed, Number(balanceRows[0].balance_owed) + difference, why, 'reversal', correctionId, actorUserId, JSON.stringify({ restores_original_correction: true, company_inventory_changed: false })]);
    await connection.execute('UPDATE vendor_balances SET total_expected_cash=total_expected_cash+?, balance_owed=balance_owed+?, last_updated=NOW() WHERE vendor_id=?', [difference, difference, original.vendor_id]);
    return { correction_id: id, correction_reference: ref, reversal_of_id: correctionId, financial_difference: difference };
  });
}

export async function listHistoricalInventoryRecords() {
  const [rows] = await getPool().query<any[]>(`SELECT a.*,v.vendor_name,p.product_name,u.name AS created_by_name
    FROM inventory_reconciliation_adjustments a LEFT JOIN vendors v ON v.vendor_id=a.vendor_id
    JOIN products p ON p.product_id=a.product_id LEFT JOIN app_users u ON u.user_id=a.created_by
    ORDER BY a.created_at DESC`);
  const [movements] = await getPool().query<any[]>(`SELECT c.*,v.vendor_name,p.product_name,u.name AS created_by_name,asm.operation_id AS original_operation_id
    FROM historical_stock_movement_corrections c JOIN admin_stock_movements asm ON asm.admin_stock_movement_id=c.original_movement_id
    LEFT JOIN vendors v ON v.vendor_id=c.vendor_id JOIN products p ON p.product_id=c.product_id LEFT JOIN app_users u ON u.user_id=c.created_by
    ORDER BY c.created_at DESC`);
  const [availableMovements] = await getPool().query<any[]>(`SELECT asm.admin_stock_movement_id,asm.operation_id,asm.movement_type,asm.quantity,asm.unit_value,asm.created_at,
    asm.source_vendor_id AS vendor_id,asm.product_id,v.vendor_name,p.product_name
    FROM admin_stock_movements asm LEFT JOIN vendors v ON v.vendor_id=asm.source_vendor_id
    JOIN products p ON p.product_id=asm.product_id WHERE asm.movement_type='retrieval' ORDER BY asm.created_at DESC`);
  return { physical: rows, movements, availableMovements };
}
