export type SalesActivityDetailFilter =
  | { where: "vl.sales_rep_id IS NULL AND (au.user_id IS NULL OR au.role <> 'agent')"; values: Record<string, never>; scope: 'unassigned' }
  | { where: string; values: { activitySalesRepId: string | null }; scope: 'id' }
  | { where: string; values: { activityCreatorUserId: string | null }; scope: 'agent_creator' };

export function parseSalesActivityDetailFilter(params: URLSearchParams): SalesActivityDetailFilter | null;
export function isValidActivityDate(value: unknown): value is string;
