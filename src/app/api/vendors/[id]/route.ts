import type { NextRequest } from 'next/server';
import { getPool } from '@/lib/db';
import { deleteVendor, updateVendor } from '@/services/vendorService';
import { forbiddenResponse, getVerifiedSession, unauthorizedResponse } from '@/lib/session';
import { isAdminRole, isAgentRole, isAdminOrSupervisorRole } from '@/lib/authorization';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import type { Vendor } from '@/lib/types';

function getIdFromUrl(request: NextRequest) {
  const url = new URL(request.url);
  const pathSegments = url.pathname.split('/').filter(Boolean);
  return pathSegments[pathSegments.length - 1] || '';
}

function formatDateValue(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().split('T')[0];
  }
  return value === null || value === undefined ? '' : String(value);
}

function formatDateTimeValue(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value === null || value === undefined ? '' : String(value);
}

function mapVendorRow(row: any): Vendor {
  return {
    vendor_id: String(row.vendor_id),
    secondary_vendor_id: row.secondary_vendor_id == null ? undefined : String(row.secondary_vendor_id),
    vendor_name: String(row.vendor_name),
    phone: String(row.phone),
    location: String(row.location),
    location_latitude: row.location_latitude === null || row.location_latitude === undefined ? null : Number(row.location_latitude),
    location_longitude: row.location_longitude === null || row.location_longitude === undefined ? null : Number(row.location_longitude),
    location_updated_at: row.location_updated_at === null || row.location_updated_at === undefined ? null : formatDateTimeValue(row.location_updated_at),
    location_updated_by: row.location_updated_by === null || row.location_updated_by === undefined ? null : String(row.location_updated_by),
    location_updated_by_name: row.location_updated_by_name === null || row.location_updated_by_name === undefined ? undefined : String(row.location_updated_by_name),
    sales_rep: row.sales_rep_name === null || row.sales_rep_name === undefined ? undefined : String(row.sales_rep_name),
    sales_rep_name: row.sales_rep_name === null || row.sales_rep_name === undefined ? undefined : String(row.sales_rep_name),
    sales_rep_id: row.sales_rep_id === null ? undefined : String(row.sales_rep_id),
    acquired_by: row.acquired_by === null ? undefined : String(row.acquired_by),
    acquired_by_name: row.acquired_by_name === null || row.acquired_by_name === undefined ? undefined : String(row.acquired_by_name),
    vendor_type_id: row.vendor_type_id === null ? undefined : String(row.vendor_type_id),
    vendor_type_name: row.vendor_type_name === null || row.vendor_type_name === undefined ? undefined : String(row.vendor_type_name),
    status_name: row.status_name === null || row.status_name === undefined ? undefined : String(row.status_name),
    assigned_date: row.assigned_date === null ? undefined : formatDateValue(row.assigned_date),
    assigned_by: row.assigned_by === null ? undefined : String(row.assigned_by),
    date_created: formatDateValue(row.date_created),
    last_updated: formatDateTimeValue(row.last_updated),
    status: String(row.status) as Vendor['status'],
    created_by: row.created_by === null ? undefined : String(row.created_by),
    created_by_name: row.created_by_name === null || row.created_by_name === undefined ? undefined : String(row.created_by_name),
    updated_by: row.updated_by === null ? undefined : String(row.updated_by),
  };
}

export async function GET(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.view');
  if (session instanceof Response) return session;

  try {
    const id = getIdFromUrl(request);
    const [rows] = await getPool().query<any[]>(`SELECT v.vendor_id, v.secondary_vendor_id, v.vendor_name, v.phone, v.location, v.location_latitude, v.location_longitude, v.location_updated_at, v.location_updated_by, location_user.name AS location_updated_by_name, v.sales_rep_id, sales_rep.name AS sales_rep_name, v.acquired_by, acquired_name.name AS acquired_by_name, v.vendor_type_id, vt.name AS vendor_type_name, v.assigned_date, v.assigned_by, v.date_created, v.last_updated, v.status, vs.name AS status_name, v.created_by, creator_user.name AS created_by_name, v.updated_by
      FROM vendors v LEFT JOIN acquired_by_names acquired_name ON acquired_name.acquired_by_id = v.acquired_by
      LEFT JOIN sales_reps sales_rep ON sales_rep.sales_rep_id = v.sales_rep_id
      LEFT JOIN vendor_types vt ON vt.vendor_type_id = v.vendor_type_id
      LEFT JOIN vendor_statuses vs ON vs.status_id = v.status
      LEFT JOIN app_users location_user ON location_user.user_id = v.location_updated_by
      LEFT JOIN app_users creator_user ON creator_user.user_id = v.created_by
      WHERE v.vendor_id = ? LIMIT 1`, [id]);
    if (rows.length === 0) {
      return Response.json({ status: 'error', message: 'Vendor not found.' }, { status: 404 });
    }

    const vendor = rows[0];
    return Response.json({ status: 'success', data: mapVendorRow(vendor) });
  } catch (error: unknown) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.edit');
  if (session instanceof Response) return session;
  if (!isAdminOrSupervisorRole(session.role)) {
    return forbiddenResponse();
  }

  try {
    const id = getIdFromUrl(request);
    const payload = await request.json();
    const vendor = await updateVendor(id, {
      ...payload,
      acquired_by_eligible: true,
      updated_by: session.userId,
      actor_role: session.role,
    });
    return Response.json({ status: 'success', data: vendor });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 500
      : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}

export async function DELETE(request: NextRequest) {
  const session = await requirePermission(request, 'vendors.edit');
  if (session instanceof Response) return session;
  if (!isAdminRole(session.role)) return forbiddenResponse();

  try {
    await deleteVendor(getIdFromUrl(request), session.userId ?? '', session.role);
    return Response.json({ status: 'success' });
  } catch (error: unknown) {
    const status = error instanceof Error && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 500
      : 500;
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status });
  }
}
