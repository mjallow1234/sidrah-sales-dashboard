export async function fetchFinancialReport<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: 'include', headers: { Accept: 'application/json' } });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) throw new Error('The reporting service returned an unexpected response. Please refresh and try again.');
  const body = await response.json();
  if (!response.ok) throw new Error(body?.message ?? `Report request failed (${response.status}).`);
  return body.data as T;
}

async function postFinancialReport<T>(path: string, payload?: Record<string, unknown>): Promise<T> {
  const response = await fetch(path, {
    method: 'POST', credentials: 'include', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) throw new Error('The reporting service returned an unexpected response.');
  const body = await response.json();
  if (!response.ok) throw new Error(body?.message ?? `Report request failed (${response.status}).`);
  return body.data as T;
}

export type HistoricalValuationSummary = {
  source_visit_count: number;
  source_quantity: string;
  valued_visit_count: number;
  valued_quantity: string;
  valued_total: string;
  unavailable_visit_count: number;
  unavailable_quantity: string;
  active_visit_count: number;
  active_quantity: string;
  active_valued_visit_count: number;
  active_valued_quantity: string;
  active_valued_total: string;
  active_unavailable_visit_count: number;
  active_unavailable_quantity: string;
  reversed_visit_count: number;
  reversed_quantity: string;
  reversed_valued_visit_count: number;
  reversed_valued_quantity: string;
  reversed_valued_total: string;
  reversed_unavailable_visit_count: number;
  reversed_unavailable_quantity: string;
};

export type HistoricalValuationBatch = {
  batch_id: string;
  operation_id: string;
  source_fingerprint: string;
  created_at: string | null;
  created_by: string;
  created_by_name: string | null;
  status: 'pending' | 'approved';
  approval_id: string | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  summary: HistoricalValuationSummary;
};

export type HistoricalValuationBatchDetail = {
  batch: {
    batch_id: string; operation_id: string; manifest_path: string; manifest_sha256: string;
    source_fingerprint: string; created_at: string | null; created_by: string;
    created_by_name: string | null; status: 'pending' | 'approved'; approved_at: string | null;
    approved_by: string | null; approved_by_name: string | null; approval_reason: string | null;
  };
  summary: HistoricalValuationSummary;
  validation: { status: 'current' | 'stale'; message: string };
  product_breakdown: Array<Record<string, string | number>>;
  customer_breakdown: Array<Record<string, string | number>>;
  sales_representative_breakdown: Array<Record<string, string | number | null>>;
  attribution_note: string;
  items: Array<Record<string, string | number | boolean | null>>;
};

export type HistoricalValuationPreview = {
  batch_id: string;
  operation_id: string;
  source_fingerprint: string;
  manifest_sha256: string;
  summary: HistoricalValuationSummary;
};

export async function createHistoricalValuationPreview(): Promise<HistoricalValuationPreview> {
  return postFinancialReport('/api/reports/supplies/valuation-batches/preview');
}

export async function listHistoricalValuationBatches(): Promise<HistoricalValuationBatch[]> {
  return fetchFinancialReport('/api/reports/supplies/valuation-batches');
}

export async function getHistoricalValuationBatch(batchId: string): Promise<HistoricalValuationBatchDetail> {
  return fetchFinancialReport(`/api/reports/supplies/valuation-batches/${encodeURIComponent(batchId)}`);
}

export async function approveHistoricalValuation(batchId: string, reason: string) {
  return postFinancialReport<{ batch_id: string; already_approved: boolean; posted_snapshot_count?: number; summary: HistoricalValuationSummary }>(
    `/api/reports/supplies/valuation-batches/${encodeURIComponent(batchId)}/approve`, { reason },
  );
}

export async function downloadFinancialReport(path: string, filename: string): Promise<void> {
  const response = await fetch(path, { credentials: 'include', headers: { Accept: 'text/csv, application/json' } });
  if (!response.ok) {
    const contentType = response.headers.get('content-type') ?? '';
    const body = contentType.includes('application/json') ? await response.json() : null;
    throw new Error(body?.message ?? `CSV export failed (${response.status}).`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function reportQuery(params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.toString();
}
