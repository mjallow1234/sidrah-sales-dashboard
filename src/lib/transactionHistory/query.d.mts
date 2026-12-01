export interface TransactionHistoryFilters {
  page: number; pageSize: number; startDate?: string; endDate?: string; productId?: string;
  vendorId?: string; salesRepId?: string; type: 'all' | 'visit' | 'supply';
  status: 'all' | 'active' | 'reversed'; search: string;
}
export function parseTransactionHistoryFilters(searchParams: URLSearchParams): TransactionHistoryFilters;
export function buildTransactionHistoryPagination(page: number, pageSize: number): string;
export function buildTransactionHistoryWhere(filters: TransactionHistoryFilters, ownerSalesRepId?: string): { whereSql: string; params: unknown[] };
export function resolveTransactionHistoryScope(role?: string, sessionSalesRepId?: string, requestedSalesRepId?: string | null): { allowed: boolean; ownerSalesRepId?: string };
