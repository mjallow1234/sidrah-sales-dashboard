'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePaginatedVendorsQuery, useProductsQuery, useSalesRepsQuery, useVendorActivityPreferencesQuery, useVendorActivityQuery, useSaveVendorActivityPreferencesMutation } from '@/lib/hooks/queries';
import { useVendorTypesQuery } from '@/lib/hooks/vendorManagementQueries';
import { VendorActivityFiltersPanel } from '@/components/dashboard/vendor-activity-filters';
import { VendorActivityResults } from '@/components/dashboard/vendor-activity-results';
import type { VendorActivityFilters } from '@/lib/vendorActivityTypes';

const initial: VendorActivityFilters = { mode: 'overall', thresholdDays: 14, productScope: 'vendor', balanceState: 'all', includeFreeStock: false, includeIncomingTransfers: false, sortBy: 'vendor_name', sortDirection: 'asc' };

export default function VendorActivityPage() {
  const [filters, setFilters] = useState<VendorActivityFilters>(initial); const [page, setPage] = useState(1);
  const preferences = useVendorActivityPreferencesQuery(); const savePreferences = useSaveVendorActivityPreferencesMutation();
  useEffect(() => { if (preferences.data) setFilters((current) => ({ ...current, mode: preferences.data.mode, thresholdDays: preferences.data.thresholdDays, includeFreeStock: preferences.data.includeFreeStock, includeIncomingTransfers: preferences.data.includeIncomingTransfers })); }, [preferences.data]);
  const vendors = usePaginatedVendorsQuery({}, 1, 1000, true); const products = useProductsQuery(); const salesReps = useSalesRepsQuery(); const vendorTypes = useVendorTypesQuery(true);
  const locations = useMemo(() => Array.from(new Set((vendors.data?.data.items ?? []).map((vendor) => vendor.location).filter(Boolean))).sort(), [vendors.data]);
  const report = useVendorActivityQuery({ ...filters, page, pageSize: 25 }, true);
  const update = (key: keyof VendorActivityFilters, value: any) => { setPage(1); setFilters((current) => { const next = { ...current, [key]: value }; if (key === 'mode' || key === 'thresholdDays' || key === 'includeFreeStock' || key === 'includeIncomingTransfers') savePreferences.mutate({ mode: next.mode, thresholdDays: next.thresholdDays, includeFreeStock: next.includeFreeStock, includeIncomingTransfers: next.includeIncomingTransfers }); return next; }); };
  const clear = () => { setPage(1); setFilters(initial); };
  return <main className="px-4 py-8 sm:px-6 lg:px-8"><div className="mx-auto max-w-6xl space-y-6"><section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft"><p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Vendor monitoring</p><h1 className="mt-2 text-3xl font-semibold text-slate-950">Vendor Activity</h1><p className="mt-2 text-slate-600">Monitor supply inactivity, payment inactivity, balances and vendor classifications.</p></section><VendorActivityFiltersPanel filters={filters} onChange={update} onClear={clear} locations={locations} products={products.data ?? []} salesReps={salesReps.data ?? []} vendorTypes={vendorTypes.data ?? []} />{report.data ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{Object.entries(report.data.summary).map(([key, value]) => <div key={key} className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs uppercase text-slate-500">{key.replace('_',' ')}</p><p className="mt-1 text-2xl font-semibold">{value}</p></div>)}</div> : null}<VendorActivityResults report={report.data} returnTo="/vendor-activity" />{report.data && report.data.totalCount > report.data.pageSize ? <div className="flex items-center justify-between"><button type="button" disabled={page<=1} onClick={() => setPage((value) => value-1)} className="rounded-xl border px-4 py-2 disabled:opacity-40">Previous</button><span className="text-sm text-slate-600">Page {page} of {Math.ceil(report.data.totalCount/report.data.pageSize)}</span><button type="button" disabled={page>=Math.ceil(report.data.totalCount/report.data.pageSize)} onClick={() => setPage((value) => value+1)} className="rounded-xl border px-4 py-2 disabled:opacity-40">Next</button></div> : null}</div></main>;
}


