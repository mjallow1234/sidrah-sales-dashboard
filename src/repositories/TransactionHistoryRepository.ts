import type { RepositoryDbClient } from './types';
import { BaseRepository } from './BaseRepository';
import { buildTransactionHistoryPagination, buildTransactionHistoryWhere, type TransactionHistoryFilters } from '@/lib/transactionHistory/query.mjs';
import { SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL } from '@/lib/dashboard/salesActivityCollectionDate.mjs';

export interface TransactionHistoryRow {
  visit_id: string;
  date: string;
  timestamp: string | Date;
  vendor_id: string;
  vendor_name: string | null;
  product_id: string;
  product_name: string | null;
  sales_rep_id: string | null;
  sales_rep_name: string | null;
  stock_added: number;
  cash_collected: string;
  payment_method: string;
  payment_reference: string | null;
  client_transaction_id: string | null;
  actor_name: string | null;
  created_by: string | null;
  is_reversed: number | boolean;
  reversed_at: string | Date | null;
  reversed_by_name: string | null;
  reversal_reason: string | null;
  cash_collection_date: string | Date | null;
  effective_cash_collection_date: string | Date | null;
  cash_collection_date_is_fallback: boolean;
}

export interface TransactionHistoryResult {
  items: TransactionHistoryRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: { totalTransactions: number; totalQuantitySupplied: number; totalCashCollected: string; reversedTransactions: number };
}

export class TransactionHistoryRepository extends BaseRepository {
  constructor(db: RepositoryDbClient) { super(db); }

  async search(filters: TransactionHistoryFilters, ownerSalesRepId?: string): Promise<TransactionHistoryResult> {
    const { whereSql, params } = buildTransactionHistoryWhere(filters, ownerSalesRepId);
    const joins = `FROM visit_logs vl
      LEFT JOIN vendors v ON v.vendor_id = vl.vendor_id
      LEFT JOIN products p ON p.product_id = vl.product_id
      LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id
      LEFT JOIN app_users actor_user ON actor_user.user_id = vl.created_by
      LEFT JOIN app_users reversal_user ON reversal_user.user_id = vl.reversed_by`;
    const itemsSql = `SELECT vl.visit_id, vl.date, vl.timestamp, vl.vendor_id, v.vendor_name,
        vl.product_id, p.product_name, vl.sales_rep_id, sr.name AS sales_rep_name,
        vl.stock_added, CAST(vl.cash_collected AS CHAR) AS cash_collected,
        vl.payment_method, vl.payment_reference, vl.client_transaction_id,
        vl.created_by, COALESCE(actor_user.name, actor_user.username) AS actor_name,
        vl.cash_collection_date, ${SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL} AS effective_cash_collection_date,
        CASE WHEN COALESCE(vl.cash_collected, 0) > 0 AND (vl.cash_collection_date IS NULL OR CAST(vl.cash_collection_date AS CHAR) IN ('', '0000-00-00')) THEN 1 ELSE 0 END AS cash_collection_date_is_fallback,
        COALESCE(vl.is_reversed, 0) AS is_reversed, vl.reversed_at,
        COALESCE(reversal_user.name, reversal_user.username) AS reversed_by_name,
        vl.reversal_reason
      ${joins} ${whereSql}
      ORDER BY vl.date DESC, vl.timestamp DESC, vl.visit_id DESC ${buildTransactionHistoryPagination(filters.page, filters.pageSize)}`;
    const countSql = `SELECT COUNT(*) AS total ${joins} ${whereSql}`;
    const summarySql = `SELECT COUNT(*) AS total_transactions,
      COALESCE(SUM(CASE WHEN COALESCE(vl.is_reversed, 0) = 0 THEN vl.stock_added ELSE 0 END), 0) AS total_quantity_supplied,
      CAST(COALESCE(SUM(CASE WHEN COALESCE(vl.is_reversed, 0) = 0 THEN vl.cash_collected ELSE 0 END), 0) AS CHAR) AS total_cash_collected,
      COALESCE(SUM(CASE WHEN COALESCE(vl.is_reversed, 0) <> 0 THEN 1 ELSE 0 END), 0) AS reversed_transactions
      ${joins} ${whereSql}`;
    const [[items], [countRows], [summaryRows]] = await Promise.all([
      this.execute<TransactionHistoryRow[]>(itemsSql, params),
      this.execute<{ total: number | string }[]>(countSql, params),
      this.execute<{ total_transactions: number | string; total_quantity_supplied: number | string; total_cash_collected: string; reversed_transactions: number | string }[]>(summarySql, params),
    ]);
    const total = Number(countRows[0]?.total ?? 0);
    const summary = summaryRows[0];
    return {
      items,
      total,
      page: filters.page,
      pageSize: filters.pageSize,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
      summary: {
        totalTransactions: Number(summary?.total_transactions ?? 0),
        totalQuantitySupplied: Number(summary?.total_quantity_supplied ?? 0),
        totalCashCollected: summary?.total_cash_collected ?? '0.00',
        reversedTransactions: Number(summary?.reversed_transactions ?? 0),
      },
    };
  }
}
