import type { Product, Transaction, VendorInventory } from '@/lib/types';
import { resolveHistoricalLineValuation } from './historicalValuationPolicy.mjs';

export interface VendorProductAccount {
  vendor_id: string;
  vendor_name: string;
  product_id: string;
  product_name: string | null;
  supplied_quantity: number;
  expected_cash: number;
  cash_received: number;
  balance_owed: number | null;
  historical_supplied_quantity?: number;
  historical_supplied_value?: number | null;
  unresolved?: boolean;
  unresolved_quantity?: number;
  verified_balance_owed?: number;
  valuation_reason?: string;
  visit_supplied_quantity?: number;
  opening_inventory_quantity?: number;
  current_recorded_stock?: number | null;
  current_stock_status?: 'confirmed' | 'reconstructed' | 'unavailable';
}

export interface VisitStockSnapshot {
  timestamp: string;
  opening: number;
  added: number;
  sold: number;
  closing: number;
}

export function resolveRecordedStockFromSnapshots(snapshots: VisitStockSnapshot[]): { quantity: number | null; status: 'reconstructed' | 'unavailable' } {
  const ordered = [...snapshots].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  let reliable = ordered.length > 0;
  for (let index = 0; index < ordered.length && reliable; index += 1) {
    const snapshot = ordered[index];
    reliable = Number.isFinite(snapshot.opening)
      && Number.isFinite(snapshot.added)
      && Number.isFinite(snapshot.sold)
      && Number.isFinite(snapshot.closing)
      && snapshot.opening + snapshot.added - snapshot.sold === snapshot.closing;
    if (reliable && index > 0) reliable = ordered[index - 1].closing === snapshot.opening;
  }
  return reliable
    ? { quantity: ordered[ordered.length - 1].closing, status: 'reconstructed' }
    : { quantity: null, status: 'unavailable' };
}

export function mergeCompleteTrackedProductAccounts(
  legacyAccounts: VendorProductAccount[],
  trackedRows: Array<Record<string, any>>,
  trackingReconciles: boolean,
): VendorProductAccount[] {
  if (!trackingReconciles || trackedRows.length === 0) return legacyAccounts;
  const trackedByProduct = new Map(trackedRows.map((row) => [String(row.product_id), row]));
  if (legacyAccounts.some((account) => !trackedByProduct.has(account.product_id))) return legacyAccounts;

  const trackedAccounts = trackedRows.map((row) => ({
    vendor_id: legacyAccounts[0]?.vendor_id ?? '',
    vendor_name: legacyAccounts[0]?.vendor_name ?? '',
    product_id: String(row.product_id),
    product_name: row.product_name ?? null,
    supplied_quantity: Number(row.net_chargeable_quantity ?? 0) + Number(row.net_free_quantity ?? 0),
    expected_cash: Number(row.net_chargeable_value ?? row.supplied_value ?? 0),
    cash_received: Number(row.allocated_payments ?? 0),
    balance_owed: row.outstanding_value == null ? null : Number(row.outstanding_value),
    visit_supplied_quantity: legacyAccounts.find((account) => account.product_id === String(row.product_id))?.visit_supplied_quantity ?? 0,
    opening_inventory_quantity: legacyAccounts.find((account) => account.product_id === String(row.product_id))?.opening_inventory_quantity ?? 0,
    current_recorded_stock: legacyAccounts.find((account) => account.product_id === String(row.product_id))?.current_recorded_stock ?? null,
    current_stock_status: legacyAccounts.find((account) => account.product_id === String(row.product_id))?.current_stock_status ?? 'unavailable',
  }));
  const trackedIds = new Set(trackedAccounts.map((account) => account.product_id));
  return [...trackedAccounts, ...legacyAccounts.filter((account) => !trackedIds.has(account.product_id))];
}

