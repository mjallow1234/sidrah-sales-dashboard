import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import { isAdminRole } from '@/lib/authorization';
import { allocateSecondaryVendorSequenceIfNext } from '@/repositories/SecondaryVendorIdSequenceRepository';
import { IdSequenceRepository } from '@/repositories/IdSequenceRepository';
import { formatSecondaryVendorId, getSecondaryVendorPrefix } from '@/lib/vendorSecondaryId';
import { ValidationError } from './errors';

export interface SecondaryIdCorrectionPreview {
  vendor_id: string;
  vendor_name: string;
  current_secondary_vendor_id: string | null;
  acquired_by_name: string | null;
  vendor_type_name: string | null;
  expected_prefix: string;
  proposed_secondary_vendor_id: string;
}

interface VendorIdentityRow {
  vendor_id: string;
  vendor_name: string;
  secondary_vendor_id: string | null;
  acquired_by_name: string | null;
  vendor_type_name: string | null;
}

function correctionCandidates(rows: VendorIdentityRow[]): VendorIdentityRow[] {
  return rows.filter((row) => {
    const prefix = getSecondaryVendorPrefix(row.vendor_type_name, row.acquired_by_name);
    return Boolean(prefix) && !new RegExp(`^${prefix}-\\d{3}$`).test(row.secondary_vendor_id ?? '');
  });
}

export function buildSecondaryIdCorrectionPreview(rows: VendorIdentityRow[], lastValues: Map<string, number>, issuedValues: Map<string, number>): SecondaryIdCorrectionPreview[] {
  const nextValues = new Map<string, number>();
  const candidates = correctionCandidates(rows).sort((a, b) => a.vendor_id.localeCompare(b.vendor_id));

  return candidates.map((row) => {
    const prefix = getSecondaryVendorPrefix(row.vendor_type_name, row.acquired_by_name)!;
    const currentLast = Math.max(lastValues.get(prefix) ?? 0, issuedValues.get(prefix) ?? 0, nextValues.get(prefix) ?? 0);
    const next = currentLast + 1;
    if (next > 999) throw new ValidationError(`Secondary vendor ID sequence exhausted for ${prefix}.`);
    nextValues.set(prefix, next);
    return {
      vendor_id: row.vendor_id,
      vendor_name: row.vendor_name,
      current_secondary_vendor_id: row.secondary_vendor_id,
      acquired_by_name: row.acquired_by_name,
      vendor_type_name: row.vendor_type_name,
      expected_prefix: prefix,
      proposed_secondary_vendor_id: formatSecondaryVendorId(prefix, next),
    };
  });
}

async function readIdentityRows(connection: any, forUpdate = false): Promise<VendorIdentityRow[]> {
  const [rows] = await connection.execute(
    `SELECT v.vendor_id, v.vendor_name, v.secondary_vendor_id,
            ab.name AS acquired_by_name, vt.name AS vendor_type_name
       FROM vendors v
       LEFT JOIN acquired_by_names ab ON ab.acquired_by_id = v.acquired_by
       LEFT JOIN vendor_types vt ON vt.vendor_type_id = v.vendor_type_id
      ORDER BY v.vendor_id ASC${forUpdate ? ' FOR UPDATE' : ''}`,
  );
  return (rows as any[]).map((row) => ({
    vendor_id: String(row.vendor_id),
    vendor_name: String(row.vendor_name),
    secondary_vendor_id: row.secondary_vendor_id == null ? null : String(row.secondary_vendor_id),
    acquired_by_name: row.acquired_by_name == null ? null : String(row.acquired_by_name),
    vendor_type_name: row.vendor_type_name == null ? null : String(row.vendor_type_name),
  }));
}

async function readSequenceState(connection: any): Promise<{ lastValues: Map<string, number>; issuedValues: Map<string, number> }> {
  const [sequenceRows] = await connection.execute('SELECT prefix, `last_value` FROM vendor_secondary_id_sequences');
  const [issuedRows] = await connection.execute(
    `SELECT LEFT(secondary_vendor_id, 3) AS prefix,
            MAX(CAST(SUBSTRING(secondary_vendor_id, 5) AS UNSIGNED)) AS last_issued
       FROM vendors
      WHERE secondary_vendor_id REGEXP '^[A-Z]{3}-[0-9]{3}$'
      GROUP BY LEFT(secondary_vendor_id, 3)`,
  );
  return {
    lastValues: new Map((sequenceRows as any[]).map((row) => [String(row.prefix), Number(row.last_value) || 0])),
    issuedValues: new Map((issuedRows as any[]).map((row) => [String(row.prefix), Number(row.last_issued) || 0])),
  };
}

export async function previewSecondaryIdCorrections(): Promise<SecondaryIdCorrectionPreview[]> {
  const pool = getPool();
  const rows = await readIdentityRows(pool);
  const state = await readSequenceState(pool);
  return buildSecondaryIdCorrectionPreview(rows, state.lastValues, state.issuedValues);
}

export async function correctSecondaryIds(actor: { userId: string; role?: string }): Promise<SecondaryIdCorrectionPreview[]> {
  if (!actor.userId || !isAdminRole(actor.role)) throw new ValidationError('Only administrators can correct secondary IDs.');

  return transaction(async (connection) => {
    await new IdSequenceRepository(connection).lockForUpdate('Vendors');
    const rows = await readIdentityRows(connection, true);
    const candidates = correctionCandidates(rows).sort((a, b) => a.vendor_id.localeCompare(b.vendor_id));
    const corrections: SecondaryIdCorrectionPreview[] = [];

    for (const row of candidates) {
      const prefix = getSecondaryVendorPrefix(row.vendor_type_name, row.acquired_by_name)!;
      const sequence = await allocateSecondaryVendorSequenceIfNext(connection, prefix, row.vendor_id, getSecondaryVendorPrefix);
      if (sequence === null) throw new ValidationError(`Secondary ID correction for ${row.vendor_id} is deferred behind an older eligible vendor.`);
      const proposed = formatSecondaryVendorId(prefix, sequence);
      const [result] = await connection.execute(
        'UPDATE vendors SET secondary_vendor_id = ? WHERE vendor_id = ? AND secondary_vendor_id <=> ?',
        [proposed, row.vendor_id, row.secondary_vendor_id],
      );
      if (Number((result as any)?.affectedRows ?? 0) !== 1) {
        throw new Error(`Secondary ID correction changed unexpectedly for vendor ${row.vendor_id}.`);
      }
      corrections.push({
        vendor_id: row.vendor_id,
        vendor_name: row.vendor_name,
        current_secondary_vendor_id: row.secondary_vendor_id,
        acquired_by_name: row.acquired_by_name,
        vendor_type_name: row.vendor_type_name,
        expected_prefix: prefix,
        proposed_secondary_vendor_id: proposed,
      });
    }

    if (corrections.length > 0) {
      const auditId = `VSEC_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      await connection.execute(
        `INSERT INTO audit_logs (audit_id, timestamp, path, method, actor, outcome, message)
         VALUES (?, ?, ?, ?, ?, 'success', ?)`,
        [auditId, new Date(), '/api/vendors/secondary-id-corrections', 'POST', actor.userId, JSON.stringify({ corrections })],
      );
    }

    return corrections;
  });
}
