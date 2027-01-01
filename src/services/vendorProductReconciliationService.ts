import type { PoolConnection } from 'mysql2/promise';
import { ProductFinancialTrackingRepository } from '@/repositories/ProductFinancialTrackingRepository';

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
    `SELECT vi.product_id, p.product_name, vi.total_stock_received, vi.average_unit_value
       FROM vendor_inventory vi LEFT JOIN products p ON p.product_id=vi.product_id
      WHERE vi.vendor_id=?`, [vendorId],
  );
  const [visitRows] = await connection.query<any[]>(
    `SELECT vl.product_id,
            COALESCE(SUM(CASE WHEN vl.is_reversed=0 AND vl.stock_added>0 THEN vl.stock_added ELSE 0 END),0) AS visit_supplied_quantity,
            COALESCE(SUM(CASE WHEN vl.is_reversed=0 AND vl.stock_added>0 AND vl.unit_price>0 THEN vl.stock_added * vl.unit_price ELSE 0 END),0) AS visit_supplied_value,
            COALESCE(SUM(CASE WHEN vl.is_reversed=0 AND NOT EXISTS (
              SELECT 1 FROM vendor_reconciliation_adjustments a
               WHERE a.operation_id LIKE CONCAT('HISTORICAL_PRODUCT_PAYMENT:', vl.visit_id, ':%')
                 AND a.correction_type='correction'
                 AND NOT EXISTS (SELECT 1 FROM vendor_reconciliation_adjustments reversal WHERE reversal.reversal_of_id=a.adjustment_id)
            ) THEN vl.cash_collected ELSE 0 END),0) AS legacy_cash_received
       FROM visit_logs vl WHERE vl.vendor_id=? AND vl.product_id IS NOT NULL GROUP BY vl.product_id`, [vendorId],
  );
  const visitByProduct = new Map(visitRows.map((row) => [String(row.product_id), row]));
  const [movementRows] = await connection.query<any[]>(
    `SELECT asm.product_id,
            COALESCE(SUM(CASE WHEN asm.movement_type='retrieval' THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0) AS retrieval_value,
            COALESCE(SUM(CASE WHEN asm.movement_type='transfer' AND asm.source_vendor_id=? THEN asm.quantity * COALESCE(asm.unit_value,0) ELSE 0 END),0) AS transfer_out_value
       FROM admin_stock_movements asm
      WHERE (asm.source_vendor_id=? OR asm.destination_vendor_id=?)
        AND NOT EXISTS (SELECT 1 FROM admin_stock_retrieval_reversals rr WHERE rr.original_admin_stock_movement_id=asm.admin_stock_movement_id)
      GROUP BY asm.product_id`, [vendorId, vendorId, vendorId],
  );
  const movementByProduct = new Map(movementRows.map((row) => [String(row.product_id), row]));
  const products = new Map<string, EffectiveProductBalance>();
  for (const inventory of inventoryRows) {
    const productId = String(inventory.product_id);
    if (trackedIds.has(productId)) continue;
    const visit = visitByProduct.get(productId) ?? {};
    const movement = movementByProduct.get(productId) ?? {};
    const receivedQuantity = Math.max(Number(inventory.total_stock_received ?? 0), Number(visit.visit_supplied_quantity ?? 0));
    const unitValue = Number(inventory.average_unit_value ?? 0);
    const suppliedValue = unitValue > 0 ? receivedQuantity * unitValue : Number(visit.visit_supplied_value ?? 0);
    if (receivedQuantity <= 0 || suppliedValue <= 0) continue;
    const outstanding = Math.max(0, suppliedValue - Number(visit.legacy_cash_received ?? 0) - Number(movement.retrieval_value ?? 0) - Number(movement.transfer_out_value ?? 0));
    products.set(productId, { product_id: productId, product_name: String(inventory.product_name ?? productId), outstanding_value: outstanding.toFixed(2), allocated_payments: Number(visit.legacy_cash_received ?? 0).toFixed(2), tracked_outstanding_value: '0.00', historical_adjustment_value: outstanding.toFixed(2) });
  }
  return [...products.values()];
}

export async function getEffectiveProductBalances(connection: PoolConnection, vendorId: string, trackedRows?: any[]): Promise<EffectiveProductBalance[]> {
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
  try {
    const [result] = await connection.query<any[]>(`
      SELECT a.product_id, p.product_name, COALESCE(SUM(a.adjustment_difference), 0) AS adjustment_value
      FROM vendor_reconciliation_adjustments a
      LEFT JOIN products p ON p.product_id = a.product_id
      WHERE a.vendor_id=? AND a.scope='product' AND a.field_name='outstanding_product_balance' AND a.product_id IS NOT NULL
      GROUP BY a.product_id, p.product_name`, [vendorId]);
    adjustments = result;
  } catch (error) {
    if (!String((error as { code?: string })?.code ?? '').includes('NO_SUCH_TABLE')) throw error;
  }
  for (const adjustment of adjustments) {
    const productId = String(adjustment.product_id);
    const existing = byProduct.get(productId) ?? {
      product_id: productId,
      product_name: String(adjustment.product_name ?? productId),
      outstanding_value: '0.00',
      allocated_payments: '0.00',
      tracked_outstanding_value: '0.00',
      historical_adjustment_value: '0.00',
    };
    const delta = Number(adjustment.adjustment_value ?? 0);
    existing.outstanding_value = (Number(existing.outstanding_value) + delta).toFixed(2);
    existing.historical_adjustment_value = (Number(existing.historical_adjustment_value) + delta).toFixed(2);
    byProduct.set(productId, existing);
  }
  try {
    const legacyRows = await historicalProducts(connection, vendorId, new Set(byProduct.keys()));
    for (const legacy of legacyRows) if (!byProduct.has(legacy.product_id)) byProduct.set(legacy.product_id, legacy);
  } catch (error) {
    if (!String((error as { code?: string })?.code ?? '').includes('NO_SUCH_TABLE')) throw error;
  }
  return [...byProduct.values()];
}

export function effectiveOutstandingTotal(rows: EffectiveProductBalance[]): number {
  return rows.reduce((total, row) => total + Number(row.outstanding_value ?? 0), 0);
}

export function unattributedHistoricalDebt(authoritativeBalance: unknown, rows: EffectiveProductBalance[]): string {
  const authoritative = Number(authoritativeBalance ?? 0);
  return Math.max(authoritative - effectiveOutstandingTotal(rows), 0).toFixed(2);
}
