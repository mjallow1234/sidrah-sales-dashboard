import type { PoolConnection } from 'mysql2/promise';
import { BaseRepository } from './BaseRepository';

export interface ReturnableSchemeRule {
  rule_id: string;
  scheme_version_id: string;
  scheme_id: string;
  scheme_name: string;
  description: string | null;
  issued_item_name: string;
  returned_item_name: string;
  issued_quantity_unit: string;
  returned_quantity_unit: string;
  quantity_precision: number;
  product_id: string;
  product_name: string;
  sku: string;
  obligation_numerator: string | number;
  product_quantity_denominator: string | number;
}

export interface ReturnableManagementOverviewScheme {
  scheme_id: string;
  scheme_name: string;
  returned_item_name: string;
  returned_quantity_unit: string;
  quantity_precision: number;
  issued_quantity: string | null;
  returned_quantity: string | null;
  outstanding_quantity: string;
  vendors_with_outstanding: number;
  measurement_versions_consistent: boolean;
  ledger_reconciles: boolean;
}

export class ReturnableItemsRepository extends BaseRepository {
  constructor(db: PoolConnection | any) {
    super(db);
  }

  public async listSchemes(includeInactive = false): Promise<any[]> {
    const [rows] = await this.execute<any[]>(
      `SELECT s.scheme_id, s.is_active, s.created_at, v.scheme_version_id, v.version_number,
              v.scheme_name, v.description, v.issued_item_name, v.returned_item_name,
              v.issued_quantity_unit, v.returned_quantity_unit, v.quantity_precision,
              v.version_status, v.effective_from, v.effective_to,
               r.rule_id, r.product_id, p.product_name, p.sku,
               r.obligation_numerator, r.product_quantity_denominator,
               c.cutoff_at AS accounting_cutoff_at, lc.scheme_id AS legacy_compatibility_scheme_id
       FROM returnable_schemes s
       LEFT JOIN returnable_scheme_versions v ON v.scheme_id = s.scheme_id
         AND v.version_status = 'published' AND v.effective_to IS NULL
       LEFT JOIN returnable_scheme_product_rules r ON r.scheme_version_id = v.scheme_version_id
       LEFT JOIN products p ON p.product_id = r.product_id
        LEFT JOIN returnable_accounting_cutovers c ON c.scheme_id = s.scheme_id
        LEFT JOIN returnable_legacy_scheme_config lc ON lc.config_id = 1
       ${includeInactive ? '' : 'WHERE s.is_active = 1'}
       ORDER BY s.scheme_id, r.product_id`,
    );
    const grouped = new Map<string, any>();
    for (const row of rows) {
      let scheme = grouped.get(String(row.scheme_id));
      if (!scheme) {
        scheme = {
          scheme_id: String(row.scheme_id),
          is_active: Boolean(row.is_active),
          has_accounting_cutover: Boolean(row.accounting_cutoff_at),
          legacy_compatibility: row.legacy_compatibility_scheme_id != null && String(row.legacy_compatibility_scheme_id) === String(row.scheme_id),
          current_version: row.scheme_version_id ? {
            scheme_version_id: String(row.scheme_version_id),
            version_number: Number(row.version_number),
            scheme_name: String(row.scheme_name),
            description: row.description == null ? null : String(row.description),
            issued_item_name: String(row.issued_item_name),
            returned_item_name: String(row.returned_item_name),
            issued_quantity_unit: String(row.issued_quantity_unit),
            returned_quantity_unit: String(row.returned_quantity_unit),
            quantity_precision: Number(row.quantity_precision),
            effective_from: row.effective_from,
            effective_to: row.effective_to,
            rules: [],
          } : null,
        };
        grouped.set(String(row.scheme_id), scheme);
      }
      if (row.rule_id && scheme.current_version) {
        scheme.current_version.rules.push({
          rule_id: String(row.rule_id), product_id: String(row.product_id),
          product_name: String(row.product_name), sku: String(row.sku),
          obligation_numerator: String(row.obligation_numerator),
          product_quantity_denominator: String(row.product_quantity_denominator),
        });
      }
    }
    return [...grouped.values()];
  }

