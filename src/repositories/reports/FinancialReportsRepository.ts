import type { RepositoryDbClient } from '../types';
import { BaseRepository } from '../BaseRepository';

export interface ReportDateRange { startDate: string; endDate: string; }
export interface PageRequest { page: number; pageSize: number; }
export interface SupplyReportFilters extends ReportDateRange, PageRequest { productId?: string; vendorId?: string; salesRepId?: string; search?: string; }
export interface BalanceReportFilters extends PageRequest { search?: string; }
export interface ExpenseReportFilters extends ReportDateRange, PageRequest { categoryId?: string; }

function pageResult<T>(items: T[], totalCount: unknown, page: number, pageSize: number) {
  return { items, totalCount: Number(totalCount ?? 0), page, pageSize };
}

// mysql2 sends JavaScript Number bindings as DOUBLE. MySQL's prepared-statement
// LIMIT parameters require an integer-compatible value; bind validated decimal
// strings so they are transmitted and coerced as exact integers instead.
function sqlPageParams(page: number, pageSize: number) {
  return {
    limit: String(pageSize),
    offset: String((page - 1) * pageSize),
  };
}

export class FinancialReportsRepository extends BaseRepository {
  constructor(db: RepositoryDbClient) { super(db); }

  private supplyWhere(filters: SupplyReportFilters, params: Record<string, unknown>, includeReversed = false) {
    const clauses = [
      'vl.date >= :startDate', 'vl.date <= :endDate', 'vl.stock_added > 0',
      ...(includeReversed ? [] : ['COALESCE(vl.is_reversed, 0) = 0']),
    ];
    params.startDate = filters.startDate;
    params.endDate = filters.endDate;
    if (filters.productId) { clauses.push('vl.product_id = :productId'); params.productId = filters.productId; }
    if (filters.vendorId) { clauses.push('vl.vendor_id = :vendorId'); params.vendorId = filters.vendorId; }
    if (filters.salesRepId === '__unassigned__') clauses.push('vl.sales_rep_id IS NULL');
    else if (filters.salesRepId) { clauses.push('vl.sales_rep_id = :salesRepId'); params.salesRepId = filters.salesRepId; }
    return clauses.join(' AND ');
  }

