import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import type { Inventory, VendorInventory, VendorBalance, VisitResult } from '@/lib/types';
import { InventoryRepository } from '@/repositories/InventoryRepository';
import { VendorInventoryRepository } from '@/repositories/VendorInventoryRepository';
import { VendorBalanceRepository } from '@/repositories/VendorBalanceRepository';
import { VisitRepository } from '@/repositories/VisitRepository';
import { AdminStockMovementRepository } from '@/repositories/AdminStockMovementRepository';
import { TransactionJournalRepository } from '@/repositories/TransactionJournalRepository';
import { isAgentRole } from '@/lib/authorization';
import { ConflictError, NotFoundError, ServiceError, ValidationError } from './errors';
import { lockReturnableSourceGate, lockVisitReversalAccounts, recordVisitReversal } from '@/services/returnableItemsService';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';
import { recordStockMovementObligations, reverseProductObligationsForVisit, reverseProductPaymentsForVisit } from '@/services/productFinancialTrackingService';
import { reverseHistoricalProductPaymentsForVisit } from '@/services/vendorReconciliationService';

function generateId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function formatDateTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function validateString(value: unknown, fieldName: string, required = false): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw new ValidationError(`${fieldName} is required.`);
    }
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName} must be a string.`);
  }
  return value.trim();
}

function validateQuantity(value: unknown): number {
  const quantity = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(quantity)) {
    throw new ValidationError('quantity must be a number.');
  }
  if (quantity <= 0) {
    throw new ValidationError('quantity must be greater than zero.');
  }
  return quantity;
}

function validateOperationId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('operation_id is required.');
  }
  return value.trim();
}

async function createInventoryIfMissing(
  connection: any,
  inventoryRepo: InventoryRepository,
  vendorId: string,
  productId: string,
): Promise<Inventory> {
  const [rows] = await connection.execute(
    'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId]
  );
  let inventory = rows[0];
  if (!inventory) {
    inventory = await inventoryRepo.create({
      inventory_id: generateId('I'),
      vendor_id: vendorId,
      product_id: productId,
      total_stock_supplied: 0,
      total_stock_sold: 0,
      current_stock: 0,
      date_created: new Date().toISOString().slice(0, 10),
      last_updated: formatDateTime(new Date()),
    });
  }
  return inventory;
}

async function createVendorInventoryIfMissing(
  connection: any,
  vendorInventoryRepo: VendorInventoryRepository,
  vendorId: string,
  productId: string,
): Promise<VendorInventory> {
  const [rows] = await connection.execute(
    'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId]
  );
  let vendorInventory = rows[0];
  if (!vendorInventory) {
    vendorInventory = await vendorInventoryRepo.create({
      vendor_inventory_id: generateId('VI'),
      vendor_id: vendorId,
      product_id: productId,
      current_stock: 0,
      total_stock_received: 0,
      total_stock_sold: 0,
      created_at: new Date().toISOString().slice(0, 10),
      updated_at: formatDateTime(new Date()),
    });
  }
  return vendorInventory;
}

function isDuplicateEntry(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY');
}

function computeWeightedAverageUnitValue(existingQuantity: number, existingAverage: number, incomingQuantity: number, incomingUnitValue: number): number {
  const newQuantity = existingQuantity + incomingQuantity;
  if (newQuantity <= 0) {
    return incomingUnitValue;
  }
  return ((existingQuantity * existingAverage) + (incomingQuantity * incomingUnitValue)) / newQuantity;
}

export interface ReverseVisitPayload {
  visit_id: string;
  reason: string;
  operation_id?: string;
}

export interface TransferStockPayload {
  source_vendor_id: string;
  destination_vendor_id: string;
  product_id: string;
  quantity: number;
  notes?: string;
  operation_id?: string;
  admin_id?: string;
  obligation_allocations?: Array<{ obligation_id: string; quantity: number }>;
}

export interface ResolveVendorInventoryValuationPayload {
  vendor_id: string;
  product_id: string;
  approved_unit_value: number;
  reason: string;
}

export interface ResolveVendorInventoryValuationActor {
  userId: string;
}

export interface RetrieveStockPayload {
  vendor_id: string;
  product_id: string;
  quantity: number;
  notes?: string;
  operation_id?: string;
  admin_id?: string;
  obligation_allocations?: Array<{ obligation_id: string; quantity: number }>;
  manual_obligation_override?: boolean;
  payment_disposition?: 'reallocate' | 'credit' | 'refund';
  payment_disposition_amount?: string;
  payment_disposition_allocations?: Array<{ product_id: string; amount: string }>;
  refund_payment_method?: string;
  refund_reference?: string;
  refund_date?: string;
}

export interface ReverseVisitActor {
  userId: string;
  role: string;
  salesRepId?: string;
}

export async function reverseVisit(payload: ReverseVisitPayload, actor: ReverseVisitActor) {
  const visitId = validateString(payload.visit_id, 'visit_id', true)!;
  const reason = validateString(payload.reason, 'reason', true)!;
  const operationId = validateString(payload.operation_id, 'operation_id') ?? `REV_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const transactionId = generateId('T');
  let now = formatDateTime(new Date());

  const existingVisitRow = await getPool().query<any[]>(
    'SELECT * FROM visit_logs WHERE reversal_operation_id = ? LIMIT 1',
    [operationId]
  );
  if (existingVisitRow[0]?.length > 0 && !isAgentRole(actor.role)) {
    const existing = existingVisitRow[0][0];
    return {
      visitLog: existing,
      inventory: null,
      vendorInventory: null,
      vendorBalance: null,
    } as unknown as VisitResult;
  }
  if (existingVisitRow[0]?.length > 0 && isAgentRole(actor.role)) {
    throw new ConflictError('This reversal operation has already been used.');
  }

  return transaction(async (connection) => {
    await lockReturnableSourceGate(connection);
    now = formatDateTime(new Date());
    await lockVisitReversalAccounts(connection, visitId);
    const visitRepo = new VisitRepository(connection);
    const inventoryRepo = new InventoryRepository(connection);
    const vendorInventoryRepo = new VendorInventoryRepository(connection);
    const vendorBalanceRepo = new VendorBalanceRepository(connection);
    const journalRepo = new TransactionJournalRepository(connection);

    const [visitRows] = (await connection.execute(
      'SELECT *, NOW() AS server_now FROM visit_logs WHERE visit_id = ? LIMIT 1 FOR UPDATE',
      [visitId]
    )) as [Array<Record<string, any>>, unknown];
    const visit = visitRows[0] as any;
    if (!visit) {
      throw new NotFoundError('Visit', visitId);
    }

    if (isAgentRole(actor.role)) {
      if (!actor.salesRepId || String(visit.sales_rep_id) !== actor.salesRepId) {
        throw new ServiceError('Agents can only reverse their own visits.', 403);
      }

      const recordedAt = new Date(visit.timestamp).getTime();
      const serverNow = new Date(visit.server_now).getTime();
      if (!Number.isFinite(recordedAt) || !Number.isFinite(serverNow) || serverNow > recordedAt + 24 * 60 * 60 * 1000) {
        throw new ConflictError('This visit can only be reversed within 24 hours of recording.');
      }
    }

    if (visit.is_reversed) {
      throw new ConflictError('Visit has already been reversed.');
    }

    const [cutoverRows] = (await connection.execute(
      "SELECT setting_value FROM system_settings WHERE setting_key = 'vendor_obligation_cutover_at' LIMIT 1"
    )) as [Array<{ setting_value: string }>, unknown];
    const cutoverAt = cutoverRows[0]?.setting_value;
    if (!cutoverAt || new Date(visit.timestamp).getTime() < new Date(cutoverAt).getTime()) {
      throw new ValidationError('Only visits created after the vendor-obligation cutover can be reversed.');
    }

    const [inventoryRows] = (await connection.execute(
      'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [visit.vendor_id, visit.product_id]
    )) as [any[], unknown];
    if (inventoryRows.length === 0) {
      throw new ServiceError('Inventory row missing for visit reversal.');
    }
    const inventory = inventoryRows[0] as Inventory;

    const [vendorInventoryRows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [visit.vendor_id, visit.product_id]
    )) as [any[], unknown];
    if (vendorInventoryRows.length === 0) {
      throw new ServiceError('Vendor inventory row missing for visit reversal.');
    }
    const vendorInventory = vendorInventoryRows[0] as VendorInventory;

    const [balanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [visit.vendor_id]
    )) as [any[], unknown];
    if (balanceRows.length === 0) {
      throw new ServiceError('Vendor balance row missing for visit reversal.');
    }
    const vendorBalance = balanceRows[0] as VendorBalance;

    const suppliedQuantity = Number(visit.stock_added);
    const suppliedValue = Number(visit.expected_cash);
    const suppliedUnitValue = suppliedQuantity > 0 ? suppliedValue / suppliedQuantity : 0;
    const updatedInventoryCurrent = Number(inventory.current_stock) - suppliedQuantity;
    const updatedVendorInventoryCurrent = Number(vendorInventory.current_stock) - suppliedQuantity;
    const updatedTotalReceived = Number(vendorInventory.total_stock_received) - Number(visit.stock_added);
    const updatedTotalStockSupplied = Number(inventory.total_stock_supplied) - Number(visit.stock_added);
    const updatedCashCollected = Number(vendorBalance.cash_collected) - Number(visit.cash_collected);
    const updatedExpectedCash = Number(vendorBalance.total_expected_cash) - Number(visit.expected_cash);

    if (updatedInventoryCurrent < 0 || updatedVendorInventoryCurrent < 0) {
      throw new ValidationError('Reversing this visit would result in negative stock balances.');
    }
    if (updatedTotalReceived < 0 || updatedTotalStockSupplied < 0 || updatedCashCollected < 0 || updatedExpectedCash < 0) {
      throw new ValidationError('Reversing this visit would produce invalid cumulative totals.');
    }

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/visit/reverse',
      stage: 'begin',
      status: 'pending',
      payload: { visit_id: visitId, reason, operation_id: operationId, actor_user_id: actor.userId, actor_role: actor.role },
      completed: false,
      actor: actor.userId,
      error_message: null,
      duration_ms: 0,
    });

    await inventoryRepo.update(inventory.inventory_id, {
      total_stock_supplied: updatedTotalStockSupplied,
      current_stock: updatedInventoryCurrent,
    });

    await vendorInventoryRepo.update(vendorInventory.vendor_inventory_id, {
      current_stock: updatedVendorInventoryCurrent,
      total_stock_received: updatedTotalReceived,
    });

    await vendorBalanceRepo.update(visit.vendor_id, {
      total_expected_cash: updatedExpectedCash,
      cash_collected: updatedCashCollected,
      balance_owed: updatedExpectedCash - updatedCashCollected,
    });

    await connection.execute(
      `UPDATE visit_logs
       SET is_reversed = TRUE,
           reversed_at = ?,
           reversed_by = ?,
           reversal_reason = ?,
           reversal_operation_id = ?
       WHERE visit_id = ?`,
      [now, actor.userId, reason, operationId, visitId]
    );
    await recordVisitReversal(connection, { visitId, actorUserId: actor.userId, reason, occurredAt: now });
    await reverseProductPaymentsForVisit(connection, { visitId, operationId, actorUserId: actor.userId, reason });
    await reverseHistoricalProductPaymentsForVisit(connection, { visitId, operationId, actorUserId: actor.userId, reason });
    await reverseProductObligationsForVisit(connection, { visitId, operationId, actorUserId: actor.userId, reason });

    if (suppliedQuantity > 0) {
      const adminStockRepo = new AdminStockMovementRepository(connection);
      await adminStockRepo.create({
        admin_stock_movement_id: generateId('ASM'),
        operation_id: operationId,
        movement_type: 'retrieval',
        product_id: visit.product_id,
        source_vendor_id: visit.vendor_id,
        destination_vendor_id: null,
        quantity: suppliedQuantity,
        unit_value: suppliedUnitValue,
        total_value: suppliedValue,
        admin_id: actor.userId,
        timestamp: now,
        notes: reason ?? null,
      });
    }

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/visit/reverse',
      stage: 'complete',
      status: 'success',
      payload: { visit_id: visitId, reason, operation_id: operationId, actor_user_id: actor.userId, actor_role: actor.role },
      completed: true,
      actor: actor.userId,
      error_message: null,
      duration_ms: 0,
    });

    const updatedVisit = await visitRepo.findById(visitId);
    const refreshedInventory = await inventoryRepo.findById(inventory.inventory_id);
    const refreshedVendorInventory = await vendorInventoryRepo.findById(vendorInventory.vendor_inventory_id);
    const refreshedBalance = await vendorBalanceRepo.findById(visit.vendor_id);

    return {
      visitLog: updatedVisit as unknown as Record<string, unknown>,
      inventory: refreshedInventory,
      vendorInventory: refreshedVendorInventory,
      vendorBalance: refreshedBalance,
    } as VisitResult;
  });
}

