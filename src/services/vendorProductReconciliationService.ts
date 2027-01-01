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
  return [...byProduct.values()];
}

export function effectiveOutstandingTotal(rows: EffectiveProductBalance[]): number {
  return rows.reduce((total, row) => total + Number(row.outstanding_value ?? 0), 0);
}

export function unattributedHistoricalDebt(authoritativeBalance: unknown, rows: EffectiveProductBalance[]): string {
  const authoritative = Number(authoritativeBalance ?? 0);
  return Math.max(authoritative - effectiveOutstandingTotal(rows), 0).toFixed(2);
}
