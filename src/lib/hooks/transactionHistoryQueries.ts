import { useQuery } from '@tanstack/react-query';
import { getTransactionHistory, type TransactionHistoryFilters } from '@/lib/api/transactionHistory';

export function useTransactionHistoryQuery(filters: TransactionHistoryFilters, enabled = true) {
  return useQuery({
    queryKey: ['transactionHistory', filters],
    queryFn: () => getTransactionHistory(filters),
    enabled,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
}
