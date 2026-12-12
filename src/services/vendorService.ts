import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import type { Inventory, Vendor } from '@/lib/types';
import { IdSequenceRepository } from '@/repositories/IdSequenceRepository';
import { InventoryRepository } from '@/repositories/InventoryRepository';
import { ProductRepository } from '@/repositories/ProductRepository';
import { VendorBalanceRepository } from '@/repositories/VendorBalanceRepository';
import { VendorInventoryRepository } from '@/repositories/VendorInventoryRepository';
import { VendorRepository } from '@/repositories/VendorRepository';
import { allocateSecondaryVendorSequenceIfNext } from '@/repositories/SecondaryVendorIdSequenceRepository';
import { ValidationError, NotFoundError, ServiceError } from './errors';
import { formatSecondaryVendorId, getSecondaryVendorPrefix, VENDOR_CATEGORY_CODES } from '@/lib/vendorSecondaryId';
import { normalizePhoneToE164 } from '@/lib/phoneNormalization';
import { ConflictError } from './errors';
import { getPublishedVendorLocationOptions } from './formDefinitionService';

function validateVendorPayload(payload: Record<string, unknown>): void {
  const required = ['vendor_name', 'phone', 'location'];
  const missing = required.filter((field) => payload[field] === undefined || payload[field] === null || payload[field] === '');
  if (missing.length > 0) {
    throw new ValidationError(`Missing required fields: ${missing.join(', ')}`);
  }

  for (const field of required) {
    if (typeof payload[field] !== 'string') {
      throw new ValidationError(`${field} must be a string.`);
    }
  }

  if (payload.sales_rep_id !== undefined && payload.sales_rep_id !== null && payload.sales_rep_id !== '') {
    if (typeof payload.sales_rep_id !== 'string') {
      throw new ValidationError('sales_rep_id must be a string.');
    }
  }

  if (payload.acquired_by !== undefined && payload.acquired_by !== null && payload.acquired_by !== '') {
    if (typeof payload.acquired_by !== 'string') {
      throw new ValidationError('acquired_by must be a string.');
    }
  }

  if (payload.vendor_type_id !== undefined && payload.vendor_type_id !== null && payload.vendor_type_id !== '') {
    if (typeof payload.vendor_type_id !== 'string') {
      throw new ValidationError('vendor_type_id must be a string.');
    }
  }

  if (payload.assigned_date !== undefined && payload.assigned_date !== null && payload.assigned_date !== '') {
    if (typeof payload.assigned_date !== 'string' || Number.isNaN(Date.parse(payload.assigned_date))) {
      throw new ValidationError('assigned_date must be a valid date.');
    }
  }
}

async function assertUniqueVendorPhone(connection: any, phone: string, excludeVendorId: string | null, actorRole?: string, country = 'GM'): Promise<void> {
  const [rows] = await connection.execute(
    `SELECT vendor_id, vendor_name, phone FROM vendors ${excludeVendorId ? 'WHERE vendor_id <> ?' : ''} FOR UPDATE`,
    excludeVendorId ? [excludeVendorId] : [],
  );
  const normalized = normalizePhoneToE164(phone, country as any);
  if (!normalized) throw new ValidationError('Enter a valid phone number for the selected country.');
  const duplicate = (rows as any[]).find((row) => normalizePhoneToE164(String(row.phone ?? '')) === normalized);
  if (!duplicate) return;
  const canIdentify = actorRole === 'admin' || actorRole === 'super_admin' || actorRole === 'supervisor';
  const message = canIdentify
    ? `This phone number is already used by ${String(duplicate.vendor_name)} (${String(duplicate.vendor_id)}).`
    : 'This phone number is already used by another vendor.';
  throw new ConflictError(message);
}

