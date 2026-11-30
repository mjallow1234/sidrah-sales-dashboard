import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { rowsToCsv } from '@/lib/reporting/csv.mjs';
import { getClosingStockReport } from '@/services/reports/financialReportService';

export async function GET(request: NextRequest) {
  const csv = request.nextUrl.searchParams.get('format') === 'csv';
  const session = await requirePermission(request, csv ? 'reports.export' : 'reports.view');
  if (session instanceof Response) return session;
  try {
    const report = await getClosingStockReport();
    if (csv) {
      const rows = [
        ...report.factory_snapshot.map((row) => ({ location_type: 'Factory snapshot', location: 'Factory', product_id: row.product_id, product_name: row.product_name, quantity: row.quantity, recorded_receipts: '', recorded_sales: '', recorded_net_quantity: '', updated_at: row.updated_at })),
        ...report.outlet_recorded_net.map((row) => ({ location_type: 'Outlet recorded net', location: row.outlet_name, product_id: row.product_id, product_name: row.product_name, quantity: '', recorded_receipts: row.recorded_receipts, recorded_sales: row.recorded_sales, recorded_net_quantity: row.recorded_net_quantity, updated_at: '' })),
      ];
      return new Response(rowsToCsv([
        { key: 'location_type', label: 'Record type' }, { key: 'location', label: 'Location' }, { key: 'product_id', label: 'Product ID' },
        { key: 'product_name', label: 'Product' }, { key: 'quantity', label: 'Factory snapshot quantity' }, { key: 'recorded_receipts', label: 'Recorded outlet receipts' },
        { key: 'recorded_sales', label: 'Non-reversed outlet sales' }, { key: 'recorded_net_quantity', label: 'Recorded outlet net quantity' }, { key: 'updated_at', label: 'Snapshot updated' },
      ], rows), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="location-stock-records.csv"' } });
    }
    return Response.json({ status: 'success', data: report });
  } catch {
    return Response.json({ status: 'error', message: 'Unable to load verified location stock records.' }, { status: 500 });
  }
}