export function applyVendorProductAdjustments(
  accounts: VendorProductAccount[],
  adjustments: Array<{ product_id?: string | null; field_name: string; adjustment_difference: string | number }>,
  productNames: Map<string, string> = new Map(),
): VendorProductAccount[] {
  const byProduct = new Map(accounts.map((account) => [account.product_id, { ...account }]));
  for (const adjustment of adjustments) {
    if (!adjustment.product_id) continue;
    const productId = String(adjustment.product_id);
    const account = byProduct.get(productId) ?? {
      vendor_id: '', vendor_name: '', product_id: productId, product_name: productNames.get(productId) ?? null,
      supplied_quantity: 0, expected_cash: 0, cash_received: 0, balance_owed: null, unresolved: true, unresolved_quantity: 0,
    };
    const delta = Number(adjustment.adjustment_difference ?? 0);
    if (adjustment.field_name === 'supplied_quantity' || adjustment.field_name === 'attributable_stock_quantity') account.supplied_quantity += delta;
    if (adjustment.field_name === 'expected_cash' || adjustment.field_name === 'unresolved_historical_valuation') account.expected_cash += delta;
    if (adjustment.field_name === 'product_cash_received') account.cash_received += delta;
    if (adjustment.field_name === 'outstanding_product_balance') {
      account.balance_owed = (account.balance_owed ?? account.expected_cash - account.cash_received) + delta;
      account.verified_balance_owed = (account.verified_balance_owed ?? account.expected_cash - account.cash_received) + delta;
    }
    if (adjustment.field_name === 'unresolved_historical_quantity') account.unresolved_quantity = Math.max(0, Number(account.unresolved_quantity ?? 0) + delta);
    account.verified_balance_owed ??= account.expected_cash - account.cash_received;
    if (adjustment.field_name !== 'outstanding_product_balance') account.verified_balance_owed = account.expected_cash - account.cash_received;
    account.unresolved = Boolean(account.unresolved) && Number(account.unresolved_quantity ?? 0) > 0;
    if (!account.unresolved && account.balance_owed === null) account.balance_owed = account.verified_balance_owed;
    byProduct.set(productId, account);
  }
  return Array.from(byProduct.values());
}

export function transactionSuppliedQuantity(transaction: Transaction): number {
  if (transaction.restock_lines && transaction.restock_lines.length > 0) {
    return transaction.restock_lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
  }
  return Number(transaction.stock_added ?? 0);
}

