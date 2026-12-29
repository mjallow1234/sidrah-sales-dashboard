import type { PoolConnection } from 'mysql2/promise';

/** Resolve the current formal vendor accountability assignment.
 *
 * The assignment table is the source used by payment context and the vendor
 * accountability workflow. The legacy case table is for delivery cases and
 * must not determine ownership of visit/supply obligations.
 */
export async function resolveCurrentAccountableAgent(connection: PoolConnection, vendorId: string): Promise<string | null> {
  const [rows] = await connection.query<any[]>(
    `SELECT agent_user_id
       FROM agent_vendor_accountability_assignments
      WHERE vendor_id = ? AND status = 'active'
      ORDER BY assigned_at DESC, assignment_id DESC
      LIMIT 1`,
    [vendorId],
  );
  return rows[0]?.agent_user_id ? String(rows[0].agent_user_id) : null;
}
