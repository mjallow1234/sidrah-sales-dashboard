import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { getPool, transaction } from '@/lib/db';
import { ConflictError, NotFoundError, ValidationError } from './errors';

function id(prefix: string) { return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`; }
function stamp() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

export interface RetrievalReversalActor { userId: string; }

interface DispositionPlan {
  entries: Array<{ allocation_entry_id: string; payment_id: string; obligation_id: string | null; entry_type: string; entry_sign: string; amount: string; allocation_method: string | null; operation_id: string; compensation_pending: boolean }>;
  disposition_amount: string;
  pending_count: number;
  dependent_count: number;
  safe_to_compensate: boolean;
}

async function dispositionPlan(connection: PoolConnection, movement: any, reversal: any): Promise<DispositionPlan> {
  const [entries] = await connection.query<any[]>(
    `SELECT pae.*,
            (SELECT COUNT(*) FROM product_payment_allocation_entries compensation
             WHERE compensation.related_entry_id=pae.allocation_entry_id
               AND compensation.operation_id LIKE CONCAT(?, ':payment-disposition-reversal:%')) AS compensated_count
       FROM product_payment_allocation_entries pae
      WHERE pae.operation_id LIKE CONCAT(?, ':%')
      ORDER BY pae.created_at ASC, pae.allocation_entry_id ASC`,
    [reversal?.reversal_operation_id ?? '__not_reversed__', movement.operation_id],
  );
  const obligationIds = entries.map((entry) => entry.obligation_id).filter(Boolean);
  let dependentCount = 0;
  if (reversal && obligationIds.length > 0) {
    const placeholders = obligationIds.map(() => '?').join(',');
    const [laterAllocations] = await connection.query<any[]>(
      `SELECT COUNT(*) AS count FROM product_payment_allocation_entries
        WHERE obligation_id IN (${placeholders}) AND created_at > ?
          AND operation_id NOT LIKE CONCAT(?, ':payment-disposition-reversal:%')`,
      [...obligationIds, reversal.created_at, reversal.reversal_operation_id],
    );
    const [laterEvents] = await connection.query<any[]>(
      `SELECT COUNT(*) AS count FROM product_obligation_events
        WHERE obligation_id IN (${placeholders}) AND created_at > ? AND event_type <> 'retrieval_reversal'`,
      [...obligationIds, reversal.created_at],
    );
    dependentCount = Number(laterAllocations[0]?.count ?? 0) + Number(laterEvents[0]?.count ?? 0);
  }
  const pending = entries.filter((entry) => Number(entry.compensated_count ?? 0) === 0);
  const sourceAmount = entries
    .filter((entry) => String(entry.operation_id).includes(':payment-reversal:'))
    .reduce((sum, entry) => sum + Number(entry.amount ?? 0), 0);
  return {
    entries: entries.map((entry) => ({
      allocation_entry_id: String(entry.allocation_entry_id),
      payment_id: String(entry.payment_id),
      obligation_id: entry.obligation_id ? String(entry.obligation_id) : null,
      entry_type: String(entry.entry_type),
      entry_sign: String(entry.entry_sign),
      amount: String(entry.amount),
      allocation_method: entry.allocation_method ?? null,
      operation_id: String(entry.operation_id),
      compensation_pending: Number(entry.compensated_count ?? 0) === 0,
    })),
    disposition_amount: sourceAmount.toFixed(2),
    pending_count: pending.length,
    dependent_count: dependentCount,
    safe_to_compensate: Boolean(reversal && pending.length > 0 && dependentCount === 0),
  };
}

export async function previewStockRetrievalReversal(movementId: string) {
  const connection = await getPool().getConnection();
  try {
  const [rows] = await connection.query<any[]>(`
    SELECT a.*, p.product_name, v.vendor_name,
      COALESCE(vb.balance_owed, 0) AS current_balance,
      COALESCE(i.current_stock, 0) AS current_company_stock,
      COALESCE(vi.current_stock, 0) AS current_vendor_stock,
      r.reversal_id, r.reversal_operation_id, r.created_at AS reversal_created_at, r.reason AS reversal_reason,
      (SELECT COUNT(*) FROM admin_stock_movements later
       WHERE later.source_vendor_id=a.source_vendor_id AND later.product_id=a.product_id
         AND later.timestamp > a.timestamp) AS dependent_movement_count
    FROM admin_stock_movements a
    JOIN products p ON p.product_id=a.product_id
    LEFT JOIN vendors v ON v.vendor_id=a.source_vendor_id
    LEFT JOIN vendor_balances vb ON vb.vendor_id=a.source_vendor_id
    LEFT JOIN inventory i ON i.vendor_id=a.source_vendor_id AND i.product_id=a.product_id
    LEFT JOIN vendor_inventory vi ON vi.vendor_id=a.source_vendor_id AND vi.product_id=a.product_id
    LEFT JOIN admin_stock_retrieval_reversals r ON r.original_admin_stock_movement_id=a.admin_stock_movement_id
    WHERE a.admin_stock_movement_id=? AND a.movement_type='retrieval' LIMIT 1`, [movementId]);
  const row = rows[0];
  if (!row) throw new NotFoundError('Retrieval', movementId);
  const alreadyReversed = Boolean(row.reversal_id);
  const [obligations] = await connection.query<any[]>(`
    SELECT po.obligation_id, po.source_reference, po.original_unit_price,
      COALESCE(SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END),0) AS allocated_amount,
      COALESCE(SUM(poe.quantity),0) AS retrieved_quantity
    FROM product_obligations po
    JOIN product_obligation_events poe ON poe.obligation_id=po.obligation_id
      AND poe.operation_id LIKE CONCAT(?, ':%') AND poe.event_type='retrieval'
    LEFT JOIN product_payment_allocation_entries pae ON pae.obligation_id=po.obligation_id
    GROUP BY po.obligation_id, po.source_reference, po.original_unit_price`, [row.operation_id]);
  const disposition = await dispositionPlan(connection, row, rows[0]?.reversal_id ? { reversal_id: rows[0].reversal_id, reversal_operation_id: rows[0].reversal_operation_id, created_at: rows[0].reversal_created_at ?? rows[0].created_at } : null);
  return {
    movement_id: String(row.admin_stock_movement_id), operation_id: String(row.operation_id), vendor_id: String(row.source_vendor_id),
    vendor_name: String(row.vendor_name ?? 'Vendor unavailable'), product_id: String(row.product_id), product_name: String(row.product_name),
    timestamp: String(row.timestamp), quantity: Number(row.quantity), unit_value: String(row.unit_value ?? '0.00'), total_value: String(row.total_value ?? '0.00'),
    current_balance: String(row.current_balance ?? '0.00'), expected_balance: alreadyReversed ? null : (Number(row.current_balance ?? 0) + Number(row.total_value ?? 0)).toFixed(2),
    current_company_stock: Number(row.current_company_stock), expected_company_stock: alreadyReversed ? null : Number(row.current_company_stock) - Number(row.quantity),
    current_vendor_stock: Number(row.current_vendor_stock), expected_vendor_stock: alreadyReversed ? null : Number(row.current_vendor_stock) + Number(row.quantity),
    dependent_movement_count: Number(row.dependent_movement_count), already_reversed: alreadyReversed, reversal_reason: row.reversal_reason ?? null,
    obligations: obligations.map((item) => ({ obligation_id: String(item.obligation_id), source_reference: item.source_reference ?? null, original_unit_price: String(item.original_unit_price), allocated_amount: String(item.allocated_amount), retrieved_quantity: Number(item.retrieved_quantity) })),
    safe_to_reverse: !row.reversal_id && Number(row.dependent_movement_count) === 0,
    disposition,
  };
  } finally { connection.release(); }
}

export async function reverseStockRetrieval(movementId: string, reasonValue: unknown, actor: RetrievalReversalActor, operationValue?: unknown) {
  const reason = typeof reasonValue === 'string' ? reasonValue.trim() : '';
  if (!reason) throw new ValidationError('A reversal reason is required.');
  const operationId = typeof operationValue === 'string' && operationValue.trim() ? operationValue.trim() : `ASMR_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  return transaction(async (connection) => {
    const [[movement]] = await connection.query<any[]>(`SELECT * FROM admin_stock_movements WHERE admin_stock_movement_id=? AND movement_type='retrieval' LIMIT 1 FOR UPDATE`, [movementId]);
    if (!movement) throw new NotFoundError('Retrieval', movementId);
    const [[existing]] = await connection.query<any[]>(`SELECT * FROM admin_stock_retrieval_reversals WHERE original_admin_stock_movement_id=? FOR UPDATE`, [movementId]);
    if (existing) {
      if (existing.reversal_operation_id === operationId) return existing;
      throw new ConflictError('This retrieval has already been reversed.');
    }
    const [later] = await connection.query<any[]>(`SELECT admin_stock_movement_id FROM admin_stock_movements WHERE source_vendor_id=? AND product_id=? AND timestamp>? LIMIT 1 FOR UPDATE`, [movement.source_vendor_id, movement.product_id, movement.timestamp]);
    if (later.length) throw new ConflictError('This retrieval has later stock movements and cannot be reversed safely.');
    const [[inventory]] = await connection.query<any[]>(`SELECT * FROM inventory WHERE vendor_id=? AND product_id=? LIMIT 1 FOR UPDATE`, [movement.source_vendor_id, movement.product_id]);
    const [[vendorInventory]] = await connection.query<any[]>(`SELECT * FROM vendor_inventory WHERE vendor_id=? AND product_id=? LIMIT 1 FOR UPDATE`, [movement.source_vendor_id, movement.product_id]);
    const [[balance]] = await connection.query<any[]>(`SELECT * FROM vendor_balances WHERE vendor_id=? LIMIT 1 FOR UPDATE`, [movement.source_vendor_id]);
    if (!inventory || !vendorInventory || !balance) throw new ValidationError('Required stock or balance records are missing.');
    if (Number(inventory.current_stock) < Number(movement.quantity)) {
      throw new ValidationError('Company stock is insufficient to restore this retrieval safely.');
    }
    const now = stamp();
    await connection.execute(`UPDATE inventory SET current_stock=current_stock-?, last_updated=? WHERE inventory_id=?`, [movement.quantity, now, inventory.inventory_id]);
    await connection.execute(`UPDATE vendor_inventory SET current_stock=current_stock+?, updated_at=? WHERE vendor_inventory_id=?`, [movement.quantity, now, vendorInventory.vendor_inventory_id]);
    await connection.execute(`UPDATE vendor_balances SET total_expected_cash=total_expected_cash+?, balance_owed=balance_owed+? WHERE vendor_id=?`, [movement.total_value, movement.total_value, movement.source_vendor_id]);
    const [events] = await connection.query<any[]>(`SELECT * FROM product_obligation_events WHERE operation_id LIKE CONCAT(?, ':%') AND event_type='retrieval' FOR UPDATE`, [movement.operation_id]);
    for (const event of events) {
      await connection.execute(`INSERT INTO product_obligation_events (obligation_event_id,operation_id,event_type,obligation_id,from_vendor_id,to_vendor_id,quantity,chargeable_value,reason,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)`, [id('POE'), `${operationId}:${event.obligation_id}`, 'retrieval_reversal', event.obligation_id, movement.source_vendor_id, null, event.quantity, event.chargeable_value, `Reversal of retrieval ${movement.admin_stock_movement_id}: ${reason}`, actor.userId]);
    }
    const reversalId = id('ASMR');
    await connection.execute(`INSERT INTO admin_stock_retrieval_reversals (reversal_id,original_admin_stock_movement_id,reversal_operation_id,admin_id,reason,created_at) VALUES (?,?,?,?,?,?)`, [reversalId, movementId, operationId, actor.userId, reason, now]);
    const reversal = { reversal_id: reversalId, reversal_operation_id: operationId, created_at: now };
    const plan = await dispositionPlan(connection, movement, reversal);
    for (const entry of plan.entries.filter((item) => item.compensation_pending)) {
      await connection.execute(
        `INSERT INTO product_payment_allocation_entries
         (allocation_entry_id,payment_id,obligation_id,entry_type,entry_sign,amount,allocation_method,related_entry_id,operation_id,reason,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [id('PAE'), entry.payment_id, entry.obligation_id, 'correction', entry.entry_sign === 'positive' ? 'negative' : 'positive', entry.amount,
          'correction', entry.allocation_entry_id, `${operationId}:payment-disposition-reversal:${entry.allocation_entry_id}`,
          `Restore payment disposition for retrieval reversal ${movementId}: ${reason}`, actor.userId],
      );
    }
    await connection.execute(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [id('AUD'), now, '/api/admin-stock/reversals', 'POST', actor.userId, 'success', JSON.stringify({ reversal_id: reversalId, original_movement_id: movementId, operation_id: operationId, reason })]);
    await connection.execute(`INSERT INTO transaction_journal (transaction_id,timestamp,endpoint,stage,status,payload,completed,actor,error_message,duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?)`, [id('T'), now, '/api/admin-stock/reversals', 'complete', 'success', JSON.stringify({ reversal_id: reversalId, movement_id: movementId }), true, actor.userId, null, 0]);
    return { reversal_id: reversalId, original_movement_id: movementId, reversal_operation_id: operationId, reason, disposition_compensated: plan.disposition_amount };
  });
}

export async function compensateStockRetrievalDisposition(movementId: string, reasonValue: unknown, actor: RetrievalReversalActor) {
  const reason = typeof reasonValue === 'string' ? reasonValue.trim() : '';
  if (!reason) throw new ValidationError('A correction reason is required.');
  return transaction(async (connection) => {
    const [[movement]] = await connection.query<any[]>(`SELECT * FROM admin_stock_movements WHERE admin_stock_movement_id=? AND movement_type='retrieval' LIMIT 1 FOR UPDATE`, [movementId]);
    if (!movement) throw new NotFoundError('Retrieval', movementId);
    const [[reversal]] = await connection.query<any[]>(`SELECT * FROM admin_stock_retrieval_reversals WHERE original_admin_stock_movement_id=? LIMIT 1 FOR UPDATE`, [movementId]);
    if (!reversal) throw new ValidationError('The retrieval must be reversed before its payment disposition can be compensated.');
    const plan = await dispositionPlan(connection, movement, reversal);
    if (plan.dependent_count > 0) throw new ConflictError('Subsequent payment or obligation activity makes automatic disposition restoration unsafe.');
    if (plan.pending_count === 0) return { status: 'already_compensated', amount: plan.disposition_amount };
    for (const entry of plan.entries.filter((item) => item.compensation_pending)) {
      await connection.execute(
        `INSERT INTO product_payment_allocation_entries
         (allocation_entry_id,payment_id,obligation_id,entry_type,entry_sign,amount,allocation_method,related_entry_id,operation_id,reason,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [id('PAE'), entry.payment_id, entry.obligation_id, 'correction', entry.entry_sign === 'positive' ? 'negative' : 'positive', entry.amount,
          'correction', entry.allocation_entry_id, `${reversal.reversal_operation_id}:payment-disposition-reversal:${entry.allocation_entry_id}`,
          `Restore payment disposition for retrieval reversal ${movementId}: ${reason}`, actor.userId],
      );
    }
    const now = stamp();
    await connection.execute(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [id('AUD'), now, '/api/admin-stock/reversals/compensate', 'POST', actor.userId, 'success', JSON.stringify({ movement_id: movementId, reversal_id: reversal.reversal_id, amount: plan.disposition_amount, reason })]);
    return { status: 'compensated', amount: plan.disposition_amount, reversal_id: reversal.reversal_id };
  });
}
