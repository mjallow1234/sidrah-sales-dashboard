import { getPool } from '@/lib/db';
import { parseTransactionHistoryFilters } from '@/lib/transactionHistory/query.mjs';
import { TransactionHistoryRepository } from '@/repositories/TransactionHistoryRepository';

export function parseHistorySearchParams(searchParams: URLSearchParams) {
  return parseTransactionHistoryFilters(searchParams);
}

export async function getTransactionHistory(searchParams: URLSearchParams, options: { ownerSalesRepId?: string } = {}) {
  const filters = parseHistorySearchParams(searchParams);
  const repository = new TransactionHistoryRepository(getPool());
  return repository.search(filters, options.ownerSalesRepId);
}
