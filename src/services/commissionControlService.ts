import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { transaction } from '@/lib/db';
import { isAdminRole, type AppUserRole } from '@/lib/authorization';

export class CommissionControlError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message); }
}

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const cents = (value: unknown): bigint => {
  const text = String(value ?? '0').trim();
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = unsigned.split('.');
  const result = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -result : result;
};
const money = (value: bigint) => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
const requireAdmin = (role?: AppUserRole) => { if (!isAdminRole(role)) throw new CommissionControlError(403, 'Only administrators can manage commission approvals and payments.'); };
const requireText = (value: unknown, field: string) => { const text = String(value ?? '').trim(); if (text.length < 3) throw new CommissionControlError(400, `${field} is required.`); return text; };
const supportedPaymentMethods = new Map([['cash', 'Cash'], ['bank', 'Bank Transfer'], ['bank_transfer', 'Bank Transfer'], ['mobile_money', 'Mobile Money'], ['cheque', 'Cheque'], ['other', 'Other']]);
function normalizePaymentMethod(value: unknown): string {
  const key = String(value ?? '').trim().toLowerCase().replace(/\s+/g, '_');
  const label = supportedPaymentMethods.get(key);
  if (!label) throw new CommissionControlError(400, 'Select a supported payment method: Cash, Bank Transfer, Mobile Money, Cheque or Other.');
  return label;
}
function normalizePaymentDate(value: unknown): string {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new CommissionControlError(400, 'Enter a valid payment date and time.');
  return `${match[1]} ${match[2]}:${match[3]}:${match[4] ?? '00'}`;
}

type EntryRow = { entry_id: string; agent_user_id: string | null; amount: string; base_status: string; current_status: string; paid_amount: string };

async function lockedEntries(connection: PoolConnection, entryIds: string[], agentUserId?: string): Promise<EntryRow[]> {
  const params: unknown[] = [];
  const entryFilter = entryIds.length ? `AND ce.entry_id IN (${entryIds.map(() => '?').join(',')})` : '';
  params.push(...entryIds);
  if (agentUserId) params.push(agentUserId);
  const [rows] = await connection.query<any[]>(`
    SELECT ce.entry_id, ce.agent_user_id, ce.amount, ce.status AS base_status,
      COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1), NULLIF(ce.status,''), 'earned') AS current_status,
      COALESCE((SELECT SUM(CASE WHEN a.entry_sign='positive' THEN a.amount ELSE -a.amount END) FROM commission_payment_allocations a WHERE a.entry_id=ce.entry_id),0) AS paid_amount
    FROM commission_entries ce
    WHERE 1=1 ${entryFilter} ${agentUserId ? 'AND ce.agent_user_id=?' : ''}
    FOR UPDATE`, params);
  return rows.map((row) => ({ entry_id: String(row.entry_id), agent_user_id: row.agent_user_id == null ? null : String(row.agent_user_id), amount: String(row.amount), base_status: String(row.base_status), current_status: String(row.current_status), paid_amount: String(row.paid_amount) }));
}

export async function approveCommissionEntries(input: { entryIds: string[]; actorUserId: string; role?: AppUserRole; operationId: string; reason: string }) {
  requireAdmin(input.role); const reason = requireText(input.reason, 'Approval reason');
  const operationId = requireText(input.operationId, 'operation_id');
  if (!input.entryIds.length) throw new CommissionControlError(400, 'At least one commission entry is required.');
  return transaction(async (connection) => {
    const rows = await lockedEntries(connection, input.entryIds);
    if (rows.length !== input.entryIds.length) throw new CommissionControlError(404, 'One or more commission entries were not found.');
    let inserted = 0;
    for (const row of rows) {
      if (row.current_status === 'eligible') {
        const eventOperation = `${operationId}:${row.entry_id}`;
        const [existing] = await connection.query<any[]>(`SELECT event_id FROM commission_entry_state_events WHERE operation_id=? LIMIT 1`, [eventOperation]);
        if (!existing.length) {
          await connection.execute(`INSERT INTO commission_entry_state_events (event_id,operation_id,entry_id,from_status,to_status,reason,created_by) VALUES (?,?,?,?,?,?,?)`, [id('CSE'), eventOperation, row.entry_id, 'eligible', 'approved', reason, input.actorUserId]);
          inserted += 1;
        }
      } else if (!['approved', 'paid'].includes(row.current_status)) {
        throw new CommissionControlError(409, `Entry ${row.entry_id} cannot be approved from ${row.current_status}.`);
      }
    }
    return { approved: inserted, entryIds: rows.map((row) => row.entry_id) };
  });
}

