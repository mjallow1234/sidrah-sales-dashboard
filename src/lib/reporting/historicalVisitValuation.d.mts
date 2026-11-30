export type HistoricalValuationSourceRow = {
  visit_id: string;
  vendor_id: string;
  product_id: string;
  linked_product_id: string | null;
  product_name: string;
  visit_date: string | Date;
  timestamp: string | Date;
  stock_added: number | string;
  unit_price: number | string;
  expected_cash: number | string;
  cash_collected: number | string;
  default_unit_price: number | string;
  created_by: string | null;
  is_reversed: boolean | number | string;
  reversed_at: string | Date | null;
  reversed_by: string | null;
  reversal_reason: string | null;
};

export function valuationManifestRowsFromSourceRows(sourceRows: HistoricalValuationSourceRow[]): Array<Record<string, string>>;
export function valuationManifestRowsFromPreviewItems(items: Array<Record<string, unknown>>): Array<Record<string, string>>;
export function serializeValuationPreviewItems(items: unknown): string;
export function buildHistoricalValuationPreview(
  manifestRows: Array<Record<string, string>>,
  sourceRows: HistoricalValuationSourceRow[],
  manifestSha256: string,
): {
  sourceFingerprint: string;
  manifestSha256: string;
  items: Array<Record<string, unknown> & { visit_id: string; product_id: string; source_quantity: number; valuation_status: 'valued' | 'unavailable'; snapshot_unit_price: string | null; snapshot_expected_cash: string | null; source_is_reversed: boolean }>;
  summary: {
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
};
export function valuationManifestSha256(content: string): string;
