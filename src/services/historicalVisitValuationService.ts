import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction } from '@/lib/db';
import {
  buildHistoricalValuationPreview,
  valuationManifestSha256,
  valuationManifestRowsFromPreviewItems,
  valuationManifestRowsFromSourceRows,
} from '@/lib/reporting/historicalVisitValuation.mjs';
import { decimalStringToMinorUnitsUnbounded, minorUnitsToDecimal } from '@/lib/reporting/financialDecimal.mjs';
import { VisitPriceValuationRepository, type ValuationBatchRecord } from '@/repositories/VisitPriceValuationRepository';
import { ConflictError, NotFoundError, ValidationError } from '@/services/errors';

const DATABASE_SOURCE = 'database://visit-price-valuation-source/v1';
const VALUATION_POLICY = 'approved-linked-catalog-price-v1';

function requiredActor(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 32) {
    throw new ValidationError('An authenticated administrator is required.');
  }
  return value.trim();
}

function idsFromPreview(value: string | unknown[]) {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(parsed) || parsed.some((item) => !item || typeof item.visit_id !== 'string' || typeof item.product_id !== 'string')) {
    throw new ConflictError('The saved valuation preview is invalid. Generate a new preview.');
  }
  return parsed as Array<Record<string, any> & { visit_id: string; product_id: string }>;
}

