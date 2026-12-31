import type { NextRequest } from 'next/server';
import { forbiddenResponse, unauthorizedResponse } from '@/lib/session';
import { getVerifiedSession } from '@/lib/session';
import { isAdminRole } from '@/lib/authorization';
import { createAdjustment, createBulkAdjustments, listAdjustments, previewAdjustment, previewReversal, reverseAdjustment, type AdjustmentInput } from '@/services/vendorReconciliationService';

function adminSession(request: NextRequest) { return getVerifiedSession(request).then((session) => !session ? unauthorizedResponse() : !isAdminRole(session.role) || !session.userId ? forbiddenResponse() : session); }
function publicAdjustmentError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : '';
  console.error('[vendor-adjustments]', error);
  if (/COM_STMT_EXECUTE|Incorrect arguments/i.test(message)) return 'The adjustment could not be saved because of a database parameter error. No changes were applied; please retry.';
  return message || fallback;
}
export async function GET(request: NextRequest) { const session = await adminSession(request); if (session instanceof Response) return session; try { return Response.json({ status: 'success', data: await listAdjustments({ vendorId: request.nextUrl.searchParams.get('vendorId') ?? undefined, productId: request.nextUrl.searchParams.get('productId') ?? undefined, search: request.nextUrl.searchParams.get('search') ?? undefined }) }, { headers: { 'Cache-Control': 'no-store' } }); } catch (error) { return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load adjustments.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } }); } }
export async function POST(request: NextRequest) { const session = await adminSession(request); if (session instanceof Response) return session; try { const body = await request.json(); if (body.action === 'preview') return Response.json({ status: 'success', data: await previewAdjustment(body as AdjustmentInput) }); if (body.action === 'reverse-preview') return Response.json({ status: 'success', data: await previewReversal(String(body.adjustment_id)) }); if (body.action === 'reverse') return Response.json({ status: 'success', data: await reverseAdjustment(String(body.adjustment_id), String(body.reason ?? ''), session.userId!, String(body.operation_id ?? '')) }); if (Array.isArray(body.adjustments)) return Response.json({ status: 'success', data: await createBulkAdjustments(body.adjustments as AdjustmentInput[], session.userId!, String(body.batch_reference ?? '')) }, { status: 201 }); return Response.json({ status: 'success', data: await createAdjustment(body as AdjustmentInput, session.userId!) }, { status: 201 }); } catch (error) { return Response.json({ status: 'error', message: publicAdjustmentError(error, 'Unable to save adjustment.') }, { status: 400 }); } }
