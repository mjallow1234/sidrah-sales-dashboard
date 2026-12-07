export const SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL = `CASE
  WHEN vl.sales_rep_id IS NOT NULL THEN vl.sales_rep_id
  WHEN au.role = 'agent' THEN au.sales_rep_id
  ELSE NULL
END`;

export const SALES_ACTIVITY_EFFECTIVE_REP_NAME_SQL = `CASE
  WHEN vl.sales_rep_id IS NOT NULL THEN COALESCE(sr.name, 'Representative unavailable')
  WHEN au.role = 'agent' THEN COALESCE(sr.name, au.name, au.username, 'Representative unavailable')
  ELSE 'Unassigned sales representative'
END`;

export const SALES_ACTIVITY_REPRESENTATIVE_SCOPE_SQL = `CASE
  WHEN vl.sales_rep_id IS NOT NULL THEN 'id'
  WHEN au.role = 'agent' AND au.sales_rep_id IS NOT NULL THEN 'id'
  WHEN au.role = 'agent' THEN 'agent_creator'
  ELSE 'unassigned'
END`;

export const SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL = `CASE
  WHEN vl.sales_rep_id IS NULL AND au.role = 'agent' AND au.sales_rep_id IS NULL THEN au.user_id
  ELSE NULL
END`;

export function resolveEffectiveSalesRepresentative({ salesRepId, salesRepName, creator }) {
  if (salesRepId !== null && salesRepId !== undefined && String(salesRepId) !== '') {
    const resolvedName = String(salesRepName ?? '').trim();
    return {
      salesRepId: String(salesRepId),
      salesRepName: resolvedName || 'Representative unavailable',
      scope: 'id',
      filterId: String(salesRepId),
      identityKey: `rep:${salesRepId}`,
      status: resolvedName && resolvedName !== 'Representative unavailable' ? 'assigned' : 'unresolved',
    };
  }

  if (creator?.role === 'agent') {
    const linkedRepId = creator.sales_rep_id == null ? '' : String(creator.sales_rep_id);
    const name = String(salesRepName ?? creator.name ?? creator.username ?? '').trim() || 'Representative unavailable';
    return {
      salesRepId: linkedRepId || undefined,
      salesRepName: name,
      scope: linkedRepId ? 'id' : 'agent_creator',
      filterId: linkedRepId || String(creator.user_id ?? ''),
      identityKey: linkedRepId ? `rep:${linkedRepId}` : creator.user_id ? `user:${creator.user_id}` : undefined,
      status: 'assigned',
    };
  }

  return {
    salesRepId: undefined,
    salesRepName: 'Unassigned sales representative',
    scope: 'unassigned',
    filterId: undefined,
    identityKey: undefined,
    status: 'unassigned',
  };
}

export function getDistinctSalesActivityIdentityLines({
  representativeName,
  representativeStatus,
  representativeIdentityKey,
  creatorName,
  creatorIdentityKey,
  modifierName,
  modifierIdentityKey,
  hasModifier,
}) {
  const lines = [{ label: 'Sales representative', value: representativeStatus === 'unassigned' ? 'Unassigned' : representativeName || 'Representative unavailable' }];
  const seen = new Set(representativeIdentityKey ? [representativeIdentityKey] : []);
  const appendDistinct = (label, value, identityKey) => {
    if (identityKey && seen.has(identityKey)) return;
    if (identityKey) seen.add(identityKey);
    lines.push({ label, value: String(value ?? '').trim() || 'Unknown user' });
  };

  appendDistinct('Recorded by', creatorName, creatorIdentityKey);
  if (hasModifier) appendDistinct('Last modified by', modifierName, modifierIdentityKey);
  return lines;
}