function sameVisitSet(left: string[], right: string[]) {
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function summaryMatchesBatch(summary: Record<string, string | number>, batch: ValuationBatchRecord) {
  return Number(summary.source_visit_count) === Number(batch.source_visit_count)
    && String(summary.source_quantity) === String(batch.source_quantity)
    && Number(summary.valued_visit_count) === Number(batch.valued_visit_count)
    && String(summary.valued_quantity) === String(batch.valued_quantity)
    && String(summary.valued_total) === String(batch.valued_total)
    && Number(summary.unavailable_visit_count) === Number(batch.unavailable_visit_count)
    && String(summary.unavailable_quantity) === String(batch.unavailable_quantity)
    && Number(summary.active_visit_count) === Number(batch.active_visit_count)
    && String(summary.active_quantity) === String(batch.active_quantity)
    && Number(summary.active_valued_visit_count) === Number(batch.active_valued_visit_count)
    && String(summary.active_valued_quantity) === String(batch.active_valued_quantity)
    && String(summary.active_valued_total) === String(batch.active_valued_total)
    && Number(summary.active_unavailable_visit_count) === Number(batch.active_unavailable_visit_count)
    && String(summary.active_unavailable_quantity) === String(batch.active_unavailable_quantity)
    && Number(summary.reversed_visit_count) === Number(batch.reversed_visit_count)
    && String(summary.reversed_quantity) === String(batch.reversed_quantity)
    && Number(summary.reversed_valued_visit_count) === Number(batch.reversed_valued_visit_count)
    && String(summary.reversed_valued_quantity) === String(batch.reversed_valued_quantity)
    && String(summary.reversed_valued_total) === String(batch.reversed_valued_total)
    && Number(summary.reversed_unavailable_visit_count) === Number(batch.reversed_unavailable_visit_count)
    && String(summary.reversed_unavailable_quantity) === String(batch.reversed_unavailable_quantity);
}

export async function createHistoricalVisitValuationPreview(actorId: unknown) {
  const actorUserId = requiredActor(actorId);
  return transaction(async (connection) => {
    const repo = new VisitPriceValuationRepository(connection);
    // Candidate scope comes from the database itself. Lock affected products
    // before re-reading so normal Visit/Supply creation and price updates cannot
    // change a candidate's captured price while the preview is persisted.
    const candidates = await repo.loadUnvaluedSourceRows();
    if (candidates.length === 0) throw new ConflictError('No unvalued historical supply Visits are available for preview.');
    const productIds = [...new Set(candidates.map((row) => String(row.product_id ?? '').trim()))];
    await repo.lockProducts(productIds);
    const sourceRows = await repo.loadUnvaluedSourceRows(true);
    const manifestRows = valuationManifestRowsFromSourceRows(sourceRows);
    const sourceDigest = valuationManifestSha256(JSON.stringify({ source: DATABASE_SOURCE, policy: VALUATION_POLICY, rows: manifestRows }));
    const visitIds = manifestRows.map((row) => String(row['Visit ID']));
    const preview = buildHistoricalValuationPreview(manifestRows, sourceRows, sourceDigest);
    const existing = await repo.findExistingSnapshotVisitIds(visitIds);
    if (existing.length > 0) throw new ConflictError(`${existing.length} Visit(s) already have valuation snapshots. Review the persisted snapshots before generating another preview.`);

    const batchId = randomUUID();
    const operationId = randomUUID();
    await repo.createPreviewBatch({
      batchId,
      operationId,
      manifestPath: DATABASE_SOURCE,
      manifestSha256: sourceDigest,
      sourceFingerprint: preview.sourceFingerprint,
      previewItems: preview.items,
      summary: preview.summary,
      actorUserId,
    });
    return { batch_id: batchId, operation_id: operationId, source_fingerprint: preview.sourceFingerprint, manifest_sha256: sourceDigest, summary: preview.summary };
  });
}

export async function approveHistoricalVisitValuationBatch(batchIdValue: unknown, actorId: unknown, reasonValue: unknown) {
  const actorUserId = requiredActor(actorId);
  const batchId = typeof batchIdValue === 'string' ? batchIdValue.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId)) {
    throw new ValidationError('batch_id must be a UUID.');
  }
  const reason = typeof reasonValue === 'string' ? reasonValue.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw new ValidationError('Provide an approval reason between 3 and 500 characters.');

  return transaction(async (connection) => {
    const repo = new VisitPriceValuationRepository(connection);
    // Read once to determine the product lock set. Every approval for the same
    // source fingerprint then serializes on those product rows before checking
    // for a competing approved batch.
    const initialBatch = await repo.getBatch(batchId);
    if (!initialBatch) throw new NotFoundError('Historical valuation preview', batchId);
    const initialItems = idsFromPreview(initialBatch.preview_items);
    const initialCandidates = await repo.loadUnvaluedSourceRows();
    await repo.lockProducts([
      ...initialItems.map((item) => item.product_id),
      ...initialCandidates.map((row) => String(row.product_id ?? '')),
    ]);
    const batch = await repo.getBatchForUpdate(batchId);
    if (!batch) throw new NotFoundError('Historical valuation preview', batchId);
    const existingApproval = await repo.findApproval(batchId);
    if (existingApproval) {
      return { batch_id: batchId, already_approved: true, approval_id: existingApproval.approval_id, approved_by: existingApproval.approved_by, approved_at: existingApproval.approved_at, summary: batchSummary(batch) };
    }
    const previewItems = idsFromPreview(batch.preview_items);
    const visitIds = previewItems.map((item) => item.visit_id);
    const productIds = previewItems.map((item) => item.product_id);
    const currentCandidates = await repo.loadUnvaluedSourceRows(true);
    if (!sameVisitSet(visitIds, currentCandidates.map((row) => String(row.visit_id)))) {
      throw new ConflictError('The eligible historical Visit source set changed after preview. Generate a fresh preview.');
    }
    // Recheck the lock set in case a malformed persisted preview changed (the
    // immutable table trigger should prevent it, but this keeps the invariant explicit).
    if (new Set(productIds).size !== new Set(initialItems.map((item) => item.product_id)).size
      || productIds.some((id) => !initialItems.some((item) => item.product_id === id))) {
      throw new ConflictError('The saved preview product set changed. No snapshots were posted.');
    }
    const sourceRows = await repo.loadSourceRows(visitIds, true);
    const baselineRows = valuationManifestRowsFromPreviewItems(previewItems);
    const currentPreview = buildHistoricalValuationPreview(baselineRows, sourceRows, batch.manifest_sha256);
    if (currentPreview.sourceFingerprint !== batch.source_fingerprint || !summaryMatchesBatch(currentPreview.summary, batch)) {
      throw new ConflictError('The source records or catalogue prices changed after preview. No snapshots were posted; generate a fresh preview.');
    }
    const competingApproval = await repo.findApprovedFingerprintForUpdate(batch.source_fingerprint, batchId);
    if (competingApproval) {
      throw new ConflictError(`A different batch (${competingApproval.batch_id}) with the same source fingerprint has already been approved. This batch cannot also be approved.`);
    }
    const existingSnapshots = await repo.findExistingSnapshotVisitIds(visitIds);
    if (existingSnapshots.length > 0) throw new ConflictError(`${existingSnapshots.length} source Visit(s) already have valuation snapshots. No snapshots were posted.`);

    const approvalId = randomUUID();
    await repo.createApproval({ approvalId, batchId, operationId: batch.operation_id, actorUserId, reason });
    await repo.createSnapshots({
      batchId,
      approvalId,
      operationId: batch.operation_id,
      sourceFingerprint: batch.source_fingerprint,
      actorUserId,
      reason,
      items: currentPreview.items,
    });
    return { batch_id: batchId, operation_id: batch.operation_id, approval_id: approvalId, already_approved: false, posted_snapshot_count: currentPreview.items.length, summary: currentPreview.summary };
  });
}

