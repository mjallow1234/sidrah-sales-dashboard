import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminOrSupervisorRole(session.role)) return forbiddenResponse();
  const vendorId = request.nextUrl.searchParams.get('vendorId')?.trim();
  const productId = request.nextUrl.searchParams.get('productId')?.trim();
  if (!vendorId || !productId) return NextResponse.json({ status: 'error', message: 'vendorId and productId are required.' }, { status: 400 });
  const connection = await getPool().getConnection();
  try {
    const rows = await new ProductFinancialTrackingRepository(connection).findMovementObligations(vendorId, productId, false);
    return NextResponse.json({ data: rows.map((row) => {
      const suppliedQuantity = Number(row.supplied_quantity);
      const movedQuantity = Number(row.moved_quantity ?? 0);
      const chargeableQuantity = Number(row.chargeable_quantity);
      const unitPrice = Number(row.original_unit_price);
      const allocatedAmount = Math.max(0, Number(row.allocated_amount ?? 0));
      const fullyPaidUnits = unitPrice > 0 ? Math.min(chargeableQuantity, Math.floor(allocatedAmount / unitPrice)) : 0;
      const partiallyPaidUnits = unitPrice > 0 && fullyPaidUnits < chargeableQuantity && allocatedAmount > fullyPaidUnits * unitPrice ? 1 : 0;
      const partiallyRecoveredAmount = unitPrice > 0 && partiallyPaidUnits > 0 ? allocatedAmount - (fullyPaidUnits * unitPrice) : 0;
      const entirelyUnpaidQuantity = Math.max(0, suppliedQuantity - movedQuantity - Math.min(chargeableQuantity, unitPrice > 0 ? Math.ceil(allocatedAmount / unitPrice) : 0));
      return {
      obligation_id: String(row.obligation_id),
      source_reference: String(row.source_reference ?? row.source_visit_id ?? 'Historical supply'),
      supplied_quantity: suppliedQuantity,
      moved_quantity: movedQuantity,
      available_quantity: Math.max(0, suppliedQuantity - movedQuantity),
      entirely_unpaid_quantity: entirelyUnpaidQuantity,
      partially_paid_units: partiallyPaidUnits,
      partially_recovered_amount: partiallyRecoveredAmount,
      fully_paid_units: fullyPaidUnits,
      allocated_amount: allocatedAmount,
      chargeable_quantity: chargeableQuantity,
      original_unit_price: String(row.original_unit_price),
      supplied_at: row.supplied_at,
      };
    }).filter((row) => row.available_quantity > 0) });
  } finally {
    connection.release();
  }
}
