import type { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/server/permissionEvaluator';
import { rowsToCsv } from '@/lib/reporting/csv.mjs';
import { getExpenseReport, isFinancialReportInputError } from '@/services/reports/financialReportService';

const columns = [
  ['expense_id', 'Expense ID'], ['expense_date', 'Expense date'], ['category_id', 'Category ID'], ['category_name', 'Category'],
  ['description', 'Description'], ['amount', 'Amount'], ['quantity', 'Quantity'], ['unit', 'Unit'], ['unit_price', 'Unit price'],
  ['paid_to', 'Payee'], ['payment_method', 'Payment method'], ['reference', 'Reference'], ['status', 'Status'],
  ['recorded_by', 'Recorded by'], ['recorded_at', 'Recorded at'], ['voided_by', 'Voided by'], ['voided_at', 'Voided at'], ['void_reason', 'Void reason'],
].map(([key, label]) => ({ key: key!, label: label! }));

export async function GET(request: NextRequest) {
  const csv = request.nextUrl.searchParams.get('format') === 'csv';
  const session = await requirePermission(request, csv ? 'reports.export' : 'reports.view');
  if (session instanceof Response) return session;
  try {
    const report = await getExpenseReport(request.nextUrl.searchParams, csv);
    if (csv) {
      if (report.expenses.totalCount > 10_000) return Response.json({ error: 'EXPORT_LIMIT_EXCEEDED', message: 'Narrow the filters to export at most 10,000 expense records.' }, { status: 413 });
      const params = new URLSearchParams(request.nextUrl.searchParams);
      params.set('page', '1'); params.set('pageSize', String(Math.max(report.expenses.totalCount, 1)));
      const all = report.expenses.totalCount > report.expenses.items.length ? await getExpenseReport(params, true) : report;
      return new Response(rowsToCsv(columns, all.expenses.items), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="factory-expenses.csv"' } });
    }
    return Response.json({ status: 'success', data: report });
  } catch (error) {
    return Response.json({ status: 'error', message: error instanceof Error ? error.message : 'Unable to load Factory expenses.' }, { status: isFinancialReportInputError(error) ? 400 : 500 });
  }
}