  async getSupplyReport(filters: SupplyReportFilters) {
    const params: Record<string, unknown> = {};
    const where = this.supplyWhere(filters, params);
    const reversedParams: Record<string, unknown> = {};
    const reversedWhere = this.supplyWhere(filters, reversedParams, true) + ' AND COALESCE(vl.is_reversed, 0) = 1';
    // A stored Visit or approved one-time valuation snapshot wins. The linked
    // catalogue is only a temporary fallback for legacy rows that still await
    // that approved snapshot; product price edits are blocked while such rows
    // remain unresolved, preventing future report restatement.
    const effectiveUnitPrice = `CASE
      WHEN valuation.visit_id IS NOT NULL THEN CASE WHEN valuation.valuation_status = 'valued' THEN valuation.unit_price ELSE NULL END
      WHEN vl.unit_price > 0 THEN vl.unit_price
      WHEN p.default_unit_price > 0 THEN p.default_unit_price
      ELSE NULL END`;
    const priceAvailable = `p.product_id IS NOT NULL AND (${effectiveUnitPrice}) IS NOT NULL AND (${effectiveUnitPrice}) > 0`;
    const suppliedValue = `CASE WHEN ${priceAvailable} THEN vl.stock_added * (${effectiveUnitPrice}) ELSE 0 END`;
    const unvaluedQuantity = `CASE WHEN ${priceAvailable} THEN 0 ELSE vl.stock_added END`;
    const pendingSnapshot = 'valuation.visit_id IS NULL AND COALESCE(vl.unit_price, 0) <= 0 AND p.product_id IS NOT NULL AND p.default_unit_price > 0';
    const pendingSnapshotQuantity = `CASE WHEN ${pendingSnapshot} THEN vl.stock_added ELSE 0 END`;
    const valueJoins = `LEFT JOIN products p ON p.product_id = vl.product_id
       LEFT JOIN visit_price_valuation_snapshots valuation ON valuation.visit_id = vl.visit_id
         AND NOT EXISTS (
           SELECT 1 FROM visit_price_valuation_snapshots newer
           WHERE newer.visit_id = valuation.visit_id AND newer.snapshot_version > valuation.snapshot_version
         )`;
    const detailJoins = `${valueJoins}
       LEFT JOIN vendors v ON v.vendor_id = vl.vendor_id
       LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id
       LEFT JOIN app_users actor ON actor.user_id = vl.created_by
       LEFT JOIN app_users reverser ON reverser.user_id = vl.reversed_by`;
    const detailSearchClause = filters.search
      ? `(CAST(vl.visit_id AS CHAR) LIKE :detailSearch OR DATE_FORMAT(vl.date, '%Y-%m-%d') LIKE :detailSearch
          OR CAST(vl.vendor_id AS CHAR) LIKE :detailSearch OR v.vendor_name LIKE :detailSearch
          OR CAST(vl.product_id AS CHAR) LIKE :detailSearch OR p.product_name LIKE :detailSearch
          OR CAST(vl.sales_rep_id AS CHAR) LIKE :detailSearch OR sr.name LIKE :detailSearch
          OR actor.name LIKE :detailSearch OR actor.username LIKE :detailSearch
          OR CAST(vl.payment_method AS CHAR) LIKE :detailSearch)`
      : '';
    const activeDetailWhere = detailSearchClause ? `${where} AND ${detailSearchClause}` : where;
    const reversedDetailWhere = detailSearchClause ? `${reversedWhere} AND ${detailSearchClause}` : reversedWhere;
    const unavailableDetailWhere = `${activeDetailWhere} AND NOT (${priceAvailable})`;
    const [summaryRows] = await this.execute<any[]>(
      `SELECT COUNT(*) AS visit_count, CAST(COALESCE(SUM(vl.stock_added), 0) AS CHAR) AS supplied_quantity,
              CAST(COALESCE(SUM(${suppliedValue}), 0) AS CHAR) AS supplied_value,
              CAST(COALESCE(SUM(${unvaluedQuantity}), 0) AS CHAR) AS unvalued_quantity,
              COUNT(CASE WHEN NOT (${priceAvailable}) THEN 1 END) AS unvalued_visit_count,
              COUNT(DISTINCT CASE WHEN NOT (${priceAvailable}) THEN vl.product_id END) AS unavailable_price_product_count,
              COUNT(CASE WHEN ${pendingSnapshot} THEN 1 END) AS pending_snapshot_visit_count,
              CAST(COALESCE(SUM(${pendingSnapshotQuantity}), 0) AS CHAR) AS pending_snapshot_quantity
       FROM visit_logs vl ${valueJoins} WHERE ${where}`,
      params,
    );
    const [reversedRows] = await this.execute<any[]>(
      `SELECT COUNT(*) AS visit_count, CAST(COALESCE(SUM(vl.stock_added), 0) AS CHAR) AS supplied_quantity,
              CAST(COALESCE(SUM(${suppliedValue}), 0) AS CHAR) AS supplied_value,
              CAST(COALESCE(SUM(${unvaluedQuantity}), 0) AS CHAR) AS unvalued_quantity,
              COUNT(CASE WHEN NOT (${priceAvailable}) THEN 1 END) AS unvalued_visit_count,
              COUNT(DISTINCT CASE WHEN NOT (${priceAvailable}) THEN vl.product_id END) AS unavailable_price_product_count,
              COUNT(CASE WHEN ${pendingSnapshot} THEN 1 END) AS pending_snapshot_visit_count,
              CAST(COALESCE(SUM(${pendingSnapshotQuantity}), 0) AS CHAR) AS pending_snapshot_quantity
       FROM visit_logs vl ${valueJoins} WHERE ${reversedWhere}`,
      reversedParams,
    );
    const reversedDetailParams = { ...reversedParams, ...sqlPageParams(filters.page, filters.pageSize), ...(filters.search ? { detailSearch: `%${filters.search}%` } : {}) };
    const [reversedDetails] = await this.execute<any[]>(
      `SELECT vl.visit_id, DATE_FORMAT(vl.date, '%Y-%m-%d') AS visit_date, vl.vendor_id, v.vendor_name,
              vl.product_id, p.product_name, vl.sales_rep_id, sr.name AS sales_rep_name,
              vl.stock_added AS supplied_quantity,
              CASE WHEN ${priceAvailable} THEN CAST(${effectiveUnitPrice} AS CHAR) ELSE NULL END AS unit_price,
              CASE WHEN ${priceAvailable} THEN CAST(vl.stock_added * (${effectiveUnitPrice}) AS CHAR) ELSE NULL END AS supplied_value,
              CASE WHEN p.product_id IS NULL THEN 'product_missing'
                   WHEN valuation.visit_id IS NOT NULL AND valuation.valuation_status = 'unavailable' THEN 'reviewed_unavailable'
                   WHEN valuation.visit_id IS NOT NULL THEN 'approved_legacy_snapshot'
                   WHEN vl.unit_price > 0 THEN 'visit_snapshot'
                   WHEN ${pendingSnapshot} THEN 'legacy_catalog_pending_snapshot'
                   ELSE 'price_unavailable' END AS valuation_status,
              COALESCE(actor.name, actor.username) AS recorded_actor,
              COALESCE(vl.is_reversed, 0) AS is_reversed,
              DATE_FORMAT(vl.reversed_at, '%Y-%m-%d %H:%i:%s') AS reversed_at,
              COALESCE(reverser.name, reverser.username) AS reversed_by, vl.reversal_reason, vl.payment_method
       FROM visit_logs vl ${detailJoins}
       WHERE ${reversedDetailWhere}
       ORDER BY vl.date DESC, vl.timestamp DESC, vl.visit_id DESC
       LIMIT :limit OFFSET :offset`,
      reversedDetailParams,
    );
    const reversedCountParams = { ...reversedParams, ...(filters.search ? { detailSearch: `%${filters.search}%` } : {}) };
    const [reversedCountRows] = await this.execute<any[]>(`SELECT COUNT(*) AS total FROM visit_logs vl ${detailJoins} WHERE ${reversedDetailWhere}`, reversedCountParams);
    const detailParams = { ...params, ...sqlPageParams(filters.page, filters.pageSize), ...(filters.search ? { detailSearch: `%${filters.search}%` } : {}) };
    const [countRows] = await this.execute<any[]>(`SELECT COUNT(*) AS total FROM visit_logs vl ${detailJoins} WHERE ${activeDetailWhere}`, reversedCountParams);
    const [rows] = await this.execute<any[]>(
      `SELECT vl.visit_id, DATE_FORMAT(vl.date, '%Y-%m-%d') AS visit_date,
              vl.vendor_id, v.vendor_name, vl.product_id, p.product_name,
              vl.sales_rep_id, sr.name AS sales_rep_name, vl.stock_added AS supplied_quantity,
              CASE WHEN ${priceAvailable} THEN CAST(${effectiveUnitPrice} AS CHAR) ELSE NULL END AS unit_price,
              CASE WHEN ${priceAvailable} THEN CAST(vl.stock_added * (${effectiveUnitPrice}) AS CHAR) ELSE NULL END AS supplied_value,
              CASE WHEN p.product_id IS NULL THEN 'product_missing'
                   WHEN valuation.visit_id IS NOT NULL AND valuation.valuation_status = 'unavailable' THEN 'reviewed_unavailable'
                   WHEN valuation.visit_id IS NOT NULL THEN 'approved_legacy_snapshot'
                   WHEN vl.unit_price > 0 THEN 'visit_snapshot'
                   WHEN ${pendingSnapshot} THEN 'legacy_catalog_pending_snapshot'
                   ELSE 'price_unavailable' END AS valuation_status,
              COALESCE(actor.name, actor.username) AS recorded_actor,
              COALESCE(vl.is_reversed, 0) AS is_reversed,
              CASE WHEN vl.reversed_at IS NULL THEN NULL ELSE DATE_FORMAT(vl.reversed_at, '%Y-%m-%d %H:%i:%s') END AS reversed_at,
              COALESCE(reverser.name, reverser.username) AS reversed_by,
              vl.reversal_reason, vl.payment_method
       FROM visit_logs vl ${detailJoins}
       WHERE ${activeDetailWhere}
       ORDER BY vl.date DESC, vl.timestamp DESC, vl.visit_id DESC
       LIMIT :limit OFFSET :offset`,
      detailParams,
    );
    const [unavailableCountRows] = await this.execute<any[]>(
      `SELECT COUNT(*) AS total FROM visit_logs vl ${detailJoins} WHERE ${unavailableDetailWhere}`,
      reversedCountParams,
    );
    const [unavailableRows] = await this.execute<any[]>(
      `SELECT vl.visit_id, DATE_FORMAT(vl.date, '%Y-%m-%d') AS visit_date,
              vl.vendor_id, v.vendor_name, vl.product_id, p.product_name,
              vl.sales_rep_id, sr.name AS sales_rep_name, vl.stock_added AS supplied_quantity,
              CASE WHEN ${priceAvailable} THEN CAST(${effectiveUnitPrice} AS CHAR) ELSE NULL END AS unit_price,
              CASE WHEN ${priceAvailable} THEN CAST(vl.stock_added * (${effectiveUnitPrice}) AS CHAR) ELSE NULL END AS supplied_value,
              CASE WHEN p.product_id IS NULL THEN 'product_missing'
                   WHEN valuation.visit_id IS NOT NULL AND valuation.valuation_status = 'unavailable' THEN 'reviewed_unavailable'
                   WHEN valuation.visit_id IS NOT NULL THEN 'approved_legacy_snapshot'
                   WHEN vl.unit_price > 0 THEN 'visit_snapshot'
                   WHEN ${pendingSnapshot} THEN 'legacy_catalog_pending_snapshot'
                   ELSE 'price_unavailable' END AS valuation_status,
              COALESCE(actor.name, actor.username) AS recorded_actor,
              COALESCE(vl.is_reversed, 0) AS is_reversed
       FROM visit_logs vl ${detailJoins}
       WHERE ${unavailableDetailWhere}
       ORDER BY vl.date DESC, vl.timestamp DESC, vl.visit_id DESC
       LIMIT :limit OFFSET :offset`,
      detailParams,
    );
    const breakdownQueries = [
      ['products', 'vl.product_id', 'p.product_name', valueJoins],
      ['customers', 'vl.vendor_id', 'v.vendor_name', `${valueJoins} LEFT JOIN vendors v ON v.vendor_id = vl.vendor_id`],
      ['salesRepresentatives', 'vl.sales_rep_id', 'sr.name', `${valueJoins} LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id`],
    ] as const;
    const breakdowns: Record<string, unknown[]> = {};
    for (const [key, idColumn, nameColumn, join] of breakdownQueries) {
      const [groupRows] = await this.execute<any[]>(
        `SELECT ${idColumn} AS id, ${nameColumn} AS name, COUNT(*) AS visit_count,
                CAST(COALESCE(SUM(vl.stock_added), 0) AS CHAR) AS supplied_quantity,
                CASE WHEN SUM(CASE WHEN ${priceAvailable} THEN vl.stock_added ELSE 0 END) = 0 THEN NULL
                     ELSE CAST(SUM(${suppliedValue}) AS CHAR) END AS supplied_value,
                CAST(COALESCE(SUM(${unvaluedQuantity}), 0) AS CHAR) AS unvalued_quantity,
                CAST(COALESCE(SUM(${pendingSnapshotQuantity}), 0) AS CHAR) AS pending_snapshot_quantity
         FROM visit_logs vl ${join} WHERE ${where}
         GROUP BY ${idColumn}, ${nameColumn}
         ORDER BY supplied_quantity DESC, name ASC`,
        params,
      );
      breakdowns[key] = groupRows.map((row) => ({ id: row.id == null ? null : String(row.id), name: row.name == null ? 'Unknown' : String(row.name), visit_count: Number(row.visit_count), supplied_quantity: String(row.supplied_quantity), supplied_value: row.supplied_value == null ? null : String(row.supplied_value), valuation_status: row.supplied_value == null ? 'price_unavailable' : 'priced', unvalued_quantity: String(row.unvalued_quantity), pending_snapshot_quantity: String(row.pending_snapshot_quantity) }));
    }
    const summary = summaryRows[0] ?? {};
    const reversed = reversedRows[0] ?? {};
    return {
      summary: {
        visit_count: Number(summary.visit_count ?? 0),
        supplied_quantity: String(summary.supplied_quantity ?? '0'),
        supplied_value: String(summary.supplied_value ?? '0.00'),
        unvalued_quantity: String(summary.unvalued_quantity ?? '0'),
        unvalued_visit_count: Number(summary.unvalued_visit_count ?? 0),
        unavailable_price_product_count: Number(summary.unavailable_price_product_count ?? 0),
        pending_snapshot_visit_count: Number(summary.pending_snapshot_visit_count ?? 0),
        pending_snapshot_quantity: String(summary.pending_snapshot_quantity ?? '0'),
        value_complete: Number(summary.unvalued_visit_count ?? 0) === 0 && Number(summary.pending_snapshot_visit_count ?? 0) === 0,
        excluded_reversed_visit_count: Number(reversed.visit_count ?? 0),
        excluded_reversed_quantity: String(reversed.supplied_quantity ?? '0'),
        excluded_reversed_value: String(reversed.supplied_value ?? '0.00'),
        excluded_reversed_unvalued_quantity: String(reversed.unvalued_quantity ?? '0'),
      },
      excludedReversedTransactions: pageResult(reversedDetails.map((row) => ({
        visit_id: String(row.visit_id), visit_date: String(row.visit_date), vendor_id: String(row.vendor_id),
        vendor_name: row.vendor_name == null ? 'Unknown customer' : String(row.vendor_name), product_id: String(row.product_id),
        product_name: row.product_name == null ? 'Unknown product' : String(row.product_name),
        sales_rep_name: row.sales_rep_name == null ? null : String(row.sales_rep_name), supplied_quantity: String(row.supplied_quantity),
        unit_price: row.unit_price == null ? null : String(row.unit_price), supplied_value: row.supplied_value == null ? null : String(row.supplied_value),
        valuation_status: String(row.valuation_status), recorded_actor: row.recorded_actor == null ? null : String(row.recorded_actor),
        is_reversed: Boolean(row.is_reversed), reversed_at: row.reversed_at == null ? null : String(row.reversed_at),
        reversed_by: row.reversed_by == null ? null : String(row.reversed_by), reversal_reason: row.reversal_reason == null ? null : String(row.reversal_reason),
      })), reversedCountRows[0]?.total, filters.page, filters.pageSize),
      ...breakdowns,
      transactions: pageResult(rows.map((row) => ({
        visit_id: String(row.visit_id), visit_date: String(row.visit_date),
        vendor_id: String(row.vendor_id), vendor_name: row.vendor_name == null ? 'Unknown customer' : String(row.vendor_name),
        product_id: String(row.product_id), product_name: row.product_name == null ? 'Unknown product' : String(row.product_name),
        sales_rep_id: row.sales_rep_id == null ? null : String(row.sales_rep_id), sales_rep_name: row.sales_rep_name == null ? null : String(row.sales_rep_name),
        supplied_quantity: String(row.supplied_quantity), unit_price: row.unit_price == null ? null : String(row.unit_price),
        supplied_value: row.supplied_value == null ? null : String(row.supplied_value), valuation_status: String(row.valuation_status),
        recorded_actor: row.recorded_actor == null ? null : String(row.recorded_actor),
        is_reversed: Boolean(row.is_reversed), reversed_at: row.reversed_at == null ? null : String(row.reversed_at),
        reversed_by: row.reversed_by == null ? null : String(row.reversed_by), reversal_reason: row.reversal_reason == null ? null : String(row.reversal_reason),
        source_workflow: String(row.payment_method) === 'supply' ? 'Supply' : 'Visit',
      })), countRows[0]?.total, filters.page, filters.pageSize),
      unavailableTransactions: pageResult(unavailableRows.map((row) => ({
        visit_id: String(row.visit_id), visit_date: String(row.visit_date), vendor_id: String(row.vendor_id),
        vendor_name: row.vendor_name == null ? 'Unknown customer' : String(row.vendor_name), product_id: String(row.product_id),
        product_name: row.product_name == null ? 'Unknown product' : String(row.product_name),
        sales_rep_id: row.sales_rep_id == null ? null : String(row.sales_rep_id), sales_rep_name: row.sales_rep_name == null ? null : String(row.sales_rep_name),
        supplied_quantity: String(row.supplied_quantity), unit_price: row.unit_price == null ? null : String(row.unit_price),
        supplied_value: row.supplied_value == null ? null : String(row.supplied_value), valuation_status: String(row.valuation_status),
        recorded_actor: row.recorded_actor == null ? null : String(row.recorded_actor), is_reversed: Boolean(row.is_reversed),
      })), unavailableCountRows[0]?.total, filters.page, filters.pageSize),
    };
  }

