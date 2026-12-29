import type { NextRequest } from 'next/server';
import { query as dbQuery } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAgentRole, isAdminOrSupervisorRole, isAdminRole } from '@/lib/authorization';
import { isValidActivityDate, parseSalesActivityDetailFilter } from '@/lib/dashboard/salesActivityDetailFilter.mjs';
import { SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL, SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL } from '@/lib/dashboard/salesActivityCollectionDate.mjs';
import {
  SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL,
  SALES_ACTIVITY_EFFECTIVE_REP_NAME_SQL,
  SALES_ACTIVITY_REPRESENTATIVE_SCOPE_SQL,
  resolveEffectiveSalesRepresentative,
} from '@/lib/dashboard/salesActivityAttribution.mjs';

function formatDateValue(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().split('T')[0];
  }
  return value === null || value === undefined ? '' : String(value);
}

function normalizeOptionalDate(value: unknown): string | undefined {
  const formatted = formatDateValue(value);
  return formatted && !['0000-00-00', '0000-00-00T00:00:00.000Z'].includes(formatted) ? formatted : undefined;
}

function formatDateTimeValue(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value === null || value === undefined ? '' : String(value);
}

function hasPositiveDecimal(value: unknown): boolean {
  const amount = String(value ?? '0').trim();
  return /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount) && /[1-9]/.test(amount);
}

