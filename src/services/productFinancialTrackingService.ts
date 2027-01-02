import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { isAdminRole, type AppUserRole } from '@/lib/authorization';
import { resolveCommissionRate, validateActivationTransition } from '@/services/commissionFoundationService';
import { ProductFinancialTrackingRepository, type TrackingMode as ProductTrackingMode } from '@/repositories/ProductFinancialTrackingRepository';
import { postCommissionEntries, reverseCommissionEntriesForObligations } from '@/services/commissionService';

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const cents = (value: unknown): bigint => {
  const text = String(value ?? '0').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Monetary values must be non-negative DECIMAL(18,2) values.');
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const money = (value: bigint): string => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
const signedCents = (value: unknown): bigint => {
  const text = String(value ?? '0').trim();
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const result = cents(unsigned);
  return negative ? -result : result;
};
const signedMoney = (value: bigint): string => value < 0n ? `-${money(-value)}` : money(value);
const nowSql = () => new Date().toISOString().slice(0, 23).replace('T', ' ');
const isDuplicate = (error: unknown) => Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY');

export interface ObligationCaptureInput {
  operationId: string; sourceType: 'visit' | 'supply' | 'opening' | 'adjustment'; sourceVisitId?: string | null;
  sourceReference?: string | null;
  vendorId: string; productId: string; suppliedQuantity: number; freeQuantity?: number; unitPrice: string;
  suppliedAt: string; accountableAgentUserId?: string | null; createdBy?: string | null;
  freeStockReason?: string | null; freeStockAuthorized?: boolean;
}

export async function captureProductObligation(connection: PoolConnection, input: ObligationCaptureInput): Promise<any | null> {
  if (input.suppliedQuantity <= 0) return null;
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') return null;
  const existing = await repo.findObligationByOperation(input.operationId, true);
  const freeQuantity = input.freeQuantity ?? 0;
  if (freeQuantity < 0 || freeQuantity > input.suppliedQuantity) throw new Error('freeQuantity must be within supplied quantity.');
  if (freeQuantity > 0 && (!input.freeStockAuthorized || !input.freeStockReason?.trim())) throw new Error('Authorized free-stock reason is required while product tracking is active.');
  const chargeableQuantity = input.suppliedQuantity - freeQuantity;
  const originalValue = cents(input.unitPrice) * BigInt(chargeableQuantity);
  const normalized = { supplied_quantity: input.suppliedQuantity, chargeable_quantity: chargeableQuantity, free_quantity: freeQuantity, original_unit_price: money(cents(input.unitPrice)), original_chargeable_value: money(originalValue) };
  if (existing) {
    const same = String(existing.vendor_id) === input.vendorId && String(existing.product_id) === input.productId && Number(existing.supplied_quantity) === normalized.supplied_quantity && String(existing.original_chargeable_value) === normalized.original_chargeable_value;
    if (!same) throw new Error('The source operation already has conflicting product obligation data.');
    return existing;
  }
  const obligationId = id('PO');
  const resolution = await resolveCommissionRate({ productId: input.productId, accountableAgentUserId: input.accountableAgentUserId ?? null, applicableAt: input.suppliedAt }, connection);
  const snapshotId = id('CRS');
  await repo.insertObligation({ obligation_id: obligationId, source_operation_id: input.operationId, source_type: input.sourceType, source_visit_id: input.sourceVisitId, source_reference: input.sourceReference, vendor_id: input.vendorId, product_id: input.productId, ...normalized, supplied_at: input.suppliedAt, accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy });
  await connection.query(
    `INSERT INTO commission_rate_snapshots
      (snapshot_id,obligation_id,product_id,accountable_agent_user_id,resolved_amount,rate_source,rate_status,product_rate_id,override_id,applicable_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [snapshotId, obligationId, input.productId, input.accountableAgentUserId ?? null, resolution.amount,
      resolution.source, resolution.status, resolution.product_rate_id ?? null, resolution.override_id ?? null, resolution.resolved_at],
  );
  await connection.query('UPDATE product_obligations SET rate_snapshot_id=? WHERE obligation_id=?', [snapshotId, obligationId]);
  return { obligation_id: obligationId, ...normalized };
}

export interface PaymentInput {
  operationId: string; sourceVisitId?: string | null; vendorId: string; amount: string; selectedProductId?: string | null;
  paymentMethod: string; paymentReference?: string | null; paidAt?: string; accountableAgentUserId?: string | null; createdBy?: string | null;
  allocations?: Array<{ productId: string; amount: string }>;
  automaticAllocations?: Array<{ productId: string; amount: string }>;
  authoritativeBalanceBeforePayment?: string | null;
}

export interface StockMovementAllocation { obligationId: string; quantity: number }
export type RetrievalPaymentDisposition = 'reallocate' | 'credit' | 'refund';
export interface RetrievalPaymentDispositionAllocation { productId: string; amount: string }

function entirelyUnpaidUnits(obligation: any): number {
  const supplied = Math.max(0, Number(obligation.supplied_quantity ?? 0));
  const moved = Math.max(0, Number(obligation.moved_quantity ?? 0));
  const chargeable = Math.max(0, Number(obligation.chargeable_quantity ?? 0));
  const unitValue = cents(obligation.original_unit_price ?? '0.00');
  const signedAllocated = signedCents(obligation.allocated_amount ?? '0.00');
  const allocated = signedAllocated > 0n ? signedAllocated : 0n;
  const paidUnits = unitValue > 0n ? Number((allocated + unitValue - 1n) / unitValue) : 0;
  return Math.max(0, supplied - moved - Math.min(chargeable, paidUnits));
}

function recoveredAmountAffectedByRetrieval(obligation: any, quantity: number): bigint {
  const unitValue = cents(obligation.original_unit_price ?? '0.00');
  if (unitValue <= 0n) return 0n;
  const allocated = signedCents(obligation.allocated_amount ?? '0.00');
  const positiveAllocated = allocated > 0n ? allocated : 0n;
  const fullUnits = Math.min(Number(obligation.chargeable_quantity ?? 0), Number(positiveAllocated / unitValue));
  const partialAmount = positiveAllocated % unitValue;
  const unpaidUnits = entirelyUnpaidUnits(obligation);
  if (quantity <= unpaidUnits) return 0n;
  const affectedUnits = quantity - unpaidUnits;
  const recoveredFullUnits = BigInt(Math.min(affectedUnits, fullUnits));
  const recoveredPartial = affectedUnits > fullUnits ? partialAmount : 0n;
  if (recoveredFullUnits <= 0n && recoveredPartial <= 0n) throw new Error('A retrieval allocation includes stock with no traceable recovered value.');
  return recoveredFullUnits * unitValue + recoveredPartial;
}

export async function recordStockMovementObligations(connection: PoolConnection, input: {
  operationId: string; movementType: 'retrieval' | 'transfer'; sourceVendorId: string; destinationVendorId?: string | null;
  productId: string; quantity: number; allocations?: StockMovementAllocation[]; actorUserId: string; reason?: string | null; manualOverride?: boolean; paymentDisposition?: RetrievalPaymentDisposition | null; paymentDispositionAmount?: string | null;
  paymentDispositionAllocations?: RetrievalPaymentDispositionAllocation[]; refundPaymentMethod?: string | null; refundReference?: string | null; refundDate?: string | null;
}): Promise<{ totalQuantity: number; totalValue: string; affectedRecovered: string }> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') return { totalQuantity: 0, totalValue: '0.00', affectedRecovered: '0.00' };
  let allocations = input.allocations ?? [];
  const obligations = await repo.findMovementObligations(input.sourceVendorId, input.productId, true);
  if (!allocations.length && input.movementType === 'retrieval' && !input.manualOverride) {
    let remaining = input.quantity;
    allocations = [];
    for (const obligation of obligations) {
      if (remaining <= 0) break;
      const available = entirelyUnpaidUnits(obligation);
      const selected = Math.min(remaining, available);
      if (selected > 0) allocations.push({ obligationId: String(obligation.obligation_id), quantity: selected });
      remaining -= selected;
    }
    if (remaining > 0) throw new Error('No sufficient entirely unpaid stock is available for automatic FIFO retrieval; use the documented administrative override.');
  }
  if (!allocations.length) throw new Error(input.movementType === 'retrieval' ? 'Manual retrieval override requires explicit obligation allocations and a documented reason.' : 'Explicit product obligation allocations are required while product tracking is active.');
  if (input.manualOverride && !input.reason?.trim()) throw new Error('A documented reason is required for a manual retrieval override.');
  if (allocations.some((item) => !item.obligationId?.trim() || !Number.isInteger(item.quantity) || item.quantity <= 0)) throw new Error('Each obligation allocation must include a positive whole quantity.');
  const byId = new Map(obligations.map((row) => [String(row.obligation_id), row]));
  let affectedRecovered = 0n;
  if (input.movementType === 'retrieval' && input.manualOverride) {
    for (const allocation of allocations) {
      const obligation = byId.get(allocation.obligationId);
      if (!obligation) continue;
      affectedRecovered += recoveredAmountAffectedByRetrieval(obligation, allocation.quantity);
    }
    if (affectedRecovered > 0n) {
      if (!input.paymentDisposition) throw new Error(`This retrieval affects GMD ${money(affectedRecovered)} previously recovered from partially paid stock. Select reallocation, vendor credit, or authorized refund before confirming.`);
      if (!input.reason?.trim()) throw new Error('A documented reason is required for the payment disposition.');
      if (input.paymentDispositionAmount == null || signedCents(input.paymentDispositionAmount) !== affectedRecovered) throw new Error(`Payment disposition must equal GMD ${money(affectedRecovered)}.`);
      if (input.paymentDisposition === 'reallocate') {
        const requested = (input.paymentDispositionAllocations ?? []).reduce((sum, item) => sum + signedCents(item.amount), 0n);
        if (requested !== affectedRecovered) throw new Error(`Reallocation must equal GMD ${money(affectedRecovered)}.`);
        if ((input.paymentDispositionAllocations ?? []).some((item) => !item.productId || signedCents(item.amount) <= 0n || item.productId === input.productId)) {
          throw new Error('Select another vendor product and enter positive reallocation amounts.');
        }
      }
      if (input.paymentDisposition === 'refund' && (!input.refundPaymentMethod?.trim() || !input.refundReference?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(input.refundDate ?? ''))) {
        throw new Error('Refund method, reference and date are required.');
      }
    }
  }
  let totalQuantity = 0;
  let totalValue = 0n;
  for (const allocation of allocations) {
    const obligation = byId.get(allocation.obligationId);
    if (!obligation) throw new Error(`Obligation ${allocation.obligationId} is not available for this vendor and product.`);
    const availableQuantity = Number(obligation.supplied_quantity) - Number(obligation.moved_quantity ?? 0);
    if (allocation.quantity > availableQuantity) throw new Error(`Allocation exceeds the remaining quantity for obligation ${allocation.obligationId}.`);
    const availableChargeable = Math.max(0, Number(obligation.chargeable_quantity) - Math.min(Number(obligation.chargeable_quantity), Number(obligation.moved_quantity ?? 0)));
    const chargeableQuantity = Math.min(allocation.quantity, availableChargeable);
    const unitValue = cents(obligation.original_unit_price);
    const value = unitValue * BigInt(chargeableQuantity);
    const eventId = id('POE');
    await connection.query(
      `INSERT INTO product_obligation_events
       (obligation_event_id,operation_id,event_type,obligation_id,from_vendor_id,to_vendor_id,quantity,chargeable_value,reason,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [eventId, `${input.operationId}:${obligation.obligation_id}`, input.movementType === 'retrieval' ? 'retrieval' : 'transfer_out', obligation.obligation_id, input.sourceVendorId, input.destinationVendorId ?? null, allocation.quantity, money(value), input.reason ?? input.movementType, input.actorUserId],
    );
    if (input.movementType === 'transfer' && input.destinationVendorId) {
      const destinationOperation = `${input.operationId}:in:${obligation.obligation_id}`;
      const [destinationCases] = await connection.query<any[]>(`SELECT accountable_agent_user_id
        FROM agent_accountability_cases
        WHERE vendor_id=? AND status='active' AND accountable_agent_user_id IS NOT NULL
        ORDER BY activated_at DESC, case_id DESC LIMIT 1 FOR UPDATE`, [input.destinationVendorId]);
      const destinationOwner = destinationCases[0]?.accountable_agent_user_id ? String(destinationCases[0].accountable_agent_user_id) : null;
      await repo.insertObligation({
        obligation_id: id('PO'), source_operation_id: destinationOperation, source_type: 'adjustment', source_reference: input.operationId,
        vendor_id: input.destinationVendorId, product_id: input.productId, supplied_quantity: allocation.quantity,
        chargeable_quantity: chargeableQuantity, free_quantity: allocation.quantity - chargeableQuantity,
        original_unit_price: money(unitValue), original_chargeable_value: money(value), supplied_at: nowSql(),
        accountable_agent_user_id: destinationOwner, created_by: input.actorUserId,
      });
    }
    totalQuantity += allocation.quantity;
    totalValue += value;
  }
  if (input.movementType === 'retrieval' && affectedRecovered > 0n) {
    const activeSourceEntries: Array<{ allocation_entry_id: string; payment_id: string; amount: bigint; obligation_id: string }> = [];
    for (const allocation of allocations) {
      const obligation = byId.get(allocation.obligationId);
      if (!obligation) continue;
      const affected = recoveredAmountAffectedByRetrieval(obligation, allocation.quantity);
      if (affected <= 0n) continue;
      const [entries] = await connection.query<any[]>(
        `SELECT pae.*, COALESCE((SELECT SUM(reversal.amount) FROM product_payment_allocation_entries reversal
                                WHERE reversal.related_entry_id=pae.allocation_entry_id AND reversal.entry_type='reversal'
                                  AND reversal.entry_sign='negative'),0) AS reversed_amount
         FROM product_payment_allocation_entries pae
         WHERE pae.obligation_id=? AND pae.entry_type='allocation' AND pae.entry_sign='positive'
         HAVING pae.amount - reversed_amount > 0
         ORDER BY pae.created_at ASC, pae.allocation_entry_id ASC FOR UPDATE`, [obligation.obligation_id]);
      let remaining = affected;
      for (const entry of entries) {
        if (remaining <= 0n) break;
        const amount = signedCents(entry.amount) - signedCents(entry.reversed_amount ?? '0.00');
        if (amount <= 0n) continue;
        const applied = amount < remaining ? amount : remaining;
        activeSourceEntries.push({ allocation_entry_id: String(entry.allocation_entry_id), payment_id: String(entry.payment_id), amount: applied, obligation_id: String(obligation.obligation_id) });
        remaining -= applied;
      }
      if (remaining > 0n) throw new Error('The recovered payment allocation could not be traced safely. No disposition was posted.');
    }
    if (activeSourceEntries.reduce((sum, item) => sum + item.amount, 0n) !== affectedRecovered) throw new Error('The recovered payment allocation could not be reconciled exactly.');

    for (const entry of activeSourceEntries) {
      await repo.insertAllocation({
        allocation_entry_id: id('PAE'), payment_id: entry.payment_id, obligation_id: entry.obligation_id,
        entry_type: 'reversal', entry_sign: 'negative', amount: money(entry.amount), allocation_method: 'reversal',
        related_entry_id: entry.allocation_entry_id, operation_id: `${input.operationId}:payment-reversal:${entry.allocation_entry_id}`,
        reason: input.reason, created_by: input.actorUserId,
      });
    }

    if (input.paymentDisposition === 'credit' || input.paymentDisposition === 'refund') {
      for (const entry of activeSourceEntries) {
        await repo.insertAllocation({
          allocation_entry_id: id('PAE'), payment_id: entry.payment_id, obligation_id: null,
          entry_type: 'correction', entry_sign: 'positive', amount: money(entry.amount), allocation_method: 'correction',
          operation_id: `${input.operationId}:credit:${entry.allocation_entry_id}`, reason: input.reason, created_by: input.actorUserId,
        });
      }
    }

    if (input.paymentDisposition === 'reallocate') {
      const targets = input.paymentDispositionAllocations ?? [];
      let sourceIndex = 0;
      let sourceRemaining = activeSourceEntries[0]?.amount ?? 0n;
      for (const target of targets) {
        let targetRemaining = signedCents(target.amount);
        const targetObligations = await repo.findEligibleObligations(input.sourceVendorId, target.productId, true);
        for (const obligation of targetObligations) {
          if (targetRemaining <= 0n) break;
          const outstanding = signedCents(obligation.original_chargeable_value) - signedCents(obligation.allocated_amount ?? '0.00') - signedCents(obligation.removed_value ?? '0.00');
          if (outstanding <= 0n) continue;
          let obligationRemaining = outstanding < targetRemaining ? outstanding : targetRemaining;
          while (obligationRemaining > 0n && sourceIndex < activeSourceEntries.length) {
            const applied = sourceRemaining < obligationRemaining ? sourceRemaining : obligationRemaining;
            const source = activeSourceEntries[sourceIndex];
            await repo.insertAllocation({
              allocation_entry_id: id('PAE'), payment_id: source.payment_id, obligation_id: obligation.obligation_id,
              entry_type: 'correction', entry_sign: 'positive', amount: money(applied), allocation_method: 'reallocation',
              operation_id: `${input.operationId}:reallocate:${sourceIndex}:${obligation.obligation_id}:${money(applied)}`,
              reason: input.reason, created_by: input.actorUserId,
            });
            obligationRemaining -= applied; targetRemaining -= applied; sourceRemaining -= applied;
            if (sourceRemaining === 0n) { sourceIndex += 1; sourceRemaining = activeSourceEntries[sourceIndex]?.amount ?? 0n; }
          }
        }
        if (targetRemaining > 0n) throw new Error(`Reallocation exceeds the outstanding balance for product ${target.productId}.`);
      }
    }

    if (input.paymentDisposition === 'refund') {
      for (const entry of activeSourceEntries) {
        await repo.insertAllocation({
          allocation_entry_id: id('PAE'), payment_id: entry.payment_id, obligation_id: null,
          entry_type: 'correction', entry_sign: 'negative', amount: money(entry.amount), allocation_method: 'correction',
          operation_id: `${input.operationId}:refund:${entry.allocation_entry_id}`, reason: `${input.reason} | Refund ${input.refundPaymentMethod} ${input.refundReference} ${input.refundDate}`, created_by: input.actorUserId,
        });
      }
    }

    await connection.query(
      `INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`,
      [id('AUD'), nowSql(), '/api/admin-stock', 'POST', input.actorUserId, 'success', JSON.stringify({ operation_id: input.operationId, vendor_id: input.sourceVendorId, product_id: input.productId, payment_disposition: input.paymentDisposition, amount: money(affectedRecovered), reason: input.reason, refund_method: input.refundPaymentMethod ?? null, refund_reference: input.refundReference ?? null, refund_date: input.refundDate ?? null })],
    );
  }
  await postCommissionEntries(connection, input.actorUserId, input.operationId);
  return { totalQuantity, totalValue: money(totalValue), affectedRecovered: money(affectedRecovered) };
}

export async function recordProductPayment(connection: PoolConnection, input: PaymentInput): Promise<{ paymentId: string; allocations: Array<Record<string, unknown>>; unappliedAmount: string }> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') return { paymentId: '', allocations: [], unappliedAmount: '0.00' };
  if (!input.operationId?.trim()) throw new Error('Payment operationId is required.');
  const existing = await repo.findPaymentByOperation(input.operationId, true);
  if (existing) return { paymentId: String(existing.payment_id), allocations: [], unappliedAmount: '0.00' };
  const total = cents(input.amount); if (total <= 0n) throw new Error('Payment amount must be greater than zero.');
  const paymentId = id('PAY');
  try {
    await repo.insertPayment({ payment_id: paymentId, source_operation_id: input.operationId, source_visit_id: input.sourceVisitId, vendor_id: input.vendorId, selected_product_id: input.selectedProductId, amount: money(total), payment_method: input.paymentMethod, payment_reference: input.paymentReference, paid_at: input.paidAt ?? nowSql(), accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const committed = await repo.findPaymentByOperation(input.operationId, true);
    if (!committed) throw error;
    return { paymentId: String(committed.payment_id), allocations: [], unappliedAmount: '0.00' };
  }
  const authoritativeBalance = input.authoritativeBalanceBeforePayment ?? await repo.authoritativeVendorBalance(input.vendorId);
  if (authoritativeBalance == null) throw new Error('Cannot safely allocate this payment because the authoritative vendor balance is unavailable.');
  const trackedOutstanding = cents(await repo.trackedOutstanding(input.vendorId));
  const authoritativeOutstanding = cents(authoritativeBalance);
  const historicalDifference = authoritativeOutstanding - trackedOutstanding;
  if (historicalDifference < 0n) {
    throw new Error('Cannot safely allocate this payment: tracked obligations exceed the authoritative vendor balance. Reconcile credits, refunds or stock movements first.');
  }
  const historicalDebtPortion = total < historicalDifference ? total : historicalDifference;
  let remaining = total - historicalDebtPortion; const results: Array<Record<string, unknown>> = [];
  if (historicalDebtPortion > 0n) {
    await repo.insertAllocation({
      allocation_entry_id: id('PAE'), payment_id: paymentId, obligation_id: null,
      amount: money(historicalDebtPortion), allocation_method: 'excess',
      operation_id: `${input.operationId}:historical-debt`,
      reason: 'Historical debt priority allocation; excluded from tracked product recovery and commission.',
      accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy,
    });
  }
  const automaticRestockAllocation = Boolean(input.automaticAllocations?.length && !input.allocations?.length);
  const requested = input.allocations?.length
    ? input.allocations
    : input.automaticAllocations?.length
      ? input.automaticAllocations
      : (input.selectedProductId && remaining > 0n ? [{ productId: input.selectedProductId, amount: money(remaining) }] : []);
  if (!automaticRestockAllocation && requested.reduce((sum, item) => sum + cents(item.amount), 0n) > remaining) {
    throw new Error(`Only GMD ${money(remaining)} remains after historical debt priority allocation.`);
  }
  for (const request of requested) {
    const requestedAmount = automaticRestockAllocation
      ? (cents(request.amount) < remaining ? cents(request.amount) : remaining)
      : cents(request.amount);
    if (requestedAmount <= 0n) {
      if (automaticRestockAllocation) continue;
      throw new Error('Payment allocation exceeds the remaining payment amount.');
    }
    if (requestedAmount > remaining) throw new Error('Payment allocation exceeds the remaining payment amount.');
    const obligations = await repo.findEligibleObligations(input.vendorId, request.productId, true);
    let segmentRemaining = requestedAmount;
    for (const obligation of obligations) {
      if (segmentRemaining <= 0n) break;
      const outstanding = cents(obligation.original_chargeable_value) - cents(obligation.allocated_amount ?? '0') - cents(obligation.removed_value ?? '0');
      if (outstanding <= 0n) continue;
      const applied = outstanding < segmentRemaining ? outstanding : segmentRemaining;
      const allocation = { allocation_entry_id: id('PAE'), payment_id: paymentId, obligation_id: obligation.obligation_id, amount: money(applied), allocation_method: input.allocations?.length || automaticRestockAllocation ? 'explicit' : 'single_outstanding', operation_id: `${input.operationId}:${results.length}`, accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy };
      await repo.insertAllocation(allocation); results.push(allocation); segmentRemaining -= applied; remaining -= applied;
    }
  }
  if (!input.allocations?.length && !input.selectedProductId && remaining > 0n) {
    const obligations = await repo.findEligibleObligations(input.vendorId, undefined, true);
    for (const obligation of obligations) {
      if (remaining <= 0n) break;
      const outstanding = cents(obligation.original_chargeable_value) - cents(obligation.allocated_amount ?? '0') - cents(obligation.removed_value ?? '0');
      const applied = outstanding < remaining ? outstanding : remaining; if (applied <= 0n) continue;
      const allocation = { allocation_entry_id: id('PAE'), payment_id: paymentId, obligation_id: obligation.obligation_id, amount: money(applied), allocation_method: 'fifo', operation_id: `${input.operationId}:${results.length}`, accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy };
      await repo.insertAllocation(allocation); results.push(allocation); remaining -= applied;
    }
  }
  if (remaining > 0n) {
    await repo.insertAllocation({
      allocation_entry_id: id('PAE'), payment_id: paymentId, obligation_id: null,
      amount: money(remaining), allocation_method: 'excess', operation_id: `${input.operationId}:excess`,
      accountable_agent_user_id: input.accountableAgentUserId, created_by: input.createdBy,
    });
  }
  await postCommissionEntries(connection, input.createdBy ?? 'SYSTEM', input.operationId, input.accountableAgentUserId ?? undefined);
  return { paymentId, allocations: results, unappliedAmount: money(remaining) };
}

export async function reallocateProductPayment(connection: PoolConnection, input: {
  operationId: string; paymentId: string; allocations?: Array<{ productId: string; amount: string }>; refundAmount?: string; actorUserId: string; reason: string;
}): Promise<{ paymentId: string; reallocated: string; refunded: string }> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') throw new Error('Product tracking is not active.');
  if (!input.reason?.trim()) throw new Error('A reason is required.');
  const [paymentRows] = await connection.query<any[]>('SELECT * FROM product_payment_sources WHERE payment_id = ? LIMIT 1 FOR UPDATE', [input.paymentId]);
  if (!paymentRows[0]) throw new Error('Payment source was not found.');
  const [existing] = await connection.query<any[]>('SELECT allocation_entry_id FROM product_payment_allocation_entries WHERE operation_id = ? LIMIT 1', [input.operationId]);
  if (existing[0]) return { paymentId: input.paymentId, reallocated: '0.00', refunded: '0.00' };
  const [unappliedRows] = await connection.query<any[]>(`SELECT COALESCE(SUM(CASE WHEN entry_sign='positive' THEN amount ELSE -amount END),0) AS amount FROM product_payment_allocation_entries WHERE payment_id=? AND obligation_id IS NULL AND COALESCE(reason,'') NOT LIKE 'Historical debt priority allocation;%'`, [input.paymentId]);
  let remaining = cents(unappliedRows[0]?.amount ?? '0.00');
  const refund = input.refundAmount ? cents(input.refundAmount) : 0n;
  const allocations = input.allocations ?? [];
  const requested = allocations.reduce((sum, item) => sum + cents(item.amount), 0n);
  if (refund < 0n || requested < 0n || refund + requested > remaining) throw new Error('Reallocation or refund exceeds the available unallocated credit.');
  if (refund > 0n) {
    await repo.insertAllocation({ allocation_entry_id: id('PAE'), payment_id: input.paymentId, obligation_id: null, entry_type: 'refund', entry_sign: 'negative', amount: money(refund), allocation_method: 'refund', operation_id: `${input.operationId}:refund`, reason: input.reason, created_by: input.actorUserId });
    remaining -= refund;
  }
  for (let index = 0; index < allocations.length; index += 1) {
    const requestedAmount = cents(allocations[index].amount);
    if (requestedAmount <= 0n) throw new Error('Reallocation amounts must be positive.');
    const obligations = await repo.findEligibleObligations(String(paymentRows[0].vendor_id), allocations[index].productId, true);
    let segment = requestedAmount;
    for (const obligation of obligations) {
      if (segment <= 0n) break;
      const outstanding = cents(obligation.original_chargeable_value) - cents(obligation.allocated_amount ?? '0.00') - cents(obligation.removed_value ?? '0.00');
      const applied = outstanding < segment ? outstanding : segment;
      if (applied <= 0n) continue;
      await repo.insertAllocation({ allocation_entry_id: id('PAE'), payment_id: input.paymentId, obligation_id: obligation.obligation_id, amount: money(applied), allocation_method: 'reclassification', operation_id: `${input.operationId}:${index}:${obligation.obligation_id}`, reason: input.reason, created_by: input.actorUserId });
      segment -= applied;
    }
    if (segment > 0n) throw new Error(`Reallocation exceeds the outstanding balance for product ${allocations[index].productId}.`);
    await repo.insertAllocation({ allocation_entry_id: id('PAE'), payment_id: input.paymentId, obligation_id: null, entry_type: 'reallocation', entry_sign: 'negative', amount: money(requestedAmount), allocation_method: 'reclassification', operation_id: `${input.operationId}:${index}:credit`, reason: input.reason, created_by: input.actorUserId });
    remaining -= requestedAmount;
  }
  await postCommissionEntries(connection, input.actorUserId, input.operationId);
  return { paymentId: input.paymentId, reallocated: money(requested), refunded: money(refund) };
}

export async function transferObligationAccountability(connection: PoolConnection, input: { operationId: string; obligationId: string; fromAgentUserId?: string | null; toAgentUserId: string; valueAmount: string; reason: string; actorUserId: string }): Promise<void> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') throw new Error('Product tracking is not active.');
  if (!input.reason?.trim()) throw new Error('A reason is required.');
  const [existing] = await connection.query<any[]>('SELECT transfer_id FROM product_obligation_accountability_transfers WHERE operation_id = ? LIMIT 1', [input.operationId]);
  if (existing[0]) return;
  const amount = cents(input.valueAmount);
  if (amount <= 0n) throw new Error('Transfer value must be positive.');
  const [rows] = await connection.query<any[]>(`SELECT po.*, COALESCE((SELECT SUM(pae.amount) FROM product_payment_allocation_entries pae WHERE pae.obligation_id=po.obligation_id AND pae.entry_sign='positive'),0) AS allocated_value, COALESCE((SELECT SUM(poe.chargeable_value) FROM product_obligation_events poe WHERE poe.obligation_id=po.obligation_id AND poe.event_type IN ('retrieval','transfer_out')),0) AS removed_value FROM product_obligations po WHERE po.obligation_id=? FOR UPDATE`, [input.obligationId]);
  const obligation = rows[0];
  if (!obligation) throw new Error('Obligation was not found.');
  const currentOwner = String(obligation.accountable_agent_user_id ?? '');
  if ((input.fromAgentUserId ?? '') !== currentOwner) throw new Error('The selected obligation is not currently accountable to the specified agent.');
  const outstanding = cents(obligation.original_chargeable_value) - cents(obligation.allocated_value ?? '0.00') - cents(obligation.removed_value ?? '0.00');
  if (amount > outstanding) throw new Error('Transfer value exceeds the remaining obligation value.');
  await connection.query(`INSERT INTO product_obligation_accountability_transfers (transfer_id,operation_id,obligation_id,from_agent_user_id,to_agent_user_id,value_amount,reason,created_by) VALUES (?,?,?,?,?,?,?,?)`, [id('PAT'), input.operationId, input.obligationId, input.fromAgentUserId ?? null, input.toAgentUserId, money(amount), input.reason, input.actorUserId]);
  await connection.query('UPDATE product_obligations SET accountable_agent_user_id=? WHERE obligation_id=?', [input.toAgentUserId, input.obligationId]);
  await postCommissionEntries(connection, input.actorUserId, input.operationId, input.toAgentUserId);
}