function serializeDate(value: string | Date | null | undefined) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function storedItems(batch: ValuationBatchRecord) {
  const items = idsFromPreview(batch.preview_items);
  if (items.length !== Number(batch.source_visit_count)) throw new ConflictError('The saved preview item count does not match its summary.');
  return items;
}

export async function listHistoricalVisitValuationBatches(actorId: unknown) {
  requiredActor(actorId);
  return transaction(async (connection) => {
    const rows = await new VisitPriceValuationRepository(connection).listBatches();
    return rows.map((batch) => ({
      batch_id: batch.batch_id,
      operation_id: batch.operation_id,
      source_fingerprint: batch.source_fingerprint,
      created_at: serializeDate(batch.created_at),
      created_by: batch.created_by,
      created_by_name: batch.created_by_name,
      status: batch.status,
      approval_id: batch.approval_id,
      approved_at: serializeDate(batch.approved_at),
      approved_by: batch.approved_by,
      approved_by_name: batch.approved_by_name,
      summary: batchSummary(batch),
    }));
  });
}

export async function getHistoricalVisitValuationBatch(batchIdValue: unknown, actorId: unknown) {
  requiredActor(actorId);
  const batchId = typeof batchIdValue === 'string' ? batchIdValue.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId)) {
    throw new ValidationError('batch_id must be a UUID.');
  }

  return transaction(async (connection) => {
    const repo = new VisitPriceValuationRepository(connection);
    const batch = await repo.getBatch(batchId);
    if (!batch) throw new NotFoundError('Historical valuation preview', batchId);
    const approval = await repo.findApproval(batchId);
    const items = storedItems(batch);
    const vendorNames = await repo.loadVendorNames(items.map((item) => item.vendor_id));
    const attributions = await repo.loadVisitAttributions(items.map((item) => item.visit_id));
    const creatorName = await repo.getUserName(batch.created_by);
    const approverName = approval ? await repo.getUserName(approval.approved_by) : null;
    let validation: { status: 'current' | 'stale' | 'unavailable'; message: string };
    try {
      if (approval) {
        const snapshots = await repo.getSnapshotsForBatch(batchId);
        const snapshotsByVisit = new Map(snapshots.map((snapshot) => [snapshot.visit_id, snapshot]));
        const approvalMatchesPreview = snapshots.length === items.length && items.every((item) => {
          const snapshot = snapshotsByVisit.get(item.visit_id);
          return snapshot
            && snapshot.approval_id === approval.approval_id
            && snapshot.operation_id === batch.operation_id
            && snapshot.source_fingerprint === batch.source_fingerprint
            && snapshot.source_product_id === item.product_id
            && String(snapshot.source_quantity) === String(item.source_quantity)
            && Number(snapshot.snapshot_version) === 1
            && snapshot.valuation_status === item.valuation_status
            && (snapshot.unit_price == null ? null : String(snapshot.unit_price)) === (item.snapshot_unit_price == null ? null : String(item.snapshot_unit_price))
            && (snapshot.expected_cash == null ? null : String(snapshot.expected_cash)) === (item.snapshot_expected_cash == null ? null : String(item.snapshot_expected_cash))
            && snapshot.approved_by === approval.approved_by;
        });
        if (!approvalMatchesPreview) throw new Error('Immutable approved valuation snapshots do not match this batch.');
        validation = { status: 'current', message: 'Persisted preview matches its immutable approved snapshots. Later catalogue edits do not restate approved values.' };
      } else {
        const sourceRows = await repo.loadSourceRows(items.map((item) => item.visit_id));
        const baselineRows = valuationManifestRowsFromPreviewItems(items);
        const current = buildHistoricalValuationPreview(baselineRows, sourceRows, batch.manifest_sha256);
        if (current.sourceFingerprint !== batch.source_fingerprint || !summaryMatchesBatch(current.summary, batch)) {
          throw new Error('One or more source Visits or product prices changed since this preview was created.');
        }
        const candidates = await repo.loadUnvaluedSourceRows();
        if (!sameVisitSet(items.map((item) => item.visit_id), candidates.map((row) => String(row.visit_id)))) {
          throw new Error('The eligible historical Visit source set changed after preview. Generate a fresh preview.');
        }
        validation = { status: 'current', message: 'Saved preview matches the current source records, source set, and catalogue prices.' };
      }
    } catch (error) {
      validation = { status: 'stale', message: error instanceof Error ? error.message : 'Current source validation failed.' };
    }

    const grouped = <K extends string>(keyOf: (item: typeof items[number]) => K) => {
      const groups = new Map<K, { key: K; visit_count: number; quantity: bigint; active_visit_count: number; active_quantity: bigint; active_known_value: bigint; unavailable_visit_count: number; unavailable_quantity: bigint; reversed_visit_count: number; reversed_quantity: bigint; reversed_known_value: bigint }>();
      for (const item of items) {
        const key = keyOf(item);
        const group = groups.get(key) ?? { key, visit_count: 0, quantity: 0n, active_visit_count: 0, active_quantity: 0n, active_known_value: 0n, unavailable_visit_count: 0, unavailable_quantity: 0n, reversed_visit_count: 0, reversed_quantity: 0n, reversed_known_value: 0n };
        const quantity = BigInt(item.source_quantity);
        const value = item.valuation_status === 'valued' ? decimalStringToMinorUnitsUnbounded(String(item.snapshot_expected_cash)) : 0n;
        group.visit_count += 1; group.quantity += quantity;
        if (item.source_is_reversed) { group.reversed_visit_count += 1; group.reversed_quantity += quantity; group.reversed_known_value += value; }
        else { group.active_visit_count += 1; group.active_quantity += quantity; group.active_known_value += value; }
        if (item.valuation_status === 'unavailable') { group.unavailable_visit_count += 1; group.unavailable_quantity += quantity; }
        groups.set(key, group);
      }
      return [...groups.values()].map((group) => ({
        key: group.key, visit_count: group.visit_count, quantity: group.quantity.toString(),
        active_visit_count: group.active_visit_count, active_quantity: group.active_quantity.toString(),
        active_known_value: minorUnitsToDecimal(group.active_known_value),
        unavailable_visit_count: group.unavailable_visit_count, unavailable_quantity: group.unavailable_quantity.toString(),
        reversed_visit_count: group.reversed_visit_count, reversed_quantity: group.reversed_quantity.toString(),
        reversed_known_value: minorUnitsToDecimal(group.reversed_known_value),
      }));
    };

    const productNames = new Map(items.map((item) => [item.product_id, item.product_name]));
    const representativeNames = new Map([...attributions.values()].filter((item) => item.sales_rep_id).map((item) => [item.sales_rep_id as string, item.sales_rep_name]));
    return {
      batch: {
        batch_id: batch.batch_id, operation_id: batch.operation_id, manifest_path: batch.manifest_path,
        manifest_sha256: batch.manifest_sha256, source_fingerprint: batch.source_fingerprint,
        created_at: serializeDate(batch.created_at), created_by: batch.created_by, created_by_name: creatorName,
        status: approval ? 'approved' : 'pending', approved_at: approval ? serializeDate(approval.approved_at) : null,
        approved_by: approval?.approved_by ?? null, approved_by_name: approverName,
        approval_reason: approval?.approval_reason ?? null,
      },
      summary: batchSummary(batch),
      validation,
      product_breakdown: grouped((item) => item.product_id).map((row) => ({ ...row, product_id: row.key, product_name: productNames.get(row.key) ?? 'Unknown product' })),
      customer_breakdown: grouped((item) => item.vendor_id).map((row) => ({ ...row, vendor_id: row.key, vendor_name: vendorNames.get(row.key) ?? 'Unknown customer' })),
      sales_representative_breakdown: grouped((item) => attributions.get(item.visit_id)?.sales_rep_id ?? '__unassigned__').map((row) => ({
        ...row, sales_rep_id: row.key === '__unassigned__' ? null : row.key,
        sales_rep_name: row.key === '__unassigned__' ? 'Unassigned' : representativeNames.get(row.key) ?? row.key,
      })),
      attribution_note: 'Sales representative values are read from the current Visit assignment; they are not part of the valuation source fingerprint.',
      items: items.map((item) => ({
        ...item,
        vendor_name: vendorNames.get(item.vendor_id) ?? null,
        sales_rep_id: attributions.get(item.visit_id)?.sales_rep_id ?? null,
        sales_rep_name: attributions.get(item.visit_id)?.sales_rep_name ?? null,
        accounting_class: item.source_is_reversed ? 'historical_reversed_excluded_from_active_totals' : 'active_source',
      })),
    };
  });
}

