import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { rowsToCsv } from '@/lib/reporting/csv.mjs';
import { getCustomerBalanceReport, isFinancialReportInputError } from '@/services/reports/financialReportService';

const columns = [
  ['vendor_id', 'Customer ID'], ['vendor_name', 'Customer'], ['total_expected_value', 'Total expected value'],
  ['total_cash_collected', 'Total cash collected'], ['outstanding_balance', 'Outstanding balance'], ['credit_balance', 'Credit balance'],
  ['last_supply_date', 'Last supply date'], ['last_collection_date', 'Last collection date'],
].map(([key, label]) => ({ key: key!, label: label! }));

export async function GET(request: NextRequest) {
  const csv = request.nextUrl.searchParams.get('format') === 'csv';
  const session = await requirePermission(request, csv ? 'reports.export' : 'reports.view');
  if (session instanceof Response) return session;
  try {
    const report = await getCustomerBalanceReport(request.nextUrl.searchParams, csv);
    if (csv) {
      if (report.customers.totalCount > 10_000) return Response.json({ error: 'EXPORT_LIMIT_EXCEEDED', message: 'Narrow the search to export at most 10,000 customers.' }, { status: 413 });
      const params = new URLSearchParams(request.nextUrl.searchParams);
      params.set('page', '1'); params.set('pageSize', String(Math.max(report.customers.totalCount, 1)));
      const all = report.customers.totalCount > report.customers.items.length ? await getCustomerBalanceReport(params, true) : report;
      return new Response(rowsToCsv(columns, all.customers.items), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="current-customer-balances.csv"' } });
    }
    return Response.json({ status: 'success', data: report });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load customer balances.' }, { status: isFinancialReportInputError(error) ? 400 : 500 });
  }
}