export async function reverseProductPaymentsForVisit(connection: PoolConnection, input: { visitId: string; operationId: string; actorUserId: string; reason: string }): Promise<void> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') return;
  const [payments] = await connection.query<any[]>('SELECT payment_id FROM product_payment_sources WHERE source_visit_id = ? FOR UPDATE', [input.visitId]);
  for (const payment of payments) {
    const [entries] = await connection.query<any[]>(
      `SELECT pae.* FROM product_payment_allocation_entries pae
       WHERE pae.payment_id = ? AND pae.entry_sign = 'positive'
         AND NOT EXISTS (SELECT 1 FROM product_payment_allocation_entries r WHERE r.related_entry_id = pae.allocation_entry_id AND r.entry_type = 'reversal')
       FOR UPDATE`, [payment.payment_id]);
    for (const entry of entries) {
      await repo.insertAllocation({ allocation_entry_id: id('PAE'), payment_id: entry.payment_id, obligation_id: entry.obligation_id, entry_type: 'reversal', entry_sign: 'negative', amount: String(entry.amount), allocation_method: 'reversal', related_entry_id: entry.allocation_entry_id, operation_id: `${input.operationId}:${entry.allocation_entry_id}`, reason: input.reason, created_by: input.actorUserId });
    }
  }
  await postCommissionEntries(connection, input.actorUserId, input.operationId);
}

