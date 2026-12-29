import { createHash, randomUUID } from 'crypto';
import { transaction, getPool } from '@/lib/db';
import { isAdminRole, type AppUserRole } from '@/lib/authorization';
import { CommissionControlError } from '@/services/commissionControlService';
import { postCommissionEntries } from '@/services/commissionService';

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const decimal = (value: unknown, field: string) => { const text = String(value ?? '').trim(); if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new CommissionControlError(400, `${field} must be a non-negative amount.`); return Number(text).toFixed(2); };
const quantity = (value: unknown) => { const parsed = Number(value); if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new CommissionControlError(400, 'Opening quantity must be a positive integer.'); return parsed; };
const reason = (value: unknown) => { const text = String(value ?? '').trim(); if (text.length < 3) throw new CommissionControlError(400, 'A reason is required.'); return text; };
const admin = (role?: AppUserRole) => { if (!isAdminRole(role)) throw new CommissionControlError(403, 'Only administrators can manage historical commission openings.'); };

export type OpeningItemInput = {
  vendor_id: string; product_id: string; supplied_quantity: unknown; original_unit_price: unknown; recovered_value?: unknown;
  accountable_agent_user_id?: string | null; commission_rate?: unknown; rate_status?: 'configured' | 'undefined' | 'ownership_unresolved'; source_reference?: string | null;
  data_quality_status?: 'verified' | 'excluded' | 'needs_review'; exclusion_reason?: string | null;
};

function normalizeItem(item: OpeningItemInput, actor: string) {
  const supplied = quantity(item.supplied_quantity); const unit = decimal(item.original_unit_price, 'original_unit_price'); const recovered = decimal(item.recovered_value ?? '0', 'recovered_value');
  if (Number(recovered) > Number(unit) * supplied) throw new CommissionControlError(400, 'Recovered value cannot exceed supplied value.');
  const quality = item.data_quality_status ?? 'needs_review';
  if (quality === 'excluded' && !String(item.exclusion_reason ?? '').trim()) throw new CommissionControlError(400, 'Excluded opening items require an exclusion reason.');
  return { item_id: id('COI'), vendor_id: String(item.vendor_id), product_id: String(item.product_id), supplied_quantity: supplied, original_unit_price: unit, recovered_value: recovered, remaining_recoverable_value: (Number(unit) * supplied - Number(recovered)).toFixed(2), accountable_agent_user_id: item.accountable_agent_user_id ? String(item.accountable_agent_user_id) : null, commission_rate: item.commission_rate == null || item.commission_rate === '' ? null : decimal(item.commission_rate, 'commission_rate'), rate_status: item.rate_status ?? (item.accountable_agent_user_id ? 'undefined' : 'ownership_unresolved'), source_reference: item.source_reference ? String(item.source_reference) : null, data_quality_status: quality, exclusion_reason: item.exclusion_reason ? String(item.exclusion_reason) : null, created_by: actor };
}

