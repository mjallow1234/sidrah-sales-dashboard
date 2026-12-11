import type {
  AdminDashboardAttention,
  AdminDashboardDataQuality,
  AdminDashboardDeliverySummary,
  AdminDashboardFactoryProduct,
  AdminDashboardFactorySummary,
  AdminDashboardGallonsSummary,
  AdminDashboardFilters,
  AdminDashboardFilterOptions,
  AdminDashboardLocationRow,
  AdminDashboardProductRow,
  AdminDashboardSalesRepRow,
  AdminDashboardSnapshot,
  AdminDashboardSummary,
  AdminDashboardTrendPoint,
  AdminDashboardVendorAttention,
  AdminDashboardVendorStatus,
} from '@/lib/types/admin-dashboard';
import type { RepositoryDbClient } from './types';
import { BaseRepository } from './BaseRepository';
import { SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL } from '@/lib/dashboard/salesActivityCollectionDate.mjs';
import {
  SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL,
  SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL,
} from '@/lib/dashboard/salesActivityAttribution.mjs';

type QueryParams = Record<string, unknown>;

interface NumberRow {
  [key: string]: string | number | null;
}

function toNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function normalizeLocation(value: unknown): string {
  const text = String(value ?? '').trim();
  return text || 'Unknown location';
}

export class AdminDashboardRepository extends BaseRepository {
  constructor(db: RepositoryDbClient) {
    super(db);
  }

  private visitConditions(filters: AdminDashboardFilters, params: QueryParams, vendorAlias = 'v', dateExpression = 'vl.date'): string[] {
    const conditions = ['COALESCE(vl.is_reversed, 0) = 0'];
    conditions.push(`${dateExpression} >= :startDate`);
    conditions.push(`${dateExpression} <= :endDate`);
    params.startDate = filters.startDate;
    params.endDate = filters.endDate;

    if (filters.productId) {
      conditions.push('vl.product_id = :productId');
      params.productId = filters.productId;
    }
    if (filters.location) {
      conditions.push(`COALESCE(NULLIF(TRIM(${vendorAlias}.location), ''), 'Unknown location') = :location`);
      params.location = filters.location;
    }
    if (filters.salesRepId) {
      conditions.push('vl.sales_rep_id = :salesRepId');
      params.salesRepId = filters.salesRepId;
    }

    return conditions;
  }

  private vendorConditions(filters: AdminDashboardFilters, params: QueryParams, vendorAlias = 'v'): string[] {
    const conditions: string[] = [];
    if (filters.location) {
      conditions.push(`COALESCE(NULLIF(TRIM(${vendorAlias}.location), ''), 'Unknown location') = :vendorLocation`);
      params.vendorLocation = filters.location;
    }
    if (filters.salesRepId) {
      conditions.push(`${vendorAlias}.sales_rep_id = :vendorSalesRepId`);
      params.vendorSalesRepId = filters.salesRepId;
    }
    return conditions;
  }

  async getSummary(filters: AdminDashboardFilters): Promise<AdminDashboardSummary> {
    const [
      snapshot,
      trends,
      locations,
      products,
      salesReps,
      deliveries,
      outstandingGallons,
      factory,
      topVendorsOwing,
      vendorCredits,
      dataQuality,
      filterOptions,
      vendorStatuses,
    ] = await Promise.all([
      this.getSnapshot(filters),
      this.getTrends(filters),
      this.getLocations(filters),
      this.getProducts(filters),
      this.getSalesReps(filters),
      this.getDeliveries(filters),
      this.getOutstandingGallons(filters),
      this.getFactory(filters),
      this.getVendorAttention(filters, 'owing'),
      this.getVendorAttention(filters, 'credit'),
      this.getDataQuality(filters),
      this.getFilterOptions(),
      this.getVendorStatuses(filters),
    ]);

    return {
      filters,
      snapshot,
      trends,
      locations,
      products,
      salesReps,
      deliveries,
      outstandingGallons,
      factory,
      attention: {
        topVendorsOwing,
        vendorCredits,
        unassignedDeliveries: deliveries.unassignedRequests,
        outstandingDeliveries: deliveries.outstandingRequests,
        outstandingDeliveryQuantity: deliveries.outstandingQuantity,
        lowFactoryStock: factory.lowStockProducts,
      },
      dataQuality,
      filterOptions,
      vendorStatuses,
    };
  }

