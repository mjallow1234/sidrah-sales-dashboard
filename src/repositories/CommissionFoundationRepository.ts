import type { RepositoryDbClient } from './types';
import { BaseRepository } from './BaseRepository';

export type ProductTrackingMode = 'DISABLED' | 'PREPARATION' | 'CAPTURING' | 'SUSPENDED';
export type CommissionManagementMode = 'INACTIVE' | 'PREPARATION' | 'ACTIVE' | 'SUSPENDED';
export type RateSource = 'product_default' | 'agent_override' | 'undefined';
export type RateStatus = 'configured' | 'undefined' | 'ownership_unresolved';

export interface ProductObligationInput {
  obligation_id: string;
  source_operation_id: string;
  source_type: 'visit' | 'supply' | 'opening' | 'adjustment';
  source_visit_id?: string | null;
  source_reference?: string | null;
  vendor_id: string;
  product_id: string;
  supplied_quantity: number;
  chargeable_quantity: number;
  free_quantity: number;
  original_unit_price: string;
  original_chargeable_value: string;
  supplied_at: string;
  accountable_agent_user_id?: string | null;
  rate_snapshot_id?: string | null;
  is_historical?: boolean;
  created_by?: string | null;
}

export interface RateInput {
  rate_id: string;
  product_id: string;
  commission_amount: string;
  effective_from: string;
  effective_to?: string | null;
  status?: 'draft' | 'published' | 'retired';
  configured_by: string;
  configuration_reason: string;
}

export interface OverrideInput extends RateInput {
  override_id: string;
  agent_user_id: string;
}

export interface RateResolution {
  amount: string | null;
  source: RateSource;
  status: RateStatus;
  product_rate_id?: string;
  override_id?: string;
  resolved_at: string;
}

export class CommissionFoundationRepository extends BaseRepository {
  constructor(db: RepositoryDbClient) { super(db); }

  public async createObligation(input: ProductObligationInput): Promise<Record<string, unknown>> {
    await this.execute(
      `INSERT INTO product_obligations
       (obligation_id, source_operation_id, source_type, source_visit_id, source_reference,
        vendor_id, product_id, supplied_quantity, chargeable_quantity, free_quantity,
        original_unit_price, original_chargeable_value, supplied_at, accountable_agent_user_id,
        rate_snapshot_id, is_historical, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.obligation_id, input.source_operation_id, input.source_type, input.source_visit_id ?? null,
        input.source_reference ?? null, input.vendor_id, input.product_id, input.supplied_quantity,
        input.chargeable_quantity, input.free_quantity, input.original_unit_price,
        input.original_chargeable_value, input.supplied_at, input.accountable_agent_user_id ?? null,
        input.rate_snapshot_id ?? null, input.is_historical ? 1 : 0, input.created_by ?? null],
    );
    return this.findObligation(input.obligation_id);
  }

  public async findObligation(id: string): Promise<Record<string, unknown>> {
    return this.executeOne<Record<string, unknown>>('SELECT * FROM product_obligations WHERE obligation_id = ? LIMIT 1', [id]);
  }

  public async findObligationBySource(sourceOperationId: string, forUpdate = false): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>(
      `SELECT * FROM product_obligations WHERE source_operation_id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
      [sourceOperationId],
    );
    return rows[0] ?? null;
  }

  public async createRate(input: RateInput): Promise<void> {
    await this.execute(
      `INSERT INTO product_commission_rates
       (rate_id, product_id, commission_amount, effective_from, effective_to, status, configured_by, configuration_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.rate_id, input.product_id, input.commission_amount, input.effective_from, input.effective_to ?? null,
        input.status ?? 'draft', input.configured_by, input.configuration_reason],
    );
  }

  public async createOverride(input: OverrideInput): Promise<void> {
    await this.execute(
      `INSERT INTO agent_product_commission_overrides
       (override_id, agent_user_id, product_id, commission_amount, effective_from, effective_to, status, configured_by, configuration_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.override_id, input.agent_user_id, input.product_id, input.commission_amount, input.effective_from,
        input.effective_to ?? null, input.status ?? 'draft', input.configured_by, input.configuration_reason],
    );
  }

