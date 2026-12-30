import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { getProductFinancialSummary } from '@/services/productFinancialTrackingService';

export async function GET(request: NextRequest, context: { params: Promise<{ vendorId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  const { vendorId } = await context.params;
  const connection = await getPool().getConnection();
  try {
    try {
      return NextResponse.json({ data: await getProductFinancialSummary(connection, vendorId) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const upgrade8TableMissing = /ER_NO_SUCH_TABLE|doesn't exist|unknown table/i.test(message)
        && /product_obligations|product_payment|product_accountability|commission_activation|commission_entries/i.test(message);
      if (!upgrade8TableMissing) throw error;
      // Upgrade 8 is additive. Until its migrations are applied, return an
      // unavailable optional section instead of breaking legacy Vendor Details.
      return NextResponse.json({ data: null, unavailable: 'upgrade8_schema_not_initialized' });
    }
  } finally {
    connection.release();
  }
}