  private async getVendorStatuses(filters: AdminDashboardFilters): Promise<AdminDashboardVendorStatus[]> {
    const params: QueryParams = {};
    const conditions = this.vendorConditions(filters, params);
    const where = conditions.length ? `AND ${conditions.join(' AND ')}` : '';
    const [rows] = await this.execute<any[]>(
      `SELECT v.vendor_id, v.secondary_vendor_id, v.vendor_name, v.status AS stored_status_id, vs.name AS stored_status_name,
              CASE
                WHEN v.status = 'inactive' THEN 'inactive'
                WHEN latest_payment.latest_payment_at IS NOT NULL
                  AND latest_payment.latest_payment_at < DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 14 DAY) THEN 'dormant'
                WHEN latest_payment.latest_payment_at IS NOT NULL AND v.status = 'dormant' THEN 'active'
                ELSE v.status
              END AS effective_status_id
       FROM vendors v
       LEFT JOIN vendor_statuses vs ON vs.status_id = v.status
       LEFT JOIN (
         SELECT vendor_id, MAX(COALESCE(timestamp, date)) AS latest_payment_at
         FROM visit_logs
         WHERE COALESCE(is_reversed, 0) = 0 AND cash_collected > 0
         GROUP BY vendor_id
       ) latest_payment ON latest_payment.vendor_id = v.vendor_id
       WHERE 1 = 1 ${where}
       ORDER BY v.vendor_name ASC, v.vendor_id ASC`,
      params,
    );
    const [statusRows] = await this.execute<any[]>('SELECT status_id, name FROM vendor_statuses WHERE is_active = 1 ORDER BY status_id ASC');
    const names = new Map((statusRows ?? []).map((row) => [String(row.status_id), String(row.name)]));
    const groups = new Map<string, AdminDashboardVendorStatus>();
    for (const row of rows ?? []) {
      const statusId = String(row.effective_status_id || row.stored_status_id || 'active');
      const statusName = names.get(statusId) ?? (statusId === 'dormant' ? 'Dormant' : statusId === 'inactive' ? 'Inactive' : String(row.stored_status_name || statusId));
      const group = groups.get(statusId) ?? { statusId, statusName, count: 0, vendors: [] };
      group.count += 1;
      group.vendors.push({ vendorId: String(row.vendor_id), secondaryVendorId: row.secondary_vendor_id == null ? undefined : String(row.secondary_vendor_id), vendorName: String(row.vendor_name), statusId, statusName });
      groups.set(statusId, group);
    }
    for (const row of statusRows ?? []) {
      const statusId = String(row.status_id);
      if (!groups.has(statusId)) groups.set(statusId, { statusId, statusName: String(row.name), count: 0, vendors: [] });
    }
    return [...groups.values()].sort((a, b) => a.statusName.localeCompare(b.statusName));
  }

