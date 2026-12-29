import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { getPool, transaction } from '@/lib/db';
import { isAdminRole, type AppUserRole } from '@/lib/authorization';
import { CommissionFoundationRepository, type CommissionManagementMode, type ProductTrackingMode, type RateResolution, type ProductObligationInput, type RateInput, type OverrideInput } from '@/repositories/CommissionFoundationRepository';
import type { RepositoryDbClient } from '@/repositories/types';

export class CommissionFoundationError extends Error { constructor(public readonly statusCode: number, message: string) { super(message); } }
const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const money = (value: unknown, field: string): string => {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new CommissionFoundationError(400, `${field} must be a non-negative DECIMAL(18,2) value.`);
  return Number(text) === 0 ? '0.00' : text.includes('.') ? `${text.split('.')[0]}.${text.split('.')[1].padEnd(2, '0')}` : `${text}.00`;
};
const cents = (value: string): bigint => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const timestamp = (value: unknown, field: string): string => {
  const text = value instanceof Date
    ? value.toISOString().slice(0, 19)
    : String(value ?? '').trim();
  const mysql = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/);
  if (mysql) return `${mysql[1]} ${mysql[2]}:${mysql[3] ?? '00'}${mysql[4] ? `.${mysql[4].padEnd(6, '0')}` : ''}`;
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/);
  if (iso) return `${iso[1]} ${iso[2]}${iso[3] ? `.${iso[3].padEnd(6, '0')}` : ''}`;
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 19).replace('T', ' ');
  throw new CommissionFoundationError(400, `${field} must be a MySQL datetime.`);
};
const positiveInteger = (value: unknown, field: string): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new CommissionFoundationError(400, `${field} must be a non-negative integer.`);
  return parsed;
};
const adminOnly = (role?: AppUserRole) => { if (!isAdminRole(role)) throw new CommissionFoundationError(403, 'Only administrators can manage commission foundation configuration.'); };

function assertQuantities(input: ProductObligationInput): void {
  if (input.supplied_quantity !== input.chargeable_quantity + input.free_quantity) throw new CommissionFoundationError(400, 'Supplied, chargeable and free quantities must reconcile.');
  const expected = cents(input.original_unit_price) * BigInt(input.chargeable_quantity);
  if (cents(input.original_chargeable_value) !== expected) throw new CommissionFoundationError(400, 'Original chargeable value must equal original unit price multiplied by chargeable quantity.');
}

function assertIdempotentObligation(existing: Record<string, unknown>, input: ProductObligationInput): void {
  const matches = String(existing.vendor_id) === input.vendor_id
    && String(existing.product_id) === input.product_id
    && String(existing.source_type) === input.source_type
    && Number(existing.supplied_quantity) === input.supplied_quantity
    && Number(existing.chargeable_quantity) === input.chargeable_quantity
    && Number(existing.free_quantity) === input.free_quantity
    && String(existing.original_unit_price) === input.original_unit_price
    && String(existing.original_chargeable_value) === input.original_chargeable_value;
  if (!matches) throw new CommissionFoundationError(409, 'The source operation was already recorded with different obligation data.');
}

export async function createFoundationObligation(input: ProductObligationInput): Promise<Record<string, unknown>> {
  const normalized = { ...input, supplied_quantity: positiveInteger(input.supplied_quantity, 'supplied_quantity'), chargeable_quantity: positiveInteger(input.chargeable_quantity, 'chargeable_quantity'), free_quantity: positiveInteger(input.free_quantity, 'free_quantity'), original_unit_price: money(input.original_unit_price, 'original_unit_price'), original_chargeable_value: money(input.original_chargeable_value, 'original_chargeable_value'), supplied_at: timestamp(input.supplied_at, 'supplied_at') };
  assertQuantities(normalized);
  return transaction(async connection => {
    const repo = new CommissionFoundationRepository(connection);
    const existing = await repo.findObligationBySource(normalized.source_operation_id, true);
    if (existing) { assertIdempotentObligation(existing, normalized); return existing; }
    return repo.createObligation(normalized);
  });
}

