export interface ReturnableRuleInput { product_id: string; obligation_numerator: number | string; product_quantity_denominator: number | string }
export interface ReturnableScheme {
  scheme_id: string; is_active: boolean; has_accounting_cutover?: boolean; legacy_compatibility?: boolean;
  current_version: null | { scheme_version_id: string; version_number: number; scheme_name: string; description?: string | null; issued_item_name: string; returned_item_name: string; issued_quantity_unit: string; returned_quantity_unit: string; quantity_precision: number; rules: Array<{ product_id: string; product_name: string; sku: string; obligation_numerator: string; product_quantity_denominator: string }> };
}
export interface ReturnableAccount { vendor_id: string; secondary_vendor_id?: string | null; vendor_name: string; location: string; scheme_id: string; scheme_name: string; returned_item_name: string; returned_quantity_unit: string; quantity_precision?: number; current_balance: string | number; updated_at?: string | null; }
export interface ReturnableManagementOverview {
  vendors_with_outstanding: number;
  schemes: Array<{
    scheme_id: string;
    scheme_name: string;
    returned_item_name: string;
    returned_quantity_unit: string;
    quantity_precision: number;
    issued_quantity: string | null;
    returned_quantity: string | null;
    outstanding_quantity: string;
    vendors_with_outstanding: number;
    measurement_versions_consistent: boolean;
    ledger_reconciles: boolean;
  }>;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json?.message || `Request failed: ${response.status}`);
  return json as T;
}
export async function getReturnableSchemes(includeInactive = false): Promise<ReturnableScheme[]> {
  const result = await fetchJson<{ data: ReturnableScheme[] }>(`/api/returnables/schemes${includeInactive ? '?includeInactive=1' : ''}`);
  return result.data;
}
export async function getReturnableProducts(): Promise<Array<{ product_id: string; sku: string; product_name: string; unit: string }>> {
  const result = await fetchJson<{ data: Array<{ product_id: string; sku: string; product_name: string; unit: string }> }>('/api/returnables/products');
  return result.data;
}
export async function getReturnableSchemeVersions(schemeId: string) {
  const result = await fetchJson<{ data: any[] }>(`/api/returnables/schemes/${encodeURIComponent(schemeId)}`);
  return result.data;
}
export async function getReturnableAccounts(params: { search?: string; schemeId?: string; page?: number; pageSize?: number }): Promise<{ items: ReturnableAccount[]; total: number }> {
  const q = new URLSearchParams();
  if (params.search) q.set('search', params.search);
  if (params.schemeId) q.set('schemeId', params.schemeId);
  q.set('page', String(params.page ?? 1)); q.set('pageSize', String(params.pageSize ?? 25));
  const result = await fetchJson<{ data: { items: ReturnableAccount[]; total: number } }>(`/api/returnables/accounts?${q}`);
  return result.data;
}
export async function getReturnableManagementOverview(): Promise<ReturnableManagementOverview> {
  const result = await fetchJson<{ data: ReturnableManagementOverview }>('/api/returnables/overview');
  return result.data;
}
export async function getReturnableHistory(vendorId: string, schemeId: string, page = 1) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}?page=${page}`);
  return result.data;
}
export async function recordIndependentReturn(vendorId: string, schemeId: string, payload: { quantity_received: string; operation_id: string }) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}/returns`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return result.data;
}
export async function saveReturnableScheme(payload: any, schemeId?: string) {
  const result = await fetchJson<{ data: ReturnableScheme }>(schemeId ? `/api/returnables/schemes/${encodeURIComponent(schemeId)}` : '/api/returnables/schemes', {
    method: schemeId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return result.data;
}
export async function setReturnableSchemeActive(schemeId: string, is_active: boolean) {
  return saveReturnableScheme({ is_active }, schemeId);
}
export async function adjustReturnableAccount(vendorId: string, schemeId: string, payload: { quantity_delta: string; reason: string; opening_balance: boolean; operation_id: string }) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}/adjustments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return result.data;
}
export async function correctReturnableTransaction(vendorId: string, schemeId: string, transactionId: string, payload: { corrected_quantity: string; reason: string; operation_id: string }) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/accounts/${encodeURIComponent(vendorId)}/${encodeURIComponent(schemeId)}/transactions/${encodeURIComponent(transactionId)}/correction`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return result.data;
}
export async function createReturnablePreview(payload: { scheme_id: string; scheme_version_id: string; reason: string; include_legacy_returns: boolean }) {
  const result = await fetchJson<{ data: any }>('/api/returnables/reconciliation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  return result.data;
}
export async function getReturnableReconciliationBatches(page = 1) {
  const result = await fetchJson<{ data: { items: any[]; total: number } }>(`/api/returnables/reconciliation?list=1&page=${page}&pageSize=25`);
  return result.data;
}
export async function getReturnableReconciliationBatch(batchId: string) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/reconciliation?batchId=${encodeURIComponent(batchId)}`);
  return result.data;
}
export async function approveReturnablePreview(batchId: string, reason: string, acknowledgeExceptions = false) {
  const result = await fetchJson<{ data: any }>(`/api/returnables/reconciliation/${encodeURIComponent(batchId)}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, acknowledge_exceptions: acknowledgeExceptions }) });
  return result.data;
}