  private async getSnapshot(filters: AdminDashboardFilters): Promise<AdminDashboardSnapshot> {
    const visitParams: QueryParams = {};
    const visitWhere = this.visitConditions(filters, visitParams).join(' AND ');
    const cashParams: QueryParams = {};
    const cashWhere = this.visitConditions(filters, cashParams, 'v', 'COALESCE(vl.cash_collection_date, DATE(vl.timestamp))').join(' AND ');
    const [visitRows] = await this.execute<Array<NumberRow>>(
      `SELECT
         COALESCE(SUM(vl.cash_collected), 0) AS cashCollected,
         COALESCE(SUM(vl.stock_added), 0) AS suppliedQuantity,
         COALESCE(SUM(vl.expected_cash), 0) AS suppliedValue,
         COUNT(*) AS visitCount,
         COUNT(DISTINCT vl.vendor_id) AS vendorsVisited
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       WHERE ${visitWhere}`,
      visitParams,
    );
    const [cashRows] = await this.execute<Array<NumberRow>>(
      `SELECT COALESCE(SUM(vl.cash_collected), 0) AS cashCollected
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       WHERE ${cashWhere}`,
      cashParams,
    );

    const vendorParams: QueryParams = {};
    const vendorConditions = this.vendorConditions(filters, vendorParams);
    const vendorWhere = vendorConditions.length > 0 ? `WHERE ${vendorConditions.join(' AND ')}` : '';
    const [receivableRows] = await this.execute<Array<NumberRow>>(
      `SELECT
         COALESCE(SUM(CASE WHEN vb.balance_owed > 0 THEN vb.balance_owed ELSE 0 END), 0) AS vendorReceivables,
         COUNT(CASE WHEN vb.balance_owed > 0 THEN 1 END) AS vendorsOwing,
         COALESCE(SUM(CASE WHEN vb.balance_owed < 0 THEN ABS(vb.balance_owed) ELSE 0 END), 0) AS vendorCredits,
         COUNT(CASE WHEN vb.balance_owed < 0 THEN 1 END) AS vendorsInCredit
       FROM vendor_balances vb
       INNER JOIN vendors v ON v.vendor_id = vb.vendor_id
       ${vendorWhere}`,
      vendorParams,
    );

    const deliveries = await this.getDeliveries(filters);
    const factory = await this.getFactory(filters);
    const visit = visitRows[0] ?? {};
    const cash = cashRows[0] ?? {};
    const receivables = receivableRows[0] ?? {};

    return {
      period: {
        cashCollected: toNumber(cash.cashCollected),
        suppliedQuantity: toNumber(visit.suppliedQuantity),
        suppliedValue: toNumber(visit.suppliedValue),
        visitCount: toNumber(visit.visitCount),
        vendorsVisited: toNumber(visit.vendorsVisited),
      },
      current: {
        vendorReceivables: toNumber(receivables.vendorReceivables),
        vendorsOwing: toNumber(receivables.vendorsOwing),
        vendorCredits: toNumber(receivables.vendorCredits),
        vendorsInCredit: toNumber(receivables.vendorsInCredit),
        outstandingDeliveryRequests: deliveries.outstandingRequests,
        outstandingDeliveryQuantity: deliveries.outstandingQuantity,
        factoryFinishedStock: factory.finishedStockQuantity,
      },
    };
  }

  private async getTrends(filters: AdminDashboardFilters): Promise<AdminDashboardTrendPoint[]> {
    const visitParams: QueryParams = {};
    const visitWhere = this.visitConditions(filters, visitParams).join(' AND ');
    const [visitRows] = await this.execute<Array<NumberRow & { date: string }>>(
      `SELECT
         vl.date AS date,
         COALESCE(SUM(vl.stock_added), 0) AS suppliedQuantity,
         COALESCE(SUM(vl.expected_cash), 0) AS suppliedValue
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       WHERE ${visitWhere}
       GROUP BY vl.date
       ORDER BY vl.date ASC`,
      visitParams,
    );
    const cashParams: QueryParams = {};
    const cashWhere = this.visitConditions(filters, cashParams, 'v', 'COALESCE(vl.cash_collection_date, DATE(vl.timestamp))').join(' AND ');
    const [cashRows] = await this.execute<Array<NumberRow & { date: string }>>(
      `SELECT
         COALESCE(vl.cash_collection_date, DATE(vl.timestamp)) AS date,
         COALESCE(SUM(vl.cash_collected), 0) AS cashCollected
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       WHERE ${cashWhere}
       GROUP BY COALESCE(vl.cash_collection_date, DATE(vl.timestamp))
       ORDER BY date ASC`,
      cashParams,
    );
    const byDate = new Map<string, AdminDashboardTrendPoint>();
    for (const row of visitRows) {
      const date = String(row.date).slice(0, 10);
      byDate.set(date, { date, cashCollected: 0, suppliedQuantity: toNumber(row.suppliedQuantity), suppliedValue: toNumber(row.suppliedValue) });
    }
    for (const row of cashRows) {
      const date = String(row.date).slice(0, 10);
      const current = byDate.get(date) ?? { date, cashCollected: 0, suppliedQuantity: 0, suppliedValue: 0 };
      current.cashCollected = toNumber(row.cashCollected);
      byDate.set(date, current);
    }

    return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
  }