function generateInventoryId(): string {
  return `I_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function generateVendorInventoryId(): string {
  return `VI_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

async function allocateSecondaryVendorId(connection: any, vendorTypeId: string | null, acquiredById: string | null, vendorId: string): Promise<string | null> {
  const { prefix } = await getSecondaryVendorIdPrefix(connection, vendorTypeId, acquiredById);
  // Vendors can be registered before all identity details are known or mapped.
  // Keep the secondary ID null until a later edit makes the vendor eligible.
  if (!prefix) return null;
  // createVendor holds the Vendors ID-sequence lock while checking the backlog and allocating.
  let sequence: number;
  try {
    const allocated = await allocateSecondaryVendorSequenceIfNext(connection, prefix, vendorId, getSecondaryVendorPrefix);
    if (allocated === null) return null;
    sequence = allocated;
  } catch (error) {
    if (error instanceof Error && error.message.includes('sequence exhausted')) throw new ValidationError(error.message);
    throw error;
  }
  return formatSecondaryVendorId(prefix, sequence);
}

async function getSecondaryVendorIdPrefix(
  connection: any,
  vendorTypeId: string | null,
  acquiredById: string | null,
): Promise<{ prefix: string | null; issue?: string }> {
  if (!vendorTypeId) return { prefix: null, issue: 'A vendor category is required to assign a secondary ID.' };
  const [rows] = await connection.execute(
    'SELECT vt.name AS type_name, ab.name AS acquired_name FROM vendor_types vt LEFT JOIN acquired_by_names ab ON ab.acquired_by_id = ? WHERE vt.vendor_type_id = ? LIMIT 1',
    [acquiredById, vendorTypeId],
  );
  const row = (rows as any[])[0];
  if (!row?.type_name) return { prefix: null, issue: 'The vendor category is missing or unavailable.' };
  const category = String(row.type_name);
  if (!Object.prototype.hasOwnProperty.call(VENDOR_CATEGORY_CODES, category)) {
    return { prefix: null, issue: `Unsupported vendor category: ${category}.` };
  }
  if (!acquiredById || !row.acquired_name) {
    return { prefix: null, issue: 'An Acquired By name is required to assign a secondary ID.' };
  }
  const prefix = getSecondaryVendorPrefix(category, String(row.acquired_name));
  if (!prefix) return { prefix: null, issue: 'The Acquired By name does not have a usable initial.' };
  return { prefix };
}

export async function getVendorList(): Promise<Vendor[]> {
  return new VendorRepository(getPool()).findAll();
}

export async function getVendorById(vendorId: string): Promise<Vendor | undefined> {
  try {
    return await new VendorRepository(getPool()).findById(vendorId);
  } catch (error: unknown) {
    if (error instanceof NotFoundError) {
      return undefined;
    }
    throw error;
  }
}

function deletionReason(tableName: string): string {
  if (tableName === 'visit_logs') return 'visit or payment history';
  if (tableName === 'admin_stock_movements') return 'stock transfer or retrieval history';
  if (tableName === 'deliveries' || tableName === 'delivery_payments') return 'delivery records';
  if (tableName.startsWith('returnable_')) return 'returnable obligations';
  if (tableName.startsWith('agent_accountability_') || tableName.startsWith('agent_cash_')) return 'accountability records';
  if (tableName === 'vendor_assignments') return 'assignment history';
  if (tableName === 'vendor_location_update_requests') return 'location requests';
  if (tableName === 'inventory' || tableName === 'vendor_inventory') return 'inventory activity';
  if (tableName === 'vendor_balances') return 'balance activity';
  return `${tableName} records`;
}

async function findVendorDeletionBlocker(connection: any, vendorId: string): Promise<string | null> {
  const [constraints] = await connection.execute(
    `SELECT DISTINCT TABLE_NAME, COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND REFERENCED_TABLE_NAME = 'vendors'
        AND REFERENCED_COLUMN_NAME = 'vendor_id'`,
  );
  const checked = new Set<string>();
  for (const constraint of constraints) {
    const table = String(constraint.TABLE_NAME);
    const column = String(constraint.COLUMN_NAME);
    const key = `${table}.${column}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const quotedTable = `\`${table.replace(/`/g, '``')}\``;
    const quotedColumn = `\`${column.replace(/`/g, '``')}\``;
    let sql = `SELECT COUNT(*) AS count FROM ${quotedTable} WHERE ${quotedColumn} = ?`;
    if (table === 'inventory') {
      sql += ' AND (COALESCE(total_stock_supplied, 0) <> 0 OR COALESCE(total_stock_sold, 0) <> 0 OR COALESCE(current_stock, 0) <> 0)';
    } else if (table === 'vendor_inventory') {
      sql += ' AND (COALESCE(total_stock_received, 0) <> 0 OR COALESCE(total_stock_sold, 0) <> 0 OR COALESCE(current_stock, 0) <> 0)';
    } else if (table === 'vendor_balances') {
      sql += ' AND (COALESCE(total_expected_cash, 0) <> 0 OR COALESCE(cash_collected, 0) <> 0 OR COALESCE(balance_owed, 0) <> 0)';
    } else if (table === 'returnable_vendor_accounts') {
      sql = `SELECT COUNT(*) AS count FROM ${quotedTable} a
              WHERE a.${quotedColumn} = ?
                AND (COALESCE(a.current_balance, 0) <> 0 OR EXISTS (
                  SELECT 1 FROM returnable_ledger_transactions t
                   WHERE t.vendor_id = a.vendor_id AND t.scheme_id = a.scheme_id
                ))`;
    }
    const [rows] = await connection.execute(sql, [vendorId]);
    if (Number(rows[0]?.count ?? 0) > 0) return deletionReason(table);
  }
  return null;
}

