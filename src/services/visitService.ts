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
import { isAgentRole, isAdminOrSupervisorRole } from '@/lib/authorization';
import { multiplyDecimalByInteger } from '@/lib/reporting/financialDecimal.mjs';
import { nonNegativeInteger, nonNegativeMoney, requiredText } from '@/lib/visitSupplyInput.mjs';
import { lockReturnableSourceGate, recordVisitObligations } from '@/services/returnableItemsService';
import { assertAgentCanOperateVendor } from '@/services/vendorAccess';
import { captureProductObligation, recordProductPayment } from '@/services/productFinancialTrackingService';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';
import { resolveCurrentAccountableAgent } from '@/services/vendorAccountabilityAssignment';
import { applyHistoricalProductPayment } from '@/services/vendorReconciliationService';
import { getEffectiveProductBalances } from '@/services/vendorProductReconciliationService';

export interface CreateVisitPayload {
  vendor_id: string;
  product_id?: string | null;
  sales_rep_id?: string | null;
  stock_sold?: number;
  stock_added: number;
  cash_collected: number;
  cash_collector_user_id?: string | null;
  cash_collection_date?: string | null;
  restock_date?: string | null;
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
  free_stock_quantity?: number | string;
  free_stock_reason?: string;
  free_stock_authorized?: boolean;
  payment_allocations?: Array<{ product_id: string; amount: number | string }>;
  restock_products?: Array<{ product_id: string; quantity: number | string; free_quantity?: number | string; free_reason?: string; cash_collected?: number | string }>;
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

async function resolveAccountableAgent(connection: any, vendorId: string): Promise<string | null> {
  return resolveCurrentAccountableAgent(connection, vendorId);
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

async function applyAdditionalRestockLine(
  connection: any,
  inventoryRepo: InventoryRepository,
  vendorInventoryRepo: VendorInventoryRepository,
  vendorId: string,
  productId: string,
  quantity: number,
  unitPrice: number,
  nowDate: string,
  nowDateTime: string,
): Promise<void> {
  const [inventoryRows] = await connection.execute(
    'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId],
  );
  const inventory = inventoryRows[0] ?? await inventoryRepo.create({
    inventory_id: generateId('I'), vendor_id: vendorId, product_id: productId,
    total_stock_supplied: 0, total_stock_sold: 0, current_stock: 0,
    date_created: nowDate, last_updated: nowDateTime,
  });
  await inventoryRepo.update(inventory.inventory_id, {
    total_stock_supplied: Number(inventory.total_stock_supplied) + quantity,
    current_stock: Number(inventory.current_stock) + quantity,
  });

  const [vendorInventoryRows] = await connection.execute(
    'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
    [vendorId, productId],
  );
  const vendorInventory = vendorInventoryRows[0] ?? await vendorInventoryRepo.create({
    vendor_inventory_id: generateId('VI'), vendor_id: vendorId, product_id: productId,
    current_stock: 0, total_stock_received: 0, total_stock_sold: 0,
    average_unit_value: 0, created_at: nowDate, updated_at: nowDateTime,
  });
  await vendorInventoryRepo.update(vendorInventory.vendor_inventory_id, {
    current_stock: Number(vendorInventory.current_stock) + quantity,
    total_stock_received: Number(vendorInventory.total_stock_received) + quantity,
    average_unit_value: computeWeightedAverageUnitValue(Number(vendorInventory.current_stock), Number(vendorInventory.average_unit_value) || 0, quantity, unitPrice),
  });
}

export async function createVisit(payload: CreateVisitPayload): Promise<VisitResult> {
  const vendorId = requiredText(payload.vendor_id, 'vendor_id');
  const requestedProductId = typeof payload.product_id === 'string' ? payload.product_id.trim() : '';
  const rawSalesRepId = payload.sales_rep_id;
  if (rawSalesRepId !== undefined && rawSalesRepId !== null && typeof rawSalesRepId !== 'string') {
    throw new HttpError(400, 'sales_rep_id must be a valid sales representative ID or be omitted.');
  }
  const salesRepIdValue = typeof rawSalesRepId === 'string' ? rawSalesRepId.trim() : '';
  if (isAgentRole(payload.actor_role) && !salesRepIdValue) {
    throw new HttpError(400, 'sales_rep_id is required for agents.');
  }
  let salesRepId = salesRepIdValue || null;
  const paymentMethod = requiredText(payload.payment_method, 'payment_method');

  // Stock Sold is no longer part of the operational model; any client-supplied value is ignored.
  const stockSold = 0;
  let stockAdded = nonNegativeInteger(payload.stock_added, 'stock_added');
  let freeStockQuantity = payload.free_stock_quantity === undefined ? 0 : nonNegativeInteger(payload.free_stock_quantity, 'free_stock_quantity');
  if (freeStockQuantity > stockAdded) throw new HttpError(400, 'free_stock_quantity cannot exceed stock_added.');
  const cashCollectedDecimal = nonNegativeMoney(payload.cash_collected, 'cash_collected');
  const cashCollected = Number(cashCollectedDecimal);
  const cashCollectorUserId = typeof payload.cash_collector_user_id === 'string' ? payload.cash_collector_user_id.trim() : '';
  if (cashCollected > 0 && !cashCollectorUserId) throw new HttpError(400, 'A cash collector is required when cash is collected.');
  if (cashCollected > 0 && isAgentRole(payload.actor_role) && cashCollectorUserId !== payload.actor_user_id) {
    throw new HttpError(403, 'Agents may only record cash collected by themselves.');
  }
  if (payload.payment_allocations !== undefined && !Array.isArray(payload.payment_allocations)) {
    throw new HttpError(400, 'payment_allocations must be an array.');
  }
  if (payload.restock_products !== undefined && !Array.isArray(payload.restock_products)) {
    throw new HttpError(400, 'restock_products must be an array.');
  }
  const restockProducts = (payload.restock_products ?? []).map((line) => ({
    product_id: requiredText(line.product_id, 'restock_products.product_id'),
    quantity: nonNegativeInteger(line.quantity, 'restock_products.quantity'),
    free_quantity: line.free_quantity === undefined ? 0 : nonNegativeInteger(line.free_quantity, 'restock_products.free_quantity'),
    free_reason: line.free_reason?.trim() ?? '',
    cash_collected: line.cash_collected === undefined ? '0.00' : nonNegativeMoney(line.cash_collected, 'restock_products.cash_collected'),
  })).filter((line) => line.quantity > 0);
  if (new Set(restockProducts.map((line) => line.product_id)).size !== restockProducts.length) {
    throw new HttpError(400, 'Each product may appear only once in a restock visit.');
  }
  if (restockProducts.some((line) => line.free_quantity > line.quantity)) {
    throw new HttpError(400, 'Free quantity cannot exceed the restock quantity.');
  }
  const productId = requestedProductId || restockProducts[0]?.product_id || null;
  const primaryRestockLine = restockProducts.find((line) => line.product_id === productId);
  if (restockProducts.length > 0) {
    stockAdded = primaryRestockLine?.quantity ?? 0;
    freeStockQuantity = primaryRestockLine?.free_quantity ?? 0;
  }
  const totalRestockQuantity = restockProducts.length > 0
    ? restockProducts.reduce((sum, line) => sum + line.quantity, 0)
    : stockAdded;
  if (cashCollected <= 0 && totalRestockQuantity <= 0) {
    throw new HttpError(400, 'Add a restock quantity or record a cash collection before submitting.');
  }

  const clientTransactionId = validateClientTransactionId(payload.client_transaction_id);
  const paymentReference = payload.payment_reference ? String(payload.payment_reference) : '';
  const notes = payload.notes ? String(payload.notes) : '';
  const latitude = payload.latitude ?? null;
  const longitude = payload.longitude ?? null;
  const actor = payload.actor_role ? String(payload.actor_role) : undefined;

  let now = new Date();
  let nowDate = getDateString(now);
  const cashCollectionDate = cashCollected > 0
    ? validateDateOnly(payload.cash_collection_date ?? '', 'cash_collection_date')
    : null;
  const restockDate = totalRestockQuantity > 0
    ? validateDateOnly(payload.restock_date ?? '', 'restock_date')
    : null;
  if (cashCollectionDate && cashCollectionDate > nowDate) throw new HttpError(400, 'cash_collection_date cannot be in the future.');
  if (restockDate && restockDate > nowDate) throw new HttpError(400, 'restock_date cannot be in the future.');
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
    const trackingMode = await new ProductFinancialTrackingRepository(connection).getTrackingMode(true);
    if (cashCollected > 0) {
      const [collectorRows] = await connection.execute<any[]>(
        `SELECT user_id, role FROM app_users WHERE user_id = :user_id AND status = 'active' LIMIT 1`,
        { user_id: cashCollectorUserId },
      );
      const collector = collectorRows[0];
      if (!collector || !['agent', 'delivery', 'foreman', 'supervisor', 'admin', 'super_admin'].includes(String(collector.role))) {
        throw new HttpError(400, 'The selected cash collector is not an active authorized user.');
      }
    }
    const hasFreeStock = freeStockQuantity > 0 || restockProducts.some((line) => line.free_quantity > 0);
    if (hasFreeStock && trackingMode !== 'CAPTURING') throw new HttpError(400, 'Free stock requires active product tracking.');
    if (hasFreeStock && !isAdminOrSupervisorRole(payload.actor_role)) throw new HttpError(400, 'Only an administrator or supervisor can record free stock.');
    const primaryFreeStockReason = primaryRestockLine?.free_reason || payload.free_stock_reason?.trim() || '';
    const primaryFreeStockAuthorized = Boolean(payload.free_stock_authorized || primaryRestockLine?.free_quantity);
    if (freeStockQuantity > 0 && (!primaryFreeStockAuthorized || !primaryFreeStockReason)) throw new HttpError(400, 'A documented reason is required for the selected product\'s free stock.');
    if (restockProducts.some((line) => line.free_quantity > 0 && !line.free_reason)) throw new HttpError(400, 'Each free-stock line requires a documented reason.');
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
        const inventoryRows = productId ? await freshInventoryRepo.search({ vendor_id: vendorId, product_id: productId }) : [];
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
    if (!salesRepId && vendorRows[0].sales_rep_id) salesRepId = String(vendorRows[0].sales_rep_id);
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
    if (productId && productRows.length === 0) {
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
    const unitPriceSnapshot = String(productRows[0]?.default_unit_price ?? '0.00');
    const unitPrice = Number(unitPriceSnapshot) || 0;
    const restockPrices = new Map<string, string>();
    if (productId) restockPrices.set(productId, unitPriceSnapshot);
    for (const line of restockProducts) {
      if (restockPrices.has(line.product_id)) continue;
      const [rows] = (await connection.execute(
        'SELECT product_id, default_unit_price FROM products WHERE product_id = ? AND active = 1 FOR UPDATE',
        [line.product_id],
      )) as [Array<{ product_id: string; default_unit_price: string }>, unknown];
      if (rows.length === 0) throw new HttpError(400, `Invalid restock product ${line.product_id}.`);
      restockPrices.set(line.product_id, String(rows[0].default_unit_price ?? '0.00'));
    }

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

    let inventoryRow: Inventory | null = null;
    let vendorInventoryRow: VendorInventory | null = null;
    let openingStock = 0;
    let updatedInventory: Inventory | null = null;
    let updatedVendorInventory: VendorInventory | null = null;
    if (totalRestockQuantity > 0 && productId) {
      const [inventoryRows] = (await connection.execute(
        'SELECT * FROM inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
        [vendorId, productId]
      )) as [Inventory[], unknown];
      inventoryRow = inventoryRows.length > 0 ? inventoryRows[0] : null;
      openingStock = inventoryRow ? Number(inventoryRow.current_stock) || 0 : 0;
      const [vendorInventoryRows] = (await connection.execute(
        'SELECT * FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE',
        [vendorId, productId]
      )) as [VendorInventory[], unknown];
      vendorInventoryRow = vendorInventoryRows.length > 0 ? vendorInventoryRows[0] : null;
      if (!vendorInventoryRow) {
        vendorInventoryRow = await vendorInventoryRepo.create({
          vendor_inventory_id: generateId('VI'), vendor_id: vendorId, product_id: productId,
          current_stock: openingStock, total_stock_received: 0, total_stock_sold: 0,
          created_at: nowDate, updated_at: nowDateTime,
        });
      }
      if (!inventoryRow) {
        inventoryRow = await inventoryRepo.create({
          inventory_id: generateId('I'), vendor_id: vendorId, product_id: productId,
          total_stock_supplied: 0, total_stock_sold: 0, current_stock: 0,
          date_created: nowDate, last_updated: nowDateTime,
        });
      }
    }

    // A visit no longer creates debt from a reported sale. If stock is added during
    // a visit, that is a supply event and creates obligation the same way /supply does.
    const chargeableQuantity = stockAdded - freeStockQuantity;
    const visitExpectedCashSnapshot = multiplyDecimalByInteger(unitPriceSnapshot, chargeableQuantity);
    const addedStockValue = Number(visitExpectedCashSnapshot);
    const additionalRestockLines = restockProducts.filter((line) => line.product_id !== productId);
    const additionalRestockValue = additionalRestockLines.reduce((sum, line) => {
      const price = restockPrices.get(line.product_id) ?? '0.00';
      return sum + Number(multiplyDecimalByInteger(price, line.quantity - line.free_quantity));
    }, 0);
    const totalAddedStockValue = addedStockValue + additionalRestockValue;
    const closingStock = openingStock - stockSold + stockAdded;

    const [balanceRows] = (await connection.execute(
      'SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE',
      [vendorId]
    )) as [VendorBalance[], unknown];
    const balanceRow = balanceRows.length > 0 ? balanceRows[0] : null;
    // Include this visit's new chargeable supply before allocating its cash.
    // Otherwise a combined restock/payment can appear to have more tracked
    // obligations than authoritative debt and be rejected before commit.
    const authoritativeBalanceBeforePayment = balanceRow
      ? (Number(balanceRow.balance_owed) + totalAddedStockValue).toFixed(2)
      : totalAddedStockValue > 0 ? totalAddedStockValue.toFixed(2) : null;
    const effectiveProductBalances = await getEffectiveProductBalances(connection, vendorId);
    const selectedEffectiveProduct = productId
      ? effectiveProductBalances.find((row) => row.product_id === productId)
      : null;
    const chargeableRestockLines = restockProducts
      .map((line) => ({ ...line, chargeableQuantity: Math.max(0, line.quantity - line.free_quantity) }))
      .filter((line) => line.chargeableQuantity > 0);
    const hasProjectedChargeableRestock = chargeableRestockLines.length > 0;
    if (cashCollected > 0 && productId && (!selectedEffectiveProduct || Number(selectedEffectiveProduct.outstanding_value) <= 0) && !hasProjectedChargeableRestock) {
      throw new HttpError(400, 'Cash collection requires a verified positive outstanding balance for the selected product.');
    }
    const historicalProductOnly = Boolean(
      cashCollected > 0 && selectedEffectiveProduct
        && Number(selectedEffectiveProduct.outstanding_value) > 0
        && Number(selectedEffectiveProduct.tracked_outstanding_value) <= 0
        && Number(selectedEffectiveProduct.historical_adjustment_value) > 0
        && !hasProjectedChargeableRestock,
    );
    const restockCashTotal = chargeableRestockLines.reduce((sum, line) => sum + Number(line.cash_collected), 0);
    let additionalRestockCash = Math.max(0, cashCollected - restockCashTotal);
    const automaticRestockAllocations = chargeableRestockLines.map((line) => {
      const chargeableValue = Number(multiplyDecimalByInteger(restockPrices.get(line.product_id) ?? '0.00', line.chargeableQuantity));
      const requestedCash = Math.min(chargeableValue, Number(line.cash_collected));
      return {
        productId: line.product_id,
        amount: requestedCash.toFixed(2),
      };
    }).filter((allocation) => Number(allocation.amount) > 0);
    if (additionalRestockCash > 0 && productId) {
      const selectedAllocation = automaticRestockAllocations.find((allocation) => allocation.productId === productId);
      if (selectedAllocation) {
        selectedAllocation.amount = (Number(selectedAllocation.amount) + additionalRestockCash).toFixed(2);
      } else {
        automaticRestockAllocations.push({ productId, amount: additionalRestockCash.toFixed(2) });
      }
      additionalRestockCash = 0;
    }
    if (additionalRestockCash > 0) {
      for (const line of chargeableRestockLines) {
        if (additionalRestockCash <= 0) break;
        const chargeableValue = Number(multiplyDecimalByInteger(restockPrices.get(line.product_id) ?? '0.00', line.chargeableQuantity));
        const existingAllocation = automaticRestockAllocations.find((allocation) => allocation.productId === line.product_id);
        const existingAmount = Number(existingAllocation?.amount ?? 0);
        const additionalCash = Math.min(Math.max(0, chargeableValue - existingAmount), additionalRestockCash);
        if (additionalCash <= 0) continue;
        if (existingAllocation) existingAllocation.amount = (existingAmount + additionalCash).toFixed(2);
        else automaticRestockAllocations.push({ productId: line.product_id, amount: additionalCash.toFixed(2) });
        additionalRestockCash = Math.max(0, additionalRestockCash - additionalCash);
      }
    }

    if (totalRestockQuantity > 0 && inventoryRow && vendorInventoryRow) {
      await createJournalEntry('inventory_update', 'pending', false);
      updatedInventory = await inventoryRepo.update(inventoryRow.inventory_id, {
        total_stock_supplied: Number(inventoryRow.total_stock_supplied) + stockAdded,
        total_stock_sold: Number(inventoryRow.total_stock_sold) + stockSold,
        current_stock: closingStock,
      });
      await journalRepo.create({ transaction_id: transactionId, timestamp: nowDateTime, endpoint: '/visit', stage: 'inventory_update', status: 'success', payload: { ...payload, client_transaction_id: clientTransactionId }, completed: false, actor, error_message: null, duration_ms: 0 });
      await createJournalEntry('vendor_inventory_update', 'pending', false);
      const newAverageUnitValue = computeWeightedAverageUnitValue(Number(vendorInventoryRow.current_stock), Number(vendorInventoryRow.average_unit_value) || 0, stockAdded, unitPrice);
      updatedVendorInventory = await vendorInventoryRepo.update(vendorInventoryRow.vendor_inventory_id, {
        current_stock: Number(vendorInventoryRow.current_stock) + stockAdded - stockSold,
        total_stock_received: Number(vendorInventoryRow.total_stock_received) + stockAdded,
        total_stock_sold: Number(vendorInventoryRow.total_stock_sold) + stockSold,
        average_unit_value: newAverageUnitValue,
      });
      await journalRepo.create({ transaction_id: transactionId, timestamp: nowDateTime, endpoint: '/visit', stage: 'vendor_inventory_update', status: 'success', payload: { ...payload, client_transaction_id: clientTransactionId }, completed: false, actor, error_message: null, duration_ms: 0 });
    }

    for (const line of additionalRestockLines) {
      await applyAdditionalRestockLine(
        connection,
        inventoryRepo,
        vendorInventoryRepo,
        vendorId,
        line.product_id,
        line.quantity,
        Number(restockPrices.get(line.product_id) ?? 0),
        nowDate,
        nowDateTime,
      );
    }

    await createJournalEntry('balance_update', 'pending', false);
    let updatedVendorBalance: VendorBalance;
    if (!balanceRow) {
      updatedVendorBalance = await vendorBalanceRepo.create({
        vendor_id: vendorId,
        total_expected_cash: totalAddedStockValue,
        cash_collected: cashCollected,
        balance_owed: totalAddedStockValue - cashCollected,
        date_created: nowDate,
        last_updated: nowDateTime,
      });
    } else {
      updatedVendorBalance = await vendorBalanceRepo.update(vendorId, {
        total_expected_cash: Number(balanceRow.total_expected_cash) + totalAddedStockValue,
        cash_collected: Number(balanceRow.cash_collected) + cashCollected,
        balance_owed:
          Number(balanceRow.total_expected_cash) + totalAddedStockValue -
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
      date: restockDate ?? nowDate,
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
    const accountableAgentUserId = await resolveAccountableAgent(connection, vendorId);
    if (totalRestockQuantity > 0 && productId) {
      await recordVisitObligations(connection, {
        visitId, vendorId, productId, quantity: stockAdded,
        occurredAt: nowDateTime, actorUserId: payload.actor_user_id ?? null,
      });
      await captureProductObligation(connection, {
        operationId: `PRODUCT_OBLIGATION_VISIT_${visitId}`,
        sourceType: 'visit', sourceVisitId: visitId,
        sourceReference: freeStockQuantity > 0 ? `free_stock:${primaryFreeStockReason}` : null,
        vendorId, productId, suppliedQuantity: stockAdded, freeQuantity: freeStockQuantity,
        unitPrice: unitPriceSnapshot, suppliedAt: nowDateTime, accountableAgentUserId,
        createdBy: payload.actor_user_id ?? null,
        freeStockReason: freeStockQuantity > 0 ? primaryFreeStockReason : null,
        freeStockAuthorized: freeStockQuantity > 0 ? primaryFreeStockAuthorized : false,
      });
    }
    for (const line of additionalRestockLines) {
      await captureProductObligation(connection, {
        operationId: `PRODUCT_OBLIGATION_VISIT_${visitId}:${line.product_id}`,
        sourceType: 'visit',
        sourceVisitId: visitId,
        sourceReference: line.free_quantity > 0 ? `free_stock:${line.free_reason}` : null,
        vendorId,
        productId: line.product_id,
        suppliedQuantity: line.quantity,
        freeQuantity: line.free_quantity,
        unitPrice: restockPrices.get(line.product_id) ?? '0.00',
        suppliedAt: nowDateTime,
        accountableAgentUserId,
        createdBy: payload.actor_user_id ?? null,
        freeStockReason: line.free_reason || null,
        freeStockAuthorized: line.free_quantity > 0,
      });
    }
    if (cashCollected > 0) {
      const historicalPayment = historicalProductOnly
        ? await applyHistoricalProductPayment(connection, {
          vendorId,
          productId: productId!,
          amount: cashCollectedDecimal,
          operationId: `HISTORICAL_PRODUCT_PAYMENT:${visitId}`,
          actorUserId: payload.actor_user_id ?? 'SYSTEM',
        })
        : { applied: '0.00' };
      if (historicalProductOnly) {
        const remainingAmount = Number((cashCollected - Number(historicalPayment.applied)).toFixed(2));
        if (remainingAmount > 0) {
          const remainingAllocations = payload.payment_allocations?.map((allocation) => ({
            productId: requiredText(allocation.product_id, 'payment_allocations.product_id'),
            amount: Math.max(0, Number(nonNegativeMoney(allocation.amount, 'payment_allocations.amount')) - (allocation.product_id === productId ? Number(historicalPayment.applied) : 0)).toFixed(2),
          })).filter((allocation) => Number(allocation.amount) > 0);
          await recordProductPayment(connection, {
            operationId: `PRODUCT_PAYMENT_VISIT_${visitId}:EXCESS`, sourceVisitId: visitId, vendorId,
            amount: remainingAmount.toFixed(2), selectedProductId: productId, paymentMethod, paymentReference,
            paidAt: nowDateTime, accountableAgentUserId, createdBy: payload.actor_user_id ?? null,
            allocations: remainingAllocations,
            automaticAllocations: (remainingAllocations?.length ?? 0) === 0 ? automaticRestockAllocations : undefined,
            authoritativeBalanceBeforePayment,
          });
        }
      } else await recordProductPayment(connection, {
        operationId: `PRODUCT_PAYMENT_VISIT_${visitId}`,
        sourceVisitId: visitId,
        vendorId,
        amount: cashCollectedDecimal,
        selectedProductId: productId,
        paymentMethod,
        paymentReference,
        paidAt: nowDateTime,
        accountableAgentUserId,
        createdBy: payload.actor_user_id ?? null,
        allocations: payload.payment_allocations?.map((allocation) => ({
          productId: requiredText(allocation.product_id, 'payment_allocations.product_id'),
          amount: nonNegativeMoney(allocation.amount, 'payment_allocations.amount'),
        })),
        automaticAllocations: payload.payment_allocations?.length ? undefined : automaticRestockAllocations,
        authoritativeBalanceBeforePayment,
      });
      void historicalPayment;
    }
    if (cashCollected > 0 && payload.actor_user_id) {
      await new AgentAccountabilityRepository(connection).createVisitCollection({
        operation_id: `AAC_VISIT_${visitId}`,
        visit_id: visitId,
        vendor_id: vendorId,
        amount: cashCollected,
        payment_method: paymentMethod,
        collector_user_id: cashCollectorUserId,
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