export async function transferStock(payload: TransferStockPayload) {
  const sourceVendorId = validateString(payload.source_vendor_id, 'source_vendor_id', true)!;
  const destinationVendorId = validateString(payload.destination_vendor_id, 'destination_vendor_id', true)!;
  const productId = validateString(payload.product_id, 'product_id', true)!;
  const quantity = validateQuantity(payload.quantity);
  const notes = validateString(payload.notes, 'notes');
  const operationId = validateString(payload.operation_id, 'operation_id') ?? `ASM_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const adminId = validateString(payload.admin_id, 'admin_id', true)!;
  const transactionId = generateId('T');
  const now = formatDateTime(new Date());

  if (sourceVendorId === destinationVendorId) {
    throw new ValidationError('source_vendor_id and destination_vendor_id must differ.');
  }

  const existingMovement = await getPool().query<any[]>(
    'SELECT * FROM admin_stock_movements WHERE operation_id = ? LIMIT 1',
    [operationId]
  );
  if (existingMovement[0]?.length > 0) {
    return existingMovement[0][0];
  }

  return transaction(async (connection) => {
    const journalRepo = new TransactionJournalRepository(connection);
    const adminStockRepo = new AdminStockMovementRepository(connection);
    const inventoryRepo = new InventoryRepository(connection);
    const vendorInventoryRepo = new VendorInventoryRepository(connection);

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/admin-stock',
      stage: 'begin_transfer',
      status: 'pending',
      payload: { sourceVendorId, destinationVendorId, productId, quantity, operationId, notes },
      completed: false,
      actor: null,
      error_message: null,
      duration_ms: 0,
    });

    const [[sourceVendor]] = (await connection.execute(
      'SELECT vendor_id FROM vendors WHERE vendor_id = ? LIMIT 1',
      [sourceVendorId]
    )) as [any[], unknown];
    if (!sourceVendor) {
      throw new NotFoundError('Source vendor', sourceVendorId);
    }
    const [[destinationVendor]] = (await connection.execute(
      'SELECT vendor_id FROM vendors WHERE vendor_id = ? LIMIT 1',
      [destinationVendorId]
    )) as [any[], unknown];
    if (!destinationVendor) {
      throw new NotFoundError('Destination vendor', destinationVendorId);
    }

    const [sourceInventoryRows] = (await connection.execute(
      'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [sourceVendorId, productId]
    )) as [any[], unknown];
    if (sourceInventoryRows.length === 0) {
      throw new ServiceError('Source inventory not found.');
    }
    const sourceInventory = sourceInventoryRows[0] as Inventory;

    const [sourceVendorInventoryRows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [sourceVendorId, productId]
    )) as [any[], unknown];
    if (sourceVendorInventoryRows.length === 0) {
      throw new ServiceError('Source vendor inventory not found.');
    }
    const sourceVendorInventory = sourceVendorInventoryRows[0] as VendorInventory;

    if (Number(sourceInventory.current_stock) < quantity || Number(sourceVendorInventory.current_stock) < quantity) {
      throw new ValidationError('Source vendor does not have enough stock for transfer.');
    }

    const [destinationInventoryRows] = (await connection.execute(
      'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [destinationVendorId, productId]
    )) as [any[], unknown];
    let destinationInventory = destinationInventoryRows[0] as Inventory | undefined;
    if (!destinationInventory) {
      destinationInventory = await createInventoryIfMissing(connection, inventoryRepo, destinationVendorId, productId);
    }

    const [destinationVendorInventoryRows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [destinationVendorId, productId]
    )) as [any[], unknown];
    let destinationVendorInventory = destinationVendorInventoryRows[0] as VendorInventory | undefined;
    if (!destinationVendorInventory) {
      destinationVendorInventory = await createVendorInventoryIfMissing(connection, vendorInventoryRepo, destinationVendorId, productId);
    }

    const updatedSourceInventory = await inventoryRepo.update(sourceInventory.inventory_id, {
      current_stock: Number(sourceInventory.current_stock) - quantity,
    });
    const updatedSourceVendorInventory = await vendorInventoryRepo.update(sourceVendorInventory.vendor_inventory_id, {
      current_stock: Number(sourceVendorInventory.current_stock) - quantity,
    });
    const updatedDestinationInventory = await inventoryRepo.update(destinationInventory.inventory_id, {
      current_stock: Number(destinationInventory.current_stock) + quantity,
    });
    const transferUnitValue = Number(sourceVendorInventory.average_unit_value) || 0;
    const transferTotalValue = quantity * transferUnitValue;
    const newDestinationAverageUnitValue = computeWeightedAverageUnitValue(
      Number(destinationVendorInventory.current_stock),
      Number(destinationVendorInventory.average_unit_value) || 0,
      quantity,
      transferUnitValue,
    );
    const updatedDestinationVendorInventory = await vendorInventoryRepo.update(destinationVendorInventory.vendor_inventory_id, {
      current_stock: Number(destinationVendorInventory.current_stock) + quantity,
      average_unit_value: newDestinationAverageUnitValue,
    });

    const vendorBalanceRepo = new VendorBalanceRepository(connection);
    const [sourceBalanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [sourceVendorId]
    )) as [any[], unknown];
    const sourceBalanceRow = sourceBalanceRows[0] as VendorBalance | undefined;
    if (sourceBalanceRow) {
      const newSourceExpectedCash = Number(sourceBalanceRow.total_expected_cash) - transferTotalValue;
      await vendorBalanceRepo.update(sourceVendorId, {
        total_expected_cash: newSourceExpectedCash,
        balance_owed: newSourceExpectedCash - Number(sourceBalanceRow.cash_collected),
      });
    }

    const [destinationBalanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [destinationVendorId]
    )) as [any[], unknown];
    const destinationBalanceRow = destinationBalanceRows[0] as VendorBalance | undefined;
    if (!destinationBalanceRow) {
      await vendorBalanceRepo.create({
        vendor_id: destinationVendorId,
        total_expected_cash: transferTotalValue,
        cash_collected: 0,
        balance_owed: transferTotalValue,
        date_created: new Date().toISOString().slice(0, 10),
        last_updated: now,
      });
    } else {
      const newDestinationExpectedCash = Number(destinationBalanceRow.total_expected_cash) + transferTotalValue;
      await vendorBalanceRepo.update(destinationVendorId, {
        total_expected_cash: newDestinationExpectedCash,
        balance_owed: newDestinationExpectedCash - Number(destinationBalanceRow.cash_collected),
      });
    }

    const movement = await adminStockRepo.create({
      admin_stock_movement_id: generateId('ASM'),
      operation_id: operationId,
      movement_type: 'transfer',
      product_id: productId,
      source_vendor_id: sourceVendorId,
      destination_vendor_id: destinationVendorId,
      quantity,
      unit_value: transferUnitValue,
      total_value: transferTotalValue,
      admin_id: adminId,
      timestamp: now,
      notes: notes ?? null,
    });

    await recordStockMovementObligations(connection, {
      operationId, movementType: 'transfer', sourceVendorId, destinationVendorId, productId, quantity,
      allocations: (payload.obligation_allocations ?? []).map((item) => ({ obligationId: String(item.obligation_id), quantity: Number(item.quantity) })),
      actorUserId: adminId, reason: notes,
    });

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/admin-stock',
      stage: 'complete_transfer',
      status: 'success',
      payload: { movement, sourceInventory: updatedSourceInventory, destinationInventory: updatedDestinationInventory },
      completed: true,
      actor: null,
      error_message: null,
      duration_ms: 0,
    });

    const refreshedSourceBalance = await vendorBalanceRepo.findById(sourceVendorId);
    const refreshedDestinationBalance = await vendorBalanceRepo.findById(destinationVendorId);

    return {
      movement,
      sourceInventory: updatedSourceInventory,
      destinationInventory: updatedDestinationInventory,
      sourceVendorInventory: updatedSourceVendorInventory,
      destinationVendorInventory: updatedDestinationVendorInventory,
      sourceVendorBalance: refreshedSourceBalance,
      destinationVendorBalance: refreshedDestinationBalance,
    };
  });
}

export async function retrieveStock(payload: RetrieveStockPayload) {
  const vendorId = validateString(payload.vendor_id, 'vendor_id', true)!;
  const productId = validateString(payload.product_id, 'product_id', true)!;
  const quantity = validateQuantity(payload.quantity);
  const notes = validateString(payload.notes, 'notes');
  const operationId = validateString(payload.operation_id, 'operation_id') ?? `ASM_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const adminId = validateString(payload.admin_id, 'admin_id', true)!;
  const transactionId = generateId('T');
  const now = formatDateTime(new Date());

  const existingMovement = await getPool().query<any[]>(
    'SELECT * FROM admin_stock_movements WHERE operation_id = ? LIMIT 1',
    [operationId]
  );
  if (existingMovement[0]?.length > 0) {
    return existingMovement[0][0];
  }

  return transaction(async (connection) => {
    const journalRepo = new TransactionJournalRepository(connection);
    const adminStockRepo = new AdminStockMovementRepository(connection);
    const inventoryRepo = new InventoryRepository(connection);
    const vendorInventoryRepo = new VendorInventoryRepository(connection);

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/admin-stock',
      stage: 'begin_retrieval',
      status: 'pending',
      payload: { vendorId, productId, quantity, operationId, notes },
      completed: false,
      actor: null,
      error_message: null,
      duration_ms: 0,
    });

    const [[vendor]] = (await connection.execute(
      'SELECT vendor_id FROM vendors WHERE vendor_id = ? LIMIT 1',
      [vendorId]
    )) as [any[], unknown];
    if (!vendor) {
      throw new NotFoundError('Vendor', vendorId);
    }

    const [inventoryRows] = (await connection.execute(
      'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [vendorId, productId]
    )) as [any[], unknown];
    if (inventoryRows.length === 0) {
      throw new ServiceError('Inventory not found for vendor.');
    }
    const inventory = inventoryRows[0] as Inventory;

    const [vendorInventoryRows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [vendorId, productId]
    )) as [any[], unknown];
    if (vendorInventoryRows.length === 0) {
      throw new ServiceError('Vendor inventory not found.');
    }
    const vendorInventory = vendorInventoryRows[0] as VendorInventory;

    if (Number(inventory.current_stock) < quantity || Number(vendorInventory.current_stock) < quantity) {
      throw new ValidationError('Vendor does not have enough stock to retrieve.');
    }

    const currentVendorStock = Number(vendorInventory.current_stock);
    const recordedUnitValue = Number(vendorInventory.average_unit_value);
    if (currentVendorStock > 0 && !(recordedUnitValue > 0)) {
      throw new ValidationError('This vendor stock has no recorded valuation. Retrieval cannot be completed until the stock valuation is resolved.');
    }

    const updatedInventory = await inventoryRepo.update(inventory.inventory_id, {
      current_stock: Number(inventory.current_stock) - quantity,
    });
    const updatedVendorInventory = await vendorInventoryRepo.update(vendorInventory.vendor_inventory_id, {
      current_stock: Number(vendorInventory.current_stock) - quantity,
    });

    const retrievalUnitValue = Number(vendorInventory.average_unit_value) || 0;
    const retrievalTotalValue = quantity * retrievalUnitValue;

    const vendorBalanceRepo = new VendorBalanceRepository(connection);
    const [balanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [vendorId]
    )) as [any[], unknown];
    const balanceRow = balanceRows[0] as VendorBalance | undefined;
    let updatedVendorBalance: VendorBalance | undefined = balanceRow;
    if (balanceRow) {
      const newExpectedCash = Number(balanceRow.total_expected_cash) - retrievalTotalValue;
      updatedVendorBalance = await vendorBalanceRepo.update(vendorId, {
        total_expected_cash: newExpectedCash,
        balance_owed: newExpectedCash - Number(balanceRow.cash_collected),
      });
    }

    const movement = await adminStockRepo.create({
      admin_stock_movement_id: generateId('ASM'),
      operation_id: operationId,
      movement_type: 'retrieval',
      product_id: productId,
      source_vendor_id: vendorId,
      destination_vendor_id: null,
      quantity,
      unit_value: retrievalUnitValue,
      total_value: retrievalTotalValue,
      admin_id: adminId,
      timestamp: now,
      notes: notes ?? null,
    });

    const obligationResult = await recordStockMovementObligations(connection, {
      operationId, movementType: 'retrieval', sourceVendorId: vendorId, productId, quantity,
      allocations: (payload.obligation_allocations ?? []).map((item) => ({ obligationId: String(item.obligation_id), quantity: Number(item.quantity) })),
      actorUserId: adminId, reason: notes, manualOverride: Boolean(payload.manual_obligation_override),
      paymentDisposition: payload.payment_disposition ?? null,
      paymentDispositionAmount: payload.payment_disposition_amount ?? null,
      paymentDispositionAllocations: (payload.payment_disposition_allocations ?? []).map((item: any) => ({ productId: String(item.product_id), amount: String(item.amount) })),
      refundPaymentMethod: payload.refund_payment_method ?? null,
      refundReference: payload.refund_reference ?? null,
      refundDate: payload.refund_date ?? null,
    });

    if (payload.payment_disposition === 'refund' && balanceRow && Number(obligationResult.affectedRecovered) > 0) {
      const refundedCash = Number(balanceRow.cash_collected) - Number(obligationResult.affectedRecovered);
      updatedVendorBalance = await vendorBalanceRepo.update(vendorId, {
        cash_collected: refundedCash,
        balance_owed: Number(balanceRow.total_expected_cash) - retrievalTotalValue - refundedCash,
      });
    }

    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/admin-stock',
      stage: 'complete_retrieval',
      status: 'success',
      payload: { movement, inventory: updatedInventory },
      completed: true,
      actor: null,
      error_message: null,
      duration_ms: 0,
    });

    return { movement, inventory: updatedInventory, vendorInventory: updatedVendorInventory, vendorBalance: updatedVendorBalance, paymentDisposition: payload.payment_disposition ?? null, affectedRecovered: obligationResult.affectedRecovered };
  });
}