export async function deleteVendor(vendorId: string, actorUserId: string, actorRole?: string): Promise<void> {
  if (!actorUserId || (actorRole !== 'admin' && actorRole !== 'super_admin')) {
    throw new ServiceError('Administrator permission is required to delete vendors.', 403);
  }
  return transaction(async (connection) => {
    const [vendorRows] = await connection.execute<any[]>(
      'SELECT vendor_id, vendor_name, secondary_vendor_id FROM vendors WHERE vendor_id = ? FOR UPDATE',
      [vendorId],
    );
    const vendor = vendorRows[0];
    if (!vendor) throw new NotFoundError('Vendor', vendorId);
    const blocker = await findVendorDeletionBlocker(connection, vendorId);
    if (blocker) throw new ConflictError(`Vendor cannot be deleted because it has ${blocker}.`);

    // These zero-value rows are created during vendor initialization and are not business activity.
    await connection.execute('DELETE FROM inventory WHERE vendor_id = ?', [vendorId]);
    await connection.execute('DELETE FROM vendor_inventory WHERE vendor_id = ?', [vendorId]);
    await connection.execute('DELETE FROM vendor_balances WHERE vendor_id = ?', [vendorId]);
    await connection.execute('DELETE FROM returnable_vendor_accounts WHERE vendor_id = ?', [vendorId]);
    await connection.execute('DELETE FROM vendors WHERE vendor_id = ?', [vendorId]);

    const auditId = `VDL_${randomUUID().replace(/-/g, '').slice(0, 28)}`;
    await connection.execute(
      `INSERT INTO audit_logs (audit_id, timestamp, path, method, actor, outcome, message)
       VALUES (?, ?, ?, ?, ?, 'success', ?)`,
      [auditId, new Date(), '/api/vendors/:id', 'DELETE', actorUserId, JSON.stringify({ vendor_id: vendor.vendor_id, vendor_name: vendor.vendor_name, secondary_vendor_id: vendor.secondary_vendor_id })],
    );
  });
}

export async function getVendorInventory(vendorId: string): Promise<Inventory | undefined> {
  const [inventoryRows] = await getPool().query<any[]>(
    `SELECT
       COALESCE(SUM(current_stock), 0) AS current_stock,
       COALESCE(SUM(total_stock_supplied), 0) AS total_stock_supplied,
       COALESCE(SUM(total_stock_sold), 0) AS total_stock_sold
     FROM vendor_inventory
     WHERE vendor_id = ?`,
    [vendorId]
  );

  const [balanceRows] = await getPool().query<any[]>(
    `SELECT total_expected_cash AS expected_cash, cash_collected, balance_owed FROM vendor_balances WHERE vendor_id = ? LIMIT 1`,
    [vendorId]
  );

  if (!inventoryRows || inventoryRows.length === 0) {
    return undefined;
  }

  const inventory = inventoryRows[0];
  const balance = balanceRows?.[0] ?? { expected_cash: 0, cash_collected: 0, balance_owed: 0 };

  return {
    inventory_id: `summary_${vendorId}`,
    vendor_id: vendorId,
    current_stock: Number(inventory.current_stock) || 0,
    total_stock_supplied: Number(inventory.total_stock_supplied) || 0,
    total_stock_sold: Number(inventory.total_stock_sold) || 0,
    expected_cash: Number(balance.expected_cash) || 0,
    cash_collected: Number(balance.cash_collected) || 0,
    balance_owed: Number(balance.balance_owed) || 0,
  };
}

