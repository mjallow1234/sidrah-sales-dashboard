import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { recordAccountabilityEvidence } from './productFinancialTrackingService';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';

type ProductBreakdown = { product_id: string; product_name: string; unit_price?: string; recovered_amount: string; proposed_amount: string; fully_accounted_units: number; partially_accounted_units: number };
type PaymentProposal = { payment_id: string; source_visit_id: string; amount: string; already_reconciled: string; proposed_amount: string; product_breakdown: ProductBreakdown[] };
export type AccountabilityReconciliationPreview = {
  handover_id: string; collector_user_id: string; collector_name: string; accountable_agents: string[]; handover_at: string;
  collection_dates: string[]; handover_amount: string; amount_already_reconciled: string; amount_available: string;
  status: 'fully_reconciled' | 'partially_reconciled' | 'awaiting_reconciliation' | 'requires_investigation';
  vendors: Array<{ vendor_id: string; vendor_name: string }>;
  products: ProductBreakdown[]; payments: PaymentProposal[]; remaining_unreconciled: string;
};

const cents = (value: unknown) => BigInt(Math.round(Number(value ?? 0) * 100));
const money = (value: bigint) => (Number(value) / 100).toFixed(2);
const add = (map: Map<string, ProductBreakdown>, row: ProductBreakdown) => {
  const current = map.get(row.product_id) ?? { ...row, recovered_amount: '0.00', proposed_amount: '0.00', fully_accounted_units: 0, partially_accounted_units: 0 };
  if (!current.unit_price && row.unit_price) current.unit_price = row.unit_price;
  current.recovered_amount = money(cents(current.recovered_amount) + cents(row.recovered_amount));
  current.proposed_amount = money(cents(current.proposed_amount) + cents(row.proposed_amount));
  map.set(row.product_id, current);
};