  private async getLocations(filters: AdminDashboardFilters): Promise<AdminDashboardLocationRow[]> {
    const params: QueryParams = {};
    const where = this.visitConditions(filters, params).join(' AND ');
    if (filters.location) params.activeVendorLocation = filters.location;
    if (filters.salesRepId) params.activeVendorSalesRepId = filters.salesRepId;

    const [rows] = await this.execute<Array<NumberRow & { location: string }>>(
      `SELECT
         location_activity.location,
         location_activity.suppliedQuantity,
         location_activity.suppliedValue,
         location_activity.cashCollected,
         COALESCE(active_vendor_counts.activeVendors, 0) AS activeVendors
       FROM (
         SELECT
           COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location') AS location,
           COALESCE(SUM(vl.stock_added), 0) AS suppliedQuantity,
           COALESCE(SUM(vl.expected_cash), 0) AS suppliedValue,
           COALESCE(SUM(vl.cash_collected), 0) AS cashCollected
         FROM visit_logs vl
         INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
         WHERE ${where}
         GROUP BY COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location')
       ) AS location_activity
       LEFT JOIN (
         SELECT
           COALESCE(NULLIF(TRIM(av.location), ''), 'Unknown location') AS location,
           COUNT(*) AS activeVendors
         FROM vendors av
         WHERE av.status = 'active'
           ${filters.location ? "AND COALESCE(NULLIF(TRIM(av.location), ''), 'Unknown location') = :activeVendorLocation" : ''}
           ${filters.salesRepId ? 'AND av.sales_rep_id = :activeVendorSalesRepId' : ''}
         GROUP BY COALESCE(NULLIF(TRIM(av.location), ''), 'Unknown location')
       ) AS active_vendor_counts ON active_vendor_counts.location = location_activity.location
       ORDER BY location_activity.suppliedQuantity DESC, location_activity.cashCollected DESC
       LIMIT 12`,
      params,
    );

    return rows.map((row) => ({
      location: normalizeLocation(row.location),
      suppliedQuantity: toNumber(row.suppliedQuantity),
      suppliedValue: toNumber(row.suppliedValue),
      cashCollected: toNumber(row.cashCollected),
      activeVendors: toNumber(row.activeVendors),
    }));
  }

  private async getProducts(filters: AdminDashboardFilters): Promise<AdminDashboardProductRow[]> {
    const params: QueryParams = {};
    const where = this.visitConditions(filters, params).join(' AND ');
    const [rows] = await this.execute<Array<NumberRow & { productId: string; productName: string; unit: string }>>(
      `SELECT
         p.product_id AS productId,
         p.product_name AS productName,
         p.unit AS unit,
         COALESCE(SUM(vl.stock_added), 0) AS suppliedQuantity,
         COALESCE(SUM(vl.expected_cash), 0) AS suppliedValue,
         COALESCE(SUM(vl.cash_collected), 0) AS cashCollected
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       INNER JOIN products p ON p.product_id = vl.product_id
       WHERE ${where}
       GROUP BY p.product_id, p.product_name, p.unit
       ORDER BY suppliedQuantity DESC, suppliedValue DESC, p.product_name ASC
       LIMIT 12`,
      params,
    );

    return rows.map((row) => ({
      productId: String(row.productId),
      productName: String(row.productName),
      unit: String(row.unit),
      suppliedQuantity: toNumber(row.suppliedQuantity),
      suppliedValue: toNumber(row.suppliedValue),
      cashCollected: toNumber(row.cashCollected),
    }));
  }

