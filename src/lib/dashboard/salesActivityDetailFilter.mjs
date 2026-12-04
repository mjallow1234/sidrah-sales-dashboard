/** Parse the explicitly scoped Sales Representative Activity drill-down. */
export function parseSalesActivityDetailFilter(params) {
  if (!params.has('salesActivityDetail')) return null;
  if (params.get('salesActivityDetail') !== '1') {
    throw new TypeError('Invalid sales activity detail request.');
  }

  const scope = params.get('representativeScope');
  const hasGenericRepId = params.has('salesRepId') || params.has('sales_rep_id');
  if (scope === 'unassigned') {
    if (hasGenericRepId || params.has('activitySalesRepId')) {
      throw new TypeError('An unassigned representative filter cannot include a representative ID.');
    }
    return { where: 'vl.sales_rep_id IS NULL', values: {}, scope: 'unassigned' };
  }

  if (scope === 'id') {
    if (hasGenericRepId || !params.has('activitySalesRepId')) {
      throw new TypeError('A representative ID is required for this activity detail.');
    }
    return {
      where: 'vl.sales_rep_id = :activitySalesRepId',
      values: { activitySalesRepId: params.get('activitySalesRepId') },
      scope: 'id',
    };
  }

  throw new TypeError('A valid representative scope is required for this activity detail.');
}

export function isValidActivityDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}