  public async listAccounts(options: { admin: boolean; query?: string; schemeId?: string; page: number; pageSize: number }): Promise<{ items: any[]; total: number }> {
    const where: string[] = [];
    const params: Record<string, unknown> = {};
    if (options.query?.trim()) {
      where.push('(v.vendor_name LIKE :q OR v.vendor_id LIKE :q OR v.secondary_vendor_id LIKE :q)');
      params.q = `%${options.query.trim()}%`;
    }
    if (options.schemeId) {
      where.push('s.scheme_id = :scheme_id');
      params.scheme_id = options.schemeId;
    }
      where.push('COALESCE(a.current_balance, 0) > 0');
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const source = `FROM vendors v
      JOIN returnable_schemes s ON 1 = 1
      JOIN returnable_scheme_versions sv ON sv.scheme_id = s.scheme_id
        AND sv.version_status = 'published' AND sv.effective_to IS NULL
      LEFT JOIN returnable_vendor_accounts a ON a.vendor_id = v.vendor_id AND a.scheme_id = s.scheme_id`;
    const [rows] = await this.execute<any[]>(
      `SELECT v.vendor_id, v.secondary_vendor_id, v.vendor_name, v.location,
              s.scheme_id, sv.scheme_name, sv.returned_item_name, sv.returned_quantity_unit, sv.quantity_precision,
              COALESCE(a.current_balance, 0) AS current_balance,
              COALESCE(a.last_transaction_at, s.created_at) AS updated_at
       ${source} ${clause}
       ORDER BY current_balance DESC, v.vendor_name ASC
       LIMIT :limit OFFSET :offset`,
      // MySQL 8 rejects mysql2's DOUBLE encoding for bound LIMIT/OFFSET values
      // with ER_WRONG_ARGUMENTS. Bind the already-validated integers as decimal
      // strings; the prepared statement still handles them as numeric limits.
      { ...params, limit: String(options.pageSize), offset: String((options.page - 1) * options.pageSize) },
    );
    const [countRows] = await this.execute<any[]>(`SELECT COUNT(*) AS total ${source} ${clause}`, params);
    return { items: rows, total: Number(countRows[0]?.total ?? 0) };
  }

  public async getManagementOverview(): Promise<{ vendors_with_outstanding: number; schemes: ReturnableManagementOverviewScheme[] }> {
    const [rows] = await this.execute<any[]>(
      `WITH RECURSIVE correction_roots (transaction_id, root_type) AS (
         SELECT transaction_id, CAST(transaction_type AS CHAR(32))
         FROM returnable_ledger_transactions
         WHERE transaction_type <> 'correction'
         UNION ALL
         SELECT correction.transaction_id, roots.root_type
         FROM returnable_ledger_transactions correction
         JOIN correction_roots roots ON roots.transaction_id = correction.related_transaction_id
         WHERE correction.transaction_type = 'correction'
       ), ledger_totals AS (
         SELECT t.scheme_id,
                COALESCE(SUM(CASE
                  WHEN t.transaction_type IN ('receipt', 'historical_receipt') THEN 0
                  WHEN t.transaction_type = 'correction' AND roots.root_type IN ('receipt', 'historical_receipt') THEN 0
                  ELSE t.quantity_delta
                END), 0) AS issued_quantity,
                COALESCE(SUM(CASE
                  WHEN t.transaction_type IN ('receipt', 'historical_receipt') THEN t.applied_quantity
                  WHEN t.transaction_type = 'correction' AND roots.root_type IN ('receipt', 'historical_receipt') THEN -t.quantity_delta
                  ELSE 0
                END), 0) AS returned_quantity,
                COALESCE(SUM(t.quantity_delta), 0) AS ledger_balance
         FROM returnable_ledger_transactions t
         LEFT JOIN correction_roots roots ON roots.transaction_id = t.transaction_id
         GROUP BY t.scheme_id
       ), account_totals AS (
         SELECT scheme_id, COALESCE(SUM(current_balance), 0) AS outstanding_quantity,
                COUNT(DISTINCT CASE WHEN current_balance > 0 THEN vendor_id END) AS vendors_with_outstanding
         FROM returnable_vendor_accounts
         GROUP BY scheme_id
       ), version_profiles AS (
         SELECT scheme_id,
                COUNT(DISTINCT CONCAT(
                  CHAR_LENGTH(COALESCE(returned_item_name, '')), ':', COALESCE(returned_item_name, ''), ':',
                  CHAR_LENGTH(COALESCE(returned_quantity_unit, '')), ':', COALESCE(returned_quantity_unit, '')
                )) AS measurement_versions
         FROM returnable_scheme_versions
         WHERE version_status IN ('published', 'retired')
         GROUP BY scheme_id
       ), overall_vendor_count AS (
         SELECT COUNT(DISTINCT vendor_id) AS vendors_with_outstanding
         FROM returnable_vendor_accounts
         WHERE current_balance > 0
       )
       SELECT s.scheme_id,
              COALESCE(current_version.scheme_name, 'Unconfigured scheme') AS scheme_name,
              COALESCE(current_version.returned_item_name, '') AS returned_item_name,
              COALESCE(current_version.returned_quantity_unit, '') AS returned_quantity_unit,
              COALESCE(current_version.quantity_precision, 0) AS quantity_precision,
              CASE WHEN COALESCE(profiles.measurement_versions, 0) = 1 THEN CAST(COALESCE(ledger.issued_quantity, 0) AS CHAR) ELSE NULL END AS issued_quantity,
              CASE WHEN COALESCE(profiles.measurement_versions, 0) = 1 THEN CAST(COALESCE(ledger.returned_quantity, 0) AS CHAR) ELSE NULL END AS returned_quantity,
              CAST(COALESCE(accounts.outstanding_quantity, 0) AS CHAR) AS outstanding_quantity,
              COALESCE(accounts.vendors_with_outstanding, 0) AS vendors_with_outstanding,
              COALESCE(profiles.measurement_versions, 0) = 1 AS measurement_versions_consistent,
              COALESCE(accounts.outstanding_quantity, 0) = COALESCE(ledger.ledger_balance, 0) AS ledger_reconciles,
              overall.vendors_with_outstanding AS overall_vendors_with_outstanding
       FROM returnable_schemes s
       LEFT JOIN returnable_scheme_versions current_version
         ON current_version.scheme_version_id = (
           SELECT v.scheme_version_id FROM returnable_scheme_versions v
           WHERE v.scheme_id = s.scheme_id AND v.version_status = 'published'
           ORDER BY v.version_number DESC LIMIT 1
         )
       LEFT JOIN ledger_totals ledger ON ledger.scheme_id = s.scheme_id
       LEFT JOIN account_totals accounts ON accounts.scheme_id = s.scheme_id
       LEFT JOIN version_profiles profiles ON profiles.scheme_id = s.scheme_id
       CROSS JOIN overall_vendor_count overall
       ORDER BY scheme_name, s.scheme_id`,
    );
    return {
      vendors_with_outstanding: Number(rows[0]?.overall_vendors_with_outstanding ?? 0),
      schemes: rows.map((row) => ({
        scheme_id: String(row.scheme_id), scheme_name: String(row.scheme_name),
        returned_item_name: String(row.returned_item_name), returned_quantity_unit: String(row.returned_quantity_unit),
        quantity_precision: Number(row.quantity_precision),
        issued_quantity: row.issued_quantity == null ? null : String(row.issued_quantity),
        returned_quantity: row.returned_quantity == null ? null : String(row.returned_quantity),
        outstanding_quantity: String(row.outstanding_quantity),
        vendors_with_outstanding: Number(row.vendors_with_outstanding),
        measurement_versions_consistent: Boolean(row.measurement_versions_consistent),
        ledger_reconciles: Boolean(row.ledger_reconciles),
      })),
    };
  }

