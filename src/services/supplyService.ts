import { randomUUID } from 'crypto';
import type { PoolConnection } from 'mysql2/promise';
import { getPool, transaction } from '@/lib/db';
import type { Inventory, VendorBalance, VendorInventory } from '@/lib/types';
import { InventoryRepository } from '@/repositories/InventoryRepository';
import { VendorInventoryRepository } from '@/repositories/VendorInventoryRepository';
import { VendorBalanceRepository } from '@/repositories/VendorBalanceRepository';
import { TransactionJournalRepository } from '@/repositories/TransactionJournalRepository';
import { OperationIdempotencyRepository } from '@/repositories/OperationIdempotencyRepository';
import { VisitRepository, type VisitLogRecord } from '@/repositories/VisitRepository';
import { ConflictError, NotFoundError, ServiceError, ValidationError } from './errors';
import { multiplyDecimalByInteger } from '@/lib/reporting/financialDecimal.mjs';
import { nonNegativeInteger } from '@/lib/visitSupplyInput.mjs';
import { lockReturnableSourceGate, recordVisitObligations } from '@/services/returnableItemsService';
import { assertAgentCanOperateVendor } from '@/services/vendorAccess';
import { captureProductObligation } from '@/services/productFinancialTrackingService';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';
import { resolveCurrentAccountableAgent } from '@/services/vendorAccountabilityAssignment';
import { isAdminOrSupervisorRole } from '@/lib/authorization';

export interface CreateSupplyPayload {
  vendor_id: string;
  product_id: string;
  quantity: number | string;
  date?: string;
  notes?: string;
  sales_rep_id?: string;
  payment_reference?: string;
  client_transaction_id: string;
  actor_role?: string;
  actor_user_id?: string;
  actor_sales_rep_id?: string;
  free_stock_quantity?: number | string;
  free_stock_reason?: string;
  free_stock_authorized?: boolean;
}

export interface SupplyResult {
  supplyLog: VisitLogRecord;
  inventory: Inventory;
  vendorInventory: VendorInventory;
  vendorBalance: VendorBalance;
}

function generateId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function toDateString(value: string | undefined): string {
  if (!value) {
    return new Date().toISOString().slice(0, 10);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError('date must be a valid ISO date or datetime string.');
  }
  return parsed.toISOString().slice(0, 10);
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
  return value;
}

function validateQuantity(value: unknown): number {
  return nonNegativeInteger(value, 'quantity', { allowZero: false });
}

function validateClientTransactionId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('client_transaction_id is required.');
  }
  return value.trim();
}

function formatSqlDateTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function isDuplicateEntry(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY');
}

function isDeadlock(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { code?: string; message?: string };
  return err.code === 'ER_LOCK_DEADLOCK' || typeof err.message === 'string' && err.message.includes('Deadlock found when trying to get lock');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeWeightedAverageUnitValue(existingQuantity: number, existingAverage: number, incomingQuantity: number, incomingUnitValue: number): number {
  const newQuantity = existingQuantity + incomingQuantity;
  if (newQuantity <= 0) {
    return incomingUnitValue;
  }
  return ((existingQuantity * existingAverage) + (incomingQuantity * incomingUnitValue)) / newQuantity;
}

async function createInventoryIfMissing(
  connection: PoolConnection,
  inventoryRepo: InventoryRepository,
  vendorId: string,
  productId: string,
  nowDate: string,
  now: string,
): Promise<any> {
  const [inventoryRows] = await connection.execute<any[]>(
    'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId],
  );
  let inventory = inventoryRows[0];
  if (!inventory) {
    try {
      inventory = await inventoryRepo.create({
        inventory_id: generateId('I'),
        vendor_id: vendorId,
        product_id: productId,
        total_stock_supplied: 0,
        total_stock_sold: 0,
        current_stock: 0,
        date_created: nowDate,
        last_updated: now,
      });
    } catch (error) {
      if (isDuplicateEntry(error)) {
        const [retryRows] = await connection.execute<any[]>(
          'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
          [vendorId, productId],
        );
        inventory = retryRows[0];
      } else {
        throw error;
      }
    }
  }
  return inventory;
}

async function createVendorInventoryIfMissing(
  connection: PoolConnection,
  vendorInventoryRepo: VendorInventoryRepository,
  vendorId: string,
  productId: string,
  nowDate: string,
  now: string,
): Promise<any> {
  const [vendorInventoryRows] = await connection.execute<any[]>(
    'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId],
  );
  let vendorInventory = vendorInventoryRows[0];
  if (!vendorInventory) {
    try {
      vendorInventory = await vendorInventoryRepo.create({
        vendor_inventory_id: generateId('VI'),
        vendor_id: vendorId,
        product_id: productId,
        current_stock: 0,
        total_stock_received: 0,
        total_stock_sold: 0,
        created_at: nowDate,
        updated_at: now,
      });
    } catch (error) {
      if (isDuplicateEntry(error)) {
        const [retryRows] = await connection.execute<any[]>(
          'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
          [vendorId, productId],
        );
        vendorInventory = retryRows[0];
      } else {
        throw error;
      }
    }
  }
  return vendorInventory;
}

async function executeWithRetry<T>(operation: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      return await operation();
    } catch (error) {
      if (!isDeadlock(error) || attempt >= maxAttempts) {
        throw error;
      }
      await delay(100 * attempt);
    }
  }
  throw new Error('Failed after retrying due to deadlock.');
}