async function lockRateScope(connection: PoolConnection, productId: string, agentId?: string): Promise<void> {
  await connection.execute('SELECT product_id FROM products WHERE product_id = ? LIMIT 1 FOR UPDATE', [productId]);
  if (agentId) await connection.execute('SELECT user_id FROM app_users WHERE user_id = ? LIMIT 1 FOR UPDATE', [agentId]);
}
async function assertNotBackdated(connection: PoolConnection, effectiveFrom: string, label: string): Promise<void> {
  const [rows] = await connection.execute<any[]>(
    "SELECT DATE_FORMAT(CURRENT_TIMESTAMP(6), '%Y-%m-%d %H:%i:%s.%f') AS database_now",
  );
  if (effectiveFrom < String(rows[0].database_now)) throw new CommissionFoundationError(400, `Normal ${label} cannot be backdated.`);
}
function validateWindow(from: string, to?: string | null): void { if (to && timestamp(to, 'effective_to') <= timestamp(from, 'effective_from')) throw new CommissionFoundationError(400, 'effective_to must be after effective_from.'); }
async function assertNoOverlap(repo: CommissionFoundationRepository, input: RateInput | OverrideInput): Promise<void> {
  const rows = await repo.findPublishedRatePeriods(input.product_id, 'agent_user_id' in input ? input.agent_user_id : undefined);
  const from = timestamp(input.effective_from, 'effective_from'); const to = input.effective_to ? timestamp(input.effective_to, 'effective_to') : null;
  if (rows.some((row: any) => String(row.id) !== String((input as any).rate_id ?? (input as any).override_id) && from < String(row.effective_to ?? '9999-12-31 23:59:59.999999') && String(row.effective_from) < String(to ?? '9999-12-31 23:59:59.999999'))) throw new CommissionFoundationError(409, 'The effective period overlaps an existing published rate.');
}

export async function createProductCommissionRate(input: RateInput, role?: AppUserRole): Promise<void> { adminOnly(role); const normalized = { ...input, commission_amount: money(input.commission_amount, 'commission_amount'), effective_from: timestamp(input.effective_from, 'effective_from'), effective_to: input.effective_to ? timestamp(input.effective_to, 'effective_to') : null }; validateWindow(normalized.effective_from, normalized.effective_to); await transaction(async connection => { await lockRateScope(connection, normalized.product_id); if (normalized.status === 'published') await assertNotBackdated(connection, normalized.effective_from, 'commission rates'); const repo = new CommissionFoundationRepository(connection); if (normalized.status === 'published') await assertNoOverlap(repo, normalized); await repo.createRate(normalized); }); }
export async function createAgentProductOverride(input: OverrideInput, role?: AppUserRole): Promise<void> { adminOnly(role); const normalized = { ...input, commission_amount: money(input.commission_amount, 'commission_amount'), effective_from: timestamp(input.effective_from, 'effective_from'), effective_to: input.effective_to ? timestamp(input.effective_to, 'effective_to') : null }; validateWindow(normalized.effective_from, normalized.effective_to); await transaction(async connection => { await lockRateScope(connection, normalized.product_id, normalized.agent_user_id); if (normalized.status === 'published') await assertNotBackdated(connection, normalized.effective_from, 'commission overrides'); const repo = new CommissionFoundationRepository(connection); if (normalized.status === 'published') await assertNoOverlap(repo, normalized); await repo.createOverride(normalized); }); }

type DraftRateUpdate = { id: string; rateType: 'product_default' | 'agent_override'; productId: string; agentUserId?: string | null; commissionAmount: string; effectiveFrom: string; effectiveTo?: string | null; reason: string };

async function normalizeDraftUpdate(input: DraftRateUpdate) {
  const normalized = { ...input, commissionAmount: money(input.commissionAmount, 'commission_amount'), effectiveFrom: timestamp(input.effectiveFrom, 'effective_from'), effectiveTo: input.effectiveTo ? timestamp(input.effectiveTo, 'effective_to') : null };
  if (!normalized.reason.trim() || normalized.reason.trim().length < 3) throw new CommissionFoundationError(400, 'configuration_reason must be at least 3 characters.');
  validateWindow(normalized.effectiveFrom, normalized.effectiveTo);
  return normalized;
}

export async function updateDraftCommissionRate(input: DraftRateUpdate, role?: AppUserRole): Promise<void> {
  adminOnly(role);
  const normalized = await normalizeDraftUpdate(input);
  await transaction(async connection => {
    const repo = new CommissionFoundationRepository(connection);
    const existing = input.rateType === 'agent_override' ? await repo.findOverrideForUpdate(input.id) : await repo.findRateForUpdate(input.id);
    if (!existing) throw new CommissionFoundationError(404, 'Draft commission rate not found.');
    if (String(existing.status) !== 'draft') throw new CommissionFoundationError(409, 'Only draft commission rates can be edited.');
    const agentId = input.rateType === 'agent_override' ? String(input.agentUserId ?? existing.agent_user_id ?? '') : undefined;
    if (input.rateType === 'agent_override' && !agentId) throw new CommissionFoundationError(400, 'An agent override requires an agent.');
    await lockRateScope(connection, normalized.productId, agentId);
    if (input.rateType === 'agent_override') await repo.updateDraftOverride(input.id, { agent_user_id: agentId!, product_id: normalized.productId, commission_amount: normalized.commissionAmount, effective_from: normalized.effectiveFrom, effective_to: normalized.effectiveTo, configuration_reason: normalized.reason.trim() });
    else await repo.updateDraftRate(input.id, { product_id: normalized.productId, commission_amount: normalized.commissionAmount, effective_from: normalized.effectiveFrom, effective_to: normalized.effectiveTo, configuration_reason: normalized.reason.trim() });
  });
}

