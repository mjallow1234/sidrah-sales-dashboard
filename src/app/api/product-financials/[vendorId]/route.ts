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
    return NextResponse.json({ data: await getProductFinancialSummary(connection, vendorId) });
  } finally {
    connection.release();
  }
}