  private async getSalesReps(filters: AdminDashboardFilters): Promise<AdminDashboardSalesRepRow[]> {
    const params: QueryParams = {};
    const whereFilters = { ...filters, salesRepId: undefined };
    const conditions = this.visitConditions(whereFilters, params, 'v', SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL);
    if (filters.salesRepId) {
      conditions.push(`${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} = :salesRepId`);
      params.salesRepId = filters.salesRepId;
    }
    const where = conditions.join(' AND ');
    const [rows] = await this.execute<Array<{
      salesRepId: string | null;
      salesRepName: string;
      representativeScope: 'id' | 'agent_creator' | 'unassigned';
      representativeFilterId: string | null;
      visits: number | string;
      vendorsVisited: number | string;
      suppliedQuantity: number | string;
      expectedCash: string | number;
      cashCollected: string | number;
    }>>(
      `SELECT
         ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} AS salesRepId,
         CASE
           WHEN ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} IS NOT NULL THEN
             CASE
               WHEN MAX(sr.name) IS NOT NULL THEN MAX(sr.name)
               WHEN SUM(CASE WHEN vl.sales_rep_id IS NOT NULL THEN 1 ELSE 0 END) > 0 THEN 'Representative unavailable'
               ELSE COALESCE(MAX(au.name), MAX(au.username), 'Representative unavailable')
             END
           WHEN MAX(CASE WHEN au.role = 'agent' THEN 1 ELSE 0 END) = 1 THEN COALESCE(MAX(au.name), MAX(au.username), 'Representative unavailable')
           ELSE 'Unassigned sales representative'
         END AS salesRepName,
         CASE
           WHEN ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} IS NOT NULL THEN 'id'
           WHEN MAX(CASE WHEN au.role = 'agent' THEN 1 ELSE 0 END) = 1 THEN 'agent_creator'
           ELSE 'unassigned'
         END AS representativeScope,
         CASE
           WHEN ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} IS NOT NULL THEN ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL}
           ELSE MAX(${SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL})
         END AS representativeFilterId,
         COUNT(*) AS visits,
         COUNT(DISTINCT vl.vendor_id) AS vendorsVisited,
         COALESCE(SUM(vl.stock_added), 0) AS suppliedQuantity,
         CAST(COALESCE(SUM(vl.expected_cash), 0) AS CHAR) AS expectedCash,
         CAST(COALESCE(SUM(vl.cash_collected), 0) AS CHAR) AS cashCollected
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       LEFT JOIN app_users au ON au.user_id = vl.created_by
       LEFT JOIN sales_reps sr ON sr.sales_rep_id = ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL}
       WHERE ${where}
       GROUP BY ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL}, ${SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL},
                vl.sales_rep_id, au.role, au.sales_rep_id, au.user_id
       ORDER BY COALESCE(SUM(vl.cash_collected), 0) DESC, COALESCE(SUM(vl.stock_added), 0) DESC
       LIMIT 12`,
      params,
    );

    return rows.map((row) => {
      const hasSalesRepId = row.salesRepId !== null && row.salesRepId !== undefined;
      const representativeStatus = row.representativeScope === 'unassigned'
        ? 'unassigned' as const
        : String(row.salesRepName ?? '').trim() === 'Representative unavailable'
          ? 'unresolved' as const
          : 'assigned' as const;
      return {
        salesRepId: hasSalesRepId ? String(row.salesRepId) : undefined,
        salesRepName: String(row.salesRepName ?? (row.representativeScope === 'unassigned' ? 'Unassigned sales representative' : 'Representative unavailable')),
        representativeStatus,
        representativeFilterScope: row.representativeScope,
        representativeFilterId: row.representativeFilterId == null ? undefined : String(row.representativeFilterId),
        visits: toNumber(row.visits),
        vendorsVisited: toNumber(row.vendorsVisited),
        suppliedQuantity: toNumber(row.suppliedQuantity),
        expectedCash: String(row.expectedCash ?? '0.00'),
        cashCollected: String(row.cashCollected ?? '0.00'),
      };
    });
  }

  private async getDeliveries(filters: AdminDashboardFilters): Promise<AdminDashboardDeliverySummary> {
    const productCondition = filters.productId ? 'AND item.product_id = :deliveryProductId' : '';
    const params: QueryParams = filters.productId ? { deliveryProductId: filters.productId } : {};
    const [rows] = await this.execute<Array<NumberRow>>(
      `SELECT
         COUNT(DISTINCT d.delivery_id) AS outstandingRequests,
         COALESCE(SUM(item.quantity), 0) AS outstandingQuantity,
         COUNT(DISTINCT CASE WHEN d.status = 'pending' AND d.claimed_by IS NULL THEN d.delivery_id END) AS unassignedRequests
       FROM deliveries d
       JOIN JSON_TABLE(
         d.items,
         '$[*]' COLUMNS (
           product_id VARCHAR(64) PATH '$.product_id',
           quantity DECIMAL(18, 3) PATH '$.quantity'
         )
       ) AS item ON TRUE
       WHERE d.status IN ('pending', 'ongoing')
       ${productCondition}`,
      params,
    );
    const row = rows[0] ?? {};
    return {
      outstandingRequests: toNumber(row.outstandingRequests),
      outstandingQuantity: toNumber(row.outstandingQuantity),
      unassignedRequests: toNumber(row.unassignedRequests),
    };
  }

