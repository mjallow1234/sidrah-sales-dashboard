import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import type { CommissionManagementMode } from '@/repositories/CommissionFoundationRepository';
import { resolveCommissionRate } from '@/services/commissionFoundationService';

const id = () => `COM_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const cents = (value: unknown): bigint => {
  const text = String(value ?? '0').trim();
  const negative = text.startsWith('-'); const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = unsigned.split('.');
  const result = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -result : result;
};
const money = (value: bigint) => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
const comparableDate = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
  const text = String(value ?? '');
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}` : text;
};

export interface CommissionPreviewRow {
  obligation_id: string; product_id: string; product_name: string; agent_user_id: string | null;
  recovered_amount: string; accounted_amount: string; earned_units: number; eligible_units: number;
  rate: string | null; commission_amount: string | null; earned_commission_amount: string | null; rate_status: string; payment_id: string | null;
}

async function mode(connection: PoolConnection): Promise<CommissionManagementMode> {
  const [rows] = await connection.query<any[]>(`SELECT current_mode FROM commission_activation_states WHERE system_id='commission_management' LIMIT 1`);
  return String(rows[0]?.current_mode ?? 'INACTIVE') as CommissionManagementMode;
}

async function buildRows(connection: PoolConnection, agentUserId?: string): Promise<CommissionPreviewRow[]> {
  const [activationRows] = await connection.query<any[]>(`SELECT activated_at FROM commission_activation_states WHERE system_id='commission_management' LIMIT 1`);
  const activationValue = activationRows[0]?.activated_at;
  const activationAt = activationValue ? comparableDate(activationValue) : null;
  if (!activationAt) return [];
  const [obligations] = await connection.query<any[]>(`
    SELECT po.*, p.product_name,
      COALESCE((SELECT SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END)
        FROM product_payment_allocation_entries pae WHERE pae.obligation_id=po.obligation_id),0) AS recovered_amount,
      COALESCE((SELECT SUM(CASE WHEN poe.event_type='retrieval_reversal' THEN -poe.chargeable_value ELSE poe.chargeable_value END)
        FROM product_obligation_events poe WHERE poe.obligation_id=po.obligation_id
          AND poe.event_type IN ('retrieval','transfer_out','retrieval_reversal')),0) AS removed_value
    FROM product_obligations po JOIN products p ON p.product_id=po.product_id
    WHERE po.is_historical=0 AND po.supplied_at >= ?
      AND (? IS NULL OR po.accountable_agent_user_id=?)
    ORDER BY po.supplied_at, po.obligation_id`, [activationAt, agentUserId ?? null, agentUserId ?? null]);
  const [allocations] = await connection.query<any[]>(`SELECT pae.payment_id,pae.obligation_id,pae.amount,pae.entry_sign,pae.created_at,pae.allocation_entry_id,ps.paid_at FROM product_payment_allocation_entries pae JOIN product_obligations po ON po.obligation_id=pae.obligation_id JOIN product_payment_sources ps ON ps.payment_id=pae.payment_id WHERE po.accountable_agent_user_id IS NOT NULL ORDER BY pae.created_at,pae.allocation_entry_id`);
  const [evidence] = await connection.query<any[]>(`SELECT pae.payment_id,COALESCE(SUM(CASE WHEN pae.status='verified' THEN pae.amount ELSE 0 END),0) AS verified_amount FROM product_accountability_evidence pae JOIN product_payment_sources ps ON ps.payment_id=pae.payment_id ${activationAt ? 'WHERE ps.paid_at >= ?' : ''} GROUP BY pae.payment_id`, activationAt ? [activationAt] : []);
  const verified = new Map<string, bigint>(evidence.map(row => [String(row.payment_id), cents(row.verified_amount)]));
  const remainingVerified = new Map<string, bigint>(verified);
  const accounted = new Map<string, bigint>();
  const postRecovered = new Map<string, bigint>();
  const paymentForObligation = new Map<string, string>();
  for (const row of allocations) {
    const amount = cents(row.amount) * (String(row.entry_sign) === 'negative' ? -1n : 1n);
    const key = String(row.obligation_id);
    const isPostActivation = !activationAt || comparableDate(row.paid_at) >= activationAt;
    const signedAmount = amount;
    if (isPostActivation) postRecovered.set(key, (postRecovered.get(key) ?? 0n) + signedAmount);
    if (amount < 0n) { accounted.set(key, (accounted.get(key) ?? 0n) + amount); continue; }
    const available = remainingVerified.get(String(row.payment_id)) ?? 0n;
    const covered = amount < available ? amount : available;
    accounted.set(key, (accounted.get(key) ?? 0n) + covered);
    remainingVerified.set(String(row.payment_id), available - covered);
    if (covered > 0n) paymentForObligation.set(key, String(row.payment_id));
  }
  const rows: CommissionPreviewRow[] = [];
  for (const obligation of obligations) {
    const unit = cents(obligation.original_unit_price); if (unit <= 0n) continue;
    // Payment disposition entries already reduce the net allocation amount.
    // Stock movement value is used only to cap remaining eligible units; do not
    // subtract it again or a paid retrieval is double-counted.
    const recovered = cents(obligation.recovered_amount);
    const postActivationAmount = postRecovered.get(String(obligation.obligation_id)) ?? 0n;
    const accountedAmount = accounted.get(String(obligation.obligation_id)) ?? 0n;
    const availableUnits = Math.max(0, Number(obligation.chargeable_quantity) - Number(cents(obligation.removed_value) / unit));
    const earnedUnits = Math.max(0, Math.min(availableUnits, Number(recovered > 0n ? recovered / unit : 0n)));
    // Historical opening recovery is a boundary case: the unit may have been
    // partly recovered before activation, but the post-activation recovery is
    // the portion that earns the applicable commission.  Do not let the
    // pre-activation payment make it eligible, while still allowing the
    // qualifying post-activation portion to be reported as eligible.
    const eligibleUnits = obligation.is_historical
      ? Math.max(0, Math.min(earnedUnits, postActivationAmount > 0n ? earnedUnits : 0))
      : Math.max(0, Math.min(earnedUnits, Number(accountedAmount > 0n ? accountedAmount / unit : 0n)));
    if (recovered <= 0n) continue;
    const resolution = await resolveCommissionRate({ productId: String(obligation.product_id), accountableAgentUserId: obligation.accountable_agent_user_id ? String(obligation.accountable_agent_user_id) : null, applicableAt: obligation.supplied_at }, connection);
    // Commission is earned only when a chargeable unit is fully recovered.
    // Accountability may change ownership before that point, but partial value
    // must never create an earned or eligible commission entitlement.
    const commissionValue = postActivationAmount > 0n ? (postActivationAmount > BigInt(earnedUnits) * unit ? BigInt(earnedUnits) * unit : postActivationAmount) : 0n;
    const earnedCommission = resolution.amount === null ? null : money((cents(resolution.amount) * commissionValue) / unit);
    // Eligibility is earned per fully recovered, fully accountable unit. A
    // partial handover must not create proportional eligible commission.
    const eligibleCommission = resolution.amount === null ? null : money(cents(resolution.amount) * BigInt(eligibleUnits));
    rows.push({ obligation_id: String(obligation.obligation_id), product_id: String(obligation.product_id), product_name: String(obligation.product_name), agent_user_id: obligation.accountable_agent_user_id ? String(obligation.accountable_agent_user_id) : null, recovered_amount: money(recovered > 0n ? recovered : 0n), accounted_amount: money(accountedAmount > 0n ? accountedAmount : 0n), earned_units: earnedUnits, eligible_units: eligibleUnits, rate: resolution.amount, commission_amount: eligibleCommission, earned_commission_amount: earnedCommission, rate_status: resolution.status, payment_id: paymentForObligation.get(String(obligation.obligation_id)) ?? null });
  }
  return rows;
}