  async getCustomerBalances(filters: BalanceReportFilters) {
    const params: Record<string, unknown> = {};
    const clauses: string[] = [];
    if (filters.search) {
      clauses.push('(v.vendor_id LIKE :search OR v.secondary_vendor_id LIKE :search OR v.vendor_name LIKE :search)');
      params.search = `%${filters.search}%`;
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const [summaryRows] = await this.execute<any[]>(
      `SELECT COUNT(*) AS customer_count,
              CAST(COALESCE(SUM(CASE WHEN COALESCE(vb.balance_owed, 0) > 0 THEN vb.balance_owed ELSE 0 END), 0) AS CHAR) AS total_outstanding,
              CAST(COALESCE(SUM(CASE WHEN COALESCE(vb.balance_owed, 0) < 0 THEN ABS(vb.balance_owed) ELSE 0 END), 0) AS CHAR) AS total_credits
       FROM vendors v LEFT JOIN vendor_balances vb ON vb.vendor_id = v.vendor_id ${where}`,
      params,
    );
    const [countRows] = await this.execute<any[]>(`SELECT COUNT(*) AS total FROM vendors v ${where}`, params);
    const detailParams = { ...params, ...sqlPageParams(filters.page, filters.pageSize) };
    const [rows] = await this.execute<any[]>(
      `SELECT v.vendor_id, v.vendor_name,
              CAST(COALESCE(vb.total_expected_cash, 0) AS CHAR) AS total_expected_value,
              CAST(COALESCE(vb.cash_collected, 0) AS CHAR) AS total_cash_collected,
              CAST(COALESCE(vb.balance_owed, 0) AS CHAR) AS balance_owed,
              CAST(CASE WHEN COALESCE(vb.balance_owed, 0) > 0 THEN vb.balance_owed ELSE 0 END AS CHAR) AS outstanding_balance,
              CAST(CASE WHEN COALESCE(vb.balance_owed, 0) < 0 THEN ABS(vb.balance_owed) ELSE 0 END AS CHAR) AS credit_balance,
              DATE_FORMAT(last_supply.last_supply_date, '%Y-%m-%d') AS last_supply_date,
              DATE_FORMAT(last_collection.last_collection_date, '%Y-%m-%d') AS last_collection_date
       FROM vendors v
       LEFT JOIN vendor_balances vb ON vb.vendor_id = v.vendor_id
       LEFT JOIN (
         SELECT vendor_id, MAX(date) AS last_supply_date FROM visit_logs
         WHERE COALESCE(is_reversed, 0) = 0 AND stock_added > 0 GROUP BY vendor_id
       ) last_supply ON last_supply.vendor_id = v.vendor_id
       LEFT JOIN (
         SELECT vendor_id, MAX(COALESCE(cash_collection_date, DATE(timestamp))) AS last_collection_date
         FROM visit_logs WHERE COALESCE(is_reversed, 0) = 0 AND cash_collected > 0 GROUP BY vendor_id
       ) last_collection ON last_collection.vendor_id = v.vendor_id
       ${where}
       ORDER BY v.vendor_name ASC, v.vendor_id ASC LIMIT :limit OFFSET :offset`,
      detailParams,
    );
    const summary = summaryRows[0] ?? {};
    return {
      snapshot_at: new Date().toISOString(),
      summary: { customer_count: Number(summary.customer_count ?? 0), total_outstanding: String(summary.total_outstanding ?? '0.00'), total_credits: String(summary.total_credits ?? '0.00') },
      customers: pageResult(rows.map((row) => ({
        vendor_id: String(row.vendor_id), vendor_name: String(row.vendor_name),
        total_expected_value: String(row.total_expected_value), total_cash_collected: String(row.total_cash_collected),
        balance_owed: String(row.balance_owed), outstanding_balance: String(row.outstanding_balance), credit_balance: String(row.credit_balance),
        last_supply_date: row.last_supply_date == null ? null : String(row.last_supply_date),
        last_collection_date: row.last_collection_date == null ? null : String(row.last_collection_date),
      })), countRows[0]?.total, filters.page, filters.pageSize),
    };
  }

  async getExpenseReport(filters: ExpenseReportFilters) {
    const params: Record<string, unknown> = { startDate: filters.startDate, endDate: filters.endDate };
    const clauses = ['e.expense_date >= :startDate', 'e.expense_date <= :endDate'];
    if (filters.categoryId) { clauses.push('e.category_id = :categoryId'); params.categoryId = filters.categoryId; }
    const where = clauses.join(' AND ');
    const [summaryRows] = await this.execute<any[]>(
      `SELECT COUNT(CASE WHEN e.status = 'active' THEN 1 END) AS active_count,
              CAST(COALESCE(SUM(CASE WHEN e.status = 'active' THEN e.amount ELSE 0 END), 0) AS CHAR) AS active_total,
              COUNT(CASE WHEN e.status = 'voided' THEN 1 END) AS voided_count
       FROM factory_expenses e WHERE ${where}`,
      params,
    );
    const [countRows] = await this.execute<any[]>(`SELECT COUNT(*) AS total FROM factory_expenses e WHERE ${where}`, params);
    const detailParams = { ...params, ...sqlPageParams(filters.page, filters.pageSize) };
    const [rows] = await this.execute<any[]>(
      `SELECT e.expense_id, DATE_FORMAT(e.expense_date, '%Y-%m-%d') AS expense_date, e.category_id,
              c.name AS category_name, e.description, CAST(e.amount AS CHAR) AS amount,
              CAST(e.quantity AS CHAR) AS quantity, e.unit, CAST(e.unit_price AS CHAR) AS unit_price,
              e.paid_to, e.payment_method, e.reference, e.status, COALESCE(actor.name, actor.username) AS recorded_by,
              DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i:%s') AS recorded_at,
              COALESCE(voider.name, voider.username) AS voided_by,
              DATE_FORMAT(e.voided_at, '%Y-%m-%d %H:%i:%s') AS voided_at, e.void_reason
       FROM factory_expenses e
       JOIN factory_expense_categories c ON c.category_id = e.category_id
       LEFT JOIN app_users actor ON actor.user_id = e.recorded_by
       LEFT JOIN app_users voider ON voider.user_id = e.voided_by
       WHERE ${where}
       ORDER BY e.expense_date DESC, e.created_at DESC, e.expense_id DESC
       LIMIT :limit OFFSET :offset`,
      detailParams,
    );
    const breakdownParams: Record<string, unknown> = { startDate: filters.startDate, endDate: filters.endDate };
    const breakdownCategory = filters.categoryId ? ' AND e.category_id = :categoryId' : '';
    if (filters.categoryId) breakdownParams.categoryId = filters.categoryId;
    const [categoryRows] = await this.execute<any[]>(
      `SELECT c.category_id, c.name, COUNT(*) AS expense_count,
              CAST(COALESCE(SUM(CASE WHEN e.status = 'active' THEN e.amount ELSE 0 END), 0) AS CHAR) AS active_total
       FROM factory_expenses e JOIN factory_expense_categories c ON c.category_id = e.category_id
       WHERE e.expense_date >= :startDate AND e.expense_date <= :endDate${breakdownCategory}
       GROUP BY c.category_id, c.name ORDER BY active_total DESC, c.name ASC`,
      breakdownParams,
    );
    const [methodRows] = await this.execute<any[]>(
      `SELECT COALESCE(m.name, e.payment_method) AS payment_method, COUNT(*) AS expense_count,
              CAST(COALESCE(SUM(e.amount), 0) AS CHAR) AS active_total
       FROM factory_expenses e LEFT JOIN factory_expense_payment_methods m ON m.name = e.payment_method
       WHERE e.status = 'active' AND e.expense_date >= :startDate AND e.expense_date <= :endDate${breakdownCategory}
       GROUP BY COALESCE(m.name, e.payment_method) ORDER BY active_total DESC, payment_method ASC`,
      breakdownParams,
    );
    const [optionRows] = await this.execute<any[]>(`SELECT category_id, name FROM factory_expense_categories WHERE is_active = 1 ORDER BY name ASC`);
    const summary = summaryRows[0] ?? {};
    return {
      summary: { active_count: Number(summary.active_count ?? 0), active_total: String(summary.active_total ?? '0.00'), voided_count: Number(summary.voided_count ?? 0) },
      by_category: categoryRows.map((row) => ({ category_id: String(row.category_id), category_name: String(row.name), expense_count: Number(row.expense_count), active_total: String(row.active_total) })),
      by_payment_method: methodRows.map((row) => ({ payment_method: String(row.payment_method), expense_count: Number(row.expense_count), active_total: String(row.active_total) })),
      categories: optionRows.map((row) => ({ category_id: String(row.category_id), name: String(row.name) })),
      expenses: pageResult(rows.map((row) => ({
        expense_id: String(row.expense_id), expense_date: String(row.expense_date), category_id: String(row.category_id), category_name: String(row.category_name),
        description: row.description == null ? null : String(row.description), amount: String(row.amount), quantity: row.quantity == null ? null : String(row.quantity),
        unit: row.unit == null ? null : String(row.unit), unit_price: row.unit_price == null ? null : String(row.unit_price),
        paid_to: row.paid_to == null ? null : String(row.paid_to), payment_method: String(row.payment_method), reference: row.reference == null ? null : String(row.reference),
        status: String(row.status), recorded_by: row.recorded_by == null ? null : String(row.recorded_by), recorded_at: row.recorded_at == null ? null : String(row.recorded_at),
        voided_by: row.voided_by == null ? null : String(row.voided_by), voided_at: row.voided_at == null ? null : String(row.voided_at), void_reason: row.void_reason == null ? null : String(row.void_reason),
      })), countRows[0]?.total, filters.page, filters.pageSize),
    };
  }

  async getClosingStock() {
    const [factoryRows] = await this.execute<any[]>(
      `SELECT p.product_id, p.product_name, p.unit, CAST(fi.current_quantity AS CHAR) AS quantity, DATE_FORMAT(fi.updated_at, '%Y-%m-%d %H:%i:%s') AS snapshot_updated_at
       FROM factory_inventory fi JOIN products p ON p.product_id = fi.product_id ORDER BY p.product_name ASC`,
    );
    const [outletRows] = await this.execute<any[]>(
      `WITH received AS (
         SELECT outlet_id, product_id, SUM(quantity_received) AS quantity FROM outlet_stock_receipts GROUP BY outlet_id, product_id
       ), sold AS (
         SELECT os.outlet_id, si.product_id, SUM(si.quantity) AS quantity
         FROM outlet_sales os JOIN outlet_sale_items si ON si.sale_id = os.sale_id
         WHERE NOT EXISTS (SELECT 1 FROM outlet_sale_reversals rev WHERE rev.sale_id = os.sale_id)
         GROUP BY os.outlet_id, si.product_id
       ), keys_set AS (
         SELECT outlet_id, product_id FROM received UNION SELECT outlet_id, product_id FROM sold
       )
       SELECT o.outlet_id, o.name AS outlet_name, p.product_id, p.product_name, p.unit,
              CAST(COALESCE(received.quantity, 0) AS CHAR) AS recorded_receipts,
              CAST(COALESCE(sold.quantity, 0) AS CHAR) AS recorded_sales,
              CAST(COALESCE(received.quantity, 0) - COALESCE(sold.quantity, 0) AS CHAR) AS recorded_net_quantity
       FROM keys_set k JOIN outlets o ON o.outlet_id = k.outlet_id JOIN products p ON p.product_id = k.product_id
       LEFT JOIN received ON received.outlet_id = k.outlet_id AND received.product_id = k.product_id
       LEFT JOIN sold ON sold.outlet_id = k.outlet_id AND sold.product_id = k.product_id
       ORDER BY o.name ASC, p.product_name ASC`,
    );
    return {
      consolidated_quantity_available: false,
      consolidated_value_available: false,
      valuation_method: null,
      factory_snapshot: (factoryRows ?? []).map((row) => ({ product_id: String(row.product_id), product_name: String(row.product_name), unit: String(row.unit), quantity: String(row.quantity), updated_at: row.snapshot_updated_at == null ? null : String(row.snapshot_updated_at), basis: 'factory_inventory current snapshot' })),
      outlet_recorded_net: (outletRows ?? []).map((row) => ({ outlet_id: String(row.outlet_id), outlet_name: String(row.outlet_name), product_id: String(row.product_id), product_name: String(row.product_name), unit: String(row.unit), recorded_receipts: String(row.recorded_receipts), recorded_sales: String(row.recorded_sales), recorded_net_quantity: String(row.recorded_net_quantity), basis: 'recorded outlet receipts minus non-reversed outlet sales; opening balance completeness not verified' })),
      limitations: [
        'Factory and outlet quantities are presented separately; they are not added into a consolidated Company total.',
        'The schema does not provide a reliable transfer identifier connecting Factory departures to outlet receipts, so adding both could double-count stock.',
        'Opening balances and movement completeness for every location have not been verified; recorded outlet net quantity is not asserted as a complete closing balance.',
        'No supported Factory inventory cost basis is available. Selling prices are not used as inventory costs.',
        'General damage, write-off, supplier-receipt, and arbitrary adjustment movement types are not represented by the reviewed movement schema.',
        'Vendor inventory is customer-owned stock and is intentionally excluded.',
      ],
    };
  }
}