  private async getOutstandingGallons(filters: AdminDashboardFilters): Promise<AdminDashboardGallonsSummary> {
    const params: QueryParams = { completedDeliveryStatus: "delivered" };
    const productFilter = filters.productId ? 'AND item.product_id = :gallonProductId' : '';
    if (filters.productId) params.gallonProductId = filters.productId;
    const vendorFilter = [
      filters.location ? "COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location') = :gallonLocation" : '',
      filters.salesRepId ? 'v.sales_rep_id = :gallonSalesRepId' : '',
    ].filter(Boolean).join(' AND ');
    if (filters.location) params.gallonLocation = filters.location;
    if (filters.salesRepId) params.gallonSalesRepId = filters.salesRepId;
    const vendorWhere = vendorFilter ? `WHERE ${vendorFilter}` : '';
    const [rows] = await this.execute<any[]>(
      `WITH phone_matches AS (
         SELECT d0.delivery_id, MIN(v0.vendor_id) AS phone_vendor_id, COUNT(v0.vendor_id) AS phone_match_count
         FROM deliveries d0
         LEFT JOIN vendors v0 ON v0.phone = d0.customer_phone
         WHERE d0.vendor_id IS NULL
         GROUP BY d0.delivery_id
       ), resolved_deliveries AS (
         SELECT d.delivery_id, d.vendor_id, d.customer_phone,
                CASE WHEN d.vendor_id IS NOT NULL THEN d.vendor_id
                     WHEN pm.phone_match_count = 1 THEN pm.phone_vendor_id
                     ELSE NULL END AS resolved_vendor_id
         FROM deliveries d
         LEFT JOIN phone_matches pm ON pm.delivery_id = d.delivery_id
         WHERE d.status = :completedDeliveryStatus
       ), delivered AS (
         SELECT rd.resolved_vendor_id AS vendor_id, COALESCE(SUM(item.quantity), 0) AS gallons_delivered
         FROM resolved_deliveries rd
         INNER JOIN deliveries d ON d.delivery_id = rd.delivery_id
         JOIN JSON_TABLE(d.items, '$[*]' COLUMNS (
           product_id VARCHAR(64) PATH '$.product_id',
           quantity DECIMAL(18, 3) PATH '$.quantity'
         )) AS item ON TRUE
         INNER JOIN products p ON p.product_id = item.product_id
         LEFT JOIN vendors v ON v.vendor_id = rd.resolved_vendor_id
         ${vendorWhere}
         ${vendorWhere ? 'AND' : 'WHERE'} UPPER(p.product_name) LIKE '%DEYGEH%'
           AND CAST(REGEXP_SUBSTR(p.unit, '[0-9]+(?:\\.[0-9]+)?') AS DECIMAL(10, 2)) >= 18
           ${productFilter}
         GROUP BY rd.resolved_vendor_id
       ), returned AS (
         SELECT rd.resolved_vendor_id AS vendor_id, COALESCE(SUM(r.quantity_received), 0) AS empty_returned
         FROM resolved_deliveries rd
         INNER JOIN delivery_empty_gallon_returns r ON r.delivery_id = rd.delivery_id
         LEFT JOIN vendors v ON v.vendor_id = rd.resolved_vendor_id
         ${vendorWhere}
         GROUP BY rd.resolved_vendor_id
       ), vendor_totals AS (
         SELECT vendor_id FROM delivered
         UNION
         SELECT vendor_id FROM returned
       )
       SELECT vt.vendor_id,
              COALESCE(v.vendor_name, 'Unlinked') AS vendor_name,
              COALESCE(d.gallons_delivered, 0) AS gallons_delivered,
              COALESCE(r.empty_returned, 0) AS empty_returned
       FROM vendor_totals vt
       LEFT JOIN delivered d ON d.vendor_id <=> vt.vendor_id
       LEFT JOIN returned r ON r.vendor_id <=> vt.vendor_id
       LEFT JOIN vendors v ON v.vendor_id = vt.vendor_id
       ORDER BY (COALESCE(d.gallons_delivered, 0) - COALESCE(r.empty_returned, 0)) DESC, vendor_name ASC`,
      params,
    );
    const vendors = (rows ?? []).map((row) => {
      const gallonsDelivered = toNumber(row.gallons_delivered);
      const emptyReturned = toNumber(row.empty_returned);
      return {
        vendorId: row.vendor_id == null ? undefined : String(row.vendor_id),
        vendorName: String(row.vendor_name || 'Unlinked'),
        gallonsDelivered,
        emptyReturned,
        outstanding: gallonsDelivered - emptyReturned,
      };
    });
    const totalGallonsDelivered = vendors.reduce((sum, row) => sum + row.gallonsDelivered, 0);
    const totalEmptyGallonsReturned = vendors.reduce((sum, row) => sum + row.emptyReturned, 0);
    return {
      totalGallonsDelivered,
      totalEmptyGallonsReturned,
      outstandingGallons: totalGallonsDelivered - totalEmptyGallonsReturned,
      vendorsWithOutstandingGallons: vendors.filter((row) => row.outstanding > 0).length,
      vendors: vendors.filter((row) => row.outstanding > 0),
    };
  }

