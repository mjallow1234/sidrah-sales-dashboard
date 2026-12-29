import type { PoolConnection } from 'mysql2/promise';

export type TrackingMode = 'DISABLED' | 'PREPARATION' | 'CAPTURING' | 'SUSPENDED';

export class ProductFinancialTrackingRepository {
  public constructor(private readonly db: PoolConnection) {}

  public async getTrackingMode(forUpdate = false): Promise<TrackingMode> {
    const [rows] = await this.db.query<any[]>(`SELECT current_mode FROM commission_activation_states WHERE system_id = 'product_tracking' LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`);
    return String(rows[0]?.current_mode ?? 'DISABLED') as TrackingMode;
  }

  public async findObligationByOperation(operationId: string, forUpdate = false): Promise<any | null> {
    const [rows] = await this.db.query<any[]>(`SELECT * FROM product_obligations WHERE source_operation_id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`, [operationId]);
    return rows[0] ?? null;
  }

  public async insertObligation(input: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `INSERT INTO product_obligations
       (obligation_id,source_operation_id,source_type,source_visit_id,source_reference,vendor_id,product_id,
        supplied_quantity,chargeable_quantity,free_quantity,original_unit_price,original_chargeable_value,
        supplied_at,accountable_agent_user_id,rate_snapshot_id,is_historical,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [input.obligation_id, input.source_operation_id, input.source_type, input.source_visit_id ?? null,
        input.source_reference ?? null, input.vendor_id, input.product_id, input.supplied_quantity,
        input.chargeable_quantity, input.free_quantity, input.original_unit_price, input.original_chargeable_value,
        input.supplied_at, input.accountable_agent_user_id ?? null, input.rate_snapshot_id ?? null,
        input.is_historical ? 1 : 0, input.created_by ?? null],
    );
  }

  public async findEligibleObligations(vendorId: string, productId?: string, forUpdate = true): Promise<any[]> {
    const params: unknown[] = [vendorId];
    const productClause = productId ? ' AND po.product_id = ?' : '';
    if (productId) params.push(productId);
    const [rows] = await this.db.query<any[]>(
      `SELECT po.*,
          COALESCE(SUM(CASE WHEN pae.entry_sign = 'positive' THEN pae.amount ELSE -pae.amount END), 0) AS allocated_amount,
          COALESCE((SELECT SUM(CASE WHEN poe.event_type='retrieval_reversal' THEN -poe.chargeable_value ELSE poe.chargeable_value END) FROM product_obligation_events poe
                    WHERE poe.obligation_id = po.obligation_id
                      AND poe.event_type IN ('retrieval','transfer_out','retrieval_reversal')), 0) AS removed_value
       FROM product_obligations po
       LEFT JOIN product_payment_allocation_entries pae ON pae.obligation_id = po.obligation_id
       WHERE po.vendor_id = ?${productClause}
       GROUP BY po.obligation_id
       HAVING (po.original_chargeable_value - allocated_amount - removed_value) > 0
       ORDER BY po.supplied_at ASC, po.source_operation_id ASC, po.obligation_id ASC${forUpdate ? ' FOR UPDATE' : ''}`,
      params as any[],
    );
    return rows;
  }

  public async findMovementObligations(vendorId: string, productId: string, forUpdate = true): Promise<any[]> {
    const [rows] = await this.db.query<any[]>(
      `SELECT po.*,
          COALESCE((SELECT SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END)
                    FROM product_payment_allocation_entries pae WHERE pae.obligation_id = po.obligation_id), 0) AS allocated_amount,
          COALESCE((SELECT SUM(CASE WHEN poe.event_type='retrieval_reversal' THEN -poe.quantity ELSE poe.quantity END) FROM product_obligation_events poe
                    WHERE poe.obligation_id = po.obligation_id
                      AND poe.event_type IN ('retrieval','transfer_out','retrieval_reversal')), 0) AS moved_quantity,
          COALESCE((SELECT SUM(CASE WHEN poe.event_type='retrieval_reversal' THEN -poe.chargeable_value ELSE poe.chargeable_value END) FROM product_obligation_events poe
                    WHERE poe.obligation_id = po.obligation_id
                      AND poe.event_type IN ('retrieval','transfer_out','retrieval_reversal')), 0) AS moved_value
       FROM product_obligations po
       WHERE po.vendor_id = ? AND po.product_id = ?
       ORDER BY po.supplied_at ASC, po.source_operation_id ASC, po.obligation_id ASC${forUpdate ? ' FOR UPDATE' : ''}`,
      [vendorId, productId],
    );
    return rows;
  }

  public async insertPayment(input: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `INSERT INTO product_payment_sources
       (payment_id,source_operation_id,source_visit_id,vendor_id,selected_product_id,amount,payment_method,
        payment_reference,paid_at,accountable_agent_user_id,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [input.payment_id, input.source_operation_id, input.source_visit_id ?? null, input.vendor_id,
        input.selected_product_id ?? null, input.amount, input.payment_method, input.payment_reference ?? null,
        input.paid_at, input.accountable_agent_user_id ?? null, input.created_by ?? null],
    );
  }

  public async findPaymentByOperation(operationId: string, forUpdate = false): Promise<any | null> {
    const [rows] = await this.db.query<any[]>(`SELECT * FROM product_payment_sources WHERE source_operation_id = ? LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`, [operationId]);
    return rows[0] ?? null;
  }

  public async insertAllocation(input: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `INSERT INTO product_payment_allocation_entries
       (allocation_entry_id,payment_id,obligation_id,entry_type,entry_sign,amount,allocation_method,
        accountable_agent_user_id,related_entry_id,operation_id,reason,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [input.allocation_entry_id, input.payment_id, input.obligation_id ?? null, input.entry_type ?? 'allocation',
        input.entry_sign ?? 'positive', input.amount, input.allocation_method, input.accountable_agent_user_id ?? null,
        input.related_entry_id ?? null, input.operation_id, input.reason ?? null, input.created_by ?? null],
    );
  }

  public async productSummary(vendorId: string): Promise<any[]> {
    const [rows] = await this.db.execute<any[]>(
      `WITH verified AS (
         SELECT payment_id, SUM(amount) AS verified_amount
         FROM product_accountability_evidence WHERE status='verified' GROUP BY payment_id
       ), net_allocations AS (
         SELECT pae.payment_id, pae.obligation_id,
                SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END) AS net_amount,
                MIN(pae.created_at) AS first_created_at
         FROM product_payment_allocation_entries pae
         WHERE pae.entry_type IN ('allocation','correction','reversal') AND pae.obligation_id IS NOT NULL
         GROUP BY pae.payment_id, pae.obligation_id
       ), allocation_segments AS (
         SELECT na.obligation_id,
                GREATEST(LEAST(na.net_amount,
                  COALESCE(v.verified_amount,0) - COALESCE(SUM(na.net_amount) OVER (
                    PARTITION BY na.payment_id ORDER BY na.first_created_at,na.obligation_id
                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)),0) AS accounted_amount
         FROM net_allocations na
         LEFT JOIN verified v ON v.payment_id=na.payment_id
         WHERE na.net_amount > 0
       ), accounted AS (
         SELECT obligation_id, SUM(accounted_amount) AS accounted_amount
         FROM allocation_segments GROUP BY obligation_id
       ), reversed AS (
         SELECT DISTINCT obligation_id FROM product_obligation_events WHERE event_type='reversal'
       ), movement AS (
         SELECT po.obligation_id,
               COALESCE(SUM(CASE WHEN poe.event_type='retrieval' THEN poe.quantity WHEN poe.event_type='retrieval_reversal' THEN -poe.quantity ELSE 0 END),0) AS retrieved_quantity,
               COALESCE(SUM(CASE WHEN poe.event_type='retrieval' THEN poe.chargeable_value WHEN poe.event_type='retrieval_reversal' THEN -poe.chargeable_value ELSE 0 END),0) AS retrieved_value,
                COALESCE(SUM(CASE WHEN poe.event_type='transfer_out' THEN poe.quantity ELSE 0 END),0) AS transferred_out_quantity,
                COALESCE(SUM(CASE WHEN poe.event_type='transfer_out' THEN poe.chargeable_value ELSE 0 END),0) AS transferred_out_value,
               COALESCE(SUM(CASE WHEN poe.event_type IN ('retrieval','transfer_out') THEN poe.quantity - CASE WHEN po.original_unit_price > 0 THEN poe.chargeable_value / po.original_unit_price ELSE 0 END WHEN poe.event_type='retrieval_reversal' THEN -(poe.quantity - CASE WHEN po.original_unit_price > 0 THEN poe.chargeable_value / po.original_unit_price ELSE 0 END) ELSE 0 END),0) AS removed_free_quantity
         FROM product_obligations po LEFT JOIN product_obligation_events poe ON poe.obligation_id=po.obligation_id
         GROUP BY po.obligation_id
       ), metrics AS (
         SELECT po.*, CASE WHEN EXISTS (
                  SELECT 1 FROM product_obligation_events toe
                  WHERE toe.event_type='transfer_out' AND toe.to_vendor_id=po.vendor_id
                    AND toe.operation_id LIKE CONCAT(po.source_reference, ':%')
                ) THEN 1 ELSE 0 END AS is_transfer_in,
                COALESCE(pae.net_allocated,0) AS allocated_amount,
                COALESCE(a.accounted_amount,0) AS accounted_amount,
                COALESCE(mv.retrieved_quantity,0) AS retrieved_quantity,
                COALESCE(mv.retrieved_value,0) AS retrieved_value,
                COALESCE(mv.transferred_out_quantity,0) AS transferred_out_quantity,
                COALESCE(mv.transferred_out_value,0) AS transferred_out_value,
                COALESCE(mv.removed_free_quantity,0) AS removed_free_quantity
         FROM product_obligations po
         LEFT JOIN (
           SELECT obligation_id, SUM(CASE WHEN entry_sign = 'positive' THEN amount ELSE -amount END) AS net_allocated
           FROM product_payment_allocation_entries GROUP BY obligation_id
         ) pae ON pae.obligation_id = po.obligation_id
         LEFT JOIN accounted a ON a.obligation_id = po.obligation_id
         LEFT JOIN reversed r ON r.obligation_id = po.obligation_id
         LEFT JOIN movement mv ON mv.obligation_id = po.obligation_id
         WHERE po.vendor_id = ? AND r.obligation_id IS NULL
       )
       SELECT m.product_id, p.product_name,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.chargeable_quantity ELSE 0 END) AS historical_chargeable_quantity,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.original_chargeable_value ELSE 0 END) AS historical_supplied_value,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.free_quantity ELSE 0 END) AS historical_free_quantity,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.chargeable_quantity ELSE 0 END) AS chargeable_quantity,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.free_quantity ELSE 0 END) AS free_quantity,
          SUM(CASE WHEN m.is_transfer_in=0 THEN m.original_chargeable_value ELSE 0 END) AS supplied_value,
          SUM(CASE WHEN m.is_transfer_in=1 THEN m.supplied_quantity ELSE 0 END) AS transferred_in_quantity,
          SUM(CASE WHEN m.is_transfer_in=1 THEN m.original_chargeable_value ELSE 0 END) AS transferred_in_value,
          SUM(m.retrieved_quantity) AS retrieved_quantity,
          SUM(m.retrieved_value) AS retrieved_value,
          SUM(m.transferred_out_quantity) AS transferred_out_quantity,
          SUM(m.transferred_out_value) AS transferred_out_value,
          SUM(CASE WHEN m.is_transfer_in=1 THEN m.free_quantity ELSE 0 END) + SUM(CASE WHEN m.is_transfer_in=0 THEN m.free_quantity ELSE 0 END) - SUM(m.removed_free_quantity) AS net_free_quantity,
          SUM(m.chargeable_quantity) - SUM(m.retrieved_quantity) - SUM(m.transferred_out_quantity) AS net_chargeable_quantity,
          SUM(m.original_chargeable_value) - SUM(m.retrieved_value) - SUM(m.transferred_out_value) AS net_chargeable_value,
          SUM(m.allocated_amount) AS allocated_payments,
          SUM(m.accounted_amount) AS accounted_recovered_value,
          SUM(m.original_chargeable_value - m.allocated_amount - m.retrieved_value - m.transferred_out_value) AS outstanding_value,
          SUM(GREATEST(m.allocated_amount - m.accounted_amount, 0)) AS recovered_awaiting_accountability,
          SUM(LEAST(m.chargeable_quantity, FLOOR(CASE WHEN m.original_unit_price > 0 THEN m.allocated_amount / m.original_unit_price ELSE 0 END))) AS fully_paid_units,
          SUM(CASE WHEN m.allocated_amount > (LEAST(m.chargeable_quantity, FLOOR(CASE WHEN m.original_unit_price > 0 THEN m.allocated_amount / m.original_unit_price ELSE 0 END)) * m.original_unit_price)
                   AND LEAST(m.chargeable_quantity, FLOOR(CASE WHEN m.original_unit_price > 0 THEN m.allocated_amount / m.original_unit_price ELSE 0 END)) < m.chargeable_quantity THEN 1 ELSE 0 END) AS partially_paid_units
          ,SUM(LEAST(m.chargeable_quantity, FLOOR(CASE WHEN m.original_unit_price > 0 THEN m.accounted_amount / m.original_unit_price ELSE 0 END))) AS fully_accounted_units
          ,SUM(CASE WHEN m.accounted_amount > 0
                     AND m.accounted_amount < m.original_chargeable_value
                     AND m.original_unit_price > 0
                    THEN 1 ELSE 0 END) AS partially_accounted_units
       FROM metrics m JOIN products p ON p.product_id = m.product_id
       GROUP BY m.product_id, p.product_name ORDER BY p.product_name ASC`, [vendorId]);
    return rows;
  }

  public async unappliedPayments(vendorId: string): Promise<string> {
    const [rows] = await this.db.query<any[]>(
      `SELECT COALESCE(SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END),0) AS amount
       FROM product_payment_allocation_entries pae
       JOIN product_payment_sources pps ON pps.payment_id = pae.payment_id
       WHERE pps.vendor_id = ? AND pae.obligation_id IS NULL
         AND COALESCE(pae.reason,'') NOT LIKE 'Historical debt priority allocation;%'
       `, [vendorId]);
    return String(rows[0]?.amount ?? '0.00');
  }

  public async paymentAccountabilityTotals(vendorId: string): Promise<{ total_received: string; verified_received: string }> {
    const [received] = await this.db.query<any[]>(`SELECT COALESCE(SUM(amount),0) AS total_received FROM product_payment_sources WHERE vendor_id=?`, [vendorId]);
    const [verified] = await this.db.query<any[]>(`SELECT COALESCE(SUM(pae.amount),0) AS verified_received
      FROM product_accountability_evidence pae
      JOIN product_payment_sources pps ON pps.payment_id=pae.payment_id
      WHERE pps.vendor_id=? AND pae.status='verified'`, [vendorId]);
    return { total_received: String(received[0]?.total_received ?? '0.00'), verified_received: String(verified[0]?.verified_received ?? '0.00') };
  }

  public async authoritativeVendorBalance(vendorId: string): Promise<string | null> {
    const [rows] = await this.db.query<any[]>('SELECT balance_owed FROM vendor_balances WHERE vendor_id = ? LIMIT 1', [vendorId]);
    return rows[0]?.balance_owed == null ? null : String(rows[0].balance_owed);
  }

  public async trackedOutstanding(vendorId: string): Promise<string> {
    const [rows] = await this.db.query<any[]>(`
      SELECT COALESCE(SUM(GREATEST(
        po.original_chargeable_value
        - COALESCE((SELECT SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END)
                   FROM product_payment_allocation_entries pae WHERE pae.obligation_id=po.obligation_id), 0)
        - COALESCE((SELECT SUM(CASE WHEN poe.event_type='retrieval_reversal' THEN -poe.chargeable_value ELSE poe.chargeable_value END)
                   FROM product_obligation_events poe
                   WHERE poe.obligation_id=po.obligation_id
                     AND poe.event_type IN ('retrieval','transfer_out','retrieval_reversal')), 0), 0)), 0) AS tracked_outstanding
      FROM product_obligations po
      WHERE po.vendor_id=? AND COALESCE(po.is_historical,0)=0`, [vendorId]);
    return String(rows[0]?.tracked_outstanding ?? '0.00');
  }

  public async insertEvidence(input: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `INSERT INTO product_accountability_evidence
       (evidence_id,operation_id,payment_id,amount,evidence_method,evidence_reference,status,verified_by,verified_at,reason,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [input.evidence_id, input.operation_id, input.payment_id, input.amount, input.evidence_method, input.evidence_reference ?? null,
        input.status ?? 'pending', input.verified_by ?? null, input.verified_at ?? null, input.reason ?? null, input.created_by],
    );
  }
}
