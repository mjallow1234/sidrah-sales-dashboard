export type EffectiveSalesRepresentative = {
  salesRepId?: string;
  salesRepName: string;
  scope: 'id' | 'agent_creator' | 'unassigned';
  filterId?: string;
  identityKey?: string;
  status: 'assigned' | 'unresolved' | 'unassigned';
};

export const SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL: string;
export const SALES_ACTIVITY_EFFECTIVE_REP_NAME_SQL: string;
export const SALES_ACTIVITY_REPRESENTATIVE_SCOPE_SQL: string;
export const SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL: string;
export function resolveEffectiveSalesRepresentative(input: {
  salesRepId?: string | null;
  salesRepName?: string | null;
  creator?: { user_id?: string | null; role?: string | null; name?: string | null; username?: string | null; sales_rep_id?: string | null } | null;
}): EffectiveSalesRepresentative;
export function getDistinctSalesActivityIdentityLines(input: {
  representativeName?: string | null;
  representativeStatus?: 'assigned' | 'unresolved' | 'unassigned';
  representativeIdentityKey?: string;
  creatorName?: string | null;
  creatorIdentityKey?: string;
  modifierName?: string | null;
  modifierIdentityKey?: string;
  hasModifier: boolean;
}): Array<{ label: 'Sales representative' | 'Recorded by' | 'Last modified by'; value: string }>;
