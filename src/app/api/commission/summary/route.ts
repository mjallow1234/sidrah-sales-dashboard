import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminOrSupervisorRole } from '@/lib/authorization';
import { getCommissionDashboard } from '@/services/commissionService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request); if (!session) return unauthorizedResponse();
  const requested = new URL(request.url).searchParams.get('agent_user_id');
  const admin = isAdminOrSupervisorRole(session.role);
  if (requested && !admin && requested !== session.userId) return forbiddenResponse();
  try { return NextResponse.json({ success: true, data: await getCommissionDashboard(getPool() as any, admin ? requested ?? undefined : session.userId) }); }
  catch (error) { return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 500 }); }
}