async function getExistingSupplyResult(clientTransactionId: string): Promise<SupplyResult> {
  const [rows] = await getPool().query<any[]>(
    'SELECT * FROM visit_logs WHERE client_transaction_id = ? LIMIT 1',
    [clientTransactionId],
  );
  const existing = rows[0];
  if (!existing) {
    const [opRows] = await getPool().query<any[]>(
      'SELECT status FROM operation_idempotency WHERE client_transaction_id = ? LIMIT 1',
      [clientTransactionId],
    );
    if (opRows[0]?.status === 'processing') {
      throw new ConflictError('A supply request with this client_transaction_id is still processing.');
    }
    throw new ConflictError('A supply request with this client_transaction_id is already being processed.');
  }
  if (existing.payment_method !== 'supply') {
    throw new ConflictError('client_transaction_id is already used by another operation.');
  }

  const [inventoryRows] = await getPool().query<any[]>(
    'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1',
    [existing.vendor_id, existing.product_id],
  );
  const [vendorInventoryRows] = await getPool().query<any[]>(
    'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1',
    [existing.vendor_id, existing.product_id],
  );
  if (!inventoryRows[0] || !vendorInventoryRows[0]) {
    throw new ServiceError('Existing Supply VisitLog is missing related inventory state.');
  }
  const [vendorBalanceRows] = await getPool().query<any[]>(
    'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1',
    [existing.vendor_id],
  );
  return {
    supplyLog: existing,
    inventory: inventoryRows[0],
    vendorInventory: vendorInventoryRows[0],
    vendorBalance: vendorBalanceRows[0] ?? null,
  };
}