  public async listTransactions(vendorId: string, schemeId: string, page: number, pageSize: number): Promise<{ items: any[]; total: number }> {
    const [items] = await this.execute<any[]>(
      `SELECT t.*, v.scheme_name, p.product_name, COALESCE(u.name, u.username) AS actor_name,
              related.transaction_type AS related_transaction_type,
              related.source_quantity AS related_source_quantity,
              related.actual_received_quantity AS related_actual_received_quantity,
              CASE WHEN t.transaction_type IN ('obligation','historical_obligation','receipt','historical_receipt')
                   AND EXISTS (SELECT 1 FROM returnable_ledger_transactions c
                               WHERE c.related_transaction_id = t.transaction_id AND c.transaction_type = 'correction')
                   THEN 1 ELSE 0 END AS has_correction,
              CASE WHEN t.transaction_type IN ('obligation','historical_obligation')
                   AND EXISTS (SELECT 1 FROM returnable_ledger_transactions r
                               WHERE r.related_transaction_id = t.transaction_id AND r.transaction_type = 'reversal')
                   THEN 1 ELSE 0 END AS has_reversal
       FROM returnable_ledger_transactions t
       LEFT JOIN returnable_scheme_versions v ON v.scheme_version_id = t.scheme_version_id
       LEFT JOIN products p ON p.product_id = t.source_product_id
       LEFT JOIN app_users u ON u.user_id = t.actor_user_id
       LEFT JOIN returnable_ledger_transactions related ON related.transaction_id = t.related_transaction_id
       WHERE t.vendor_id = :vendor_id AND t.scheme_id = :scheme_id
       ORDER BY t.occurred_at DESC, t.transaction_id DESC
       LIMIT :limit OFFSET :offset`,
      { vendor_id: vendorId, scheme_id: schemeId, limit: String(pageSize), offset: String((page - 1) * pageSize) },
    );
    const [count] = await this.execute<any[]>(
      'SELECT COUNT(*) AS total FROM returnable_ledger_transactions WHERE vendor_id = :vendor_id AND scheme_id = :scheme_id',
      { vendor_id: vendorId, scheme_id: schemeId },
    );
    return { items, total: Number(count[0]?.total ?? 0) };
  }

  public async getLedgerBalance(vendorId: string, schemeId: string): Promise<string> {
    const [rows] = await this.execute<any[]>(
      'SELECT COALESCE(SUM(quantity_delta), 0) AS ledger_balance FROM returnable_ledger_transactions WHERE vendor_id = :vendor_id AND scheme_id = :scheme_id',
      { vendor_id: vendorId, scheme_id: schemeId },
    );
    return String(rows[0]?.ledger_balance ?? '0');
  }
}
