import 'server-only';
import { getPool } from '@/lib/db';
import { defaultReportDateRange, validateReportDate } from '@/lib/reporting/financialDecimal.mjs';
import { FinancialReportsRepository } from '@/repositories/reports/FinancialReportsRepository';

export class FinancialReportInputError extends Error {}

function positiveInteger(value: string | null, fallback: number, max: number, name: string): number {
  if (value == null || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new FinancialReportInputError(`${name} must be a positive integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new FinancialReportInputError(`${name} must be between 1 and ${max}.`);
  }
  return parsed;
}

function dateRange(params: URLSearchParams) {
  const defaults = defaultReportDateRange();
  let startDate: string; let endDate: string;
  try {
    startDate = validateReportDate(params.get('startDate') ?? defaults.startDate, 'startDate');
    endDate = validateReportDate(params.get('endDate') ?? defaults.endDate, 'endDate');
  } catch (error) {
    throw new FinancialReportInputError(error instanceof Error ? error.message : 'Invalid report date.');
  }
  if (startDate > endDate) throw new FinancialReportInputError('startDate must be on or before endDate.');
  return { startDate, endDate };
}

function optionalId(value: string | null, name: string): string | undefined {
  const clean = value?.trim();
  if (!clean) return undefined;
  if (clean.length > 64) throw new FinancialReportInputError(`${name} is invalid.`);
  return clean;
}

export function reportPagination(params: URLSearchParams, maxPageSize = 100) {
  return { page: positiveInteger(params.get('page'), 1, 1_000_000, 'page'), pageSize: positiveInteger(params.get('pageSize'), 50, maxPageSize, 'pageSize') };
}

export function createFinancialReportsRepository() {
  return new FinancialReportsRepository(getPool());
}

export async function getSupplyReport(params: URLSearchParams, exportAll = false) {
  return createFinancialReportsRepository().getSupplyReport({
    ...dateRange(params), ...reportPagination(params, exportAll ? 10_000 : 100),
    productId: optionalId(params.get('productId'), 'productId'),
    vendorId: optionalId(params.get('vendorId'), 'vendorId'),
    salesRepId: optionalId(params.get('salesRepId'), 'salesRepId'),
    search: (params.get('search') ?? '').trim().slice(0, 120) || undefined,
  });
}

export async function getCustomerBalanceReport(params: URLSearchParams, exportAll = false) {
  return createFinancialReportsRepository().getCustomerBalances({
    ...reportPagination(params, exportAll ? 10_000 : 100), search: (params.get('search') ?? '').trim().slice(0, 120) || undefined,
  });
}

export async function getExpenseReport(params: URLSearchParams, exportAll = false) {
  return createFinancialReportsRepository().getExpenseReport({
    ...dateRange(params), ...reportPagination(params, exportAll ? 10_000 : 100),
    categoryId: optionalId(params.get('categoryId'), 'categoryId'),
  });
}

export async function getClosingStockReport() {
  return createFinancialReportsRepository().getClosingStock();
}

export function isFinancialReportInputError(error: unknown): boolean {
  return error instanceof FinancialReportInputError;
}
