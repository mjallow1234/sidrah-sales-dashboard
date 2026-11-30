import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { rowsToCsv } from '@/lib/reporting/csv.mjs';
import { getSupplyReport, isFinancialReportInputError } from '@/services/reports/financialReportService';

const csvColumns = [
  ['visit_id', 'Visit ID'], ['visit_date', 'Visit date'], ['vendor_id', 'Customer ID'], ['vendor_name', 'Customer'],
  ['product_id', 'Product ID'], ['product_name', 'Product'], ['sales_rep_id', 'Sales representative ID'], ['sales_rep_name', 'Sales representative'],
  ['supplied_quantity', 'Supplied quantity'], ['unit_price', 'Unit price snapshot used'], ['supplied_value', 'Historical supplied value'],
  ['valuation_status', 'Valuation status'],
  ['recorded_actor', 'Recorded by'], ['source_workflow', 'Source workflow'],
].map(([key, label]) => ({ key: key!, label: label! }));

export async function GET(request: NextRequest) {
  const csv = request.nextUrl.searchParams.get('format') === 'csv';
  const session = await requirePermission(request, csv ? 'reports.export' : 'reports.view');
  if (session instanceof Response) return session;
  try {
    const report = await getSupplyReport(request.nextUrl.searchParams, csv);
    if (csv) {
      if (report.transactions.totalCount > 10_000) return Response.json({ error: 'EXPORT_LIMIT_EXCEEDED', message: 'Narrow the filters to export at most 10,000 Visit records.' }, { status: 413 });
      const all = report.transactions.totalCount > report.transactions.items.length
        ? await getSupplyReport(new URLSearchParams({ ...Object.fromEntries(request.nextUrl.searchParams), page: '1', pageSize: String(Math.max(report.transactions.totalCount, 1)) }), true)
        : report;
      return new Response(rowsToCsv(csvColumns, all.transactions.items), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="supplied-quantity-value.csv"' } });
    }
    return Response.json({ status: 'success', data: report });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load supply report.' }, { status: isFinancialReportInputError(error) ? 400 : 500 });
  }
}
