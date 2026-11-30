import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { randomUUID } from 'node:crypto';
import type { HistoricalValuationSourceRow } from '@/lib/reporting/historicalVisitValuation.mjs';
import { serializeValuationPreviewItems } from '@/lib/reporting/historicalVisitValuation.mjs';

const SNAPSHOT_COLUMNS = [
  'snapshot_id', 'batch_id', 'approval_id', 'operation_id', 'source_fingerprint',
  'visit_id', 'source_product_id', 'source_quantity', 'snapshot_version',
  'supersedes_snapshot_id', 'valuation_status', 'unit_price', 'expected_cash',
  'valuation_source', 'approved_by', 'reason',
] as const;

export interface ValuationBatchRecord {
  batch_id: string;
  operation_id: string;
  manifest_path: string;
  manifest_sha256: string;
  source_fingerprint: string;
  preview_items: string | unknown[];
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
  created_by: string;
  created_at: string | Date;
}

interface ProductLockRow extends RowDataPacket { product_id: string }
interface SourceRow extends RowDataPacket, HistoricalValuationSourceRow {}
interface SnapshotVisitRow extends RowDataPacket { visit_id: string }
interface BatchRow extends RowDataPacket, ValuationBatchRecord {}
interface ApprovalRow extends RowDataPacket { approval_id: string; approved_by: string; approved_at: string | Date; approval_reason: string }
interface SnapshotValidationRow extends RowDataPacket {
  approval_id: string; operation_id: string; source_fingerprint: string; visit_id: string;
  source_product_id: string; source_quantity: number | string; snapshot_version: number;
  valuation_status: 'valued' | 'unavailable'; unit_price: string | null; expected_cash: string | null;
  approved_by: string;
}
interface ValuationBatchListRow extends RowDataPacket {
  batch_id: string; operation_id: string; source_fingerprint: string; created_by: string; created_at: string | Date;
  source_visit_count: number; source_quantity: string; valued_visit_count: number; valued_quantity: string; valued_total: string;
  unavailable_visit_count: number; unavailable_quantity: string; active_visit_count: number; active_quantity: string;
  active_valued_visit_count: number; active_valued_quantity: string; active_valued_total: string;
  active_unavailable_visit_count: number; active_unavailable_quantity: string; reversed_visit_count: number;
  reversed_quantity: string; reversed_valued_visit_count: number; reversed_valued_quantity: string;
  reversed_valued_total: string; reversed_unavailable_visit_count: number; reversed_unavailable_quantity: string;
  status: 'pending' | 'approved';
  created_by_name: string | null;
  approval_id: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_at: string | Date | null;
}
interface VendorDisplayRow extends RowDataPacket { vendor_id: string; vendor_name: string }
interface VisitAttributionRow extends RowDataPacket { visit_id: string; sales_rep_id: string | null; sales_rep_name: string | null }

export class VisitPriceValuationRepository {
  constructor(private readonly connection: PoolConnection) {}

  async lockProducts(productIds: string[]): Promise<void> {
    const ids = [...new Set(productIds)].sort();
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await this.connection.execute<ProductLockRow[]>(
      `SELECT product_id FROM products WHERE product_id IN (${placeholders}) ORDER BY product_id FOR UPDATE`,
      ids,
    );
    if (rows.length !== ids.length) throw new Error('One or more manifest product references are missing.');
  }

