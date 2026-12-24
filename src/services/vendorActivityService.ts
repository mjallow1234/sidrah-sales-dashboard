import { getPool } from '@/lib/db';
import type { SessionVerificationResult } from '@/lib/session';
import { VendorActivityRepository } from '@/repositories/VendorActivityRepository';
import type { DormancyMode, VendorActivityFilters, VendorActivityPreferences } from '@/lib/vendorActivityTypes';

const thresholds = new Set([7, 14, 30, 60, 90]);
const modes = new Set<DormancyMode>(['stock', 'payment', 'overall']);

export function normalizeVendorActivityFilters(input: Record<string, unknown>): VendorActivityFilters {
  const mode = modes.has(input.mode as DormancyMode) ? input.mode as DormancyMode : 'overall';
  const threshold = Number(input.thresholdDays ?? 14);
  const thresholdDays = Number.isInteger(threshold) && threshold > 0 && threshold <= 3660 ? threshold : 14;
  const balanceState = ['all', 'owing', 'paid', 'credit', 'range'].includes(String(input.balanceState)) ? String(input.balanceState) as VendorActivityFilters['balanceState'] : 'all';
  const sortBy = ['vendor_name', 'last_supply_date', 'last_payment_date', 'days_dormant', 'balance_owed', 'classification', 'registration_age_days'].includes(String(input.sortBy)) ? String(input.sortBy) as VendorActivityFilters['sortBy'] : 'vendor_name';
  const numberOrUndefined = (value: unknown) => value === undefined || value === '' || value === null ? undefined : Number.isFinite(Number(value)) ? Number(value) : undefined;
  return {
    mode, thresholdDays, classification: ['active', 'dormant', 'never_active', 'inactive'].includes(String(input.classification)) ? String(input.classification) as VendorActivityFilters['classification'] : undefined,
    registrationMinDays: numberOrUndefined(input.registrationMinDays), registrationMaxDays: numberOrUndefined(input.registrationMaxDays),
    salesRepId: String(input.salesRepId ?? '').trim() || undefined, vendorTypeId: String(input.vendorTypeId ?? '').trim() || undefined,
    productId: String(input.productId ?? '').trim() || undefined, productScope: input.productScope === 'product' ? 'product' : 'vendor',
    balanceState, balanceMin: numberOrUndefined(input.balanceMin), balanceMax: numberOrUndefined(input.balanceMax),
    location: String(input.location ?? '').trim() || undefined, lastCashFrom: String(input.lastCashFrom ?? '').trim() || undefined, lastCashTo: String(input.lastCashTo ?? '').trim() || undefined,
    lastSupplyFrom: String(input.lastSupplyFrom ?? '').trim() || undefined, lastSupplyTo: String(input.lastSupplyTo ?? '').trim() || undefined,
    includeFreeStock: input.includeFreeStock === true || input.includeFreeStock === 'true', includeIncomingTransfers: input.includeIncomingTransfers === true || input.includeIncomingTransfers === 'true',
    search: String(input.search ?? '').trim() || undefined, sortBy, sortDirection: input.sortDirection === 'desc' ? 'desc' : 'asc',
  };
}

export async function getVendorActivityReport(filters: VendorActivityFilters, session: SessionVerificationResult, page = 1, pageSize = 25) {
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const safeSize = Number.isInteger(pageSize) ? Math.min(Math.max(pageSize, 1), 100) : 25;
  return new VendorActivityRepository().report(filters, session, safePage, safeSize);
}

export async function getVendorActivityPreferences(userId: string): Promise<VendorActivityPreferences> {
  const [rows] = await getPool().query<any[]>('SELECT mode, threshold_days, include_free_stock, include_incoming_transfers FROM user_vendor_activity_preferences WHERE user_id=? LIMIT 1', [userId]);
  const row = rows[0];
  return { mode: row?.mode === 'stock' || row?.mode === 'payment' ? row.mode : 'overall', thresholdDays: Number(row?.threshold_days ?? 14), includeFreeStock: Boolean(row?.include_free_stock), includeIncomingTransfers: Boolean(row?.include_incoming_transfers) };
}

export async function saveVendorActivityPreferences(userId: string, input: Partial<VendorActivityPreferences>) {
  const current = await getVendorActivityPreferences(userId);
  const next: VendorActivityPreferences = { mode: input.mode === 'stock' || input.mode === 'payment' || input.mode === 'overall' ? input.mode : current.mode, thresholdDays: Number.isInteger(input.thresholdDays) && Number(input.thresholdDays) > 0 ? Number(input.thresholdDays) : current.thresholdDays, includeFreeStock: input.includeFreeStock ?? current.includeFreeStock, includeIncomingTransfers: input.includeIncomingTransfers ?? current.includeIncomingTransfers };
  await getPool().execute(`INSERT INTO user_vendor_activity_preferences (user_id,mode,threshold_days,include_free_stock,include_incoming_transfers) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE mode=VALUES(mode),threshold_days=VALUES(threshold_days),include_free_stock=VALUES(include_free_stock),include_incoming_transfers=VALUES(include_incoming_transfers),updated_at=CURRENT_TIMESTAMP`, [userId, next.mode, next.thresholdDays, next.includeFreeStock, next.includeIncomingTransfers]);
  return next;
}

export { thresholds };


