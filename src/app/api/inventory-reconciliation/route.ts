import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getVerifiedSession, unauthorizedResponse, forbiddenResponse } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import {
  createHistoricalStockMovementCorrection,
  createPhysicalInventoryAdjustment,
  listHistoricalInventoryRecords,
  previewHistoricalStockMovementCorrection,
  previewPhysicalInventory,
  reverseHistoricalStockMovementCorrection,
  reversePhysicalInventoryAdjustment,
} from '@/services/historicalInventoryReconciliationService';

export async function GET(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try { return NextResponse.json({ status: 'success', data: await listHistoricalInventoryRecords() }, { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return NextResponse.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load inventory reconciliation history.' }, { status: 500 }); }
}

export async function POST(request: NextRequest) {
  const session = await getVerifiedSession(request);
  if (!session) return unauthorizedResponse();
  if (!isAdminRole(session.role)) return forbiddenResponse();
  try {
    const body = await request.json();
    if (body.action === 'preview-physical') return NextResponse.json({ status: 'success', data: await previewPhysicalInventory(body) });
    if (body.action === 'physical') return NextResponse.json({ status: 'success', data: await createPhysicalInventoryAdjustment(body, session.userId ?? '') }, { status: 201 });
    if (body.action === 'reverse-physical') return NextResponse.json({ status: 'success', data: await reversePhysicalInventoryAdjustment(String(body.adjustment_id), String(body.reason ?? ''), session.userId ?? '', body.operation_id) }, { status: 201 });
    if (body.action === 'preview-movement') return NextResponse.json({ status: 'success', data: await previewHistoricalStockMovementCorrection(String(body.movement_id), Number(body.corrected_quantity)) });
    if (body.action === 'movement') return NextResponse.json({ status: 'success', data: await createHistoricalStockMovementCorrection(body, session.userId ?? '') }, { status: 201 });
    if (body.action === 'reverse-movement') return NextResponse.json({ status: 'success', data: await reverseHistoricalStockMovementCorrection(String(body.correction_id), String(body.reason ?? ''), session.userId ?? '', body.operation_id) }, { status: 201 });
    return NextResponse.json({ status: 'error', message: 'Unsupported inventory reconciliation action.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ status: 'error', message: error instanceof Error ? error.message : 'Inventory reconciliation failed; no changes were applied.' }, { status: 400 });
  }
}