  async loadSourceRows(visitIds: string[], forUpdate = false): Promise<HistoricalValuationSourceRow[]> {
    const ids = [...new Set(visitIds)].sort();
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await this.connection.execute<SourceRow[]>(
      `SELECT vl.visit_id, vl.vendor_id, vl.product_id, p.product_id AS linked_product_id,
              p.product_name, DATE_FORMAT(vl.date, '%Y-%m-%d') AS visit_date,
              DATE_FORMAT(vl.timestamp, '%Y-%m-%d %H:%i:%s') AS timestamp,
              vl.stock_added, CAST(vl.unit_price AS CHAR) AS unit_price,
              CAST(vl.expected_cash AS CHAR) AS expected_cash,
              CAST(vl.cash_collected AS CHAR) AS cash_collected,
              CAST(p.default_unit_price AS CHAR) AS default_unit_price,
              vl.created_by, COALESCE(vl.is_reversed, 0) AS is_reversed,
              DATE_FORMAT(vl.reversed_at, '%Y-%m-%d %H:%i:%s') AS reversed_at,
              vl.reversed_by, vl.reversal_reason
       FROM visit_logs vl
       LEFT JOIN products p ON p.product_id = vl.product_id
       WHERE vl.visit_id IN (${placeholders})
       ORDER BY vl.visit_id${forUpdate ? ' FOR UPDATE' : ''}`,
      ids,
    );
    return rows;
  }

  async loadUnvaluedSourceRows(forUpdate = false): Promise<HistoricalValuationSourceRow[]> {
    const [rows] = await this.connection.execute<SourceRow[]>(
      `SELECT vl.visit_id, vl.vendor_id, vl.product_id, p.product_id AS linked_product_id,
              p.product_name, DATE_FORMAT(vl.date, '%Y-%m-%d') AS visit_date,
              DATE_FORMAT(vl.timestamp, '%Y-%m-%d %H:%i:%s') AS timestamp,
              vl.stock_added, CAST(vl.unit_price AS CHAR) AS unit_price,
              CAST(vl.expected_cash AS CHAR) AS expected_cash,
              CAST(vl.cash_collected AS CHAR) AS cash_collected,
              CAST(p.default_unit_price AS CHAR) AS default_unit_price,
              vl.created_by, COALESCE(vl.is_reversed, 0) AS is_reversed,
              DATE_FORMAT(vl.reversed_at, '%Y-%m-%d %H:%i:%s') AS reversed_at,
              vl.reversed_by, vl.reversal_reason
       FROM visit_logs vl
       LEFT JOIN products p ON p.product_id = vl.product_id
       WHERE vl.stock_added > 0 AND COALESCE(vl.unit_price, 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM visit_price_valuation_snapshots existing
           WHERE existing.visit_id = vl.visit_id
         )
       ORDER BY vl.visit_id${forUpdate ? ' FOR UPDATE' : ''}`,
    );
    return rows;
  }

  async findExistingSnapshotVisitIds(visitIds: string[]): Promise<string[]> {
    if (!visitIds.length) return [];
    const placeholders = visitIds.map(() => '?').join(',');
    const [rows] = await this.connection.execute<SnapshotVisitRow[]>(
      `SELECT visit_id FROM visit_price_valuation_snapshots WHERE visit_id IN (${placeholders}) FOR UPDATE`,
      visitIds,
    );
    return rows.map((row) => row.visit_id);
  }