export async function resolveVendorInventoryValuation(
  payload: ResolveVendorInventoryValuationPayload,
  actor: ResolveVendorInventoryValuationActor,
) {
  const vendorId = validateString(payload.vendor_id, 'vendor_id', true)!;
  const productId = validateString(payload.product_id, 'product_id', true)!;
  const approvedUnitValue = typeof payload.approved_unit_value === 'number'
    ? payload.approved_unit_value
    : Number(payload.approved_unit_value);
  if (!Number.isFinite(approvedUnitValue) || approvedUnitValue <= 0) {
    throw new ValidationError('approved_unit_value must be greater than zero.');
  }
  const reason = validateString(payload.reason, 'reason', true)!;
  if (!reason) {
    throw new ValidationError('reason is required.');
  }
  const actorUserId = validateString(actor.userId, 'actor_user_id', true)!;
  const operationId = `VAL_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const transactionId = generateId('T');
  const now = formatDateTime(new Date());

  return transaction(async (connection) => {
    const vendorInventoryRepo = new VendorInventoryRepository(connection);
    const journalRepo = new TransactionJournalRepository(connection);
    const [rows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [vendorId, productId],
    )) as [any[], unknown];
    if (rows.length === 0) {
      throw new NotFoundError('Vendor inventory', `${vendorId}/${productId}`);
    }

    const current = rows[0] as VendorInventory;
    const affectedQuantity = Number(current.current_stock);
    const beforeUnitValue = Number(current.average_unit_value) || 0;
    if (affectedQuantity <= 0) {
      throw new ValidationError('Vendor stock must be greater than zero before valuation can be resolved.');
    }
    if (beforeUnitValue > 0) {
      throw new ConflictError('This vendor stock already has a recorded valuation.');
    }

    const approvedStockValue = affectedQuantity * approvedUnitValue;
    const financialAdjustment = 0;
    const updatedVendorInventory = await vendorInventoryRepo.updateAverageUnitValue(current.vendor_inventory_id, approvedUnitValue);

    const auditPayload = {
      operation_id: operationId,
      vendor_id: vendorId,
      product_id: productId,
      affected_quantity: affectedQuantity,
      before_unit_value: beforeUnitValue,
      after_unit_value: approvedUnitValue,
      approved_stock_value: approvedStockValue,
      financial_adjustment: financialAdjustment,
      reason,
      actor_user_id: actorUserId,
      occurred_at: now,
    };
    const audit = await journalRepo.create({
      transaction_id: transactionId,
      timestamp: now,
      endpoint: '/admin-stock/valuation-resolution',
      stage: 'complete',
      status: 'success',
      payload: auditPayload,
      completed: true,
      actor: actorUserId,
      error_message: null,
      duration_ms: 0,
    });

    return {
      vendorInventory: updatedVendorInventory,
      audit: {
        transaction_id: transactionId,
        ...auditPayload,
        audit_id: audit.transaction_journal_id,
      },
    };
  });
}
