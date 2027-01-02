import type { Transaction } from '@/lib/types';
import { createApiRequestError } from '@/lib/apiErrorHandling.mjs';

function mapVisitLogToTransaction(log: any): Transaction {
  return {
    transaction_id: log.visit_id,
    visit_id: log.visit_id,
    timestamp: log.timestamp,
    date: log.date,
    vendor_id: log.vendor_id,
    vendor_name: log.vendor_name,
    product_id: log.product_id,
    product_name: log.product_name,
    sales_rep_id: log.sales_rep_id,
    sales_rep_name: log.sales_rep_name,
    effective_sales_rep_id: log.effective_sales_rep_id,
    effective_sales_rep_name: log.effective_sales_rep_name,
    effective_sales_rep_identity_key: log.effective_sales_rep_identity_key,
    representative_scope: log.representative_scope,
    creator_role: log.creator_role,
    creator_sales_rep_id: log.creator_sales_rep_id,
    creator_identity_key: log.creator_identity_key,
    updated_by_role: log.updated_by_role,
    updated_by_sales_rep_id: log.updated_by_sales_rep_id,
    updated_by_identity_key: log.updated_by_identity_key,
    opening_stock: Number(log.opening_stock) || 0,
    stock_added: Number(log.stock_added) || 0,
    restock_date: Number(log.stock_added) > 0 ? log.date : undefined,
    restock_lines: Array.isArray(log.restock_lines) ? log.restock_lines : [],
    payment_allocations: Array.isArray(log.payment_allocations) ? log.payment_allocations : [],
    payment_source_recorded: Boolean(log.payment_source_recorded),
    unit_price: Number(log.unit_price) || 0,
    cash_collected: Number(log.cash_collected) || 0,
    cash_collected_exact: log.cash_collected_exact == null ? '0.00' : String(log.cash_collected_exact),
    expected_cash_exact: log.expected_cash_exact == null ? '0.00' : String(log.expected_cash_exact),
    cash_collection_date: log.cash_collection_date,
    effective_cash_collection_date: log.effective_cash_collection_date
      || (Number(log.cash_collected) > 0 ? log.cash_collection_date || String(log.timestamp || '').slice(0, 10) || undefined : undefined),
    effective_sales_activity_date: log.effective_sales_activity_date,
    cash_collection_date_is_fallback: Boolean(log.cash_collection_date_is_fallback),
    closing_stock: Number(log.closing_stock) || 0,
    sales_rep: log.sales_rep_id || '',
    actor: log.actor || '',
    created_by: log.created_by,
    updated_by: log.updated_by,
    updated_by_name: log.updated_by_name,
    notes: log.notes || '',
    is_reversed: Boolean(log.is_reversed),
    reversed_at: log.reversed_at,
    reversed_by: log.reversed_by,
    reversed_by_name: log.reversed_by_name,
    reversal_reason: log.reversal_reason,
    reversal_operation_id: log.reversal_operation_id,
  };
}

async function fetchJson(path: string, options: RequestInit = {}) {
  const response = await fetch(path, options);
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Failed to parse JSON response from ${path}`);
  }

  if (!response.ok) {
    throw createApiRequestError(response.status, json, `Request failed: ${response.status}`);
  }

  return json;
}

export interface TransactionQueryFilters {
  vendorId?: string;
  salesRepId?: string;
  productId?: string;
  startDate?: string;
  endDate?: string;
  market?: string;
  missingSalesRep?: boolean;
  dateBasis?: 'visit' | 'cash_collection';
  salesActivityDetail?: boolean;
  representativeScope?: 'id' | 'agent_creator' | 'unassigned';
  activitySalesRepId?: string;
  activityCreatorUserId?: string;
}

export async function getTransactions(params?: TransactionQueryFilters): Promise<Transaction[]> {
  const search = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') {
      if (key === 'activitySalesRepId' && params?.salesActivityDetail && params.representativeScope === 'id' && value === '') search.set(key, '');
      return;
    }
    if (key === 'salesActivityDetail' && value === true) {
      search.set(key, '1');
      return;
    }
    search.set(key, String(value));
  });
  const query = search.toString();
  const path = query ? `/api/transactions?${query}` : '/api/transactions';
  const result = await fetchJson(path);
  return Array.isArray(result.data) ? result.data.map(mapVisitLogToTransaction) : [];
}

export async function getTransactionsByVendor(vendorId: string): Promise<Transaction[]> {
  return getTransactions({ vendorId });
}

export async function getVisitPaymentContext(vendorId: string) {
  const result = await fetchJson(`/api/visit/payment-context?vendorId=${encodeURIComponent(vendorId)}`);
  return result.data as {
    products: Array<{ product_id: string; product_name: string; outstanding_value: string; allocated_payments: string }>;
    product_balances: Array<{ product_id: string; product_name: string; outstanding_value: string }>;
    unapplied_amount: string;
    authoritative_balance: string | null;
    historical_debt_outstanding: string;
    reconciliation_difference: string | null;
    accountable_agent: { user_id: string; name: string } | null;
    cash_collectors: Array<{ user_id: string; name: string; role: string }>;
  };
}

export async function createVisit(payload: {
  vendor_id: string;
  product_id?: string | null;
  sales_rep_id?: string | null;
  stock_added: number;
  cash_collected: number;
  cash_collector_user_id?: string | null;
  cash_collection_date?: string | null;
  restock_date?: string | null;
  unit_price: number;
  payment_method: string;
  payment_reference?: string;
  client_transaction_id: string;
  latitude?: number;
  longitude?: number;
  notes?: string;
  payment_allocations?: Array<{ product_id: string; amount: number }>;
  restock_products?: Array<{ product_id: string; quantity: number; free_quantity?: number; free_reason?: string; cash_collected?: number }>;
}) {
  const result = await fetchJson('/api/visit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return result.data;
}

export async function createSupply(payload: {
  vendor_id: string;
  product_id: string;
  sales_rep_id?: string;
  quantity: number;
  date: string;
  notes?: string;
  client_transaction_id: string;
}) {
  const result = await fetchJson('/api/supply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return result.data;
}
