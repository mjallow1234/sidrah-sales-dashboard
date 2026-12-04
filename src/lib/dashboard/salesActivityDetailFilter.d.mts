export type SalesActivityDetailFilter =
  | { where: 'vl.sales_rep_id IS NULL'; values: Record<string, never>; scope: 'unassigned' }
  | { where: 'vl.sales_rep_id = :activitySalesRepId'; values: { activitySalesRepId: string | null }; scope: 'id' };

export function parseSalesActivityDetailFilter(params: URLSearchParams): SalesActivityDetailFilter | null;
export function isValidActivityDate(value: unknown): value is string;
