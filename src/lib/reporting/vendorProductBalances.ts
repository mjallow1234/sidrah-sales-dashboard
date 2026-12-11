import type { Product, Transaction, VendorInventory } from '@/lib/types';

export interface VendorProductAccount {
  vendor_id: string;
  vendor_name: string;
  product_id: string;
  product_name: string | null;
  supplied_quantity: number;
  expected_cash: number;
  cash_received: number;
  balance_owed: number | null;
}

export function calculateVendorProductAccounts(
  transactions: Transaction[],
  inventories: VendorInventory[],
  products: Product[],
): VendorProductAccount[] {
  const prices = new Map(products.map((product) => [product.product_id, Number(product.default_unit_price ?? 0)]));
  const names = new Map(products.map((product) => [product.product_id, product.product_name]));
  const accounts = new Map<string, VendorProductAccount & { unresolved: boolean }>();
  const ensure = (vendorId: string, productId: string, vendorName?: string, productName?: string | null) => {
    const key = `${vendorId}::${productId}`;
    const existing = accounts.get(key);
    if (existing) return existing;
    const account = {
      vendor_id: vendorId,
      vendor_name: vendorName || vendorId,
      product_id: productId,
      product_name: names.get(productId) ?? productName ?? null,
      supplied_quantity: 0,
      expected_cash: 0,
      cash_received: 0,
      balance_owed: null,
      unresolved: false,
    };
    accounts.set(key, account);
    return account;
  };

  for (const transaction of transactions) {
    if (!transaction.product_id || transaction.is_reversed) continue;
    const account = ensure(transaction.vendor_id, transaction.product_id, transaction.vendor_name, transaction.product_name);
    const quantity = Number(transaction.stock_added ?? 0);
    const unitPrice = Number(transaction.unit_price ?? 0) || Number(prices.get(transaction.product_id) ?? 0);
    account.supplied_quantity += quantity;
    account.expected_cash += quantity > 0 && unitPrice > 0 ? quantity * unitPrice : 0;
    account.cash_received += Number(transaction.cash_collected ?? 0);
    if (quantity > 0 && unitPrice <= 0) account.unresolved = true;
  }

  for (const inventory of inventories) {
    const account = ensure(inventory.vendor_id, inventory.product_id);
    const totalReceived = Number(inventory.total_stock_received ?? 0);
    const transferIn = Number(inventory.transfer_in_quantity ?? 0);
    const openingQuantity = Math.max(totalReceived - account.supplied_quantity - transferIn, 0);
    const lifetimeReceived = Math.max(totalReceived - openingQuantity, 0);
    const extraQuantity = Math.max(lifetimeReceived - account.supplied_quantity, 0);
    const unitValue = Number(inventory.average_unit_value ?? 0) || Number(prices.get(inventory.product_id) ?? 0);
    account.supplied_quantity += extraQuantity;
    account.expected_cash += extraQuantity > 0 && unitValue > 0 ? extraQuantity * unitValue : 0;
    if (extraQuantity > 0 && unitValue <= 0) account.unresolved = true;
    const removedQuantity = Number(inventory.transfer_out_quantity ?? 0) + Number(inventory.retrieval_quantity ?? 0);
    account.expected_cash -= removedQuantity > 0 && unitValue > 0 ? removedQuantity * unitValue : 0;
    if (removedQuantity > 0 && unitValue <= 0) account.unresolved = true;
  }

  return Array.from(accounts.values()).map(({ unresolved, ...account }) => ({
    ...account,
    balance_owed: unresolved ? null : Math.max(account.expected_cash - account.cash_received, 0),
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
