import { query } from '@/lib/db';
import type { SessionVerificationResult } from '@/lib/session';
import type { VendorActivityFilters, VendorActivityReport, VendorActivityRow, VendorActivitySummary } from '@/lib/vendorActivityTypes';
import { isAgentRole } from '@/lib/authorization';

type SqlParams = Record<string, unknown>;

function validDate(value?: string) { return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined; }
function money(value: unknown): string | null { return value === null || value === undefined ? null : Number(value).toFixed(2); }
function dateOnly(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

export class VendorActivityRepository {
  private cte(filters: VendorActivityFilters, session: SessionVerificationResult, params: SqlParams) {
    params.includeFreeStock = filters.includeFreeStock ? 1 : 0;
    params.includeIncomingTransfers = filters.includeIncomingTransfers ? 1 : 0;
    params.mode = filters.mode;
    params.cutoff = filters.thresholdDays;
    params.productId = filters.productId ?? null;
    params.productScope = filters.productScope;
    const scope = isAgentRole(session.role) && session.sales_rep_id ? 'AND v.sales_rep_id = :scopeSalesRepId' : '';
    if (scope) params.scopeSalesRepId = session.sales_rep_id;
    return `WITH visit_activity AS (
      SELECT vendor_id,
        MAX(CASE WHEN COALESCE(is_reversed,0)=0 AND stock_added > 0 AND (:includeFreeStock=1 OR expected_cash > 0) THEN date END) AS visit_supply_date,
        MAX(CASE WHEN COALESCE(is_reversed,0)=0 AND cash_collected > 0 THEN COALESCE(cash_collection_date, DATE(timestamp)) END) AS last_payment_date,
        MAX(CASE WHEN COALESCE(is_reversed,0)=0 AND (stock_added > 0 OR cash_collected > 0 OR stock_sold > 0) THEN date END) AS last_visit_activity_date
      FROM visit_logs GROUP BY vendor_id
    ), movement_activity AS (
      SELECT vendor_id,
        MAX(last_incoming_date) AS last_incoming_date,
        MAX(last_movement_date) AS last_movement_date,
        SUM(retrieval_count) AS retrieval_count,
        MAX(last_retrieval_date) AS last_retrieval_date,
        SUM(incoming_transfer_count) AS incoming_transfer_count
      FROM (
        SELECT destination_vendor_id AS vendor_id,
          MAX(CASE WHEN movement_type='transfer' THEN DATE(timestamp) END) AS last_incoming_date,
          MAX(DATE(timestamp)) AS last_movement_date,
          SUM(movement_type='retrieval') AS retrieval_count,
          MAX(CASE WHEN movement_type='retrieval' THEN DATE(timestamp) END) AS last_retrieval_date,
          SUM(movement_type='transfer') AS incoming_transfer_count
        FROM admin_stock_movements
        WHERE destination_vendor_id IS NOT NULL
        GROUP BY destination_vendor_id
        UNION ALL
        SELECT source_vendor_id AS vendor_id, NULL, MAX(DATE(timestamp)),
          SUM(movement_type='retrieval'), MAX(CASE WHEN movement_type='retrieval' THEN DATE(timestamp) END), 0
        FROM admin_stock_movements
        WHERE source_vendor_id IS NOT NULL
        GROUP BY source_vendor_id
      ) movements GROUP BY vendor_id
    ), aggregated AS (
      SELECT v.vendor_id, v.vendor_name, COALESCE(NULLIF(TRIM(v.location),''),'Unknown location') AS location,
        v.vendor_type_id, vt.name AS vendor_type_name, v.sales_rep_id, sr.name AS sales_rep_name,
        v.status, v.date_created AS registration_date, vb.balance_owed,
        va.visit_supply_date, va.last_payment_date, va.last_visit_activity_date,
        ma.last_incoming_date, ma.last_movement_date, ma.retrieval_count, ma.last_retrieval_date, ma.incoming_transfer_count,
        CASE WHEN :includeIncomingTransfers=1 AND ma.last_incoming_date IS NOT NULL THEN
          CASE WHEN va.last_visit_activity_date IS NULL THEN ma.last_incoming_date
               ELSE GREATEST(va.last_visit_activity_date, ma.last_incoming_date) END
          ELSE va.last_visit_activity_date END AS last_any_activity_date,
        CASE WHEN :includeIncomingTransfers=1 AND ma.last_incoming_date IS NOT NULL THEN
          CASE WHEN va.visit_supply_date IS NULL THEN ma.last_incoming_date
               ELSE GREATEST(va.visit_supply_date, ma.last_incoming_date) END
          ELSE va.visit_supply_date END AS last_supply_date
      FROM vendors v
      LEFT JOIN vendor_types vt ON vt.vendor_type_id=v.vendor_type_id
      LEFT JOIN sales_reps sr ON sr.sales_rep_id=v.sales_rep_id
      LEFT JOIN vendor_balances vb ON vb.vendor_id=v.vendor_id
      LEFT JOIN visit_activity va ON va.vendor_id=v.vendor_id
      LEFT JOIN movement_activity ma ON ma.vendor_id=v.vendor_id
      WHERE 1=1 ${scope}
    ), classified AS (
      SELECT aggregated.*,
        CASE
          WHEN status='inactive' THEN 'inactive'
          WHEN last_any_activity_date IS NULL THEN 'never_active'
          WHEN (:mode='stock' AND (last_supply_date IS NULL OR last_supply_date <= DATE_SUB(UTC_DATE(), INTERVAL ${filters.thresholdDays} DAY))) THEN 'dormant'
          WHEN (:mode='payment' AND (last_payment_date IS NULL OR last_payment_date <= DATE_SUB(UTC_DATE(), INTERVAL ${filters.thresholdDays} DAY))) THEN 'dormant'
          WHEN (:mode='overall' AND (last_supply_date IS NULL OR last_payment_date IS NULL OR last_supply_date <= DATE_SUB(UTC_DATE(), INTERVAL ${filters.thresholdDays} DAY) OR last_payment_date <= DATE_SUB(UTC_DATE(), INTERVAL ${filters.thresholdDays} DAY))) THEN 'dormant'
          ELSE 'active'
        END AS classification
      FROM aggregated
    ), dated AS (
      SELECT classified.*,
        DATEDIFF(UTC_DATE(), registration_date) AS registration_age_days,
        CASE WHEN classification='dormant' AND :mode='stock' AND last_supply_date IS NOT NULL THEN DATEDIFF(UTC_DATE(), last_supply_date)
             WHEN classification='dormant' AND :mode='payment' AND last_payment_date IS NOT NULL THEN DATEDIFF(UTC_DATE(), last_payment_date)
             WHEN classification='dormant' AND :mode='overall' AND last_supply_date IS NOT NULL AND last_payment_date IS NOT NULL THEN DATEDIFF(UTC_DATE(), GREATEST(last_supply_date,last_payment_date))
             ELSE NULL END AS days_dormant,
        CASE WHEN :productId IS NULL OR :productScope='vendor' THEN 'not_applicable' ELSE 'insufficient' END AS product_data_status
      FROM classified
    )`;
  }

  private where(filters: VendorActivityFilters, params: SqlParams) {
    const conditions: string[] = [];
    if (filters.classification) { conditions.push('classification=:classification'); params.classification = filters.classification; }
    if (filters.registrationMinDays !== undefined) { conditions.push('registration_age_days>=:registrationMinDays'); params.registrationMinDays = filters.registrationMinDays; }
    if (filters.registrationMaxDays !== undefined) { conditions.push('registration_age_days<=:registrationMaxDays'); params.registrationMaxDays = filters.registrationMaxDays; }
    if (filters.salesRepId) { conditions.push('sales_rep_id=:salesRepId'); params.salesRepId = filters.salesRepId; }
    if (filters.vendorTypeId) { conditions.push('vendor_type_id=:vendorTypeId'); params.vendorTypeId = filters.vendorTypeId; }
    if (filters.location) { conditions.push('location=:location'); params.location = filters.location; }
    if (filters.search?.trim()) { conditions.push('(vendor_id LIKE :search OR vendor_name LIKE :search OR location LIKE :search)'); params.search = `%${filters.search.trim()}%`; }
    if (filters.balanceState === 'owing') conditions.push('balance_owed IS NOT NULL AND balance_owed>0');
    if (filters.balanceState === 'paid') conditions.push('balance_owed IS NOT NULL AND balance_owed=0');
    if (filters.balanceState === 'credit') conditions.push('balance_owed IS NOT NULL AND balance_owed<0');
    if (filters.balanceState === 'range') { if (filters.balanceMin !== undefined) { conditions.push('balance_owed IS NOT NULL AND balance_owed>=:balanceMin'); params.balanceMin = filters.balanceMin; } if (filters.balanceMax !== undefined) { conditions.push('balance_owed IS NOT NULL AND balance_owed<=:balanceMax'); params.balanceMax = filters.balanceMax; } }
    const cashFrom = validDate(filters.lastCashFrom); if (cashFrom) { conditions.push('last_payment_date>=:lastCashFrom'); params.lastCashFrom = cashFrom; }
    const cashTo = validDate(filters.lastCashTo); if (cashTo) { conditions.push('last_payment_date<=:lastCashTo'); params.lastCashTo = cashTo; }
    const supplyFrom = validDate(filters.lastSupplyFrom); if (supplyFrom) { conditions.push('last_supply_date>=:lastSupplyFrom'); params.lastSupplyFrom = supplyFrom; }
    const supplyTo = validDate(filters.lastSupplyTo); if (supplyTo) { conditions.push('last_supply_date<=:lastSupplyTo'); params.lastSupplyTo = supplyTo; }
    if (filters.productId) { conditions.push("EXISTS (SELECT 1 FROM visit_logs product_activity WHERE product_activity.vendor_id=dated.vendor_id AND product_activity.product_id=:productId AND COALESCE(product_activity.is_reversed,0)=0)"); params.productId = filters.productId; params.productScope = filters.productScope; }
    return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  }

  async report(filters: VendorActivityFilters, session: SessionVerificationResult, page: number, pageSize: number): Promise<VendorActivityReport> {
    const params: SqlParams = {};
    const cte = this.cte(filters, session, params);
    const where = this.where(filters, params);
    const orderMap = { vendor_name: 'vendor_name', last_supply_date: 'last_supply_date', last_payment_date: 'last_payment_date', days_dormant: 'days_dormant', balance_owed: 'balance_owed', classification: 'classification', registration_age_days: 'registration_age_days' } as const;
    const order = orderMap[filters.sortBy] ?? 'vendor_name';
    const direction = filters.sortDirection === 'desc' ? 'DESC' : 'ASC';
    const [rows] = await query<any[]>(`${cte} SELECT * FROM dated ${where} ORDER BY ${order} ${direction}, vendor_id ASC LIMIT :limit OFFSET :offset`, { ...params, limit: pageSize, offset: (page - 1) * pageSize });
    const [countRows] = await query<any[]>(`${cte} SELECT COUNT(*) AS total FROM dated ${where}`, params);
    const [summaryRows] = await query<any[]>(`${cte} SELECT classification, COUNT(*) AS count, SUM(product_data_status='insufficient') AS insufficient FROM dated ${where} GROUP BY classification`, params);
    const summary: VendorActivitySummary = { active: 0, dormant: 0, never_active: 0, inactive: 0, insufficient_data: 0 };
    for (const item of summaryRows) { if (item.classification in summary) (summary as any)[item.classification] = Number(item.count); summary.insufficient_data += Number(item.insufficient ?? 0); }
    const items: VendorActivityRow[] = rows.map((row) => ({
      vendor_id: String(row.vendor_id), vendor_name: String(row.vendor_name), location: String(row.location),
      vendor_type_id: row.vendor_type_id == null ? null : String(row.vendor_type_id), vendor_type_name: row.vendor_type_name == null ? null : String(row.vendor_type_name),
      sales_rep_id: row.sales_rep_id == null ? null : String(row.sales_rep_id), sales_rep_name: row.sales_rep_name == null ? null : String(row.sales_rep_name),
      status: String(row.status), classification: row.classification, registration_date: dateOnly(row.registration_date) ?? '', registration_age_days: Number(row.registration_age_days),
      last_supply_date: dateOnly(row.last_supply_date), last_payment_date: dateOnly(row.last_payment_date),
      days_dormant: row.days_dormant == null ? null : Number(row.days_dormant), balance_owed: money(row.balance_owed), balance_status: row.balance_owed == null ? 'unknown' : 'known',
      product_data_status: row.product_data_status, dormancy_reason: row.classification === 'never_active' ? 'No valid business transaction history.' : row.classification === 'dormant' && ((filters.mode === 'stock' && !row.last_supply_date) || (filters.mode === 'payment' && !row.last_payment_date)) ? `No qualifying ${filters.mode} activity recorded.` : null,
      retrieval_count: Number(row.retrieval_count ?? 0), last_retrieval_date: dateOnly(row.last_retrieval_date), incoming_transfer_count: Number(row.incoming_transfer_count ?? 0),
    }));
    return { items, totalCount: Number(countRows[0]?.total ?? 0), page, pageSize, filters, summary };
  }
}