function mapVisitLogRow(row: any): Record<string, unknown> {
  const creatorId = row.created_by == null ? undefined : String(row.created_by);
  const modifierId = row.updated_by == null ? undefined : String(row.updated_by);
  const creatorRole = row.creator_role == null ? undefined : String(row.creator_role);
  const creatorSalesRepId = row.creator_sales_rep_id == null ? undefined : String(row.creator_sales_rep_id);
  const modifierRole = row.updated_by_role == null ? undefined : String(row.updated_by_role);
  const modifierSalesRepId = row.updated_by_sales_rep_id == null ? undefined : String(row.updated_by_sales_rep_id);
  const effectiveAttribution = row.representative_scope == null ? undefined : resolveEffectiveSalesRepresentative({
    salesRepId: row.sales_rep_id == null ? null : String(row.sales_rep_id),
    salesRepName: row.effective_sales_rep_name == null ? null : String(row.effective_sales_rep_name),
    creator: { user_id: creatorId, role: creatorRole, sales_rep_id: creatorSalesRepId },
  });
  const effectiveSalesRepId = row.effective_sales_rep_id == null ? undefined : String(row.effective_sales_rep_id);
  const creatorIdentityKey = creatorRole === 'agent' && creatorSalesRepId
    ? `rep:${creatorSalesRepId}`
    : creatorId ? `user:${creatorId}` : undefined;
  const modifierIdentityKey = modifierRole === 'agent' && modifierSalesRepId
    ? `rep:${modifierSalesRepId}`
    : modifierId ? `user:${modifierId}` : undefined;
  return {
    visit_id: String(row.visit_id),
    timestamp: formatDateTimeValue(row.timestamp),
    date: formatDateValue(row.date),
    vendor_id: String(row.vendor_id),
    secondary_vendor_id: row.secondary_vendor_id == null ? undefined : String(row.secondary_vendor_id),
    vendor_name: row.vendor_name === null ? undefined : String(row.vendor_name),
    product_id: String(row.product_id),
    product_name: row.product_name === null ? undefined : String(row.product_name),
    sales_rep_id: row.sales_rep_id === null || row.sales_rep_id === undefined ? undefined : String(row.sales_rep_id),
    sales_rep_name: row.sales_rep_name === null ? undefined : String(row.sales_rep_name),
    effective_sales_rep_id: effectiveAttribution?.salesRepId ?? effectiveSalesRepId,
    effective_sales_rep_name: effectiveAttribution?.salesRepName ?? (row.effective_sales_rep_name == null ? undefined : String(row.effective_sales_rep_name)),
    effective_sales_rep_identity_key: effectiveAttribution?.status === 'unresolved' ? undefined : effectiveAttribution?.identityKey,
    representative_scope: row.representative_scope === null || row.representative_scope === undefined ? undefined : String(row.representative_scope),
    opening_stock: Number(row.opening_stock) || 0,
    stock_sold: Number(row.stock_sold) || 0,
    stock_added: Number(row.stock_added) || 0,
    cash_collected: Number(row.cash_collected) || 0,
    cash_collected_exact: row.cash_collected == null ? '0.00' : String(row.cash_collected),
    cash_collection_date: row.cash_collection_date === null ? undefined : formatDateValue(row.cash_collection_date),
    effective_cash_collection_date: normalizeOptionalDate(row.effective_cash_collection_date),
    effective_sales_activity_date: formatDateValue(row.effective_sales_activity_date),
    cash_collection_date_is_fallback: hasPositiveDecimal(row.cash_collected)
      && (row.cash_collection_date == null || ['', '0000-00-00'].includes(String(row.cash_collection_date).trim())),
    expected_cash: Number(row.expected_cash) || 0,
    expected_cash_exact: row.expected_cash == null ? '0.00' : String(row.expected_cash),
    unit_price: Number(row.unit_price) || 0,
    closing_stock: Number(row.closing_stock) || 0,
    payment_method: row.payment_method === null ? '' : String(row.payment_method),
    payment_reference: row.payment_reference === null ? undefined : String(row.payment_reference),
    client_transaction_id: row.client_transaction_id === null ? undefined : String(row.client_transaction_id),
    latitude: row.latitude === null ? undefined : Number(row.latitude),
    longitude: row.longitude === null ? undefined : Number(row.longitude),
    notes: row.notes === null ? undefined : String(row.notes),
    actor: row.actor_name === null ? '' : String(row.actor_name),
    created_by: creatorId,
    creator_role: creatorRole,
    creator_sales_rep_id: creatorSalesRepId,
    creator_identity_key: creatorIdentityKey,
    updated_by: modifierId,
    updated_by_role: modifierRole,
    updated_by_sales_rep_id: modifierSalesRepId,
    updated_by_identity_key: modifierIdentityKey,
    updated_by_name: row.updated_by_name === null ? undefined : String(row.updated_by_name),
    is_reversed: Boolean(row.is_reversed === 1 || row.is_reversed === true),
    reversed_at: row.reversed_at === null ? undefined : formatDateTimeValue(row.reversed_at),
    reversed_by: row.reversed_by === null ? undefined : String(row.reversed_by),
    reversed_by_name: row.reversed_by_name === null ? undefined : String(row.reversed_by_name),
    reversal_reason: row.reversal_reason === null ? undefined : String(row.reversal_reason),
    reversal_operation_id: row.reversal_operation_id === null ? undefined : String(row.reversal_operation_id),
  };
}

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) {
    return unauthorizedResponse();
  }

  try {
    const query = request.nextUrl.searchParams;
    const filters: string[] = [];
    const params: Record<string, unknown> = {};
    let startDate = query.get('startDate');
    let endDate = query.get('endDate');

    const vendorId = query.get('vendorId') || query.get('vendor_id');
    const salesRepId = query.get('salesRepId') || query.get('sales_rep_id');
    const productId = query.get('productId') || query.get('product_id');
    const paymentMethod = query.get('paymentMethod') || query.get('payment_method');
    const market = query.get('market');
    const cashCollectionDateBasis = query.get('dateBasis') === 'cash_collection';
    if (query.has('salesActivityDetail') && !isAdminRole(session.role)) return forbiddenResponse();
    let activityDetail: ReturnType<typeof parseSalesActivityDetailFilter>;
    try {
      activityDetail = parseSalesActivityDetailFilter(query);
    } catch (error) {
      return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Invalid activity detail filter.' }, { status: 400 });
    }

    if (activityDetail) {
      if (!cashCollectionDateBasis || !isValidActivityDate(startDate) || !isValidActivityDate(endDate) || startDate > endDate) {
        return Response.json({ status: 'error', message: 'Sales activity details require a valid activity-date range.' }, { status: 400 });
      }
      filters.push(activityDetail.where);
      Object.assign(params, activityDetail.values);
      filters.push('COALESCE(vl.is_reversed, 0) = 0');
    }
    const activityDateExpression = activityDetail
      ? SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL
      : cashCollectionDateBasis
        ? 'COALESCE(vl.cash_collection_date, DATE(vl.timestamp))'
        : 'vl.date';

    if (vendorId) {
      const [[vendorRow]] = await dbQuery<any[]>(
        'SELECT sales_rep_id FROM vendors WHERE vendor_id = ? LIMIT 1',
        [vendorId],
      );

      if (!vendorRow) {
        return Response.json({ status: 'success', data: [] });
      }

      filters.push('vl.vendor_id = :vendor_id');
      params.vendor_id = vendorId;
    }

    if (isAgentRole(session.role) && !vendorId) {
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      if (!startDate && !endDate) {
        startDate = today;
        endDate = today;
      }
      if (session.sales_rep_id) {
        filters.push('vl.sales_rep_id = :session_sales_rep_id');
        params.session_sales_rep_id = session.sales_rep_id;
      }
    }
    if (salesRepId && !activityDetail) {
      filters.push('vl.sales_rep_id = :sales_rep_id');
      params.sales_rep_id = salesRepId;
    }
    if (productId) {
      filters.push('vl.product_id = :product_id');
      params.product_id = productId;
    }
    if (paymentMethod) {
      filters.push('vl.payment_method = :payment_method');
      params.payment_method = paymentMethod;
    }
    if (startDate) {
      filters.push(`${activityDateExpression} >= :startDate`);
      params.startDate = startDate;
    }
    if (endDate) {
      filters.push(`${activityDateExpression} <= :endDate`);
      params.endDate = endDate;
    }
    if (market) {
      filters.push('v.location = :market');
      params.market = market;
    }

    const joinClause = [
      'LEFT JOIN app_users au ON au.user_id = vl.created_by',
      'LEFT JOIN app_users modified_by_user ON modified_by_user.user_id = vl.updated_by',
      'LEFT JOIN app_users reversal_user ON reversal_user.user_id = vl.reversed_by',
      'LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id',
      'LEFT JOIN vendors vendor_info ON vendor_info.vendor_id = vl.vendor_id',
      'LEFT JOIN products product_info ON product_info.product_id = vl.product_id',
      market ? 'INNER JOIN vendors v ON v.vendor_id = vl.vendor_id' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const orderBy = cashCollectionDateBasis
      ? `${activityDateExpression} DESC, vl.timestamp DESC`
      : 'vl.date DESC, vl.timestamp DESC';
    const selectedCollectionDateExpression = SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL;
    const selectedActivityDate = activityDetail ? `${activityDateExpression} AS effective_sales_activity_date,` : '';
    const selectedActivityAttribution = activityDetail
      ? `${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} AS effective_sales_rep_id, ${SALES_ACTIVITY_EFFECTIVE_REP_NAME_SQL} AS effective_sales_rep_name, ${SALES_ACTIVITY_REPRESENTATIVE_SCOPE_SQL} AS representative_scope, au.role AS creator_role, au.sales_rep_id AS creator_sales_rep_id, modified_by_user.role AS updated_by_role, modified_by_user.sales_rep_id AS updated_by_sales_rep_id,`
      : '';
    const salesRepJoin = activityDetail
      ? `LEFT JOIN sales_reps sr ON sr.sales_rep_id = ${SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL}`
      : 'LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id';
    const activityJoins = joinClause.replace('LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id', salesRepJoin);
    const sql = `SELECT vl.*, ${selectedCollectionDateExpression} AS effective_cash_collection_date, ${selectedActivityDate} ${selectedActivityAttribution} vendor_info.vendor_name AS vendor_name, vendor_info.secondary_vendor_id AS secondary_vendor_id, product_info.product_name AS product_name, sr.name AS sales_rep_name, COALESCE(au.name, au.username) AS actor_name, COALESCE(modified_by_user.name, modified_by_user.username) AS updated_by_name, COALESCE(reversal_user.name, reversal_user.username) AS reversed_by_name FROM visit_logs vl ${activityJoins} ${whereClause} ORDER BY ${orderBy}`;
    const [rows] = await dbQuery<any[]>(sql, params);
    const visitIds = rows.map((row) => String(row.visit_id)).filter(Boolean);
    const restockLinesByVisit = new Map<string, Array<Record<string, unknown>>>();
    const paymentAllocationsByVisit = new Map<string, Array<{ product_id: string; amount: string }>>();
    const paymentSourceVisits = new Set<string>();
    if (visitIds.length > 0) {
      const placeholders = visitIds.map(() => '?').join(',');
      const [obligationRows] = await dbQuery<any[]>(
        `SELECT po.source_visit_id, po.product_id, p.product_name,
                po.supplied_quantity, po.free_quantity,
                CAST(po.original_chargeable_value AS CHAR) AS chargeable_value,
                CAST(po.original_unit_price AS CHAR) AS unit_price
           FROM product_obligations po
           LEFT JOIN products p ON p.product_id = po.product_id
          WHERE po.source_visit_id IN (${placeholders})
          ORDER BY po.created_at ASC, po.obligation_id ASC`,
        visitIds,
      );
      for (const line of obligationRows) {
        const visitKey = String(line.source_visit_id);
        const lines = restockLinesByVisit.get(visitKey) ?? [];
        lines.push({
          product_id: String(line.product_id),
          product_name: line.product_name == null ? undefined : String(line.product_name),
          quantity: Number(line.supplied_quantity) || 0,
          free_quantity: Number(line.free_quantity) || 0,
          chargeable_value: line.chargeable_value == null ? '0.00' : String(line.chargeable_value),
          unit_price: line.unit_price == null ? '0.00' : String(line.unit_price),
        });
        restockLinesByVisit.set(visitKey, lines);
      }
      const [paymentRows] = await dbQuery<any[]>(
        `SELECT pps.source_visit_id, po.product_id,
                CAST(SUM(CASE WHEN pae.entry_sign = 'positive' THEN pae.amount ELSE -pae.amount END) AS CHAR) AS amount
           FROM product_payment_sources pps
           JOIN product_payment_allocation_entries pae ON pae.payment_id = pps.payment_id
           JOIN product_obligations po ON po.obligation_id = pae.obligation_id
          WHERE pps.source_visit_id IN (${placeholders})
            AND pae.entry_type IN ('allocation','reversal')
            AND NOT EXISTS (
              SELECT 1 FROM product_payment_allocation_entries reversal
               WHERE reversal.related_entry_id = pae.allocation_entry_id
                 AND reversal.entry_type = 'reversal'
            )
          GROUP BY pps.source_visit_id, po.product_id
         HAVING SUM(CASE WHEN pae.entry_sign = 'positive' THEN pae.amount ELSE -pae.amount END) > 0`,
        visitIds,
      );
      const [sourceRows] = await dbQuery<any[]>(
        `SELECT DISTINCT source_visit_id FROM product_payment_sources WHERE source_visit_id IN (${placeholders})`,
        visitIds,
      );
      for (const source of sourceRows) paymentSourceVisits.add(String(source.source_visit_id));
      for (const allocation of paymentRows) {
        const visitKey = String(allocation.source_visit_id);
        const allocations = paymentAllocationsByVisit.get(visitKey) ?? [];
        allocations.push({ product_id: String(allocation.product_id), amount: String(allocation.amount) });
        paymentAllocationsByVisit.set(visitKey, allocations);
      }
    }

    return Response.json({
      status: 'success',
      data: rows.map((row) => ({
        ...mapVisitLogRow(row),
        restock_lines: restockLinesByVisit.get(String(row.visit_id)) ?? [],
        payment_allocations: paymentAllocationsByVisit.get(String(row.visit_id)) ?? [],
        payment_source_recorded: paymentSourceVisits.has(String(row.visit_id)),
      })),
    });
  } catch (error: unknown) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
