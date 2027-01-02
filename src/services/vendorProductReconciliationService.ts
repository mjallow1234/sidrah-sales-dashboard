import type { PoolConnection } from 'mysql2/promise';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';
import { resolveHistoricalLineValuation } from '@/lib/reporting/historicalValuationPolicy.mjs';

export interface EffectiveProductBalance {
  product_id: string;
  product_name: string;
  outstanding_value: string;
  allocated_payments: string;
  tracked_outstanding_value: string;
  historical_adjustment_value: string;
}

async function historicalProducts(connection: PoolConnection, vendorId: string, trackedIds: Set<string>): Promise<EffectiveProductBalance[]> {
  const [inventoryRows] = await connection.query<any[]>(
    `SELECT vi.product_id, p.product_name, vi.total_stock_received,
            COALESCE(NULLIF(vi.average_unit_value, 0), p.default_unit_price) AS effective_unit_value
       FROM vendor_inventory vi
       LEFT JOIN products p ON p.product_id=vi.product_id
      WHERE vi.vendor_id=?`,
    [vendorId],
  );
  const [visitRows] = await connection.query<any[]>(
    `SELECT vl.product_id, p.product_name, p.default_unit_price,
            vl.stock_added, vl.expected_cash, vl.unit_price, vl.is_reversed,
            CASE WHEN vl.is_reversed=0 AND NOT EXISTS (
              SELECT 1 FROM vendor_reconciliation_adjustments a
               WHERE a.operation_id LIKE CONCAT('HISTORICAL_PRODUCT_PAYMENT:', vl.visit_id, ':%')
                 AND a.correction_type='correction'
                 AND NOT EXISTS (SELECT 1 FROM vendor_reconciliation_adjustments reversal WHERE reversal.reversal_of_id=a.adjustment_id)
            ) THEN vl.cash_collected ELSE 0 END AS legacy_cash_received
       FROM visit_logs vl LEFT JOIN products p ON p.product_id=vl.product_id
      WHERE vl.vendor_id=? AND vl.product_id IS NOT NULL`,
    [vendorId],
  );
  const visitByProduct = new Map<string, any>();
  for (const row of visitRows) {
    if (Number(row.is_reversed)) continue;
    const productId = String(row.product_id);
    const current = visitByProduct.get(productId) ?? { product_id: productId, product_name: row.product_name, default_unit_price: row.default_unit_price, visit_supplied_quantity: 0, visit_supplied_value: 0, legacy_cash_received: 0 };
    current.legacy_cash_received += Number(row.legacy_cash_received ?? 0);
    if (Number(row.stock_added ?? 0) <= 0) {
      visitByProduct.set(productId, current);
      continue;
    }
    const valuation = resolveHistoricalLineValuation({ quantity: Number(row.stock_added), explicitChargeableValue: row.expected_cash, unitPriceSnapshot: row.unit_price, catalogueUnitPrice: row.default_unit_price });
    current.visit_supplied_quantity += Number(row.stock_added);
    current.visit_supplied_value += valuation.chargeable_value == null ? 0 : Number(valuation.chargeable_value);
    visitByProduct.set(productId, current);
  }
  let movementRows: any[];
  try {
    [movementRows] = await connection.query<any[]>(
      `SELECT asm.product_id,
              COALESCE(SUM(CASE WHEN asm.movement_type='retrieval' THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0)
                - COALESCE((SELECT SUM(c.financial_difference) FROM historical_stock_movement_corrections c
                              WHERE c.original_movement_id IN (SELECT linked.admin_stock_movement_id FROM admin_stock_movements linked WHERE linked.product_id=asm.product_id AND linked.source_vendor_id=?)),0) AS retrieval_value,
              COALESCE(SUM(CASE WHEN asm.movement_type='transfer' AND asm.source_vendor_id=? THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0) AS transfer_out_value
         FROM admin_stock_movements asm
        WHERE (asm.source_vendor_id=? OR asm.destination_vendor_id=?)
          AND NOT EXISTS (SELECT 1 FROM admin_stock_retrieval_reversals rr WHERE rr.original_admin_stock_movement_id=asm.admin_stock_movement_id)
        GROUP BY asm.product_id`,
      [vendorId, vendorId, vendorId, vendorId],
    );
  } catch (error) {
    if (!String((error as { code?: string })?.code ?? '').includes('NO_SUCH_TABLE')) throw error;
    [movementRows] = await connection.query<any[]>(
      `SELECT asm.product_id,
              COALESCE(SUM(CASE WHEN asm.movement_type='retrieval' THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0) AS retrieval_value,
              COALESCE(SUM(CASE WHEN asm.movement_type='transfer' AND asm.source_vendor_id=? THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0) AS transfer_out_value
         FROM admin_stock_movements asm
        WHERE (asm.source_vendor_id=? OR asm.destination_vendor_id=?)
          AND NOT EXISTS (SELECT 1 FROM admin_stock_retrieval_reversals rr WHERE rr.original_admin_stock_movement_id=asm.admin_stock_movement_id)
        GROUP BY asm.product_id`,
      [vendorId, vendorId, vendorId],
    );
  }
  const movementByProduct = new Map(movementRows.map((row) => [String(row.product_id), row]));
  const products = new Map<string, EffectiveProductBalance>();
  const inventoryByProduct = new Map(inventoryRows.map((row) => [String(row.product_id), row]));
  const productIds = new Set([...inventoryByProduct.keys(), ...visitByProduct.keys()]);
  for (const productId of productIds) {
    if (trackedIds.has(productId)) continue;
    const inventory = inventoryByProduct.get(productId) ?? {};
    const visit = visitByProduct.get(productId) ?? {};
    const movement = movementByProduct.get(productId) ?? {};
    const receivedQuantity = Math.max(Number(inventory.total_stock_received ?? 0), Number(visit.visit_supplied_quantity ?? 0));
    const unitValue = Number(inventory.effective_unit_value ?? visit.default_unit_price ?? 0);
    const openingQuantity = Math.max(receivedQuantity - Number(visit.visit_supplied_quantity ?? 0), 0);
    const suppliedValue = Number(visit.visit_supplied_value ?? 0) + (unitValue > 0 ? openingQuantity * unitValue : 0);
    if (receivedQuantity <= 0 || suppliedValue <= 0) continue;
    const outstanding = Math.max(0, suppliedValue - Number(visit.legacy_cash_received ?? 0) - Number(movement.retrieval_value ?? 0) - Number(movement.transfer_out_value ?? 0));
    products.set(productId, {
      product_id: productId,
      product_name: String(inventory.product_name ?? visit.product_name ?? productId),
      outstanding_value: outstanding.toFixed(2),
      allocated_payments: Number(visit.legacy_cash_received ?? 0).toFixed(2),
      tracked_outstanding_value: '0.00',
      // Mark this as a historical source so the existing append-only
      // historical-payment path is used when a collection is recorded.
      historical_adjustment_value: outstanding.toFixed(2),
    });
  }
  return [...products.values()];
}