export async function createSupply(payload: CreateSupplyPayload): Promise<SupplyResult> {
  const vendorId = validateString(payload.vendor_id, 'vendor_id', true)!;
  const productId = validateString(payload.product_id, 'product_id', true)!;
  const quantity = validateQuantity(payload.quantity);
  const requestedFreeQuantity = payload.free_stock_quantity === undefined ? 0 : nonNegativeInteger(payload.free_stock_quantity, 'free_stock_quantity');
  if (requestedFreeQuantity > quantity) throw new ValidationError('free_stock_quantity cannot exceed quantity.');
  const date = toDateString(payload.date);
  const notes = validateString(payload.notes, 'notes');
  const salesRepId = validateString(payload.sales_rep_id, 'sales_rep_id');
  const paymentReference = validateString(payload.payment_reference, 'payment_reference') ?? '';
  const clientTransactionId = validateClientTransactionId(payload.client_transaction_id);
  const actor = payload.actor_user_id ? String(payload.actor_user_id) : undefined;
  const transactionId = generateId('T');
  let now = formatSqlDateTime(new Date());
  let nowDate = new Date().toISOString().slice(0, 10);
  const journalPayload = { ...payload, client_transaction_id: clientTransactionId };

  try {
    return await executeWithRetry(() => transaction(async (connection) => {
      await lockReturnableSourceGate(connection);
      const trackingMode = await new ProductFinancialTrackingRepository(connection).getTrackingMode(true);
      if (requestedFreeQuantity > 0 && trackingMode !== 'CAPTURING') throw new ValidationError('Free stock requires active product tracking.');
      if (requestedFreeQuantity > 0 && (!isAdminOrSupervisorRole(payload.actor_role) || !payload.free_stock_authorized || !payload.free_stock_reason?.trim())) throw new ValidationError('Authorized free-stock reason is required.');
      now = formatSqlDateTime(new Date());
      nowDate = now.slice(0, 10);
      const journalRepo = new TransactionJournalRepository(connection);
      const inventoryRepo = new InventoryRepository(connection);
      const vendorInventoryRepo = new VendorInventoryRepository(connection);
      const vendorBalanceRepo = new VendorBalanceRepository(connection);
      const visitRepo = new VisitRepository(connection);
      const idempotencyRepo = new OperationIdempotencyRepository(connection);

      const journal = async (stage: string, status: 'pending' | 'success' | 'failure', completed = false, errorMessage: string | null = null) => {
        await journalRepo.create({
          transaction_id: transactionId,
          timestamp: formatSqlDateTime(new Date()),
          endpoint: '/supply',
          stage,
          status,
          payload: journalPayload,
          completed,
          actor,
          error_message: errorMessage,
          duration_ms: 0,
        });
      };

      await journal('begin', 'pending');

      let ownsReservation = await idempotencyRepo.claim(clientTransactionId, '/supply', transactionId);
      while (!ownsReservation) {
        const reservation = await idempotencyRepo.findByIdForUpdate(clientTransactionId);
        if (!reservation) {
          ownsReservation = await idempotencyRepo.claim(clientTransactionId, '/supply', transactionId);
          continue;
        }
        if (reservation.endpoint !== '/supply') {
          throw new ConflictError('client_transaction_id is already used by another operation.');
        }
        if (reservation.status === 'completed' && reservation.result_visit_id) {
          await journal('duplicate_return', 'success', true);
          return getExistingSupplyResult(clientTransactionId);
        }
        if (reservation.status === 'processing') {
          // The SELECT ... FOR UPDATE clause will wait for the owner transaction to commit or rollback.
          continue;
        }
        throw new ServiceError('Operation idempotency row is in an unexpected state.');
      }

      const [vendorRows] = await connection.execute<any[]>(
        'SELECT vendor_id, sales_rep_id FROM vendors WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
        [vendorId],
      );
      if (vendorRows.length === 0) {
        throw new NotFoundError('Vendor', vendorId);
      }
      const effectiveSalesRepId = salesRepId ?? String(vendorRows[0].sales_rep_id ?? '').trim();
      if (!effectiveSalesRepId) {
        throw new ValidationError('Assign a sales representative to this vendor before supplying stock.');
      }
      assertAgentCanOperateVendor({ actorRole: payload.actor_role, actorSalesRepId: payload.actor_sales_rep_id, vendorSalesRepId: vendorRows[0].sales_rep_id });

      const [productRows] = await connection.execute<any[]>(
        'SELECT product_id, default_unit_price FROM products WHERE product_id = ? LIMIT 1 FOR UPDATE',
        [productId],
      );
      if (productRows.length === 0) {
        throw new NotFoundError('Product', productId);
      }
      const unitPriceSnapshot = String(productRows[0].default_unit_price ?? '0.00');
      const unitPrice = Number(unitPriceSnapshot) || 0;
      const chargeableQuantity = quantity - requestedFreeQuantity;
      const visitExpectedCashSnapshot = multiplyDecimalByInteger(unitPriceSnapshot, chargeableQuantity);
      const totalValue = Number(visitExpectedCashSnapshot);

      if (effectiveSalesRepId) {
        const [salesRepRows] = await connection.execute<any[]>(
          'SELECT sales_rep_id FROM sales_reps WHERE sales_rep_id = ? LIMIT 1',
          [effectiveSalesRepId],
        );
        if (salesRepRows.length === 0) {
          throw new ValidationError('Invalid sales_rep_id.');
        }
      }

      const inventory = await createInventoryIfMissing(connection, inventoryRepo, vendorId, productId, nowDate, now);
      const vendorInventory = await createVendorInventoryIfMissing(connection, vendorInventoryRepo, vendorId, productId, nowDate, now);

      await journal('inventory', 'pending');
      const updatedInventory = await inventoryRepo.update(inventory.inventory_id, {
        total_stock_supplied: Number(inventory.total_stock_supplied) + quantity,
        current_stock: Number(inventory.current_stock) + quantity,
      });
      await journal('inventory', 'success');

      await journal('vendor_inventory', 'pending');
      const newAverageUnitValue = computeWeightedAverageUnitValue(
        Number(vendorInventory.current_stock),
        Number(vendorInventory.average_unit_value) || 0,
        quantity,
        unitPrice,
      );
      const updatedVendorInventory = await vendorInventoryRepo.update(vendorInventory.vendor_inventory_id, {
        current_stock: Number(vendorInventory.current_stock) + quantity,
        total_stock_received: Number(vendorInventory.total_stock_received) + quantity,
        average_unit_value: newAverageUnitValue,
      });
      await journal('vendor_inventory', 'success');

      await journal('balance_update', 'pending');
      const [balanceRows] = (await connection.execute(
        'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
        [vendorId]
      )) as [any[], unknown];
      const balanceRow = balanceRows.length > 0 ? balanceRows[0] : null;
      let updatedVendorBalance;
      if (!balanceRow) {
        updatedVendorBalance = await vendorBalanceRepo.create({
          vendor_id: vendorId,
          total_expected_cash: totalValue,
          cash_collected: 0,
          balance_owed: totalValue,
          date_created: nowDate,
          last_updated: now,
        });
      } else {
        const newTotalExpectedCash = Number(balanceRow.total_expected_cash) + totalValue;
        const newCashCollected = Number(balanceRow.cash_collected);
        updatedVendorBalance = await vendorBalanceRepo.update(vendorId, {
          total_expected_cash: newTotalExpectedCash,
          balance_owed: newTotalExpectedCash - newCashCollected,
        });
      }
      await journal('balance_update', 'success');

      const supplyVisitId = generateId('VL');
      const supplyLog = await visitRepo.create({
        visit_id: supplyVisitId,
        timestamp: now,
        date,
        vendor_id: vendorId,
        product_id: productId,
        sales_rep_id: effectiveSalesRepId,
        opening_stock: Number(vendorInventory.current_stock),
        stock_sold: 0,
        stock_added: quantity,
        cash_collected: 0,
        expected_cash: visitExpectedCashSnapshot,
        unit_price: unitPriceSnapshot,
        closing_stock: Number(vendorInventory.current_stock) + quantity,
        payment_method: 'supply',
        payment_reference: paymentReference,
        client_transaction_id: clientTransactionId,
        notes: notes ?? '',
        date_created: now,
        last_updated: now,
        created_by: payload.actor_user_id,
        updated_by: payload.actor_user_id,
      });
      await recordVisitObligations(connection, {
        visitId: supplyVisitId,
        vendorId,
        productId,
        quantity,
        occurredAt: now,
        actorUserId: payload.actor_user_id ?? null,
      });
      await captureProductObligation(connection, {
        operationId: `PRODUCT_OBLIGATION_SUPPLY_${supplyVisitId}`,
        sourceType: 'supply',
        sourceVisitId: supplyVisitId,
        sourceReference: requestedFreeQuantity > 0 ? `free_stock:${payload.free_stock_reason}` : null,
        vendorId,
        productId,
        suppliedQuantity: quantity,
        freeQuantity: requestedFreeQuantity,
        unitPrice: unitPriceSnapshot,
        suppliedAt: now,
        accountableAgentUserId: await resolveCurrentAccountableAgent(connection, vendorId),
        createdBy: payload.actor_user_id ?? null,
        freeStockReason: payload.free_stock_reason ?? null,
        freeStockAuthorized: payload.free_stock_authorized,
      });
      await idempotencyRepo.markCompleted(clientTransactionId, supplyLog.visit_id, now);
      await journal('visit_append', 'success');
      await journal('complete', 'success', true);

      return { supplyLog, inventory: updatedInventory, vendorInventory: updatedVendorInventory, vendorBalance: updatedVendorBalance };
    }));
  } catch (error) {
    try {
      await new TransactionJournalRepository(getPool()).create({
        transaction_id: transactionId,
        timestamp: formatSqlDateTime(new Date()),
        endpoint: '/supply',
        stage: 'failure',
        status: 'failure',
        payload: { error: error instanceof Error ? error.message : String(error) },
        completed: false,
        actor,
        error_message: error instanceof Error ? error.message : String(error),
        duration_ms: 0,
      });
    } catch {}
    throw error;
  }
}