export async function createCommissionPayment(input: { agentUserId: string; amount: string; paymentMethod: string; paymentReference?: string | null; paidAt: string; actorUserId: string; role?: AppUserRole; operationId: string; reason: string; entryIds?: string[] }) {
  requireAdmin(input.role); const reason = requireText(input.reason, 'Payment reason'); const amount = cents(input.amount); const paymentMethod = normalizePaymentMethod(input.paymentMethod); const paidAt = normalizePaymentDate(input.paidAt);
  const operationId = requireText(input.operationId, 'operation_id');
  if (amount <= 0n) throw new CommissionControlError(400, 'Payment amount must be positive.');
  if (!input.agentUserId.trim()) throw new CommissionControlError(400, 'A paying agent is required.');
  return transaction(async (connection) => {
    // Payment allocation is agent-scoped and resolved from the locked effective
    // ledger state. The UI may retain approval selections from an earlier tab
    // load or ownership correction, so stale entry IDs must never block an
    // ordinary payment or determine what can be paid.
    const rows = await lockedEntries(connection, [], input.agentUserId);
    const [existingPayment] = await connection.query<any[]>(`SELECT payment_id,agent_user_id,amount,payment_reference FROM commission_payment_batches WHERE operation_id=? LIMIT 1`, [operationId]);
    if (existingPayment.length) {
      if (String(existingPayment[0].agent_user_id) !== input.agentUserId || cents(existingPayment[0].amount) !== amount) {
        throw new CommissionControlError(409, 'This payment operation reference was already used with different payment details.');
      }
      return { paymentId: String(existingPayment[0].payment_id), paymentReference: String(existingPayment[0].payment_reference ?? existingPayment[0].payment_id), amount: String(existingPayment[0].amount), alreadyExists: true, allocations: [] };
    }
    const [ledger] = await connection.query<any[]>(`SELECT ce.entry_id,ce.entry_type,ce.amount,ce.related_entry_id,
        COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS current_status,
        COALESCE((SELECT SUM(CASE WHEN a.entry_sign='positive' THEN a.amount ELSE -a.amount END) FROM commission_payment_allocations a WHERE a.entry_id=ce.entry_id),0) AS paid_amount
      FROM commission_entries ce WHERE ce.agent_user_id=? FOR UPDATE`, [input.agentUserId]);
    let approvedGross = 0n; let alreadyPaid = 0n; let payableOffset = 0n;
    for (const entry of ledger) {
      const amount = cents(entry.amount);
      if (String(entry.entry_type) === 'reversal') {
        if (entry.related_entry_id) {
          const related = ledger.find(candidate => String(candidate.entry_type) !== 'reversal' && String(candidate.entry_id) === String(entry.related_entry_id));
          if (related && cents(related.paid_amount) > 0n) payableOffset += amount;
        }
        continue;
      }
      if (['approved', 'paid'].includes(String(entry.current_status))) { approvedGross += amount; alreadyPaid += cents(entry.paid_amount); }
    }
    const availablePayable = approvedGross - alreadyPaid - payableOffset;
    if (amount > (availablePayable > 0n ? availablePayable : 0n)) throw new CommissionControlError(409, `Payment exceeds the net payable commission after adjustments by GMD ${money(amount - (availablePayable > 0n ? availablePayable : 0n))}.`);
    const eligible = rows.filter((row) => ['approved', 'paid'].includes(row.current_status));
    let remaining = amount;
    const allocations: Array<{ entryId: string; amount: bigint }> = [];
    for (const row of eligible) {
      const available = cents(row.amount) - cents(row.paid_amount);
      if (available <= 0n) continue;
      const allocated = available < remaining ? available : remaining;
      if (allocated > 0n) allocations.push({ entryId: row.entry_id, amount: allocated });
      remaining -= allocated;
      if (remaining === 0n) break;
    }
    if (remaining !== 0n) throw new CommissionControlError(409, `Payment exceeds approved commission by GMD ${money(remaining)}.`);
    const paymentId = id('CPAY');
    const paymentReference = paymentId;
    await connection.execute(`INSERT INTO commission_payment_batches (payment_id,operation_id,payment_type,agent_user_id,amount,payment_method,payment_reference,paid_at,reason,authorized_by,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [paymentId, operationId, 'payment', input.agentUserId, money(amount), paymentMethod, paymentReference, paidAt, reason, input.actorUserId, input.actorUserId]);
    for (const allocation of allocations) await connection.execute(`INSERT INTO commission_payment_allocations (allocation_id,operation_id,payment_id,entry_id,entry_sign,amount,reason,created_by) VALUES (?,?,?,?,?,?,?,?)`, [id('CPA'), `${operationId}:${allocation.entryId}`, paymentId, allocation.entryId, 'positive', money(allocation.amount), reason, input.actorUserId]);
    return { paymentId, paymentReference, amount: money(amount), alreadyExists: false, allocations: allocations.map((item) => ({ entryId: item.entryId, amount: money(item.amount) })) };
  });
}

export async function reverseCommissionPayment(input: { paymentId: string; actorUserId: string; role?: AppUserRole; operationId: string; reason: string }) {
  requireAdmin(input.role); const reason = requireText(input.reason, 'Reversal reason');
  const operationId = requireText(input.operationId, 'operation_id');
  return transaction(async (connection) => {
    const [existingOperation] = await connection.query<any[]>(`SELECT payment_id FROM commission_payment_batches WHERE operation_id=? LIMIT 1`, [operationId]);
    if (existingOperation.length) return { paymentId: String(existingOperation[0].payment_id), alreadyReversed: true };
    const [payments] = await connection.query<any[]>(`SELECT * FROM commission_payment_batches WHERE payment_id=? FOR UPDATE`, [input.paymentId]);
    const payment = payments[0]; if (!payment) throw new CommissionControlError(404, 'Commission payment was not found.');
    const [existing] = await connection.query<any[]>(`SELECT payment_id FROM commission_payment_batches WHERE related_payment_id=? AND payment_type='reversal'`, [input.paymentId]);
    if (existing.length) return { paymentId: String(existing[0].payment_id), alreadyReversed: true };
    const [allocations] = await connection.query<any[]>(`SELECT * FROM commission_payment_allocations WHERE payment_id=? AND entry_sign='positive' FOR UPDATE`, [input.paymentId]);
    const reversalId = id('CPAY');
    await connection.execute(`INSERT INTO commission_payment_batches (payment_id,operation_id,payment_type,related_payment_id,agent_user_id,amount,payment_method,payment_reference,paid_at,reason,authorized_by,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [reversalId, operationId, 'reversal', input.paymentId, payment.agent_user_id, payment.amount, 'compensating-reversal', null, new Date().toISOString().slice(0, 19).replace('T', ' '), reason, input.actorUserId, input.actorUserId]);
    for (const allocation of allocations) await connection.execute(`INSERT INTO commission_payment_allocations (allocation_id,operation_id,payment_id,entry_id,entry_sign,amount,related_allocation_id,reason,created_by) VALUES (?,?,?,?,?,?,?,?,?)`, [id('CPA'), `${operationId}:${allocation.allocation_id}`, reversalId, allocation.entry_id, 'negative', allocation.amount, allocation.allocation_id, reason, input.actorUserId]);
    return { paymentId: reversalId, alreadyReversed: false };
  });
}