/**
 * Returns the same product-level outstanding view used by reconciliation:
 * tracked obligations plus the signed, append-only historical product
 * adjustments. Reversal rows are included naturally as compensating deltas.
 */
export async function getEffectiveProductBalances(
  connection: PoolConnection,
  vendorId: string,
  trackedRows?: any[],
  includeAdjustments = true,
): Promise<EffectiveProductBalance[]> {
  const rows = trackedRows ?? await new ProductFinancialTrackingRepository(connection).productSummary(vendorId);
  const byProduct = new Map<string, EffectiveProductBalance>();

  for (const row of rows) {
    const productId = String(row.product_id);
    byProduct.set(productId, {
      product_id: productId,
      product_name: String(row.product_name ?? productId),
      outstanding_value: Number(row.outstanding_value ?? 0).toFixed(2),
      allocated_payments: Number(row.allocated_payments ?? 0).toFixed(2),
      tracked_outstanding_value: Number(row.outstanding_value ?? 0).toFixed(2),
      historical_adjustment_value: '0.00',
    });
  }

  let adjustments: any[] = [];
  if (includeAdjustments) {
    try {
      const [rows] = await connection.query<any[]>(
        `SELECT a.product_id, p.product_name, COALESCE(SUM(a.adjustment_difference), 0) AS adjustment_value
         FROM vendor_reconciliation_adjustments a
         LEFT JOIN products p ON p.product_id = a.product_id
        WHERE a.vendor_id=? AND a.scope='product'
          AND a.field_name='outstanding_product_balance'
          AND a.product_id IS NOT NULL
        GROUP BY a.product_id, p.product_name`,
        [vendorId],
      );
      adjustments = rows;
    } catch (error) {
      if (!String((error as { code?: string })?.code ?? '').includes('NO_SUCH_TABLE')) throw error;
    }
  }

  for (const adjustment of adjustments) {
    const productId = String(adjustment.product_id);
    const adjustmentValue = Number(adjustment.adjustment_value ?? 0);
    const current = byProduct.get(productId) ?? {
      product_id: productId,
      product_name: String(adjustment.product_name ?? productId),
      outstanding_value: '0.00',
      allocated_payments: '0.00',
      tracked_outstanding_value: '0.00',
      historical_adjustment_value: '0.00',
    };
    const effective = Number(current.outstanding_value) + adjustmentValue;
    byProduct.set(productId, {
      ...current,
      outstanding_value: effective.toFixed(2),
      historical_adjustment_value: (Number(current.historical_adjustment_value) + adjustmentValue).toFixed(2),
    });
  }

  // Production may have valid legacy product balances while product tracking
  // is DISABLED. Tracked obligations remain authoritative where present; only
  // products without tracked rows use this read-only historical fallback.
  try {
    const legacyRows = await historicalProducts(connection, vendorId, new Set(byProduct.keys()));
    for (const legacy of legacyRows) if (!byProduct.has(legacy.product_id)) byProduct.set(legacy.product_id, legacy);
  } catch (error) {
    const code = String((error as { code?: string })?.code ?? '');
    if (!code.includes('NO_SUCH_TABLE')) throw error;
  }

  return [...byProduct.values()].sort((left, right) => left.product_name.localeCompare(right.product_name));
}

export function effectiveOutstandingTotal(rows: EffectiveProductBalance[]): number {
  return rows.reduce((sum, row) => sum + Number(row.outstanding_value ?? 0), 0);
}

export function unattributedHistoricalDebt(authoritativeBalance: unknown, rows: EffectiveProductBalance[]): string {
  if (authoritativeBalance === null || authoritativeBalance === undefined || authoritativeBalance === '') return '0.00';
  const difference = Number(authoritativeBalance) - effectiveOutstandingTotal(rows);
  return Math.max(0, difference).toFixed(2);
}
