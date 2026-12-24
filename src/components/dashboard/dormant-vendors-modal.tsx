'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePaginatedVendorsQuery, useProductsQuery, useSalesRepsQuery, useVendorActivityPreferencesQuery, useVendorActivityQuery, useSaveVendorActivityPreferencesMutation } from '@/lib/hooks/queries';
import { useVendorTypesQuery } from '@/lib/hooks/vendorManagementQueries';
import { VendorActivityFiltersPanel } from './vendor-activity-filters';
import { VendorActivityResults } from './vendor-activity-results';
import type { DormancyMode, VendorActivityFilters } from '@/lib/vendorActivityTypes';

const defaults: VendorActivityFilters = { mode: 'overall', thresholdDays: 14, productScope: 'vendor', balanceState: 'all', includeFreeStock: false, includeIncomingTransfers: false, sortBy: 'vendor_name', sortDirection: 'asc' };

export function DormantVendorsModal({ onClose, status }: { onClose: () => void; status?: 'active' | 'inactive' | 'dormant' | 'never_active' }) {
  const preferences = useVendorActivityPreferencesQuery();
  const savePreferences = useSaveVendorActivityPreferencesMutation();
  const [filters, setFilters] = useState<VendorActivityFilters>({ ...defaults, classification: status });
  const vendors = usePaginatedVendorsQuery({}, 1, 1000, true);
  const products = useProductsQuery(); const salesReps = useSalesRepsQuery(); const vendorTypes = useVendorTypesQuery(true);
  const locations = useMemo(() => Array.from(new Set((vendors.data?.data.items ?? []).map((vendor) => vendor.location).filter(Boolean))).sort(), [vendors.data]);
  const report = useVendorActivityQuery({ ...filters, page: 1, pageSize: 50 }, true);
  useEffect(() => { if (preferences.data) setFilters((current) => ({ ...current, mode: preferences.data.mode, thresholdDays: preferences.data.thresholdDays, includeFreeStock: preferences.data.includeFreeStock, includeIncomingTransfers: preferences.data.includeIncomingTransfers })); }, [preferences.data]);
  const update = (key: keyof VendorActivityFilters, value: any) => { const next = { ...filters, [key]: value }; setFilters(next); if (key === 'mode' || key === 'thresholdDays' || key === 'includeFreeStock' || key === 'includeIncomingTransfers') savePreferences.mutate({ mode: next.mode as DormancyMode, thresholdDays: next.thresholdDays, includeFreeStock: next.includeFreeStock, includeIncomingTransfers: next.includeIncomingTransfers }); };
  const clear = () => setFilters({ ...defaults, classification: status });
  const title = status ? status.replace('_', ' ') : 'Dormant vendors';
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/40 p-3 sm:items-center" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div role="dialog" aria-modal="true" aria-label={`${title} activity`} className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-3xl bg-white p-5 shadow-xl sm:p-6"><div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-sidrah-500">Vendor activity</p><h2 className="mt-1 text-xl font-semibold capitalize text-slate-950">{title} ({report.data?.totalCount ?? 0})</h2><p className="mt-2 text-sm text-slate-600">{filters.mode} inactivity · {filters.thresholdDays}+ calendar days · GMT</p></div><button type="button" onClick={onClose} className="rounded-full px-3 py-2 text-slate-500 hover:bg-slate-100" aria-label="Close vendor activity">×</button></div><div className="mt-5"><VendorActivityFiltersPanel filters={filters} onChange={update} onClear={clear} locations={locations} products={products.data ?? []} salesReps={salesReps.data ?? []} vendorTypes={vendorTypes.data ?? []} /></div><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">{Object.entries(report.data?.summary ?? { active: 0, dormant: 0, never_active: 0, inactive: 0, insufficient_data: 0 }).map(([key, value]) => <div key={key} className="rounded-2xl bg-slate-50 p-3"><p className="text-xs uppercase text-slate-500">{key.replace('_',' ')}</p><p className="mt-1 text-xl font-semibold">{value}</p></div>)}</div><div className="mt-5"><VendorActivityResults report={report.data} returnTo="/dashboard" /></div></div></div>;
}