function batchSummary(batch: Pick<ValuationBatchRecord,
  'source_visit_count' | 'source_quantity' | 'valued_visit_count' | 'valued_quantity' | 'valued_total'
  | 'unavailable_visit_count' | 'unavailable_quantity' | 'active_visit_count' | 'active_quantity'
  | 'active_valued_visit_count' | 'active_valued_quantity' | 'active_valued_total'
  | 'active_unavailable_visit_count' | 'active_unavailable_quantity' | 'reversed_visit_count'
  | 'reversed_quantity' | 'reversed_valued_visit_count' | 'reversed_valued_quantity'
  | 'reversed_valued_total' | 'reversed_unavailable_visit_count' | 'reversed_unavailable_quantity'>) {
  return {
    source_visit_count: batch.source_visit_count,
    source_quantity: String(batch.source_quantity),
    valued_visit_count: batch.valued_visit_count,
    valued_quantity: String(batch.valued_quantity),
    valued_total: String(batch.valued_total),
    unavailable_visit_count: batch.unavailable_visit_count,
    unavailable_quantity: String(batch.unavailable_quantity),
    active_visit_count: batch.active_visit_count,
    active_quantity: String(batch.active_quantity),
    active_valued_visit_count: batch.active_valued_visit_count,
    active_valued_quantity: String(batch.active_valued_quantity),
    active_valued_total: String(batch.active_valued_total),
    active_unavailable_visit_count: batch.active_unavailable_visit_count,
    active_unavailable_quantity: String(batch.active_unavailable_quantity),
    reversed_visit_count: batch.reversed_visit_count,
    reversed_quantity: String(batch.reversed_quantity),
    reversed_valued_visit_count: batch.reversed_valued_visit_count,
    reversed_valued_quantity: String(batch.reversed_valued_quantity),
    reversed_valued_total: String(batch.reversed_valued_total),
    reversed_unavailable_visit_count: batch.reversed_unavailable_visit_count,
    reversed_unavailable_quantity: String(batch.reversed_unavailable_quantity),
  };
}
