import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { rowsToCsv } from '@/lib/reporting/csv.mjs';
import { getSupplyCsvExport, supplyCsvFilename } from '@/lib/reporting/supplyCsvExport.mjs';
import { getSupplyReport, isFinancialReportInputError } from '@/services/reports/financialReportService';

export async function GET(request: NextRequest) {
  const csv = request.nextUrl.searchParams.get('format') === 'csv';
  const session = await requirePermission(request, csv ? 'reports.export' : 'reports.view');
  if (session instanceof Response) return session;
  try {
    const params = new URLSearchParams(request.nextUrl.searchParams);
    if (csv) {
      const validViews = ['overview', 'products', 'customers', 'representatives', 'visits', 'unavailable', 'reversed'];
      const exportView = params.get('exportView') ?? 'visits';
      if (!validViews.includes(exportView)) return Response.json({ error: 'INVALID_EXPORT_VIEW', message: 'Choose a valid Supplies report view to export.' }, { status: 400 });
      params.set('page', '1');
      params.set('pageSize', ['products', 'customers', 'representatives'].includes(exportView) ? '1' : '10000');
    }
    const report = await getSupplyReport(params, csv);
    if (csv) {
      const exportView = params.get('exportView') ?? 'visits';
      const exported = getSupplyCsvExport(report, exportView, (params.get('search') ?? '').trim().slice(0, 120));
      if (exported.totalCount > 10_000) return Response.json({ error: 'EXPORT_LIMIT_EXCEEDED', message: 'Narrow the filters to export at most 10,000 matching records.' }, { status: 413 });
      const scope = params.get('exportScope') ?? 'all';
      const selection = scope === 'product' ? params.get('productId') ?? ''
        : scope === 'customer' ? params.get('vendorId') ?? ''
          : scope === 'representative' ? params.get('salesRepId') ?? '' : '';
      const filename = supplyCsvFilename(scope, selection, exportView);
      return new Response(rowsToCsv(exported.columns, exported.rows), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` } });
    }
    return Response.json({ status: 'success', data: report });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load supply report.' }, { status: isFinancialReportInputError(error) ? 400 : 500 });
  }
}