async function buildPreview(connection: PoolConnection, handoverId: string, forUpdate = false): Promise<AccountabilityReconciliationPreview> {
  const [handoverRows] = await connection.query<any[]>(`SELECT h.handover_id,h.amount,h.handover_at,a.amount AS allocated_amount,
      a.collection_event_id,ce.source_visit_id,ce.collector_user_id,cu.name AS collector_name,ce.occurred_at,ce.event_status,
      v.vendor_id,v.vendor_name,ce.agent_user_id AS accountable_agent_user_id,aa.name AS accountable_agent_name
    FROM agent_cash_handovers h
    JOIN agent_cash_handover_allocations a ON a.handover_id=h.handover_id
    JOIN agent_accountability_events ce ON ce.event_id=a.collection_event_id
    JOIN vendors v ON v.vendor_id=a.vendor_id
    LEFT JOIN app_users aa ON aa.user_id=ce.agent_user_id
    LEFT JOIN app_users cu ON cu.user_id=ce.collector_user_id
    WHERE h.handover_id=? ORDER BY a.collection_event_id${forUpdate ? ' FOR UPDATE' : ''}`, [handoverId]);
  if (!handoverRows.length) throw new Error('Cash handover was not found.');
  const first = handoverRows[0];
  const products = new Map<string, ProductBreakdown>();
  const vendors = new Map<string, { vendor_id: string; vendor_name: string }>();
  const payments: PaymentProposal[] = [];
  const dates = new Set<string>();
  const agents = new Set<string>();
  const obligationAccounted = new Map<string, { product_id: string; product_name: string; unit_price: bigint; chargeable_quantity: number; accounted: bigint }>();
  let already = 0n; let proposedTotal = 0n; let invalid = false;

  for (const allocation of handoverRows) {
    vendors.set(String(allocation.vendor_id), { vendor_id: String(allocation.vendor_id), vendor_name: String(allocation.vendor_name) });
    agents.add(String(allocation.accountable_agent_name ?? allocation.accountable_agent_user_id ?? 'Unassigned'));
    if (allocation.occurred_at) dates.add(new Date(allocation.occurred_at).toISOString());
    if (allocation.event_status !== 'posted') { invalid = true; continue; }
    const [paymentRows] = await connection.query<any[]>(`SELECT pps.payment_id,pps.source_visit_id,pps.amount,
        COALESCE((SELECT SUM(e.amount) FROM product_accountability_evidence e WHERE e.payment_id=pps.payment_id AND e.status='verified'),0) AS reconciled_amount,
        COALESCE((SELECT SUM(e.amount) FROM product_accountability_evidence e WHERE e.payment_id=pps.payment_id AND e.evidence_reference=? AND e.status='verified'),0) AS handover_reconciled
      FROM product_payment_sources pps WHERE pps.source_visit_id=? AND pps.vendor_id=? AND pps.status='posted'
      ORDER BY pps.paid_at,pps.payment_id${forUpdate ? ' FOR UPDATE' : ''}`, [handoverId, allocation.source_visit_id, allocation.vendor_id]);
    let coverage = cents(allocation.allocated_amount);
    if (!paymentRows.length) { invalid = true; continue; }
    for (const payment of paymentRows) {
      if (coverage <= 0n) break;
      const paymentAmount = cents(payment.amount);
      const reconciled = cents(payment.reconciled_amount);
      const handoverReconciled = cents(payment.handover_reconciled);
      coverage = coverage > handoverReconciled ? coverage - handoverReconciled : 0n;
      already += handoverReconciled;
      const proposed = coverage < paymentAmount - reconciled ? coverage : paymentAmount - reconciled;
      proposedTotal += proposed;
      const [entries] = await connection.query<any[]>(`SELECT pae.amount,po.product_id,p.product_name,po.original_unit_price,po.chargeable_quantity
        FROM product_payment_allocation_entries pae JOIN product_obligations po ON po.obligation_id=pae.obligation_id
        JOIN products p ON p.product_id=po.product_id WHERE pae.payment_id=? AND pae.entry_type='allocation' AND pae.entry_sign='positive'
        ORDER BY pae.created_at,pae.allocation_entry_id`, [payment.payment_id]);
      let existingLeft = reconciled; let newLeft = proposed; const paymentProducts = new Map<string, ProductBreakdown>();
      for (const entry of entries) {
        const entryAmount = cents(entry.amount); const existingApplied = existingLeft > entryAmount ? entryAmount : existingLeft; existingLeft -= existingApplied;
        const availableEntry = entryAmount - existingApplied; const newApplied = newLeft > availableEntry ? availableEntry : newLeft; newLeft -= newApplied;
        const productId = String(entry.product_id);
        const obligationKey = String(entry.obligation_id);
        const obligation = obligationAccounted.get(obligationKey) ?? { product_id: productId, product_name: String(entry.product_name), unit_price: cents(entry.original_unit_price), chargeable_quantity: Number(entry.chargeable_quantity ?? 0), accounted: 0n };
        obligation.accounted += existingApplied + newApplied;
        obligationAccounted.set(obligationKey, obligation);
        const item = paymentProducts.get(productId) ?? { product_id: productId, product_name: String(entry.product_name), unit_price: String(entry.original_unit_price), recovered_amount: '0.00', proposed_amount: '0.00', fully_accounted_units: 0, partially_accounted_units: 0 };
        item.recovered_amount = money(cents(item.recovered_amount) + entryAmount);
        item.proposed_amount = money(cents(item.proposed_amount) + newApplied);
        paymentProducts.set(productId, item);
      }
      if (newLeft > 0n) invalid = true;
      for (const item of paymentProducts.values()) add(products, item);
      payments.push({ payment_id: String(payment.payment_id), source_visit_id: String(payment.source_visit_id), amount: money(paymentAmount), already_reconciled: money(handoverReconciled), proposed_amount: money(proposed), product_breakdown: [...paymentProducts.values()] });
      coverage -= proposed;
    }
  }
  for (const item of products.values()) {
    item.fully_accounted_units = 0; item.partially_accounted_units = 0;
  }
  for (const obligation of obligationAccounted.values()) {
    const item = products.get(obligation.product_id); if (!item || obligation.unit_price <= 0n) continue;
    const full = Number(obligation.accounted / obligation.unit_price);
    item.fully_accounted_units += Math.min(full, obligation.chargeable_quantity);
    if (obligation.accounted % obligation.unit_price !== 0n && full < obligation.chargeable_quantity) item.partially_accounted_units += 1;
  }
  const handoverAmount = cents(first.amount); const alreadyAmount = already > handoverAmount ? handoverAmount : already;
  const status = invalid ? 'requires_investigation' : proposedTotal === 0n && alreadyAmount >= handoverAmount ? 'fully_reconciled' : alreadyAmount > 0n ? 'partially_reconciled' : 'awaiting_reconciliation';
  if (status === 'fully_reconciled') {
    const persisted = await new ProductFinancialTrackingRepository(connection).productSummary(String(first.vendor_id));
    for (const item of products.values()) {
      const match = persisted.find((row) => String(row.product_id) === item.product_id);
      if (match) { item.fully_accounted_units = Number(match.fully_accounted_units ?? 0); item.partially_accounted_units = Number(match.partially_accounted_units ?? 0); }
    }
  }
  return { handover_id: String(first.handover_id), collector_user_id: String(first.collector_user_id), collector_name: String(first.collector_name ?? first.collector_user_id), accountable_agents: [...agents], handover_at: new Date(first.handover_at).toISOString(), collection_dates: [...dates], handover_amount: money(handoverAmount), amount_already_reconciled: money(alreadyAmount), amount_available: money(proposedTotal), status, vendors: [...vendors.values()], products: [...products.values()], payments, remaining_unreconciled: money(handoverAmount - alreadyAmount) };
}

export async function previewAccountabilityReconciliation(connection: PoolConnection, handoverId: string) { return buildPreview(connection, handoverId); }

export async function reconcileAccountabilityHandover(connection: PoolConnection, input: { handoverId: string; actorUserId: string; reason: string; operationId: string }) {
  if (!input.reason.trim()) throw new Error('A reconciliation reason is required.');
  const preview = await buildPreview(connection, input.handoverId, true);
  if (preview.status === 'requires_investigation') throw new Error('This handover contains unsupported or reversed source records and requires investigation.');
  if (preview.amount_available === '0.00') return preview;
  for (const payment of preview.payments) if (Number(payment.proposed_amount) > 0) {
    await recordAccountabilityEvidence(connection, { operationId: `${input.operationId}:${payment.payment_id}`, paymentId: payment.payment_id, amount: payment.proposed_amount, method: 'administrative', reference: input.handoverId, reason: input.reason, actorUserId: input.actorUserId, verified: true });
  }
  await connection.query(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [`AR_${randomUUID().replace(/-/g, '').slice(0, 28)}`, new Date().toISOString().slice(0, 19).replace('T', ' '), '/api/accountability/reconciliation', 'POST', input.actorUserId, 'success', JSON.stringify({ operation_id: input.operationId, handover_id: input.handoverId, reason: input.reason, payments: preview.payments, products: preview.products })]);
  return buildPreview(connection, input.handoverId);
}