export async function createVendor(payload: Record<string, unknown>): Promise<Vendor> {
  validateVendorPayload(payload);

  return transaction(async (connection) => {
    const now = new Date();
    const nowDate = now.toISOString().slice(0, 10);
    const nowDateTime = now.toISOString().slice(0, 19).replace('T', ' ');
    const vendorRepository = new VendorRepository(connection);
    const productRepository = new ProductRepository(connection);
    const inventoryRepository = new InventoryRepository(connection);
    const vendorInventoryRepository = new VendorInventoryRepository(connection);
    const balanceRepository = new VendorBalanceRepository(connection);
    const sequenceRepository = new IdSequenceRepository(connection);
    const salesRepId = typeof payload.sales_rep_id === 'string' && payload.sales_rep_id !== ''
      ? payload.sales_rep_id
      : null;
    const acquiredBy = typeof payload.acquired_by === 'string' && payload.acquired_by !== ''
      ? payload.acquired_by
      : null;
    const vendorTypeId = typeof payload.vendor_type_id === 'string' && payload.vendor_type_id !== ''
      ? payload.vendor_type_id
      : null;
    const location = String(payload.location).trim();
    const locationOptions = await getPublishedVendorLocationOptions(connection);
    if (locationOptions.length > 0 && !locationOptions.includes(location)) throw new ValidationError('Select a published Vendor Location option.');

    if (salesRepId) {
      const [salesRepRows] = await connection.execute(
        'SELECT sales_rep_id FROM sales_reps WHERE sales_rep_id = ? LIMIT 1',
        [salesRepId],
      );
      if ((salesRepRows as unknown[]).length === 0) {
        throw new ValidationError('Invalid sales_rep_id.');
      }
    }

    if (acquiredBy) {
      const [nameRows] = await connection.execute(
        'SELECT acquired_by_id FROM acquired_by_names WHERE acquired_by_id = ? AND is_active = 1 LIMIT 1',
        [acquiredBy],
      );
      if ((nameRows as unknown[]).length === 0) {
        throw new ValidationError('This Acquired By name is not available for selection.');
      }
    }

    if (vendorTypeId) {
      const [typeRows] = await connection.execute(
        'SELECT vendor_type_id FROM vendor_types WHERE vendor_type_id = ? AND is_active = 1 LIMIT 1',
        [vendorTypeId],
      );
      if ((typeRows as unknown[]).length === 0) {
        throw new ValidationError('Invalid vendor type.');
      }
    }

    const status = typeof payload.status === 'string' && payload.status !== '' ? payload.status : 'active';
    const [statusRows] = await connection.execute(
      'SELECT status_id FROM vendor_statuses WHERE status_id = ? AND is_active = 1 LIMIT 1',
      [status],
    );
    if ((statusRows as unknown[]).length === 0) throw new ValidationError('Invalid vendor status.');

    // Keep the sequence row as the concurrency gate, but repair stale counters
    // from the highest already-issued Vendor ID before allocating the next one.
    const sequence = await sequenceRepository.lockForUpdate('Vendors');
    await assertUniqueVendorPhone(connection, String(payload.phone), null, typeof payload.actor_role === 'string' ? payload.actor_role : undefined, typeof payload.phone_country === 'string' ? payload.phone_country : 'GM');
    const [issuedVendorRows] = await connection.execute(
      "SELECT COALESCE(MAX(CAST(SUBSTRING(vendor_id, 2) AS UNSIGNED)), 0) AS last_issued FROM vendors WHERE vendor_id LIKE 'V%'",
    );
    const nextVendorNumber = Math.max(Number(sequence.next_value) || 0, Number((issuedVendorRows as any[])[0]?.last_issued || 0) + 1);
    await connection.execute(
      'UPDATE id_sequences SET next_value = ? WHERE entity_name = ?',
      [nextVendorNumber + 1, 'Vendors'],
    );
    const allocatedSequence = { ...sequence, next_value: nextVendorNumber };
    const vendorId = `${allocatedSequence.prefix}${String(allocatedSequence.next_value).padStart(3, '0')}`;
    const secondaryVendorId = await allocateSecondaryVendorId(connection, vendorTypeId, acquiredBy, vendorId);
    const createdBy = typeof payload.created_by === 'string' ? payload.created_by : null;
    const assignedDate = salesRepId
      ? (typeof payload.assigned_date === 'string' && payload.assigned_date !== '' ? payload.assigned_date : nowDate)
      : null;
    const assignedBy = salesRepId
      ? (typeof payload.assigned_by === 'string' ? payload.assigned_by : null)
      : null;

    await vendorRepository.create({
      vendor_id: vendorId,
      secondary_vendor_id: secondaryVendorId,
      vendor_name: String(payload.vendor_name),
      phone: String(payload.phone),
      location,
      sales_rep_id: salesRepId ?? undefined,
      acquired_by: acquiredBy ?? undefined,
      vendor_type_id: vendorTypeId,
      assigned_date: assignedDate ?? undefined,
      assigned_by: assignedBy ?? undefined,
      status,
      date_created: typeof payload.date_created === 'string' && payload.date_created !== '' ? payload.date_created : nowDate,
      last_updated: nowDateTime,
      created_by: createdBy ?? undefined,
      updated_by: typeof payload.updated_by === 'string' ? payload.updated_by : undefined,
    });

    const activeProducts = await productRepository.findActive();
    for (const product of activeProducts) {
      await inventoryRepository.create({
        inventory_id: generateInventoryId(),
        vendor_id: vendorId,
        product_id: product.product_id,
        total_stock_supplied: 0,
        total_stock_sold: 0,
        current_stock: 0,
        date_created: nowDate,
        last_updated: nowDateTime,
        created_by: createdBy ?? undefined,
      });

      await vendorInventoryRepository.create({
        vendor_inventory_id: generateVendorInventoryId(),
        vendor_id: vendorId,
        product_id: product.product_id,
        current_stock: 0,
        total_stock_received: 0,
        total_stock_sold: 0,
        created_at: nowDate,
        updated_at: nowDateTime,
        created_by: createdBy ?? undefined,
      });
    }

    await balanceRepository.create({
      vendor_id: vendorId,
      total_expected_cash: 0,
      cash_collected: 0,
      balance_owed: 0,
      date_created: nowDate,
      last_updated: nowDateTime,
      created_by: createdBy ?? undefined,
    });

    return vendorRepository.findById(vendorId);
  });
}

