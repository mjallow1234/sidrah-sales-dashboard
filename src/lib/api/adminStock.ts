import type { AdminStockMovement, ReverseVisitResult } from '@/lib/types';
import { createApiRequestError } from '@/lib/apiErrorHandling.mjs';

function mapResponse<T>(path: string, response: Response, json: any): T {
  if (!response.ok) {
    throw createApiRequestError(response.status, json, `Request failed: ${response.status}`);
  }
  return json.data as T;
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
  return { response, json };
}

export async function reverseVisit(payload: { visit_id: string; reason: string; operation_id?: string }) {
  const { response, json } = await fetchJson('/api/visit/reverse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return mapResponse<ReverseVisitResult>('/api/visit/reverse', response, json);
}

export async function transferStock(payload: {
  source_vendor_id: string;
  destination_vendor_id: string;
  product_id: string;
  quantity: number;
  notes?: string;
  operation_id?: string;
  obligation_allocations?: Array<{ obligation_id: string; quantity: number }>;
}) {
  const { response, json } = await fetchJson('/api/admin-stock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, movement_type: 'transfer' }),
  });
  return mapResponse<any>('/api/admin-stock', response, json);
}

export async function retrieveStock(payload: {
  vendor_id: string;
  product_id: string;
  quantity: number;
  notes?: string;
  operation_id?: string;
  obligation_allocations?: Array<{ obligation_id: string; quantity: number }>;
  manual_obligation_override?: boolean;
  payment_disposition?: 'reallocate' | 'credit' | 'refund';
  payment_disposition_amount?: string;
  payment_disposition_allocations?: Array<{ product_id: string; amount: string }>;
  refund_payment_method?: string;
  refund_reference?: string;
  refund_date?: string;
}) {
  const { response, json } = await fetchJson('/api/admin-stock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, movement_type: 'retrieval' }),
  });
  return mapResponse<any>('/api/admin-stock', response, json);
}

export async function resolveVendorInventoryValuation(payload: {
  vendor_id: string;
  product_id: string;
  approved_unit_value: number;
  reason: string;
}) {
  const { response, json } = await fetchJson('/api/admin-stock/valuation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return mapResponse<any>('/api/admin-stock/valuation', response, json);
}

export async function getProductObligations(vendorId: string, productId: string) {
  const { response, json } = await fetchJson(`/api/product-financials/obligations?vendorId=${encodeURIComponent(vendorId)}&productId=${encodeURIComponent(productId)}`);
  return mapResponse<Array<{ obligation_id: string; source_reference: string; available_quantity: number; entirely_unpaid_quantity: number; partially_paid_units: number; partially_recovered_amount: number; fully_paid_units: number; allocated_amount: number; supplied_quantity: number; moved_quantity: number; chargeable_quantity: number; original_unit_price: string; supplied_at: string }>>('/api/product-financials/obligations', response, json);
}
