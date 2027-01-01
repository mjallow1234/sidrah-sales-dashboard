import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAgentRole, isAdminOrSupervisorRole } from '@/lib/authorization';
import { assertAgentCanOperateVendor } from '@/services/vendorAccess';
import { getProductFinancialSummary } from '@/services/productFinancialTrackingService';
import { effectiveOutstandingTotal, getEffectiveProductBalances, unattributedHistoricalDebt } from '@/services/vendorProductReconciliationService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAgentRole(session.role) && !isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  const vendorId = request.nextUrl.searchParams.get('vendorId')?.trim();
  if (!vendorId) return NextResponse.json({ status: 'error', message: 'vendorId is required.' }, { status: 400 });
  const connection = await getPool().getConnection();
  try {
    const [vendors] = await connection.query<any[]>(`SELECT v.sales_rep_id,
      (SELECT a.agent_user_id FROM agent_vendor_accountability_assignments a WHERE a.vendor_id = v.vendor_id AND a.status = 'active' ORDER BY a.assigned_at DESC LIMIT 1) AS accountable_agent_user_id,
      (SELECT u.name FROM agent_vendor_accountability_assignments a JOIN app_users u ON u.user_id = a.agent_user_id WHERE a.vendor_id = v.vendor_id AND a.status = 'active' ORDER BY a.assigned_at DESC LIMIT 1) AS accountable_agent_name
      FROM vendors v WHERE v.vendor_id = ? LIMIT 1`, [vendorId]);
    if (!vendors[0]) return NextResponse.json({ status: 'error', message: 'Vendor was not found.' }, { status: 404 });
    assertAgentCanOperateVendor({ actorRole: session.role, actorSalesRepId: session.sales_rep_id, vendorSalesRepId: vendors[0].sales_rep_id });
    const summary = await getProductFinancialSummary(connection, vendorId);
    const effectiveProducts = await getEffectiveProductBalances(connection, vendorId, summary.products);
    const productBalances = effectiveProducts.map((row) => ({
      product_id: String(row.product_id),
      product_name: String(row.product_name),
      outstanding_value: String(row.outstanding_value ?? '0.00'),
    }));
    const [collectorRows] = await connection.query<any[]>(`SELECT user_id, name, role FROM app_users
      WHERE status = 'active' AND role IN ('agent', 'delivery', 'foreman', 'supervisor', 'admin', 'super_admin') ORDER BY name ASC`);
    return NextResponse.json({ data: {
      products: effectiveProducts.filter((row) => Number(row.outstanding_value ?? 0) > 0).map((row) => ({
        product_id: String(row.product_id),
        product_name: String(row.product_name),
        outstanding_value: String(row.outstanding_value ?? '0.00'),
        allocated_payments: String(row.allocated_payments ?? '0.00'),
      })),
      product_balances: productBalances,
      unapplied_amount: summary.unappliedAmount,
      authoritative_balance: summary.authoritativeBalance,
      historical_debt_outstanding: unattributedHistoricalDebt(summary.authoritativeBalance, effectiveProducts),
      reconciliation_difference: (Number(summary.authoritativeBalance ?? 0) - effectiveOutstandingTotal(effectiveProducts)).toFixed(2),
      accountable_agent: vendors[0].accountable_agent_user_id ? { user_id: String(vendors[0].accountable_agent_user_id), name: String(vendors[0].accountable_agent_name ?? vendors[0].accountable_agent_user_id) } : null,
      cash_collectors: collectorRows.map((row) => ({ user_id: String(row.user_id), name: String(row.name), role: String(row.role) })),
    } });
  } finally {
    connection.release();
  }
}