export async function updateVendor(
  vendorId: string,
  payload: Record<string, unknown>,
): Promise<Vendor & { secondary_vendor_id_assignment_issue?: string }> {
  const updates: Record<string, unknown> = {};

  if (payload.vendor_name !== undefined) updates.vendor_name = String(payload.vendor_name);
  if (payload.phone !== undefined) updates.phone = String(payload.phone);
  if (payload.location !== undefined) updates.location = String(payload.location);
  if (payload.sales_rep_id !== undefined) {
    updates.sales_rep_id = payload.sales_rep_id === null || payload.sales_rep_id === ''
      ? null
      : String(payload.sales_rep_id);
  }
  if (payload.acquired_by !== undefined) {
    updates.acquired_by = payload.acquired_by === null || payload.acquired_by === ''
      ? null
      : String(payload.acquired_by);
  }
  if (payload.vendor_type_id !== undefined) {
    updates.vendor_type_id = payload.vendor_type_id === null || payload.vendor_type_id === '' ? null : String(payload.vendor_type_id);
  }
  if (payload.status !== undefined) updates.status = String(payload.status);

  updates.last_updated = new Date().toISOString().slice(0, 19).replace('T', ' ');
  if (payload.updated_by !== undefined) {
    updates.updated_by = payload.updated_by === null ? null : String(payload.updated_by);
  }

  return transaction(async (connection) => {
    // Match create/backfill lock order so eligibility checks cannot race an allocation.
    await new IdSequenceRepository(connection).lockForUpdate('Vendors');
    const [currentRows] = await connection.execute(
      'SELECT location, vendor_type_id, acquired_by, secondary_vendor_id FROM vendors WHERE vendor_id = ? FOR UPDATE',
      [vendorId],
    );
    const current = (currentRows as any[])[0];
    if (!current) throw new NotFoundError('Vendor', vendorId);

    if (updates.location !== undefined && String(updates.location).trim() !== String(current.location ?? '').trim()) {
      const locationOptions = await getPublishedVendorLocationOptions(connection);
      if (locationOptions.length > 0 && !locationOptions.includes(String(updates.location).trim())) throw new ValidationError('Select a published Vendor Location option.');
      updates.location = String(updates.location).trim();
    }

    if (updates.phone !== undefined && String(updates.phone) !== String(current.phone ?? '')) {
      await assertUniqueVendorPhone(connection, String(updates.phone), vendorId, typeof payload.actor_role === 'string' ? payload.actor_role : undefined, typeof payload.phone_country === 'string' ? payload.phone_country : 'GM');
    }

    if (updates.sales_rep_id !== undefined && updates.sales_rep_id !== null) {
      const [salesRepRows] = await connection.execute(
        'SELECT sales_rep_id FROM sales_reps WHERE sales_rep_id = ? LIMIT 1',
        [String(updates.sales_rep_id)],
      );
      if ((salesRepRows as unknown[]).length === 0) throw new ValidationError('Invalid sales_rep_id.');
    }

    if (updates.acquired_by !== undefined && updates.acquired_by !== null) {
      const [nameRows] = await connection.execute(
        'SELECT acquired_by_id, is_active FROM acquired_by_names WHERE acquired_by_id = ? LIMIT 1',
        [String(updates.acquired_by)],
      );
      if ((nameRows as any[]).length === 0 || !Boolean((nameRows as any[])[0].is_active)) {
        const isExistingAssignment = current.acquired_by === updates.acquired_by;
        if (!isExistingAssignment) throw new ValidationError('This Acquired By name is not available for selection.');
      }
    }

    if (updates.vendor_type_id !== undefined && updates.vendor_type_id !== null) {
      const [typeRows] = await connection.execute(
        'SELECT vendor_type_id FROM vendor_types WHERE vendor_type_id = ? AND is_active = 1 LIMIT 1',
        [String(updates.vendor_type_id)],
      );
      if ((typeRows as unknown[]).length === 0) throw new ValidationError('Invalid vendor type.');
    }

    if (updates.status !== undefined) {
      const [statusRows] = await connection.execute(
        'SELECT status_id FROM vendor_statuses WHERE status_id = ? AND is_active = 1 LIMIT 1',
        [String(updates.status)],
      );
      if ((statusRows as unknown[]).length === 0) throw new ValidationError('Invalid vendor status.');
    }

    let assignmentIssue: string | undefined;
    const acquiredByChanged = updates.acquired_by !== undefined && updates.acquired_by !== current.acquired_by;
    if (acquiredByChanged || current.secondary_vendor_id === null || current.secondary_vendor_id === undefined) {
      const vendorTypeId = updates.vendor_type_id === undefined ? current.vendor_type_id : updates.vendor_type_id;
      const acquiredById = updates.acquired_by === undefined ? current.acquired_by : updates.acquired_by;
      const { prefix, issue } = await getSecondaryVendorIdPrefix(connection, vendorTypeId, acquiredById);
      if (prefix) {
        let sequence: number | null;
        try {
          sequence = await allocateSecondaryVendorSequenceIfNext(connection, prefix, vendorId, getSecondaryVendorPrefix);
        } catch (error) {
          if (error instanceof Error && error.message.includes('sequence exhausted')) throw new ValidationError(error.message);
          throw error;
        }
        if (sequence === null) {
          assignmentIssue = 'Secondary ID deferred until older eligible vendors are assigned first.';
          if (acquiredByChanged) updates.secondary_vendor_id = null;
        } else {
          updates.secondary_vendor_id = formatSecondaryVendorId(prefix, sequence);
        }
      } else {
        assignmentIssue = issue;
        if (acquiredByChanged) updates.secondary_vendor_id = null;
      }
    }

    const vendorRepository = new VendorRepository(connection);
    await vendorRepository.update(vendorId, updates as any);

    const updated = await vendorRepository.findById(vendorId);
    return assignmentIssue ? { ...updated, secondary_vendor_id_assignment_issue: assignmentIssue } : updated;
  });
}

