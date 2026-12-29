import type { AdminActivityRecord } from '@/lib/types';

function buildQueryString(params: Record<string, unknown | undefined>) {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    searchParams.append(key, String(value));
  }
  const query = searchParams.toString();
  return query ? `?${query}` : '';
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
    throw new Error(json?.message || `Request failed: ${response.status}`);
  }
  return json;
}

export async function getAdminActivity(filters?: {
  startDate?: string;
  endDate?: string;
  actionType?: string;
  adminId?: string;
  vendorId?: string;
  sourceVendorId?: string;
  productId?: string;
  search?: string;
}): Promise<AdminActivityRecord[]> {
  const query = buildQueryString(filters ?? {});
  const result = await fetchJson(`/api/admin-activity${query}`);
  return Array.isArray(result.data) ? result.data : [];
}

export interface StockRetrievalReversalPreview {
  movement_id: string; operation_id: string; vendor_id: string; vendor_name: string; product_id: string; product_name: string;
  timestamp: string; quantity: number; unit_value: string; total_value: string; current_balance: string; expected_balance: string | null;
  current_company_stock: number; expected_company_stock: number | null; current_vendor_stock: number; expected_vendor_stock: number | null;
  dependent_movement_count: number; already_reversed: boolean; reversal_reason: string | null; safe_to_reverse: boolean;
  disposition: { disposition_amount: string; pending_count: number; dependent_count: number; safe_to_compensate: boolean; entries: Array<{ allocation_entry_id: string; payment_id: string; obligation_id: string | null; entry_type: string; entry_sign: string; amount: string; allocation_method: string | null; operation_id: string; compensation_pending: boolean }> };
  obligations: Array<{ obligation_id: string; source_reference: string | null; original_unit_price: string; allocated_amount: string; retrieved_quantity: number }>;
}

export async function getStockRetrievalReversalPreview(movementId: string): Promise<StockRetrievalReversalPreview> {
  const result = await fetchJson(`/api/admin-stock/reversals?movementId=${encodeURIComponent(movementId)}`);
  return result.data as StockRetrievalReversalPreview;
}

export async function reverseStockRetrieval(payload: { movement_id: string; reason: string; operation_id?: string }) {
  const result = await fetchJson('/api/admin-stock/reversals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  return result.data;
}

export async function compensateStockRetrievalDisposition(payload: { movement_id: string; reason: string }) {
  const result = await fetchJson('/api/admin-stock/reversals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, action: 'compensate_disposition' }) });
  return result.data;
}