  public async findRateForUpdate(rateId: string): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>('SELECT * FROM product_commission_rates WHERE rate_id = ? LIMIT 1 FOR UPDATE', [rateId]);
    return rows[0] ?? null;
  }

  public async findOverrideForUpdate(overrideId: string): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>('SELECT * FROM agent_product_commission_overrides WHERE override_id = ? LIMIT 1 FOR UPDATE', [overrideId]);
    return rows[0] ?? null;
  }

  public async updateDraftRate(rateId: string, input: Pick<RateInput, 'product_id' | 'commission_amount' | 'effective_from' | 'effective_to' | 'configuration_reason'>): Promise<void> {
    await this.execute(
      `UPDATE product_commission_rates
       SET product_id=?, commission_amount=?, effective_from=?, effective_to=?, configuration_reason=?
       WHERE rate_id=? AND status='draft'`,
      [input.product_id, input.commission_amount, input.effective_from, input.effective_to ?? null, input.configuration_reason, rateId],
    );
  }

  public async updateDraftOverride(overrideId: string, input: Pick<OverrideInput, 'agent_user_id' | 'product_id' | 'commission_amount' | 'effective_from' | 'effective_to' | 'configuration_reason'>): Promise<void> {
    await this.execute(
      `UPDATE agent_product_commission_overrides
       SET agent_user_id=?, product_id=?, commission_amount=?, effective_from=?, effective_to=?, configuration_reason=?
       WHERE override_id=? AND status='draft'`,
      [input.agent_user_id, input.product_id, input.commission_amount, input.effective_from, input.effective_to ?? null, input.configuration_reason, overrideId],
    );
  }

  public async publishRate(rateId: string, actor: string): Promise<void> {
    const columns = await this.executeMany<{ column_name: string }>(`SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='product_commission_rates' AND COLUMN_NAME='published_by' LIMIT 1`);
    if (columns.length) await this.execute("UPDATE product_commission_rates SET status='published', published_by=?, published_at=CURRENT_TIMESTAMP(6) WHERE rate_id=? AND status='draft'", [actor, rateId]);
    else await this.execute("UPDATE product_commission_rates SET status='published' WHERE rate_id=? AND status='draft'", [rateId]);
  }

  public async publishOverride(overrideId: string, actor: string): Promise<void> {
    const columns = await this.executeMany<{ column_name: string }>(`SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='agent_product_commission_overrides' AND COLUMN_NAME='published_by' LIMIT 1`);
    if (columns.length) await this.execute("UPDATE agent_product_commission_overrides SET status='published', published_by=?, published_at=CURRENT_TIMESTAMP(6) WHERE override_id=? AND status='draft'", [actor, overrideId]);
    else await this.execute("UPDATE agent_product_commission_overrides SET status='published' WHERE override_id=? AND status='draft'", [overrideId]);
  }

  public async supersedeRate(rateId: string, successorId: string, effectiveTo: string): Promise<void> {
    const columns = await this.executeMany<{ column_name: string }>(`SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='product_commission_rates' AND COLUMN_NAME='superseded_by' LIMIT 1`);
    if (columns.length) await this.execute("UPDATE product_commission_rates SET effective_to=?, status='retired', superseded_by=?, superseded_at=CURRENT_TIMESTAMP(6) WHERE rate_id=? AND status='published'", [effectiveTo, successorId, rateId]);
    else await this.execute("UPDATE product_commission_rates SET effective_to=?, status='retired' WHERE rate_id=? AND status='published'", [effectiveTo, rateId]);
  }

  public async supersedeOverride(overrideId: string, successorId: string, effectiveTo: string): Promise<void> {
    const columns = await this.executeMany<{ column_name: string }>(`SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='agent_product_commission_overrides' AND COLUMN_NAME='superseded_by' LIMIT 1`);
    if (columns.length) await this.execute("UPDATE agent_product_commission_overrides SET effective_to=?, status='retired', superseded_by=?, superseded_at=CURRENT_TIMESTAMP(6) WHERE override_id=? AND status='published'", [effectiveTo, successorId, overrideId]);
    else await this.execute("UPDATE agent_product_commission_overrides SET effective_to=?, status='retired' WHERE override_id=? AND status='published'", [effectiveTo, overrideId]);
  }

  public async findPublishedRatePeriods(productId: string, agentUserId?: string): Promise<Array<{ id: string; effective_from: string; effective_to: string | null }>> {
    if (agentUserId) {
      return this.executeMany<Array<{ id: string; effective_from: string; effective_to: string | null }>[number]>(
        `SELECT override_id AS id,
                DATE_FORMAT(effective_from, '%Y-%m-%d %H:%i:%s.%f') AS effective_from,
                DATE_FORMAT(effective_to, '%Y-%m-%d %H:%i:%s.%f') AS effective_to
         FROM agent_product_commission_overrides
         WHERE agent_user_id = ? AND product_id = ? AND status = 'published' FOR UPDATE`, [agentUserId, productId],
      );
    }
    return this.executeMany<Array<{ id: string; effective_from: string; effective_to: string | null }>[number]>(
      `SELECT rate_id AS id,
              DATE_FORMAT(effective_from, '%Y-%m-%d %H:%i:%s.%f') AS effective_from,
              DATE_FORMAT(effective_to, '%Y-%m-%d %H:%i:%s.%f') AS effective_to
       FROM product_commission_rates WHERE product_id = ? AND status = 'published' FOR UPDATE`, [productId],
    );
  }

  public async findApplicableRate(productId: string, at: string): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>(
      `SELECT * FROM product_commission_rates
       WHERE product_id = ? AND status = 'published' AND effective_from <= ?
         AND (effective_to IS NULL OR effective_to > ?)
       ORDER BY effective_from DESC, rate_id DESC LIMIT 1`, [productId, at, at],
    );
    return rows[0] ?? null;
  }

  public async findApplicableOverride(agentUserId: string, productId: string, at: string): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>(
      `SELECT * FROM agent_product_commission_overrides
       WHERE agent_user_id = ? AND product_id = ? AND status = 'published' AND effective_from <= ?
         AND (effective_to IS NULL OR effective_to > ?)
       ORDER BY effective_from DESC, override_id DESC LIMIT 1`, [agentUserId, productId, at, at],
    );
    return rows[0] ?? null;
  }

  public async createRateSnapshot(input: { snapshot_id: string; obligation_id?: string | null; product_id: string; accountable_agent_user_id?: string | null; resolved_amount?: string | null; rate_source: RateSource; rate_status: RateStatus; product_rate_id?: string | null; override_id?: string | null; applicable_at: string }): Promise<void> {
    await this.execute(
      `INSERT INTO commission_rate_snapshots
       (snapshot_id, obligation_id, product_id, accountable_agent_user_id, resolved_amount, rate_source,
        rate_status, product_rate_id, override_id, applicable_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.snapshot_id, input.obligation_id ?? null, input.product_id, input.accountable_agent_user_id ?? null,
        input.resolved_amount ?? null, input.rate_source, input.rate_status, input.product_rate_id ?? null,
        input.override_id ?? null, input.applicable_at],
    );
  }

  public async initializeActivationStates(): Promise<void> {
    await this.execute(
      `INSERT INTO commission_activation_states (system_id, current_mode)
       VALUES ('product_tracking', 'DISABLED'), ('commission_management', 'INACTIVE')
       ON DUPLICATE KEY UPDATE system_id = system_id`,
    );
  }

  public async getActivationState(systemId: 'product_tracking' | 'commission_management', forUpdate = false): Promise<Record<string, unknown> | null> {
    const rows = await this.executeMany<Record<string, unknown>>(
      `SELECT * FROM commission_activation_states WHERE system_id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
      [systemId],
    );
    return rows[0] ?? null;
  }
}