  private async getFactory(filters: AdminDashboardFilters): Promise<AdminDashboardFactorySummary> {
    const productCurrentCondition = filters.productId ? 'AND p.product_id = :factoryProductId' : '';
    const productParams: QueryParams = filters.productId ? { factoryProductId: filters.productId } : {};
    const [inventoryRows] = await this.execute<Array<NumberRow & { productId: string; productName: string; unit: string }>>(
      `SELECT
         p.product_id AS productId,
         p.product_name AS productName,
         p.unit AS unit,
         COALESCE(fi.current_quantity, 0) AS currentQuantity
       FROM products p
       LEFT JOIN factory_inventory fi ON fi.product_id = p.product_id
       WHERE p.active = TRUE
       ${productCurrentCondition}
       ORDER BY p.product_name ASC`,
      productParams,
    );

    const products = inventoryRows.map((row) => ({
      productId: String(row.productId),
      productName: String(row.productName),
      unit: String(row.unit),
      currentQuantity: toNumber(row.currentQuantity),
    }));

    const movementParams: QueryParams = { startDateTime: `${filters.startDate} 00:00:00`, endDateTime: `${filters.endDate} 23:59:59` };
    const movementConditions = ['e.status = \'active\'', 'e.occurred_at >= :startDateTime', 'e.occurred_at <= :endDateTime'];
    if (filters.productId) {
      movementConditions.push('m.product_id = :factoryMovementProductId');
      movementParams.factoryMovementProductId = filters.productId;
    }
    const [movementRows] = await this.execute<Array<NumberRow>>(
      `SELECT
         COALESCE(SUM(CASE WHEN e.movement_type = 'production' THEN m.quantity ELSE 0 END), 0) AS productionQuantity,
         COALESCE(SUM(CASE WHEN e.movement_type = 'leaving_factory' THEN m.quantity ELSE 0 END), 0) AS outflowQuantity
       FROM factory_movement_events e
       INNER JOIN factory_stock_movements m ON m.event_id = e.event_id
       WHERE ${movementConditions.join(' AND ')}`,
      movementParams,
    );

    const [lowRows] = await this.execute<Array<NumberRow & { productId: string; productName: string; unit: string }>>(
      `SELECT
         p.product_id AS productId,
         p.product_name AS productName,
         p.unit AS unit,
         COALESCE(fi.current_quantity, 0) AS currentQuantity
       FROM products p
       LEFT JOIN factory_inventory fi ON fi.product_id = p.product_id
       WHERE p.active = TRUE
         AND p.low_stock_threshold > 0
         AND COALESCE(fi.current_quantity, 0) <= p.low_stock_threshold
         ${filters.productId ? 'AND p.product_id = :lowStockProductId' : ''}
       ORDER BY COALESCE(fi.current_quantity, 0) ASC, p.product_name ASC
       LIMIT 8`,
      filters.productId ? { lowStockProductId: filters.productId } : {},
    );

    const movement = movementRows[0] ?? {};
    return {
      finishedStockQuantity: products.reduce((sum, item) => sum + item.currentQuantity, 0),
      products,
      productionQuantity: toNumber(movement.productionQuantity),
      outflowQuantity: toNumber(movement.outflowQuantity),
      lowStockProducts: lowRows.map((row) => ({
        productId: String(row.productId),
        productName: String(row.productName),
        unit: String(row.unit),
        currentQuantity: toNumber(row.currentQuantity),
      })),
    };
  }

