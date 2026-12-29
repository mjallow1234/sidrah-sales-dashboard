import { NextRequest, NextResponse } from 'next/server';
import { transaction } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAgentRole, isAdminOrSupervisorRole } from '@/lib/authorization';
import { assertAgentCanOperateVendor } from '@/services/vendorAccess';
import { recordProductPayment } from '@/services/productFinancialTrackingService';

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAgentRole(session.role) && !isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    const result = await transaction(async tx => {
      const [vendors] = await tx.query<any[]>('SELECT v.sales_rep_id, vb.balance_owed FROM vendors v LEFT JOIN vendor_balances vb ON vb.vendor_id=v.vendor_id WHERE v.vendor_id = ? FOR UPDATE', [body.vendor_id]);
      if (!vendors[0]) return NextResponse.json({ success: false, message: 'Vendor was not found.' }, { status: 404 });
      assertAgentCanOperateVendor({ actorRole: session.role, actorSalesRepId: session.sales_rep_id, vendorSalesRepId: vendors[0].sales_rep_id });
      return recordProductPayment(tx, {
        operationId: String(body.operation_id ?? ''), sourceVisitId: body.source_visit_id ?? null, vendorId: String(body.vendor_id), amount: String(body.amount), selectedProductId: body.selected_product_id ?? null,
        paymentMethod: String(body.payment_method ?? 'cash'), paymentReference: body.payment_reference ?? null, accountableAgentUserId: session.userId ?? null, createdBy: session.userId ?? null, allocations: body.allocations,
        authoritativeBalanceBeforePayment: vendors[0].balance_owed == null ? null : String(vendors[0].balance_owed),
      });
    });
    if (result instanceof NextResponse) return result;
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
