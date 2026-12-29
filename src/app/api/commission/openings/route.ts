import { NextRequest, NextResponse } from 'next/server';
import { getVerifiedSession, forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { getCommissionOpenings } from '@/services/commissionOpeningService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request); if (!session) return unauthorizedResponse(); if (!isAdminRole(session.role)) return forbiddenResponse();
  return NextResponse.json({ success: true, data: await getCommissionOpenings(session.userId ?? '', session.role as any) });
}
export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request); if (!session) return unauthorizedResponse(); if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    return NextResponse.json({ success: false, message: 'Historical Opening is disabled by policy. Historical obligations are never imported into the commission ledger.' }, { status: 409 });
  } catch (error) {
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
