import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import type { VisitResult, Inventory, VendorInventory, VendorBalance } from '@/lib/types';
import { InventoryRepository } from '@/repositories/InventoryRepository';
import { VendorInventoryRepository } from '@/repositories/VendorInventoryRepository';
import { VendorBalanceRepository } from '@/repositories/VendorBalanceRepository';
import { VisitRepository } from '@/repositories/VisitRepository';
import { TransactionJournalRepository } from '@/repositories/TransactionJournalRepository';
import { OperationIdempotencyRepository } from '@/repositories/OperationIdempotencyRepository';
import { AgentAccountabilityRepository } from '@/repositories/AgentAccountabilityRepository';
import { isAgentRole } from '@/lib/authorization';
import { multiplyDecimalByInteger } from '@/lib/reporting/financialDecimal.mjs';
import { nonNegativeInteger, nonNegativeMoney, requiredText } from '@/lib/visitSupplyInput.mjs';
import { lockReturnableSourceGate, recordVisitObligations } from '@/services/returnableItemsService';
import { assertAgentCanOperateVendor } from '@/services/vendorAccess';

export interface CreateVisitPayload {
  vendor_id: string;
  product_id: string;
  sales_rep_id?: string | null;
  stock_sold?: number;
  stock_added: number;
  cash_collected: number;
  cash_collection_date?: string | null;
  unit_price?: number;
  payment_method: string;
  payment_reference?: string;
  client_transaction_id: string;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string;
  actor_role?: string;
  actor_user_id?: string;
  actor_sales_rep_id?: string;
}

function computeWeightedAverageUnitValue(existingQuantity: number, existingAverage: number, incomingQuantity: number, incomingUnitValue: number): number {
  const newQuantity = existingQuantity + incomingQuantity;
  if (newQuantity <= 0) {
    return incomingUnitValue;
  }
  return ((existingQuantity * existingAverage) + (incomingQuantity * incomingUnitValue)) / newQuantity;
}

class HttpError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function getDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function getUtcDateOffset(date: Date, offsetDays: number): string {
  const adjusted = new Date(date.getTime());
  adjusted.setUTCDate(adjusted.getUTCDate() + offsetDays);
  return getDateString(adjusted);
}

function getDateTimeString(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function generateId(prefix: string): string {
  const randomPart = randomUUID().replace(/-/g, '').slice(0, 12);
  return `${prefix}_${randomPart}`;
}

function validateRequiredString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, `${fieldName} is required.`);
  }
  return value.trim();
}

function validateClientTransactionId(value: unknown): string {
  return validateRequiredString(value, 'client_transaction_id');
}