export interface BulkVendorAssignmentFilters {
  location?: string;
  vendor_type_id?: string;
  status?: string;
  acquired_by?: string;
  sales_rep_id?: string;
  search?: string;
}

export interface BulkVendorAssignmentInput {
  vendor_ids?: string[];
  select_all_matching?: boolean;
  filters?: BulkVendorAssignmentFilters;
  sales_rep_id: string | null;
  actor_user_id: string;
}

export interface BulkVendorAssignmentVendor {
  vendor_id: string;
  vendor_name: string;
  previous_sales_rep_id: string | null;
  previous_sales_rep_name: string | null;
  new_sales_rep_id: string | null;
  new_sales_rep_name: string | null;
}

export interface BulkAccountabilityInput {
  vendor_ids?: string[];
  select_all_matching?: boolean;
  filters?: BulkVendorAssignmentFilters;
  agent_user_id: string | null;
  actor_user_id: string;
}

export interface BulkAccountabilityVendor {
  vendor_id: string;
  vendor_name: string;
  previous_accountable_agent_id: string | null;
  previous_accountable_agent_name: string | null;
  new_accountable_agent_id: string | null;
  new_accountable_agent_name: string | null;
}

function bulkAssignmentWhere(filters: BulkVendorAssignmentFilters = {}, ids?: string[]) {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (ids?.length) {
    clauses.push(`v.vendor_id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  if (filters.location?.trim()) { clauses.push("COALESCE(NULLIF(TRIM(v.location), ''), 'Unknown location') = ?"); params.push(filters.location.trim()); }
  if (filters.vendor_type_id?.trim()) { clauses.push('v.vendor_type_id = ?'); params.push(filters.vendor_type_id.trim()); }
  if (filters.status?.trim()) { clauses.push('v.status = ?'); params.push(filters.status.trim()); }
  if (filters.acquired_by?.trim()) { clauses.push('v.acquired_by = ?'); params.push(filters.acquired_by.trim()); }
  if (filters.sales_rep_id?.trim()) { clauses.push('v.sales_rep_id = ?'); params.push(filters.sales_rep_id.trim()); }
  if (filters.search?.trim()) {
    const search = `%${filters.search.trim()}%`;
    clauses.push('(v.vendor_id LIKE ? OR v.secondary_vendor_id LIKE ? OR v.vendor_name LIKE ? OR v.phone LIKE ? OR v.location LIKE ?)');
    params.push(search, search, search, search, search);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

async function findBulkAssignmentVendors(connection: any, input: BulkVendorAssignmentInput, lock = false): Promise<BulkVendorAssignmentVendor[]> {
  const ids = input.select_all_matching ? undefined : (input.vendor_ids ?? []);
  const built = bulkAssignmentWhere(input.filters, ids);
  const [rows] = await connection.execute(
    `SELECT v.vendor_id, v.vendor_name, v.sales_rep_id AS previous_sales_rep_id,
            old_rep.name AS previous_sales_rep_name, new_rep.name AS new_sales_rep_name
       FROM vendors v
       LEFT JOIN sales_reps old_rep ON old_rep.sales_rep_id = v.sales_rep_id
       LEFT JOIN sales_reps new_rep ON new_rep.sales_rep_id = ?
       ${built.where}
       ORDER BY v.vendor_id ASC${lock ? ' FOR UPDATE' : ''}`,
    [input.sales_rep_id, ...built.params],
  );
  return (rows as any[]).map((row) => ({
    vendor_id: String(row.vendor_id),
    vendor_name: String(row.vendor_name),
    previous_sales_rep_id: row.previous_sales_rep_id == null ? null : String(row.previous_sales_rep_id),
    previous_sales_rep_name: row.previous_sales_rep_name == null ? null : String(row.previous_sales_rep_name),
    new_sales_rep_id: input.sales_rep_id,
    new_sales_rep_name: row.new_sales_rep_name == null ? null : String(row.new_sales_rep_name),
  }));
}

export async function previewBulkVendorAssignment(input: Omit<BulkVendorAssignmentInput, 'actor_user_id'>) {
  const target = input.sales_rep_id;
  if (target) {
    const [rows] = await getPool().execute('SELECT sales_rep_id FROM sales_reps WHERE sales_rep_id = ? AND status = \'active\' LIMIT 1', [target]);
    if (!(rows as any[]).length) throw new ValidationError('Select an active receiving sales agent.');
  }
  return transaction(async (connection) => findBulkAssignmentVendors(connection, { ...input, actor_user_id: '' }));
}

export async function bulkAssignVendors(input: BulkVendorAssignmentInput): Promise<BulkVendorAssignmentVendor[]> {
  if (!input.actor_user_id) throw new ValidationError('An authenticated administrator is required.');
  if (!input.select_all_matching && !(input.vendor_ids?.length)) throw new ValidationError('Select at least one vendor.');
  if (input.sales_rep_id) {
    const [rows] = await getPool().execute('SELECT sales_rep_id FROM sales_reps WHERE sales_rep_id = ? AND status = \'active\' LIMIT 1', [input.sales_rep_id]);
    if (!(rows as any[]).length) throw new ValidationError('Select an active receiving sales agent.');
  }
  return transaction(async (connection) => {
    const vendors = await findBulkAssignmentVendors(connection, input, true);
    if (!vendors.length) throw new ValidationError('No matching vendors were found.');
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const ids = vendors.map((vendor) => vendor.vendor_id);
    await connection.execute(
      `UPDATE vendors SET sales_rep_id = ?, assigned_date = ?, assigned_by = ?, last_updated = ?, updated_by = ?
       WHERE vendor_id IN (${ids.map(() => '?').join(',')})`,
      [input.sales_rep_id, now.slice(0, 10), input.actor_user_id, now, input.actor_user_id, ...ids],
    );
    const auditId = `BVA_${randomUUID().replace(/-/g, '').slice(0, 27)}`;
    await connection.execute(
      `INSERT INTO transaction_journal (transaction_id, timestamp, endpoint, stage, status, payload, completed, actor, duration_ms)
       VALUES (?, ?, ?, ?, 'success', ?, TRUE, ?, 0)`,
      [auditId, now, '/api/vendors/bulk-assign', 'bulk_assignment', JSON.stringify({ vendors, filters: input.filters ?? {}, select_all_matching: Boolean(input.select_all_matching) }), input.actor_user_id],
    );
    return vendors;
  });
}

async function findBulkAccountabilityVendors(connection: any, input: BulkAccountabilityInput, lock = false): Promise<BulkAccountabilityVendor[]> {
  const ids = input.select_all_matching ? undefined : (input.vendor_ids ?? []);
  const built = bulkAssignmentWhere(input.filters, ids);
  const [rows] = await connection.execute(
    `SELECT v.vendor_id, v.vendor_name,
            current_a.agent_user_id AS previous_accountable_agent_id,
            current_u.name AS previous_accountable_agent_name,
            target_u.name AS new_accountable_agent_name
       FROM vendors v
       LEFT JOIN agent_vendor_accountability_assignments current_a
         ON current_a.vendor_id = v.vendor_id AND current_a.status = 'active'
       LEFT JOIN app_users current_u ON current_u.user_id = current_a.agent_user_id
       LEFT JOIN app_users target_u ON target_u.user_id = ?
       ${built.where}
       ORDER BY v.vendor_id ASC${lock ? ' FOR UPDATE' : ''}`,
    [input.agent_user_id, ...built.params],
  );
  return (rows as any[]).map((row) => ({
    vendor_id: String(row.vendor_id),
    vendor_name: String(row.vendor_name),
    previous_accountable_agent_id: row.previous_accountable_agent_id == null ? null : String(row.previous_accountable_agent_id),
    previous_accountable_agent_name: row.previous_accountable_agent_name == null ? null : String(row.previous_accountable_agent_name),
    new_accountable_agent_id: input.agent_user_id,
    new_accountable_agent_name: row.new_accountable_agent_name == null ? null : String(row.new_accountable_agent_name),
  }));
}

async function validateAccountabilityTarget(connection: any, agentUserId: string | null) {
  if (!agentUserId) return;
  const [rows] = await connection.execute("SELECT user_id FROM app_users WHERE user_id = ? AND role = 'agent' AND status = 'active' FOR UPDATE", [agentUserId]);
  if (!(rows as any[]).length) throw new ValidationError('Select an active accountable agent.');
}

export async function previewBulkAccountability(input: Omit<BulkAccountabilityInput, 'actor_user_id'>) {
  if (!input.select_all_matching && !(input.vendor_ids?.length)) throw new ValidationError('Select at least one vendor.');
  return transaction(async (connection) => {
    await validateAccountabilityTarget(connection, input.agent_user_id);
    return findBulkAccountabilityVendors(connection, { ...input, actor_user_id: '' });
  });
}

export async function bulkAssignAccountability(input: BulkAccountabilityInput): Promise<BulkAccountabilityVendor[]> {
  if (!input.actor_user_id) throw new ValidationError('An authenticated administrator is required.');
  if (!input.select_all_matching && !(input.vendor_ids?.length)) throw new ValidationError('Select at least one vendor.');
  return transaction(async (connection) => {
    await validateAccountabilityTarget(connection, input.agent_user_id);
    const vendors = await findBulkAccountabilityVendors(connection, input, true);
    if (!vendors.length) throw new ValidationError('No matching vendors were found.');
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const changed: BulkAccountabilityVendor[] = [];
    for (const vendor of vendors) {
      if (vendor.previous_accountable_agent_id === input.agent_user_id) continue;
      const [activeRows] = await connection.execute<any[]>(
        'SELECT assignment_id FROM agent_vendor_accountability_assignments WHERE vendor_id = ? AND status = \'active\' FOR UPDATE',
        [vendor.vendor_id],
      );
      if (activeRows.length) {
        await connection.execute(
          "UPDATE agent_vendor_accountability_assignments SET status = 'ended', ended_at = ? WHERE vendor_id = ? AND status = 'active'",
          [now, vendor.vendor_id],
        );
      }
      if (input.agent_user_id) {
        const [balanceRows] = await connection.execute<any[]>('SELECT balance_owed FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE', [vendor.vendor_id]);
        const assignmentId = `AVB_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const operationId = `BVA_${randomUUID().replace(/-/g, '')}`;
        await connection.execute(
          `INSERT INTO agent_vendor_accountability_assignments
             (assignment_id, vendor_id, agent_user_id, starting_balance, currency, assigned_at, assigned_by, operation_id, status)
           VALUES (?, ?, ?, ?, 'GMD', ?, ?, ?, 'active')`,
          [assignmentId, vendor.vendor_id, input.agent_user_id, Number(balanceRows?.[0]?.balance_owed ?? 0), now, input.actor_user_id, operationId],
        );
      }
      changed.push(vendor);
    }
    const auditId = `BVA_${randomUUID().replace(/-/g, '').slice(0, 27)}`;
    await connection.execute(
      `INSERT INTO transaction_journal (transaction_id, timestamp, endpoint, stage, status, payload, completed, actor, duration_ms)
       VALUES (?, ?, ?, ?, 'success', ?, TRUE, ?, 0)`,
      [auditId, now, '/api/vendors/bulk-accountability', 'bulk_accountability_assignment', JSON.stringify({ vendors: changed, filters: input.filters ?? {}, select_all_matching: Boolean(input.select_all_matching), agent_user_id: input.agent_user_id }), input.actor_user_id],
    );
    return changed;
  });
}
