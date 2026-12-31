import type { NextRequest } from 'next/server';
import { query as dbQuery } from '@/lib/db';
import type { VendorInventory } from '@/lib/types';

function isInvalidDate(value: Date | string): boolean {
  if (typeof value === 'string') {
    const text = value.trim();
    return [
      '0000-00-00',
      '0000-00-00 00:00:00',
      '1899-11-30',
      '1899-11-30T00:00:00.000Z',
    ].includes(text);
  }

  if (Number.isNaN(value.valueOf())) {
    return true;
  }

  return (
    value.getUTCFullYear() === 1899 &&
    value.getUTCMonth() === 10 &&
    value.getUTCDate() === 30
  );
}

function formatDateValue(value: unknown): string {
  if (value instanceof Date) {
    return isInvalidDate(value) ? '' : value.toISOString().split('T')[0];
  }
  if (value === null || value === undefined) {
    return '';
  }
  const text = String(value).trim();
  return isInvalidDate(text) ? '' : text;
}

function formatDateTimeValue(value: unknown): string {
  if (value instanceof Date) {
    return isInvalidDate(value) ? '' : value.toISOString();
  }
  if (value === null || value === undefined) {
    return '';
  }
  const text = String(value).trim();
  return isInvalidDate(text) ? '' : text;
}

function mapVendorInventoryRow(row: any): VendorInventory {
  return {
    vendor_inventory_id: String(row.vendor_inventory_id),
    vendor_id: String(row.vendor_id),
    product_id: String(row.product_id),
    current_stock: Number(row.current_stock) || 0,
    total_stock_received: Number(row.total_stock_received) || 0,
    total_stock_sold: Number(row.total_stock_sold) || 0,
    average_unit_value: Number(row.average_unit_value) || 0,
    last_supplied_quantity: Number(row.last_supplied_quantity) || 0,
    transfer_in_quantity: Number(row.transfer_in_quantity) || 0,
    transfer_out_quantity: Number(row.transfer_out_quantity) || 0,
    retrieval_quantity: Number(row.retrieval_quantity) || 0,
    created_at: formatDateValue(row.created_at),
    updated_at: formatDateTimeValue(row.updated_at),
  };
}

export async function GET(request: NextRequest) {
  try {
    const query = request.nextUrl.searchParams;
    const filters: string[] = [];
    const params: Record<string, unknown> = {};

    const vendorId = query.get('vendorId') || query.get('vendor_id');
    const productId = query.get('productId') || query.get('product_id');

    if (vendorId) {
      filters.push('vendor_id = :vendor_id');
      params.vendor_id = vendorId;
    }
    if (productId) {
      filters.push('product_id = :product_id');
      params.product_id = productId;
    }

    const eligibilityClause = `(
      current_stock > 0
      OR total_stock_received > 0
      OR total_stock_sold > 0
      OR EXISTS (
        SELECT 1
        FROM admin_stock_movements asm
        WHERE asm.product_id = vendor_inventory.product_id
          AND asm.movement_type IN ('transfer', 'retrieval')
          AND (asm.source_vendor_id = vendor_inventory.vendor_id OR asm.destination_vendor_id = vendor_inventory.vendor_id)
      )
      OR EXISTS (
        SELECT 1
        FROM visit_logs vl
        WHERE vl.vendor_id = vendor_inventory.vendor_id
          AND vl.product_id = vendor_inventory.product_id
      )
    )`;
    filters.push(eligibilityClause);
    const whereClause = `WHERE ${filters.join(' AND ')}`;
    const sql = `SELECT vendor_inventory_id, vendor_id, product_id, current_stock, total_stock_received, total_stock_sold, average_unit_value, created_at, updated_at,
      (
        SELECT vl.stock_added
        FROM visit_logs vl
        WHERE vl.vendor_id = vendor_inventory.vendor_id
          AND vl.product_id = vendor_inventory.product_id
          AND vl.stock_added > 0
          AND vl.is_reversed = FALSE
        ORDER BY vl.timestamp DESC, vl.visit_id DESC
        LIMIT 1
      ) AS last_supplied_quantity,
      COALESCE((
        SELECT SUM(asm.quantity)
        FROM admin_stock_movements asm
        WHERE asm.movement_type = 'transfer'
          AND asm.destination_vendor_id = vendor_inventory.vendor_id
          AND asm.product_id = vendor_inventory.product_id
      ), 0) AS transfer_in_quantity,
      COALESCE((
        SELECT SUM(asm.quantity)
        FROM admin_stock_movements asm
        WHERE asm.movement_type = 'transfer'
          AND asm.source_vendor_id = vendor_inventory.vendor_id
          AND asm.product_id = vendor_inventory.product_id
      ), 0) AS transfer_out_quantity,
      COALESCE((
        SELECT SUM(CASE WHEN reversal.reversal_id IS NULL THEN asm.quantity ELSE 0 END)
        FROM admin_stock_movements asm
        LEFT JOIN admin_stock_retrieval_reversals reversal
          ON reversal.original_admin_stock_movement_id = asm.admin_stock_movement_id
        WHERE asm.movement_type = 'retrieval'
          AND asm.source_vendor_id = vendor_inventory.vendor_id
          AND asm.product_id = vendor_inventory.product_id
          -- A visit reversal creates a retrieval movement to compensate the
          -- original supply. The visit is already excluded from Product
          -- Summary, so counting this movement would double-count the same
          -- reversal. Ordinary retrievals remain effective here.
          AND NOT EXISTS (
            SELECT 1
            FROM visit_logs reversal_visit
            WHERE reversal_visit.reversal_operation_id = asm.operation_id
              AND reversal_visit.is_reversed = TRUE
          )
      ), 0) AS retrieval_quantity
      FROM vendor_inventory ${whereClause} ORDER BY vendor_id ASC, product_id ASC`;
    const [rows] = await dbQuery<any[]>(sql, params);

    return Response.json({ status: 'success', data: rows.map(mapVendorInventoryRow) });
  } catch (error: unknown) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