  private async getVendorAttention(filters: AdminDashboardFilters, mode: 'owing' | 'credit'): Promise<AdminDashboardVendorAttention[]> {
    const params: QueryParams = {};
    const conditions = this.vendorConditions(filters, params);
    conditions.push(mode === 'owing' ? 'vb.balance_owed > 0' : 'vb.balance_owed < 0');
    const [rows] = await this.execute<Array<NumberRow & { vendorId: string; vendorName: string; location: string }>>(
      `SELECT
         v.vendor_id AS vendorId,
         v.secondary_vendor_id AS secondaryVendorId,
         v.vendor_name AS vendorName,
         COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location') AS location,
         ${mode === 'owing' ? 'vb.balance_owed' : 'ABS(vb.balance_owed)'} AS amount
       FROM vendor_balances vb
       INNER JOIN vendors v ON v.vendor_id = vb.vendor_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY amount DESC, v.vendor_name ASC
       LIMIT 8`,
      params,
    );

    return rows.map((row) => ({
      vendorId: String(row.vendorId),
      secondaryVendorId: row.secondaryVendorId == null ? undefined : String(row.secondaryVendorId),
      vendorName: String(row.vendorName),
      location: normalizeLocation(row.location),
      amount: toNumber(row.amount),
    }));
  }

  private async getDataQuality(filters: AdminDashboardFilters): Promise<AdminDashboardDataQuality> {
    const params: QueryParams = { startDate: filters.startDate, endDate: filters.endDate };
    if (filters.productId) params.productId = filters.productId;
    if (filters.location) params.location = filters.location;
    if (filters.salesRepId) params.salesRepId = filters.salesRepId;

    const [unknownLocationRows] = await this.execute<Array<NumberRow>>(
      "SELECT COUNT(*) AS count FROM vendors WHERE status = 'active' AND NULLIF(TRIM(location), '') IS NULL",
    );

    const visitParams: QueryParams = {};
    const visitWhere = this.visitConditions(filters, visitParams).join(' AND ');
    const [missingActorRows] = await this.execute<Array<NumberRow>>(
      `SELECT COUNT(*) AS count
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id
       WHERE ${visitWhere}
         AND (sr.sales_rep_id IS NULL OR vl.created_by IS NULL OR vl.created_by = '')`,
      visitParams,
    );
    const [reversedRows] = await this.execute<Array<NumberRow>>(
      `SELECT COUNT(*) AS count
       FROM visit_logs vl
       INNER JOIN vendors v ON v.vendor_id = vl.vendor_id
       WHERE vl.date >= :startDate
         AND vl.date <= :endDate
         AND COALESCE(vl.is_reversed, 0) = 1
         ${filters.productId ? 'AND vl.product_id = :productId' : ''}
         ${filters.location ? "AND COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location') = :location" : ''}
         ${filters.salesRepId ? 'AND vl.sales_rep_id = :salesRepId' : ''}`,
      params,
    );

    return {
      unknownLocationVendors: toNumber(unknownLocationRows[0]?.count),
      visitRowsWithMissingActor: toNumber(missingActorRows[0]?.count),
      reversedVisitRowsExcluded: toNumber(reversedRows[0]?.count),
      notes: [
        'Vendor supply is shown as supplied quantity/value, not sales or revenue.',
        'Reversed visit records are excluded from active activity metrics.',
        'Location is based on free-text vendor location values.',
        'stock_sold is not used because it is not a reliable completed-sales metric in the current model.',
      ],
    };
  }

  private async getFilterOptions(): Promise<AdminDashboardFilterOptions> {
    const [locationRows] = await this.execute<Array<{ location: string }>>(
      `SELECT DISTINCT COALESCE(NULLIF(TRIM(location), ''), 'Unknown location') AS location
       FROM vendors
       ORDER BY location ASC`,
    );
    return {
      locations: locationRows.map((row) => normalizeLocation(row.location)),
    };
  }
}
