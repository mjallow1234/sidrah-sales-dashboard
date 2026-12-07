/**
 * Effective date for Sales Representative Activity only.
 * Visit and Supply services persist timestamp values from toISOString() as UTC.
 * Africa/Banjul is UTC+00:00 year-round, so DATE(timestamp) is its calendar date.
 * Never use last_updated/updated_by for the original recording date.
 */
export const SALES_ACTIVITY_EFFECTIVE_COLLECTION_DATE_SQL = `CASE
  WHEN COALESCE(vl.cash_collected, 0) > 0
    AND vl.cash_collection_date IS NOT NULL
    AND CAST(vl.cash_collection_date AS CHAR) NOT IN ('', '0000-00-00')
  THEN vl.cash_collection_date
  WHEN COALESCE(vl.cash_collected, 0) > 0
  THEN DATE(vl.timestamp)
  ELSE vl.date
END`;

export const SALES_ACTIVITY_EFFECTIVE_CASH_COLLECTION_DATE_SQL = `CASE
  WHEN COALESCE(vl.cash_collected, 0) > 0
    AND vl.cash_collection_date IS NOT NULL
    AND CAST(vl.cash_collection_date AS CHAR) NOT IN ('', '0000-00-00')
  THEN vl.cash_collection_date
  WHEN COALESCE(vl.cash_collected, 0) > 0
  THEN DATE(vl.timestamp)
  ELSE NULL
END`;