  async createPreviewBatch(batch: {
    batchId: string;
    operationId: string;
    manifestPath: string;
    manifestSha256: string;
    sourceFingerprint: string;
    previewItems: Array<Record<string, unknown>>;
    summary: Record<string, string | number>;
    actorUserId: string;
  }): Promise<void> {
    const summary = batch.summary;
    const serializedPreviewItems = serializeValuationPreviewItems(batch.previewItems);
    await this.connection.execute(
      `INSERT INTO visit_price_valuation_batches
        (batch_id, operation_id, manifest_path, manifest_sha256, source_fingerprint, preview_items,
         source_visit_count, source_quantity, valued_visit_count, valued_quantity, valued_total,
         unavailable_visit_count, unavailable_quantity, active_visit_count, active_quantity,
         active_valued_visit_count, active_valued_quantity, active_valued_total,
         active_unavailable_visit_count, active_unavailable_quantity,
         reversed_visit_count, reversed_quantity, reversed_valued_visit_count,
         reversed_valued_quantity, reversed_valued_total,
         reversed_unavailable_visit_count, reversed_unavailable_quantity, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        batch.batchId, batch.operationId, batch.manifestPath, batch.manifestSha256,
        batch.sourceFingerprint, serializedPreviewItems, summary.source_visit_count,
        summary.source_quantity, summary.valued_visit_count, summary.valued_quantity,
        summary.valued_total, summary.unavailable_visit_count, summary.unavailable_quantity,
        summary.active_visit_count, summary.active_quantity, summary.active_valued_visit_count,
        summary.active_valued_quantity, summary.active_valued_total,
        summary.active_unavailable_visit_count, summary.active_unavailable_quantity,
        summary.reversed_visit_count, summary.reversed_quantity, summary.reversed_valued_visit_count,
        summary.reversed_valued_quantity, summary.reversed_valued_total,
        summary.reversed_unavailable_visit_count, summary.reversed_unavailable_quantity, batch.actorUserId,
      ],
    );
  }

  async getBatchForUpdate(batchId: string): Promise<ValuationBatchRecord | null> {
    const [rows] = await this.connection.execute<BatchRow[]>(
      'SELECT * FROM visit_price_valuation_batches WHERE batch_id = ? FOR UPDATE',
      [batchId],
    );
    return rows[0] ?? null;
  }

  async getBatch(batchId: string): Promise<ValuationBatchRecord | null> {
    const [rows] = await this.connection.execute<BatchRow[]>(
      'SELECT * FROM visit_price_valuation_batches WHERE batch_id = ?', [batchId],
    );
    return rows[0] ?? null;
  }

  async listBatches(): Promise<ValuationBatchListRow[]> {
    const [rows] = await this.connection.execute<ValuationBatchListRow[]>(
      `SELECT b.batch_id, b.operation_id, b.source_fingerprint, b.created_by, b.created_at,
              b.source_visit_count, b.source_quantity, b.valued_visit_count, b.valued_quantity, b.valued_total,
              b.unavailable_visit_count, b.unavailable_quantity, b.active_visit_count, b.active_quantity,
              b.active_valued_visit_count, b.active_valued_quantity, b.active_valued_total,
              b.active_unavailable_visit_count, b.active_unavailable_quantity, b.reversed_visit_count,
              b.reversed_quantity, b.reversed_valued_visit_count, b.reversed_valued_quantity,
              b.reversed_valued_total, b.reversed_unavailable_visit_count, b.reversed_unavailable_quantity,
              CASE WHEN a.approval_id IS NULL THEN 'pending' ELSE 'approved' END AS status,
              creator.name AS created_by_name, a.approval_id, a.approved_by,
              approver.name AS approved_by_name, a.approved_at
       FROM visit_price_valuation_batches b
       LEFT JOIN app_users creator ON creator.user_id = b.created_by
       LEFT JOIN visit_price_valuation_approvals a ON a.batch_id = b.batch_id
       LEFT JOIN app_users approver ON approver.user_id = a.approved_by
       ORDER BY b.created_at DESC, b.batch_id DESC`,
    );
    return rows;
  }

  async loadVendorNames(vendorIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(vendorIds)].sort();
    if (!ids.length) return new Map();
    const [rows] = await this.connection.execute<VendorDisplayRow[]>(
      `SELECT vendor_id, vendor_name FROM vendors WHERE vendor_id IN (${ids.map(() => '?').join(',')})`, ids,
    );
    return new Map(rows.map((row) => [row.vendor_id, row.vendor_name]));
  }

  async loadVisitAttributions(visitIds: string[]): Promise<Map<string, { sales_rep_id: string | null; sales_rep_name: string | null }>> {
    const ids = [...new Set(visitIds)].sort();
    if (!ids.length) return new Map();
    const [rows] = await this.connection.execute<VisitAttributionRow[]>(
      `SELECT vl.visit_id, vl.sales_rep_id, sr.name AS sales_rep_name
       FROM visit_logs vl LEFT JOIN sales_reps sr ON sr.sales_rep_id = vl.sales_rep_id
       WHERE vl.visit_id IN (${ids.map(() => '?').join(',')})`, ids,
    );
    return new Map(rows.map((row) => [row.visit_id, { sales_rep_id: row.sales_rep_id, sales_rep_name: row.sales_rep_name }]));
  }

  async getUserName(userId: string): Promise<string | null> {
    const [rows] = await this.connection.execute<Array<RowDataPacket & { name: string | null }>>(
      'SELECT name FROM app_users WHERE user_id = ? LIMIT 1', [userId],
    );
    return rows[0]?.name ?? null;
  }

  async findApprovedFingerprintForUpdate(sourceFingerprint: string, excludingBatchId: string): Promise<{ batch_id: string } | null> {
    // Locking read observes a concurrent approval committed while this transaction
    // waited on the product locks, even under REPEATABLE READ.
    const [rows] = await this.connection.execute<Array<RowDataPacket & { batch_id: string }>>(
      `SELECT b.batch_id
       FROM visit_price_valuation_batches b
       INNER JOIN visit_price_valuation_approvals a ON a.batch_id = b.batch_id
       WHERE b.source_fingerprint = ? AND b.batch_id <> ?
       ORDER BY b.batch_id
       LIMIT 1 FOR UPDATE`,
      [sourceFingerprint, excludingBatchId],
    );
    return rows[0] ?? null;
  }

  async findApproval(batchId: string): Promise<{ approval_id: string; approved_by: string; approved_at: string | Date; approval_reason: string } | null> {
    const [rows] = await this.connection.execute<ApprovalRow[]>(
      'SELECT approval_id, approved_by, approved_at, approval_reason FROM visit_price_valuation_approvals WHERE batch_id = ? LIMIT 1 FOR UPDATE',
      [batchId],
    );
    return rows[0] ?? null;
  }

  async getSnapshotsForBatch(batchId: string): Promise<SnapshotValidationRow[]> {
    const [rows] = await this.connection.execute<SnapshotValidationRow[]>(
      `SELECT approval_id, operation_id, source_fingerprint, visit_id, source_product_id,
              source_quantity, snapshot_version, valuation_status,
              CAST(unit_price AS CHAR) AS unit_price,
              CAST(expected_cash AS CHAR) AS expected_cash, approved_by
       FROM visit_price_valuation_snapshots
       WHERE batch_id = ? ORDER BY visit_id, snapshot_version`,
      [batchId],
    );
    return rows;
  }

  async createApproval(approval: { approvalId: string; batchId: string; operationId: string; actorUserId: string; reason: string }): Promise<void> {
    await this.connection.execute(
      `INSERT INTO visit_price_valuation_approvals (approval_id, batch_id, operation_id, approved_by, approval_reason)
       VALUES (?, ?, ?, ?, ?)`,
      [approval.approvalId, approval.batchId, approval.operationId, approval.actorUserId, approval.reason],
    );
  }

  async createSnapshots(input: {
    batchId: string;
    approvalId: string;
    operationId: string;
    sourceFingerprint: string;
    actorUserId: string;
    reason: string;
    items: Array<{ visit_id: string; product_id: string; source_quantity: number; valuation_status: 'valued' | 'unavailable'; snapshot_unit_price: string | null; snapshot_expected_cash: string | null }>;
  }): Promise<void> {
    const chunkSize = 100;
    for (let start = 0; start < input.items.length; start += chunkSize) {
      const chunk = input.items.slice(start, start + chunkSize);
      const oneRow = `(${SNAPSHOT_COLUMNS.map(() => '?').join(',')})`;
      const params: unknown[] = [];
      for (const item of chunk) {
        const valuesRow = [
          randomUUID(), input.batchId, input.approvalId, input.operationId,
          input.sourceFingerprint, item.visit_id, item.product_id, item.source_quantity,
          1, null, item.valuation_status, item.snapshot_unit_price, item.snapshot_expected_cash,
          item.valuation_status === 'valued' ? 'approved_catalog_price' : 'reviewed_unavailable',
          input.actorUserId, input.reason,
        ];
        params.push(...valuesRow);
      }
      await this.connection.execute(
        `INSERT INTO visit_price_valuation_snapshots (${SNAPSHOT_COLUMNS.join(',')}) VALUES ${chunk.map(() => oneRow).join(',')}`,
        params as any[],
      );
    }
  }
}