export function calculateVendorProductAccounts(
  transactions: Transaction[],
  inventories: VendorInventory[],
  products: Product[],
): VendorProductAccount[] {
  const names = new Map(products.map((product) => [product.product_id, product.product_name]));
  const prices = new Map(products.map((product) => [product.product_id, Number(product.default_unit_price ?? 0)]));
  const accounts = new Map<string, VendorProductAccount & { unresolved: boolean }>();
  const visitStockSnapshots = new Map<string, VisitStockSnapshot[]>();
  const ensure = (vendorId: string, productId: string, vendorName?: string, productName?: string | null) => {
    const key = `${vendorId}::${productId}`;
    const existing = accounts.get(key);
    if (existing) return existing;
    const account: VendorProductAccount & { unresolved: boolean } = {
      vendor_id: vendorId,
      vendor_name: vendorName || vendorId,
      product_id: productId,
      product_name: names.get(productId) ?? productName ?? null,
      supplied_quantity: 0,
      expected_cash: 0,
      cash_received: 0,
      balance_owed: null,
      historical_supplied_quantity: 0,
      historical_supplied_value: 0,
      unresolved: false,
      unresolved_quantity: 0,
      visit_supplied_quantity: 0,
      opening_inventory_quantity: 0,
      current_recorded_stock: null,
      current_stock_status: 'unavailable',
    };
    accounts.set(key, account);
    return account;
  };

  for (const transaction of transactions) {
    if (!transaction.product_id || transaction.is_reversed) continue;
    const lines = transaction.restock_lines && transaction.restock_lines.length > 0
      ? transaction.restock_lines
      : [{
        product_id: transaction.product_id,
        product_name: transaction.product_name,
        quantity: Number(transaction.stock_added ?? 0),
        free_quantity: 0,
        // An explicit visit expected_cash is a historical snapshot. A current
        // catalogue price is not a historical valuation and must never be
        // substituted here.
        chargeable_value: String(transaction.expected_cash_exact ?? ''),
        unit_price: String(transaction.unit_price ?? ''),
      }];
    for (const line of lines) {
      const account = ensure(transaction.vendor_id, line.product_id, transaction.vendor_name, line.product_name);
      const quantity = Number(line.quantity ?? 0);
      const resolved = resolveHistoricalLineValuation({
        quantity,
        explicitChargeableValue: line.chargeable_value,
        unitPriceSnapshot: line.unit_price,
        catalogueUnitPrice: prices.get(line.product_id) ?? 0,
        explicitFreeQuantity: line.free_quantity,
      });
      const unitPrice = Number(line.unit_price ?? 0);
      const isExplicitFreeStock = resolved.status === 'free';
      const chargeableValue = resolved.chargeable_value == null ? 0 : Number(resolved.chargeable_value);
      account.supplied_quantity += quantity;
      account.visit_supplied_quantity = (account.visit_supplied_quantity ?? 0) + quantity;
      if (line.product_id === transaction.product_id) {
        const snapshotKey = `${transaction.vendor_id}::${line.product_id}`;
        const snapshots = visitStockSnapshots.get(snapshotKey) ?? [];
        snapshots.push({
          timestamp: transaction.timestamp ?? transaction.date ?? '',
          opening: Number(transaction.opening_stock ?? 0),
          added: Number(transaction.stock_added ?? 0),
          sold: Number(transaction.stock_sold ?? 0),
          closing: Number(transaction.closing_stock ?? 0),
        });
        visitStockSnapshots.set(snapshotKey, snapshots);
      }
      account.expected_cash += chargeableValue;
    account.historical_supplied_quantity = (account.historical_supplied_quantity ?? 0) + quantity;
    account.historical_supplied_value = (account.historical_supplied_value ?? 0) + chargeableValue;
    if (quantity > 0 && chargeableValue <= 0 && unitPrice <= 0 && !isExplicitFreeStock) {
      account.unresolved = true;
      account.unresolved_quantity = (account.unresolved_quantity ?? 0) + quantity;
      account.valuation_reason = resolved.reason === 'missing_product_price'
        ? 'Historical price unavailable because the corresponding product record has no positive default price.'
        : 'Historical valuation is unavailable.';
    }
    }
    if (transaction.payment_allocations && transaction.payment_allocations.length > 0) {
      for (const allocation of transaction.payment_allocations) {
        ensure(transaction.vendor_id, allocation.product_id, transaction.vendor_name).cash_received += Number(allocation.amount || 0);
      }
    } else if (!transaction.payment_source_recorded) {
      ensure(transaction.vendor_id, transaction.product_id, transaction.vendor_name, transaction.product_name).cash_received += Number(transaction.cash_collected ?? 0);
    }
  }

  for (const inventory of inventories) {
    const account = ensure(inventory.vendor_id, inventory.product_id);
    const totalReceived = Number(inventory.total_stock_received ?? 0);
    const transferIn = Number(inventory.transfer_in_quantity ?? 0);
    const openingQuantity = Math.max(totalReceived - account.supplied_quantity - transferIn, 0);
    const lifetimeReceived = Math.max(totalReceived - openingQuantity, 0);
    const extraQuantity = Math.max(lifetimeReceived - account.supplied_quantity, 0);
    // Opening-only inventory has no visit snapshot. Under the approved stable
    // product-price policy, a zero stored inventory valuation is resolved from
    // the immutable product price when the product is reliably identified.
    const unitValue = Number(inventory.average_unit_value ?? 0) > 0
      ? Number(inventory.average_unit_value)
      : (prices.get(inventory.product_id) ?? 0);
    const openingValue = openingQuantity > 0 && unitValue > 0 ? openingQuantity * unitValue : 0;
    account.supplied_quantity += openingQuantity + extraQuantity;
    account.opening_inventory_quantity = (account.opening_inventory_quantity ?? 0) + openingQuantity;
    account.current_recorded_stock = Number(inventory.current_stock ?? 0);
    account.current_stock_status = 'confirmed';
    account.expected_cash += openingValue + (extraQuantity > 0 && unitValue > 0 ? extraQuantity * unitValue : 0);
    account.historical_supplied_quantity = Math.max(account.historical_supplied_quantity ?? 0, totalReceived);
    account.historical_supplied_value = unitValue > 0
      ? Math.max(account.historical_supplied_value ?? 0, totalReceived * unitValue)
      : account.historical_supplied_value;
    if (openingQuantity > 0 && unitValue <= 0 || extraQuantity > 0 && unitValue <= 0) {
      account.unresolved = true;
      account.unresolved_quantity = (account.unresolved_quantity ?? 0) + openingQuantity + extraQuantity;
    }
    const removedQuantity = Number(inventory.transfer_out_quantity ?? 0) + Number(inventory.retrieval_quantity ?? 0);
    // Product Summary represents the current attributable product account, so
    // remove stock movements from both its quantity and monetary obligation.
    // retrieval_quantity is already signed by /api/vendorinventory, which
    // means a compensating reversal restores the original quantity/value.
    account.supplied_quantity -= removedQuantity;
    account.expected_cash -= removedQuantity > 0 && unitValue > 0 ? removedQuantity * unitValue : 0;
    // Retrieval changes the net retained account; it does not erase the
    // historical supply record.
    account.historical_supplied_quantity = Math.max(account.historical_supplied_quantity ?? 0, account.supplied_quantity + removedQuantity, totalReceived);
    if (unitValue > 0) account.historical_supplied_value = Math.max(account.historical_supplied_value ?? 0, totalReceived * unitValue);
    if (removedQuantity > 0 && unitValue <= 0) {
      account.unresolved = true;
      account.unresolved_quantity = (account.unresolved_quantity ?? 0) + removedQuantity;
    }
  }

  // A missing vendor_inventory row is not automatically zero. Reconstruct
  // current recorded stock only when all active visit snapshots for that
  // product are internally consistent and form a continuous sequence.
  // This is reporting evidence only; operational stock mutations continue to
  // require a persisted inventory row.
  for (const account of accounts.values()) {
    if (account.current_recorded_stock != null) continue;
    const resolution = resolveRecordedStockFromSnapshots(visitStockSnapshots.get(`${account.vendor_id}::${account.product_id}`) ?? []);
    account.current_recorded_stock = resolution.quantity;
    account.current_stock_status = resolution.status;
  }

  return Array.from(accounts.values()).map(({ unresolved, ...account }) => ({
    ...account,
    unresolved,
    balance_owed: unresolved ? null : account.expected_cash - account.cash_received,
    verified_balance_owed: account.expected_cash - account.cash_received,
  }));
}

export function aggregateVendorProductAccounts(accounts: VendorProductAccount[]) {
  const products = new Map<string, { product_id: string; product_name: string; balance: number | null; vendors: Array<{ vendor_id: string; vendor_name: string; balance: number }> }>();
  for (const account of accounts) {
    const product = products.get(account.product_id) ?? { product_id: account.product_id, product_name: account.product_name ?? account.product_id, balance: 0, vendors: [] };
    if (account.balance_owed === null) {
      product.balance = null;
    } else if (product.balance !== null) {
      product.balance += account.balance_owed;
    }
    if (account.balance_owed !== null && account.balance_owed > 0.005) {
      product.vendors.push({ vendor_id: account.vendor_id, vendor_name: account.vendor_name, balance: account.balance_owed });
    }
    products.set(account.product_id, product);
  }
  return Array.from(products.values())
    .map((product) => ({ ...product, vendors: product.vendors.sort((left, right) => right.balance - left.balance || left.vendor_name.localeCompare(right.vendor_name)) }))
    .sort((left, right) => (right.balance ?? -1) - (left.balance ?? -1) || left.product_name.localeCompare(right.product_name));
}