export async function reverseProductObligationsForVisit(connection: PoolConnection, input: { visitId: string; operationId: string; actorUserId: string; reason: string }): Promise<void> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') return;
  const [rows] = await connection.query<any[]>('SELECT * FROM product_obligations WHERE source_visit_id = ? FOR UPDATE', [input.visitId]);
  const obligationIds: string[] = [];
  for (const obligation of rows) {
    obligationIds.push(String(obligation.obligation_id));
    await connection.query(
      `INSERT INTO product_obligation_events (obligation_event_id,operation_id,event_type,obligation_id,from_vendor_id,quantity,chargeable_value,reason,created_by)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [id('POE'), `${input.operationId}:${obligation.obligation_id}`, 'reversal', obligation.obligation_id, obligation.vendor_id, obligation.supplied_quantity, obligation.original_chargeable_value, input.reason, input.actorUserId],
    );
  }
  await reverseCommissionEntriesForObligations(connection, obligationIds, input.actorUserId, input.operationId, input.reason);
  await postCommissionEntries(connection, input.actorUserId, input.operationId);
}

export async function recordAccountabilityEvidence(connection: PoolConnection, input: { operationId: string; paymentId: string; amount: string; method: string; reference?: string | null; reason?: string | null; actorUserId: string; verified: boolean }): Promise<void> {
  const repo = new ProductFinancialTrackingRepository(connection);
  if (await repo.getTrackingMode(true) !== 'CAPTURING') throw new Error('Product tracking is not active.');
  const [paymentRows] = await connection.query<any[]>('SELECT amount FROM product_payment_sources WHERE payment_id = ? FOR UPDATE', [input.paymentId]);
  if (!paymentRows[0]) throw new Error('Payment source was not found.');
  const [existing] = await connection.query<any[]>("SELECT COALESCE(SUM(amount),0) AS verified_amount FROM product_accountability_evidence WHERE payment_id=? AND status='verified'", [input.paymentId]);
  const amount = cents(input.amount); if (amount <= 0n || amount + cents(existing[0]?.verified_amount ?? '0.00') > cents(paymentRows[0].amount)) throw new Error('Accountability evidence exceeds the payment amount.');
  await repo.insertEvidence({ evidence_id: id('PAE'), operation_id: input.operationId, payment_id: input.paymentId, amount: money(amount), evidence_method: input.method, evidence_reference: input.reference, status: input.verified ? 'verified' : 'pending', verified_by: input.verified ? input.actorUserId : null, verified_at: input.verified ? nowSql() : null, reason: input.reason, created_by: input.actorUserId });
  if (input.verified) await postCommissionEntries(connection, input.actorUserId, input.operationId);
}

export async function setProductTrackingMode(connection: PoolConnection, input: { actorUserId: string; role?: AppUserRole; mode: ProductTrackingMode; operationId: string; reason: string }): Promise<void> {
  if (!isAdminRole(input.role)) throw new Error('Only administrators can change product tracking activation.');
  if (!input.reason?.trim()) throw new Error('Activation reason is required.');
  if (!input.operationId?.trim()) throw new Error('Activation operationId is required.');
  const [rows] = await connection.execute<any[]>('SELECT * FROM commission_activation_states WHERE system_id = ? LIMIT 1 FOR UPDATE', ['product_tracking']); const current = String(rows[0]?.current_mode ?? 'DISABLED') as ProductTrackingMode;
  if (current === input.mode) return; if (!validateActivationTransition('product_tracking', current, input.mode)) throw new Error(`Invalid product tracking transition from ${current} to ${input.mode}.`);
  await connection.execute(`UPDATE commission_activation_states SET current_mode=?,state_version=state_version+1,last_actor=?,last_operation_id=?,activated_at=CASE WHEN ?='CAPTURING' AND activated_at IS NULL THEN CURRENT_TIMESTAMP(6) ELSE activated_at END,updated_at=CURRENT_TIMESTAMP(6) WHERE system_id='product_tracking'`, [input.mode, input.actorUserId, input.operationId, input.mode]);
  await connection.execute(`INSERT INTO commission_activation_transitions (transition_id,system_id,previous_mode,new_mode,state_version,operation_id,actor_user_id,transition_reason,occurred_at) SELECT ?, 'product_tracking', ?, ?, state_version, ?, ?, ?, CURRENT_TIMESTAMP(6) FROM commission_activation_states WHERE system_id='product_tracking'`, [id('PAT'), current, input.mode, input.operationId, input.actorUserId, input.reason]);
}

export async function getProductFinancialSummary(connection: PoolConnection, vendorId: string): Promise<{ products: any[]; unappliedAmount: string; accountedCredit: string; totalPaymentsReceived: string; totalAccounted: string; awaitingAccountability: string; authoritativeBalance: string | null; trackedNetBalance: string; reconciliationDifference: string | null; historicalDebtOutstanding: string }> {
  const repo = new ProductFinancialTrackingRepository(connection);
  const products = await repo.productSummary(vendorId);
  const unappliedAmount = await repo.unappliedPayments(vendorId);
  const paymentTotals = await repo.paymentAccountabilityTotals(vendorId);
  const productAccounted = products.reduce((sum, row) => sum + signedCents(row.accounted_recovered_value ?? '0.00'), 0n);
  const verifiedReceived = signedCents(paymentTotals.verified_received);
  const accountedCreditCents = [signedCents(unappliedAmount), verifiedReceived - productAccounted].reduce((left, right) => left < right ? left : right);
  const safeAccountedCredit = accountedCreditCents > 0n ? accountedCreditCents : 0n;
  const totalAccountedCents = productAccounted + safeAccountedCredit;
  const awaitingAccountabilityCents = signedCents(paymentTotals.total_received) - totalAccountedCents;
  const authoritativeBalance = await repo.authoritativeVendorBalance(vendorId);
  const trackedOutstanding = products.reduce((sum, row) => sum + signedCents(row.outstanding_value ?? '0.00'), 0n);
  const trackedNetBalanceCents = trackedOutstanding - cents(unappliedAmount);
  const trackedNetBalance = signedMoney(trackedNetBalanceCents);
  const reconciliationDifference = authoritativeBalance === null ? null : signedMoney(signedCents(authoritativeBalance) - trackedNetBalanceCents);
  const historicalDebtOutstanding = reconciliationDifference && signedCents(reconciliationDifference) > 0n ? reconciliationDifference : '0.00';
  return { products, unappliedAmount, accountedCredit: signedMoney(safeAccountedCredit), totalPaymentsReceived: paymentTotals.total_received, totalAccounted: signedMoney(totalAccountedCents), awaitingAccountability: signedMoney(awaitingAccountabilityCents > 0n ? awaitingAccountabilityCents : 0n), authoritativeBalance, trackedNetBalance, reconciliationDifference, historicalDebtOutstanding };
}