export async function publishDraftCommissionRate(input: { id: string; rateType: 'product_default' | 'agent_override'; actor: string }, role?: AppUserRole): Promise<void> {
  adminOnly(role);
  await transaction(async connection => {
    const repo = new CommissionFoundationRepository(connection);
    const existing = input.rateType === 'agent_override' ? await repo.findOverrideForUpdate(input.id) : await repo.findRateForUpdate(input.id);
    if (!existing) throw new CommissionFoundationError(404, 'Draft commission rate not found.');
    if (String(existing.status) !== 'draft') throw new CommissionFoundationError(409, 'Only draft commission rates can be published.');
    const effectiveFrom = String(existing.effective_from);
    const effectiveTo = existing.effective_to == null ? null : String(existing.effective_to);
    const productId = String(existing.product_id);
    const agentId = input.rateType === 'agent_override' ? String(existing.agent_user_id) : undefined;
    await lockRateScope(connection, productId, agentId);
    await assertNotBackdated(connection, effectiveFrom, input.rateType === 'agent_override' ? 'commission overrides' : 'commission rates');
    const publishedPeriods = await repo.findPublishedRatePeriods(productId, input.rateType === 'agent_override' ? agentId : undefined);
    for (const period of publishedPeriods) {
      if (String(period.id) === input.id) continue;
      const overlaps = effectiveFrom < String(period.effective_to ?? '9999-12-31 23:59:59.999999') && String(period.effective_from) < String(effectiveTo ?? '9999-12-31 23:59:59.999999');
      if (overlaps) {
        if (String(period.effective_from) >= effectiveFrom) throw new CommissionFoundationError(409, 'The published rate has an overlapping or later effective period.');
        if (input.rateType === 'agent_override') await repo.supersedeOverride(String(period.id), input.id, effectiveFrom);
        else await repo.supersedeRate(String(period.id), input.id, effectiveFrom);
      }
    }
    if (input.rateType === 'agent_override') await repo.publishOverride(input.id, input.actor);
    else await repo.publishRate(input.id, input.actor);
  });
}

export async function resolveCommissionRate(input: { productId: string; accountableAgentUserId?: string | null; applicableAt: string }, db: RepositoryDbClient = getPool()): Promise<RateResolution> {
  const applicableAt = timestamp(input.applicableAt, 'applicableAt');
  const repo = new CommissionFoundationRepository(db);
  if (input.accountableAgentUserId) { const override = await repo.findApplicableOverride(input.accountableAgentUserId, input.productId, applicableAt); if (override) return { amount: String(override.commission_amount), source: 'agent_override', status: 'configured', override_id: String(override.override_id), resolved_at: applicableAt }; }
  const product = await repo.findApplicableRate(input.productId, applicableAt);
  if (product) return { amount: String(product.commission_amount), source: 'product_default', status: 'configured', product_rate_id: String(product.rate_id), resolved_at: applicableAt };
  return { amount: null, source: 'undefined', status: input.accountableAgentUserId ? 'undefined' : 'ownership_unresolved', resolved_at: applicableAt };
}

export function validateActivationTransition(system: 'product_tracking' | 'commission_management', from: ProductTrackingMode | CommissionManagementMode, to: ProductTrackingMode | CommissionManagementMode): boolean {
  if (system === 'product_tracking') return (from === 'DISABLED' && to === 'PREPARATION') || (from === 'PREPARATION' && to === 'CAPTURING') || (from === 'CAPTURING' && to === 'SUSPENDED') || (from === 'SUSPENDED' && to === 'CAPTURING') || (from === 'PREPARATION' && to === 'DISABLED');
  return (from === 'INACTIVE' && to === 'PREPARATION') || (from === 'PREPARATION' && to === 'ACTIVE') || (from === 'ACTIVE' && to === 'SUSPENDED') || (from === 'SUSPENDED' && to === 'ACTIVE') || (from === 'PREPARATION' && to === 'INACTIVE');
}

export async function initializeCommissionFoundationStates(): Promise<void> { await transaction(async connection => new CommissionFoundationRepository(connection).initializeActivationStates()); }