export async function previewCommission(connection: PoolConnection, agentUserId?: string) { return { mode: await mode(connection), rows: await buildRows(connection, agentUserId) }; }

/** Synchronizes earned units and their accountability state inside the caller's transaction. */
export async function postCommissionEntries(connection: PoolConnection, actorUserId: string, operationId: string, agentUserId?: string, earningOperationPrefix = 'COM_EARN'): Promise<number> {
  if (await mode(connection) !== 'ACTIVE') return 0;
  const rows = await buildRows(connection, agentUserId); let inserted = 0;
  for (const row of rows) {
    if (!row.rate || !row.agent_user_id) continue;
    const [existing] = await connection.query<any[]>(`SELECT ce.entry_id,ce.quantity,
        COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS current_status
      FROM commission_entries ce WHERE ce.entry_type='earned' AND ce.obligation_id=?
        AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)
        ORDER BY ce.created_at,ce.entry_id FOR UPDATE`, [row.obligation_id]);
    let existingUnits = existing.reduce((sum, entry) => sum + Number(entry.quantity ?? 0), 0);
    const entryAmount = row.earned_commission_amount && row.earned_units > 0
      ? money(cents(row.earned_commission_amount) / BigInt(row.earned_units))
      : row.rate;
    for (let unitIndex = existingUnits + 1; unitIndex <= row.earned_units; unitIndex += 1) {
      const [result] = await connection.query<any>(`INSERT IGNORE INTO commission_entries (entry_id,operation_id,entry_type,status,obligation_id,product_id,agent_user_id,payment_id,quantity,commission_rate,amount,reason,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id(), `${earningOperationPrefix}:${row.obligation_id}:${unitIndex}`, 'earned', unitIndex <= row.eligible_units ? 'eligible' : 'earned', row.obligation_id, row.product_id, row.agent_user_id, row.payment_id, 1, row.rate, entryAmount, 'Recovered chargeable unit', actorUserId]);
      if (result.affectedRows) { inserted += 1; existingUnits += 1; }
    }
    const [current] = await connection.query<any[]>(`SELECT ce.entry_id,
        COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS current_status
      FROM commission_entries ce WHERE ce.entry_type='earned' AND ce.obligation_id=?
        AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)
        ORDER BY ce.created_at,ce.entry_id FOR UPDATE`, [row.obligation_id]);
    let eligible = current.filter(entry => ['eligible','approved','paid'].includes(String(entry.current_status))).length;
    for (const entry of current.filter(item => String(item.current_status) === 'earned')) {
      if (eligible >= row.eligible_units) break;
      const eventOperation = `COM_ELIG:${entry.entry_id}:${row.eligible_units}`;
      const [event] = await connection.query<any[]>(`SELECT event_id FROM commission_entry_state_events WHERE operation_id=? LIMIT 1`, [eventOperation]);
      if (!event.length) {
        await connection.query(`INSERT INTO commission_entry_state_events (event_id,operation_id,entry_id,from_status,to_status,reason,created_by) VALUES (?,?,?,?,?,?,?)`, [id(), eventOperation, entry.entry_id, 'earned', 'eligible', 'Recovered value is fully verified and accountable', actorUserId]);
        eligible += 1;
      }
    }
  }
  // Dispositions and retrievals can reduce a previously fully recovered unit.
  // Compensate excess earned entries append-only; never delete or rewrite the
  // original earning record.
  const targets = new Map(rows.map(row => [row.obligation_id, row.earned_units]));
  const [activeEntries] = await connection.query<any[]>(`SELECT ce.entry_id,ce.obligation_id,ce.quantity
    FROM commission_entries ce
    JOIN product_obligations po ON po.obligation_id=ce.obligation_id
    JOIN commission_activation_states cas ON cas.system_id='commission_management'
    WHERE ce.entry_type='earned'
      AND po.is_historical=0 AND po.supplied_at >= cas.activated_at
      AND (? IS NULL OR ce.agent_user_id=?)
      AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)
    ORDER BY ce.created_at DESC,ce.entry_id DESC FOR UPDATE`, [agentUserId ?? null, agentUserId ?? null]);
  const counts = new Map<string, number>();
  for (const entry of activeEntries) {
    const obligationId = String(entry.obligation_id);
    const current = counts.get(obligationId) ?? 0;
    const target = targets.get(obligationId) ?? 0;
    const quantity = Number(entry.quantity ?? 0);
    if (current + quantity > target) {
      const reversalOperation = `COM_REV_SYNC:${operationId}:${entry.entry_id}`;
      const [result] = await connection.query<any>(`INSERT IGNORE INTO commission_entries
        (entry_id,operation_id,entry_type,status,obligation_id,product_id,agent_user_id,payment_id,quantity,commission_rate,amount,related_entry_id,reason,created_by)
        SELECT ?,?,?,?,?,product_id,agent_user_id,payment_id,quantity,commission_rate,amount,?, ?,? FROM commission_entries WHERE entry_id=?`,
        [id(), reversalOperation, 'reversal', 'reversed', obligationId, entry.entry_id, 'Recovered unit no longer qualifies after an append-only payment or stock disposition', actorUserId, entry.entry_id]);
      if (result.affectedRows) inserted += 1;
    } else {
      counts.set(obligationId, current + quantity);
    }
  }
  return inserted;
}

export async function reverseCommissionEntriesForObligations(connection: PoolConnection, obligationIds: string[], actorUserId: string, operationId: string, reason: string): Promise<number> {
  if (await mode(connection) !== 'ACTIVE' || !obligationIds.length) return 0;
  let inserted = 0;
  for (const obligationId of obligationIds) {
    const [entries] = await connection.query<any[]>(`SELECT ce.* FROM commission_entries ce
      WHERE ce.entry_type='earned' AND ce.obligation_id=?
        AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)
      FOR UPDATE`, [obligationId]);
    for (const entry of entries) {
      const [result] = await connection.query<any>(`INSERT IGNORE INTO commission_entries
        (entry_id,operation_id,entry_type,status,obligation_id,product_id,agent_user_id,payment_id,quantity,commission_rate,amount,related_entry_id,reason,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id(), `COM_REV:${operationId}:${entry.entry_id}`, 'reversal', 'reversed', entry.obligation_id, entry.product_id, entry.agent_user_id, entry.payment_id, entry.quantity, entry.commission_rate, entry.amount, entry.entry_id, reason, actorUserId]);
      if (result.affectedRows) inserted += 1;
    }
  }
  return inserted;
}