export async function prepareCommissionOpening(input: { activationBoundary: string; operationId: string; actorUserId: string; role?: AppUserRole; reason: string; items: OpeningItemInput[] }) {
  admin(input.role); const why = reason(input.reason); if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(input.activationBoundary)) throw new CommissionControlError(400, 'A valid activation boundary is required.');
  if (!input.items.length) throw new CommissionControlError(400, 'At least one opening item is required.');
  const items = input.items.map((item) => normalizeItem(item, input.actorUserId));
  const fingerprint = createHash('sha256').update(JSON.stringify({ boundary: input.activationBoundary, items })).digest('hex');
  return transaction(async (connection) => {
    const [existing] = await connection.query<any[]>(`SELECT * FROM commission_opening_batches WHERE operation_id=? FOR UPDATE`, [input.operationId]);
    if (existing.length) return { batchId: String(existing[0].batch_id), fingerprint: String(existing[0].source_fingerprint), alreadyExists: true };
    const batchId = id('COB');
    await connection.execute(`INSERT INTO commission_opening_batches (batch_id,operation_id,status,activation_boundary,source_fingerprint,reason,created_by) VALUES (?,?,?,?,?,?,?)`, [batchId, input.operationId, 'draft', input.activationBoundary.replace('T', ' '), fingerprint, why, input.actorUserId]);
    for (const item of items) await connection.execute(`INSERT INTO commission_opening_items (item_id,batch_id,vendor_id,product_id,supplied_quantity,original_unit_price,recovered_value,remaining_recoverable_value,accountable_agent_user_id,commission_rate,rate_status,source_reference,data_quality_status,exclusion_reason,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [item.item_id, batchId, item.vendor_id, item.product_id, item.supplied_quantity, item.original_unit_price, item.recovered_value, item.remaining_recoverable_value, item.accountable_agent_user_id, item.commission_rate, item.rate_status, item.source_reference, item.data_quality_status, item.exclusion_reason, item.created_by]);
    return { batchId, fingerprint, alreadyExists: false };
  });
}

export async function approveCommissionOpening(input: { batchId: string; actorUserId: string; role?: AppUserRole; operationId: string; reason: string }) {
  admin(input.role); const why = reason(input.reason);
  return transaction(async (connection) => {
    const [existingOperation] = await connection.query<any[]>(`SELECT batch_id FROM commission_opening_events WHERE operation_id=? LIMIT 1`, [input.operationId]);
    if (existingOperation.length) return { batchId: String(existingOperation[0].batch_id), approvedItems: 0, alreadyApproved: true };
    const [batches] = await connection.query<any[]>(`SELECT * FROM commission_opening_batches WHERE batch_id=? FOR UPDATE`, [input.batchId]);
    const batch = batches[0]; if (!batch) throw new CommissionControlError(404, 'Opening batch was not found.');
    const [events] = await connection.query<any[]>(`SELECT * FROM commission_opening_events WHERE batch_id=? ORDER BY created_at DESC,event_id DESC LIMIT 1`, [input.batchId]);
    if (events[0]?.event_type === 'approved') return { batchId: input.batchId, alreadyApproved: true };
    const [items] = await connection.query<any[]>(`SELECT * FROM commission_opening_items WHERE batch_id=? FOR UPDATE`, [input.batchId]);
    const included = items.filter((item) => String(item.data_quality_status) === 'verified');
    if (!included.length) throw new CommissionControlError(409, 'No verified opening items are available for approval.');
    for (const item of included) {
      const sourceOperation = `opening:${input.batchId}:${item.item_id}`;
      const [existing] = await connection.query<any[]>(`SELECT obligation_id FROM product_obligations WHERE source_operation_id=? FOR UPDATE`, [sourceOperation]);
      const obligationId = existing[0]?.obligation_id ?? id('POB');
      if (!existing.length) await connection.execute(`INSERT INTO product_obligations (obligation_id,source_operation_id,source_type,source_reference,vendor_id,product_id,supplied_quantity,chargeable_quantity,free_quantity,original_unit_price,original_chargeable_value,supplied_at,accountable_agent_user_id,is_historical,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [obligationId, sourceOperation, 'opening', item.source_reference, item.vendor_id, item.product_id, item.supplied_quantity, item.supplied_quantity, 0, item.original_unit_price, (Number(item.original_unit_price) * Number(item.supplied_quantity)).toFixed(2), batch.activation_boundary, item.accountable_agent_user_id, 1, input.actorUserId]);
      if (Number(item.recovered_value) > 0) {
        const paymentOperation = `opening-payment:${input.batchId}:${item.item_id}`;
        const [paymentRows] = await connection.query<any[]>(`SELECT payment_id FROM product_payment_sources WHERE source_operation_id=? FOR UPDATE`, [paymentOperation]);
        const paymentId = paymentRows[0]?.payment_id ?? id('PAYO');
        if (!paymentRows.length) await connection.execute(`INSERT INTO product_payment_sources (payment_id,source_operation_id,vendor_id,selected_product_id,amount,payment_method,paid_at,accountable_agent_user_id,created_by) VALUES (?,?,?,?,?,?,?,?,?)`, [paymentId, paymentOperation, item.vendor_id, item.product_id, item.recovered_value, 'historical-opening', batch.activation_boundary, item.accountable_agent_user_id, input.actorUserId]);
        const allocationOperation = `${paymentOperation}:allocation`;
        const [allocationRows] = await connection.query<any[]>(`SELECT allocation_entry_id FROM product_payment_allocation_entries WHERE operation_id=? LIMIT 1`, [allocationOperation]);
        if (!allocationRows.length) await connection.execute(`INSERT INTO product_payment_allocation_entries (allocation_entry_id,payment_id,obligation_id,entry_type,entry_sign,amount,allocation_method,accountable_agent_user_id,operation_id,reason,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [id('PAEO'), paymentId, obligationId, 'allocation', 'positive', item.recovered_value, 'explicit', item.accountable_agent_user_id, allocationOperation, 'Historical opening recovered value', input.actorUserId]);
      }
    }
    await postCommissionEntries(connection, input.actorUserId, input.operationId, undefined);
    await connection.execute(`INSERT INTO commission_opening_events (event_id,operation_id,batch_id,event_type,reason,created_by) VALUES (?,?,?,?,?,?)`, [id('COE'), input.operationId, input.batchId, 'approved', why, input.actorUserId]);
    return { batchId: input.batchId, approvedItems: included.length, alreadyApproved: false };
  });
}

export async function getCommissionOpenings(actorUserId: string, role?: AppUserRole) {
  admin(role); const [rows] = await getPool().query(`SELECT b.*, COALESCE((SELECT e.event_type FROM commission_opening_events e WHERE e.batch_id=b.batch_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),'draft') AS effective_status, (SELECT COUNT(*) FROM commission_opening_items i WHERE i.batch_id=b.batch_id) AS item_count FROM commission_opening_batches b ORDER BY b.created_at DESC`); return rows;
}
