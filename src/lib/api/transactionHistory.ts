export interface TransactionHistoryFilters {
  page: number; pageSize: number; startDate?: string; endDate?: string; productId?: string;
  vendorId?: string; salesRepId?: string; type: 'all' | 'visit' | 'supply';
  status: 'all' | 'active' | 'reversed'; search: string;
}

export interface TransactionHistoryItem {
  visit_id: string; date: string | Date; timestamp: string | Date; vendor_id: string; vendor_name: string | null;
  product_id: string; product_name: string | null; sales_rep_id: string | null; sales_rep_name: string | null;
  stock_added: number; cash_collected: string; payment_method: string; payment_reference: string | null;
  client_transaction_id: string | null; created_by: string | null; actor_name: string | null;
  is_reversed: number | boolean; reversed_at: string | Date | null; reversed_by_name: string | null; reversal_reason: string | null;
  cash_collection_date: string | Date | null; effective_cash_collection_date: string | Date | null; cash_collection_date_is_fallback: boolean;
}

export interface TransactionHistoryResponse {
  items: TransactionHistoryItem[]; total: number; page: number; pageSize: number; totalPages: number;
  summary: { totalTransactions: number; totalQuantitySupplied: number; totalCashCollected: string; reversedTransactions: number };
}

export async function getTransactionHistory(filters: TransactionHistoryFilters): Promise<TransactionHistoryResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const response = await fetch(`/api/transactions/history?${params.toString()}`, { credentials: 'same-origin' });
  const text = await response.text();
  let body: any;
  try { body = JSON.parse(text); } catch { throw new Error('The transaction history response was not valid JSON.'); }
  if (!response.ok || body.status !== 'success') throw new Error(body.message || `Unable to load transaction history (${response.status}).`);
  return body.data as TransactionHistoryResponse;
}