/** Corrects a capture-time ownership mismatch without creating a new sale or payment. */
export async function correctCommissionOwnership(connection: PoolConnection, input: {
  operationId: string; obligationId: string; targetAgentUserId: string; actorUserId: string; reason: string;
}): Promise<{ alreadyApplied: boolean; reversed: number; reposted: number }> {
  if (await mode(connection) !== 'ACTIVE') throw new Error('Commission management is not active.');
  if (!input.operationId.trim() || !input.reason.trim()) throw new Error('A correction operation and reason are required.');
  const [prior] = await connection.query<any[]>(`SELECT audit_id FROM audit_logs
    WHERE path='/api/commission/ownership-correction'
      AND JSON_UNQUOTE(JSON_EXTRACT(message, '$.operation_id'))=? LIMIT 1`, [input.operationId]);
  if (prior.length) return { alreadyApplied: true, reversed: 0, reposted: 0 };

  const [obligations] = await connection.query<any[]>(`SELECT * FROM product_obligations WHERE obligation_id=? FOR UPDATE`, [input.obligationId]);
  const obligation = obligations[0];
  if (!obligation) throw new Error('The product obligation was not found.');
  const [assignments] = await connection.query<any[]>(`SELECT agent_user_id FROM agent_vendor_accountability_assignments
    WHERE vendor_id=? AND agent_user_id=? AND status='active' ORDER BY assigned_at DESC, assignment_id DESC LIMIT 1`, [obligation.vendor_id, input.targetAgentUserId]);
  if (!assignments.length) throw new Error('The target agent is not the vendor\'s active formal accountable agent.');
  if (String(obligation.accountable_agent_user_id ?? '') === input.targetAgentUserId) {
    const reposted = await postCommissionEntries(connection, input.actorUserId, input.operationId, input.targetAgentUserId, `COM_EARN_CORRECTION:${input.operationId}`);
    await connection.query(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [id(), new Date().toISOString().slice(0, 19).replace('T', ' '), '/api/commission/ownership-correction', 'POST', input.actorUserId, 'success', JSON.stringify({ operation_id: input.operationId, obligation_id: input.obligationId, target_agent_user_id: input.targetAgentUserId, reason: input.reason, already_correct: true })]);
    return { alreadyApplied: true, reversed: 0, reposted };
  }

  const [entries] = await connection.query<any[]>(`SELECT ce.* FROM commission_entries ce
    WHERE ce.obligation_id=? AND ce.entry_type='earned'
      AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)
    FOR UPDATE`, [input.obligationId]);
  let reversed = 0;
  for (const entry of entries) {
    const reversalOperation = `${input.operationId}:reverse:${entry.entry_id}`;
    const [result] = await connection.query<any>(`INSERT IGNORE INTO commission_entries
      (entry_id,operation_id,entry_type,status,obligation_id,product_id,agent_user_id,payment_id,quantity,commission_rate,amount,related_entry_id,reason,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id(), reversalOperation, 'reversal', 'reversed', entry.obligation_id, entry.product_id, entry.agent_user_id, entry.payment_id, entry.quantity, entry.commission_rate, entry.amount, entry.entry_id, `Ownership correction: ${input.reason}`, input.actorUserId]);
    if (result.affectedRows) reversed += 1;
  }
  await connection.query('UPDATE product_obligations SET accountable_agent_user_id=? WHERE obligation_id=?', [input.targetAgentUserId, input.obligationId]);
  const reposted = await postCommissionEntries(connection, input.actorUserId, input.operationId, input.targetAgentUserId, `COM_EARN_CORRECTION:${input.operationId}`);
  await connection.query(`INSERT INTO audit_logs (audit_id,timestamp,path,method,actor,outcome,message) VALUES (?,?,?,?,?,?,?)`, [id(), new Date().toISOString().slice(0, 19).replace('T', ' '), '/api/commission/ownership-correction', 'POST', input.actorUserId, 'success', JSON.stringify({ operation_id: input.operationId, obligation_id: input.obligationId, previous_agent_user_id: obligation.accountable_agent_user_id, target_agent_user_id: input.targetAgentUserId, reversed, reposted, reason: input.reason })]);
  return { alreadyApplied: false, reversed, reposted };
}

export async function getCommissionDashboard(connection: PoolConnection, agentUserId?: string) {
  const preview = await previewCommission(connection, agentUserId);
  const [entries] = await connection.query<any[]>(`SELECT ce.entry_id,ce.entry_type,ce.amount,ce.related_entry_id,ce.agent_user_id,
      COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS current_status,
      COALESCE((SELECT SUM(CASE WHEN a.entry_sign='positive' THEN a.amount ELSE -a.amount END) FROM commission_payment_allocations a WHERE a.entry_id=ce.entry_id),0) AS paid_amount
    FROM commission_entries ce WHERE (? IS NULL OR ce.agent_user_id=?)`, [agentUserId ?? null, agentUserId ?? null]);
  let earned = 0n; let eligible = 0n; let approved = 0n; let paid = 0n; let outstanding = 0n;
  for (const entry of entries) {
    const status = String(entry.current_status); const amount = cents(entry.amount); const paidAmount = cents(entry.paid_amount);
    if (entry.entry_type === 'reversal') {
      earned -= amount;
      const [related] = await connection.query<any[]>(`SELECT COALESCE((SELECT e.to_status FROM commission_entry_state_events e WHERE e.entry_id=ce.entry_id ORDER BY e.created_at DESC,e.event_id DESC LIMIT 1),NULLIF(ce.status,''),'earned') AS status FROM commission_entries ce WHERE ce.entry_id=?`, [entry.related_entry_id]);
      const relatedStatus = String(related[0]?.status ?? '');
      if (relatedStatus === 'eligible') eligible -= amount;
      if (relatedStatus === 'approved' || relatedStatus === 'paid') { approved -= amount; outstanding -= amount; }
      continue;
    }
    earned += amount;
    if (status === 'eligible') eligible += amount;
    if (status === 'approved' || status === 'paid') approved += amount;
    paid += paidAmount > 0n ? paidAmount : 0n;
    if (status === 'approved' || status === 'paid') outstanding += amount - paidAmount > 0n ? amount - paidAmount : 0n;
  }
  const [products] = await connection.query<any[]>(`SELECT ce.product_id,p.product_name,ce.agent_user_id,
      SUM(CASE WHEN ce.entry_type='reversal' THEN -ce.amount ELSE ce.amount END) AS amount
    FROM commission_entries ce JOIN products p ON p.product_id=ce.product_id
    WHERE (? IS NULL OR ce.agent_user_id=?)
    GROUP BY ce.product_id,p.product_name,ce.agent_user_id
    HAVING SUM(CASE WHEN ce.entry_type='reversal' THEN -ce.amount ELSE ce.amount END) <> 0
    ORDER BY p.product_name`, [agentUserId ?? null, agentUserId ?? null]);
  const [agentRows] = await connection.query<any[]>(`SELECT user_id,name FROM app_users WHERE role='agent' AND status='active' AND (? IS NULL OR user_id=?) ORDER BY name`, [agentUserId ?? null, agentUserId ?? null]);
  const agentBreakdown = agentRows.map(agent => {
    let agentEarned=0n, agentEligible=0n, agentApproved=0n, agentPaid=0n, agentOutstanding=0n;
    for (const entry of entries.filter(item => String(item.agent_user_id) === String(agent.user_id))) {
      const status = String(entry.current_status); const amount = cents(entry.amount); const paidAmount = cents(entry.paid_amount);
      if (entry.entry_type === 'reversal') { agentEarned -= amount; if (status === 'eligible') agentEligible -= amount; if (status === 'approved' || status === 'paid') agentApproved -= amount; continue; }
      agentEarned += amount; if (status === 'eligible') agentEligible += amount; if (status === 'approved' || status === 'paid') agentApproved += amount; agentPaid += paidAmount; if (status === 'approved' || status === 'paid') agentOutstanding += amount - paidAmount > 0n ? amount - paidAmount : 0n;
    }
    return { user_id: String(agent.user_id), name: String(agent.name), earned: money(agentEarned), eligible: money(agentEligible), approved: money(agentApproved), paid: money(agentPaid), outstanding: money(agentOutstanding) };
  });
  return { mode: preview.mode, totals: { earned: money(earned), eligible: money(eligible), approved: money(approved), paid: money(paid), outstanding: money(outstanding) }, unresolved: preview.rows.filter(row => row.rate_status !== 'configured'), products, preview: preview.rows, agent_breakdown: agentBreakdown };
}
