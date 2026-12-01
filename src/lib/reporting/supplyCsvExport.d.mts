export type SupplyCsvExport = {
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  totalCount: number;
};

export const supplyVisitCsvColumns: Array<{ key: string; label: string }>;
export function getSupplyCsvExport(report: Record<string, any>, view?: string, search?: string): SupplyCsvExport;
export function buildSupplyCsvQuery(filters: Record<string, string | number | undefined>, options?: { scope?: string; selection?: string; section?: string; detailSearch?: string; breakdownSearch?: string }): string;
export function supplyCsvFilename(scope: string, selection?: string, currentView?: string): string;