function validateDateOnly(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, `${fieldName} must be a valid date.`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${fieldName} must be a valid date.`);
  }
  return value;
}

function isDuplicateEntry(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY');
}

async function getExistingVisitResult(clientTransactionId: string): Promise<VisitResult> {
  const [visitRows] = await getPool().query<any[]>(
    'SELECT * FROM visit_logs WHERE client_transaction_id = ? LIMIT 1',
    [clientTransactionId],
  );
  const existingVisit = visitRows[0];
  if (!existingVisit) {
    throw new HttpError(409, 'A visit with this client_transaction_id is already being processed.');
  }

  const [inventoryRows] = await getPool().query<any[]>(
    'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1',
    [existingVisit.vendor_id, existingVisit.product_id],
  );
  const [vendorInventoryRows] = await getPool().query<any[]>(
    'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1',
    [existingVisit.vendor_id, existingVisit.product_id],
  );
  const [balanceRows] = await getPool().query<any[]>(
    'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1',
    [existingVisit.vendor_id],
  );

  return {
    visitLog: existingVisit as Record<string, unknown>,
    inventory: inventoryRows[0] ?? null,
    vendorInventory: vendorInventoryRows[0] ?? null,
    vendorBalance: balanceRows[0] ?? null,
  } as VisitResult;
}

export async function createVisit(payload: CreateVisitPayload): Promise<VisitResult> {
  const vendorId = requiredText(payload.vendor_id, 'vendor_id');
  const productId = requiredText(payload.product_id, 'product_id');
  const rawSalesRepId = payload.sales_rep_id;
  if (rawSalesRepId !== undefined && rawSalesRepId !== null && typeof rawSalesRepId !== 'string') {
    throw new HttpError(400, 'sales_rep_id must be a valid sales representative ID or be omitted.');
  }
  const salesRepIdValue = typeof rawSalesRepId === 'string' ? rawSalesRepId.trim() : '';
  if (isAgentRole(payload.actor_role) && !salesRepIdValue) {
    throw new HttpError(400, 'sales_rep_id is required for agents.');
  }
  const salesRepId = salesRepIdValue || null;
  const paymentMethod = requiredText(payload.payment_method, 'payment_method');

  // Stock Sold is no longer part of the operational model; any client-supplied value is ignored.
  const stockSold = 0;
  const stockAdded = nonNegativeInteger(payload.stock_added, 'stock_added');
  const cashCollectedDecimal = nonNegativeMoney(payload.cash_collected, 'cash_collected');
  const cashCollected = Number(cashCollectedDecimal);

  const clientTransactionId = validateClientTransactionId(payload.client_transaction_id);
  const paymentReference = payload.payment_reference ? String(payload.payment_reference) : '';
  const notes = payload.notes ? String(payload.notes) : '';
  const latitude = payload.latitude ?? null;
  const longitude = payload.longitude ?? null;
  const actor = payload.actor_role ? String(payload.actor_role) : undefined;

  let now = new Date();
  let nowDate = getDateString(now);
  const cashCollectionDate = cashCollected > 0
    ? validateDateOnly(payload.cash_collection_date ?? nowDate, 'cash_collection_date')
    : null;
  if (cashCollectionDate && isAgentRole(payload.actor_role) && cashCollectionDate < getUtcDateOffset(now, -1)) {
    throw new HttpError(400, 'Agents may only record cash collected today or yesterday.');
  }
  let nowDateTime = getDateTimeString(now);
  const transactionId = generateId('T');
  const journalPayload = {
    ...payload,
    client_transaction_id: clientTransactionId,
  };

  const beginJournalRepo = new TransactionJournalRepository(getPool());
  await beginJournalRepo.create({
    transaction_id: transactionId,
    timestamp: nowDateTime,
    endpoint: '/visit',
    stage: 'begin',
    status: 'pending',
    payload: journalPayload,
    completed: false,
    actor,
    error_message: null,
    duration_ms: 0,
  });

  async function createFailureJournalEntry(error: unknown): Promise<void> {
    const journalRepo = new TransactionJournalRepository(getPool());
    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: getDateTimeString(new Date()),
      endpoint: '/visit',
      stage: 'failure',
      status: 'failure',
      payload: {
        error: error instanceof Error ? error.message : String(error),
      },
      completed: false,
      actor,
      error_message: null,
      duration_ms: 0,
    });
  }

  try {
    return await transaction(async (connection) => {
    await lockReturnableSourceGate(connection);
    now = new Date();
    nowDate = getDateString(now);
    nowDateTime = getDateTimeString(now);
    const inventoryRepo = new InventoryRepository(connection);
    const vendorInventoryRepo = new VendorInventoryRepository(connection);
    const vendorBalanceRepo = new VendorBalanceRepository(connection);
    const visitRepo = new VisitRepository(connection);
    const journalRepo = new TransactionJournalRepository(connection);
    const idempotencyRepo = new OperationIdempotencyRepository(connection);

    const createJournalEntry = async (stage: string, status: 'pending' | 'success' | 'failure', completed: boolean) => {
      await journalRepo.create({
        transaction_id: transactionId,
        timestamp: nowDateTime,
        endpoint: '/visit',
        stage,
        status,
        payload: journalPayload,
        completed,
        actor,
        error_message: null,
        duration_ms: 0,
      });
    };

    await createJournalEntry('reservation', 'pending', false);
    const ownsReservation = await idempotencyRepo.claim(clientTransactionId, '/visit', transactionId);
    if (!ownsReservation) {
      const reservation = await idempotencyRepo.findByIdForUpdate(clientTransactionId);
      if (!reservation || reservation.endpoint !== '/visit') {
        throw new HttpError(409, 'A request with this client_transaction_id is already being processed.');
      }
      if (reservation.status !== 'completed' || !reservation.result_visit_id) {
        throw new HttpError(409, 'A visit with this client_transaction_id is still processing.');
      }

        await createJournalEntry('reservation', 'success', false);
        await journalRepo.create({
          transaction_id: transactionId,
          timestamp: nowDateTime,
          endpoint: '/visit',
          stage: 'duplicate_return',
          status: 'success',
          payload: journalPayload,
          completed: true,
          actor,
          error_message: null,
          duration_ms: 0,
        });

        const freshVisitRepo = new VisitRepository(getPool());
        const freshInventoryRepo = new InventoryRepository(getPool());
        const freshVendorBalanceRepo = new VendorBalanceRepository(getPool());

        const existingVisit = await freshVisitRepo.findById(reservation.result_visit_id);
        const inventoryRows = await freshInventoryRepo.search({ vendor_id: vendorId, product_id: productId });
        const [vendorInventoryRows] = await getPool().execute<any[]>(
          'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1',
          [existingVisit.vendor_id, existingVisit.product_id],
        );
        const vendorBalance = await freshVendorBalanceRepo.findById(existingVisit.vendor_id);

        return {
          visitLog: existingVisit as unknown as Record<string, unknown>,
          inventory: inventoryRows[0] ?? null,
          vendorInventory: vendorInventoryRows[0] ?? null,
          vendorBalance,
        } as unknown as VisitResult;
    }
    await createJournalEntry('reservation', 'success', false);

    const [vendorRows] = (await connection.execute(
      'SELECT status, sales_rep_id FROM vendors WHERE vendor_id = ? FOR UPDATE',
      [vendorId]
    )) as [{ status?: string; sales_rep_id?: string | null }[], unknown];
    if (vendorRows.length === 0) {
      await journalRepo.create({
        transaction_id: transactionId,
        timestamp: nowDateTime,
        endpoint: '/visit',
        stage: 'invalid_vendor',
        status: 'failure',
        payload: {
          ...payload,
          client_transaction_id: clientTransactionId,
        },
        completed: false,
        actor,
        error_message: 'Invalid vendor_id.',
        duration_ms: 0,
      });
      throw new HttpError(400, 'Invalid vendor_id.');
    }
    assertAgentCanOperateVendor({ actorRole: payload.actor_role, actorSalesRepId: payload.actor_sales_rep_id, vendorSalesRepId: vendorRows[0].sales_rep_id });
    if (String(vendorRows[0].status ?? '').toLowerCase() === 'inactive') {
      await journalRepo.create({
        transaction_id: transactionId,
        timestamp: nowDateTime,
        endpoint: '/visit',
        stage: 'inactive_vendor',
        status: 'failure',
        payload: { ...payload, client_transaction_id: clientTransactionId },
        completed: false,
        actor,
        error_message: 'Inactive vendors cannot receive new visits.',
        duration_ms: 0,
      });
      throw new HttpError(400, 'Inactive vendors cannot receive new visits.');
    }

    const [productRows] = (await connection.execute(
      'SELECT product_id, default_unit_price FROM products WHERE product_id = ? FOR UPDATE',
      [productId]
    )) as [any[], unknown];
    if (productRows.length === 0) {
      await journalRepo.create({
        transaction_id: transactionId,
        timestamp: nowDateTime,
        endpoint: '/visit',
        stage: 'invalid_product',
        status: 'failure',
        payload: {
          ...payload,
          client_transaction_id: clientTransactionId,
        },
        completed: false,
        actor,
        error_message: 'Invalid product_id.',
        duration_ms: 0,
      });
      throw new HttpError(400, 'Invalid product_id.');
    }
    const unitPriceSnapshot = String(productRows[0].default_unit_price ?? '0.00');
    const unitPrice = Number(unitPriceSnapshot) || 0;

    if (salesRepId) {
      const [salesRepRows] = (await connection.execute(
        'SELECT COUNT(1) AS count FROM sales_reps WHERE sales_rep_id = ?',
        [salesRepId]
      )) as [{ count: number }[], unknown];
      if (salesRepRows.length === 0 || Number(salesRepRows[0].count) === 0) {
        await journalRepo.create({
          transaction_id: transactionId,
          timestamp: nowDateTime,
          endpoint: '/visit',
          stage: 'invalid_sales_rep',
          status: 'failure',
          payload: {
            ...payload,
            client_transaction_id: clientTransactionId,
          },
          completed: false,
          actor,
          error_message: 'Invalid sales_rep_id.',
          duration_ms: 0,
        });
        throw new HttpError(400, 'Invalid sales_rep_id.');
      }
    }

    const [inventoryRows] = (await connection.execute(
      'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [vendorId, productId]
    )) as [Inventory[], unknown];
    let inventoryRow = inventoryRows.length > 0 ? inventoryRows[0] : null;
    let inventoryId = inventoryRow?.inventory_id;
    let inventoryExisted = Boolean(inventoryRow);

    const openingStock = inventoryRow ? Number(inventoryRow.current_stock) || 0 : 0;

    const [vendorInventoryRows] = (await connection.execute(
      'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
      [vendorId, productId]
    )) as [VendorInventory[], unknown];
    let vendorInventoryRow = vendorInventoryRows.length > 0 ? vendorInventoryRows[0] : null;

    if (!vendorInventoryRow) {
      try {
        vendorInventoryRow = await vendorInventoryRepo.create({
          vendor_inventory_id: generateId('VI'),
          vendor_id: vendorId,
          product_id: productId,
          current_stock: openingStock,
          total_stock_received: 0,
          total_stock_sold: 0,
          created_at: nowDate,
          updated_at: nowDateTime,
        });
      } catch (error) {
        if (isDuplicateEntry(error)) {
          const [retryRows] = (await connection.execute(
            'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
            [vendorId, productId]
          )) as [VendorInventory[], unknown];
          vendorInventoryRow = retryRows.length > 0 ? retryRows[0] : null;
          if (!vendorInventoryRow) {
            throw error;
          }
        } else {
          throw error;
        }
      }
    }

    if (!inventoryExisted) {
      inventoryId = generateId('I');
      await inventoryRepo.create({
        inventory_id: inventoryId,
        vendor_id: vendorId,
        product_id: productId,
        total_stock_supplied: 0,
        total_stock_sold: 0,
        current_stock: 0,
        date_created: nowDate,
        last_updated: nowDateTime,
      });
      inventoryRow = await inventoryRepo.findById(inventoryId);
      inventoryExisted = true;
    }

    // A visit no longer creates debt from a reported sale. If stock is added during
    // a visit, that is a supply event and creates obligation the same way /supply does.
    const visitExpectedCashSnapshot = multiplyDecimalByInteger(unitPriceSnapshot, stockAdded);
    const addedStockValue = Number(visitExpectedCashSnapshot);
    const closingStock = openingStock - stockSold + stockAdded;

    const [balanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [vendorId]
    )) as [VendorBalance[], unknown];
    const balanceRow = balanceRows.length > 0 ? balanceRows[0] : null;

    await createJournalEntry('inventory_update', 'pending', false);
    const updatedInventory = await inventoryRepo.update(inventoryRow!.inventory_id, {
      total_stock_supplied: Number(inventoryRow!.total_stock_supplied) + stockAdded,
      total_stock_sold: Number(inventoryRow!.total_stock_sold) + stockSold,
      current_stock: closingStock,
    });
    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: nowDateTime,
      endpoint: '/visit',
      stage: 'inventory_update',
      status: 'success',
      payload: {
        ...payload,
        client_transaction_id: clientTransactionId,
      },
      completed: false,
      actor,
      error_message: null,
      duration_ms: 0,
    });

    await createJournalEntry('vendor_inventory_update', 'pending', false);
    const newAverageUnitValue = computeWeightedAverageUnitValue(
      Number(vendorInventoryRow.current_stock),
      Number(vendorInventoryRow.average_unit_value) || 0,
      stockAdded,
      unitPrice,
    );
    const updatedVendorInventory = await vendorInventoryRepo.update(vendorInventoryRow.vendor_inventory_id, {
      current_stock: Number(vendorInventoryRow.current_stock) + stockAdded - stockSold,
      total_stock_received: Number(vendorInventoryRow.total_stock_received) + stockAdded,
      total_stock_sold: Number(vendorInventoryRow.total_stock_sold) + stockSold,
      average_unit_value: newAverageUnitValue,
    });
    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: nowDateTime,
      endpoint: '/visit',
      stage: 'vendor_inventory_update',
      status: 'success',
      payload: {
        ...payload,
        client_transaction_id: clientTransactionId,
      },
      completed: false,
      actor,
      error_message: null,
      duration_ms: 0,
    });

    await createJournalEntry('balance_update', 'pending', false);
    let updatedVendorBalance: VendorBalance;
    if (!balanceRow) {
      updatedVendorBalance = await vendorBalanceRepo.create({
        vendor_id: vendorId,
        total_expected_cash: addedStockValue,
        cash_collected: cashCollected,
        balance_owed: addedStockValue - cashCollected,
        date_created: nowDate,
        last_updated: nowDateTime,
      });
    } else {
      updatedVendorBalance = await vendorBalanceRepo.update(vendorId, {
        total_expected_cash: Number(balanceRow.total_expected_cash) + addedStockValue,
        cash_collected: Number(balanceRow.cash_collected) + cashCollected,
        balance_owed:
          Number(balanceRow.total_expected_cash) + addedStockValue -
          (Number(balanceRow.cash_collected) + cashCollected),
      });
    }
    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: nowDateTime,
      endpoint: '/visit',
      stage: 'balance_update',
      status: 'success',
      payload: {
        ...payload,
        client_transaction_id: clientTransactionId,
      },
      completed: false,
      actor,
      error_message: null,
      duration_ms: 0,
    });

    await createJournalEntry('visit_append', 'pending', false);
    const visitId = generateId('VL');
    const createdVisit = await visitRepo.create({
      visit_id: visitId,
      timestamp: nowDateTime,
      date: nowDate,
      vendor_id: vendorId,
      product_id: productId,
      sales_rep_id: salesRepId,
      opening_stock: openingStock,
      stock_sold: stockSold,
      stock_added: stockAdded,
      cash_collected: cashCollectedDecimal,
      cash_collection_date: cashCollectionDate,
      expected_cash: visitExpectedCashSnapshot,
      unit_price: unitPriceSnapshot,
      closing_stock: closingStock,
      payment_method: paymentMethod,
      payment_reference: paymentReference,
      client_transaction_id: clientTransactionId,
      latitude,
      longitude,
      notes,
      date_created: nowDateTime,
      last_updated: nowDateTime,
      created_by: payload.actor_user_id,
      updated_by: payload.actor_user_id,
    }) as unknown as Record<string, unknown>;
    await recordVisitObligations(connection, {
      visitId,
      vendorId,
      productId,
      quantity: stockAdded,
      occurredAt: nowDateTime,
      actorUserId: payload.actor_user_id ?? null,
    });
    if (cashCollected > 0 && payload.actor_user_id && isAgentRole(payload.actor_role)) {
      await new AgentAccountabilityRepository(connection).createVisitCollection({
        operation_id: `AAC_VISIT_${visitId}`,
        visit_id: visitId,
        vendor_id: vendorId,
        amount: cashCollected,
        payment_method: paymentMethod,
        collector_user_id: payload.actor_user_id,
        recorded_by: payload.actor_user_id,
        occurred_at: `${cashCollectionDate ?? nowDate} 00:00:00`,
      });
    }
    await idempotencyRepo.markCompleted(clientTransactionId, visitId, nowDateTime);
    await journalRepo.create({
      transaction_id: transactionId,
      timestamp: nowDateTime,
      endpoint: '/visit',
      stage: 'complete',
      status: 'success',
      payload: journalPayload,
      completed: true,
      actor,
      error_message: null,
      duration_ms: 0,
    });

    return {
      visitLog: createdVisit,
      inventory: updatedInventory,
      vendorInventory: updatedVendorInventory,
      vendorBalance: updatedVendorBalance,
    };
  });
  } catch (error) {
    if (clientTransactionId && isDuplicateEntry(error)) {
      return getExistingVisitResult(clientTransactionId);
    }
    await createFailureJournalEntry(error);
    throw error;
  }
}
