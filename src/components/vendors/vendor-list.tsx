'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { SearchBar } from '@/components/ui/search-bar';
import { useAuthQuery, useCorrectSecondaryIdsMutation, usePaginatedVendorsQuery, usePreviewSecondaryIdCorrectionsMutation, useSalesRepsQuery, useVendorStatisticsQuery } from '@/lib/hooks/queries';
import type { SecondaryIdCorrection } from '@/lib/api/vendors';
import type { Vendor } from '@/lib/types';
import { vendorHref } from '@/lib/navigation/vendorNavigation';
import { BulkVendorAssignment } from './bulk-vendor-assignment';
import { BulkVendorAccountability } from './bulk-vendor-accountability';
import { useAcquiredByAgentsQuery, useVendorTypesQuery } from '@/lib/hooks/vendorManagementQueries';
import { useVendorLocationConfigurationQuery } from '@/lib/hooks/vendorLocationOptionsQueries';
import { VendorFilterCards } from './vendor-filter-cards';
import { cleanPhoneDisplay } from '@/lib/phoneNormalization';

interface PaginatedResult<T> {
  status: string;
  data: {
    items: T[];
    totalCount: number;
    page: number;
    pageSize: number;
  };
}

const PAGE_SIZE = 50;

export function VendorList() {
  const { data: session } = useAuthQuery();
  const isAdmin = session?.role === 'admin' || session?.role === 'super_admin';
  const statistics = useVendorStatisticsQuery(isAdmin);
  const previewMutation = usePreviewSecondaryIdCorrectionsMutation();
  const correctMutation = useCorrectSecondaryIdsMutation();
  const salesRepsQuery = useSalesRepsQuery(isAdmin);
  const acquiredByQuery = useAcquiredByAgentsQuery(isAdmin);
  const vendorTypesQuery = useVendorTypesQuery(isAdmin);
  const locationConfigurationQuery = useVendorLocationConfigurationQuery(isAdmin);
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const [corrections, setCorrections] = useState<SecondaryIdCorrection[] | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamsString = searchParams.toString();
  const appliedSearch = searchParams.get('search') || '';
  const page = Math.max(1, Number(searchParams.get('page') || 1));
  const [searchInput, setSearchInput] = useState(appliedSearch);
  const returnTo = `${pathname}${searchParamsString ? `?${searchParamsString}` : ''}`;
  const scrollKey = `vendor-list-scroll:${returnTo}`;
  useEffect(() => {
    setSearchInput(appliedSearch);
  }, [appliedSearch]);
  useEffect(() => {
    if (searchInput === appliedSearch) return;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(searchParamsString);
      if (searchInput) params.set('search', searchInput); else params.delete('search');
      params.delete('page');
      const nextSearchParamsString = params.toString();
      if (nextSearchParamsString !== searchParamsString) {
        router.replace(nextSearchParamsString ? `${pathname}?${nextSearchParamsString}` : pathname, { scroll: false });
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [appliedSearch, pathname, router, searchInput, searchParamsString]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const saved = Number(window.sessionStorage.getItem(scrollKey));
      if (Number.isFinite(saved)) window.scrollTo({ top: saved, behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollKey]);

  const location = searchParams.get('location') || undefined;
  const salesRepId = searchParams.get('salesRepId') || undefined;
  const balance = searchParams.get('balance') || undefined;
  const statusFilter = searchParams.get('status') || undefined;
  const acquiredByFilter = searchParams.get('acquiredBy') || undefined;
  const vendorTypeFilter = searchParams.get('vendorTypeId') || undefined;
  const { data, isLoading, isError } = usePaginatedVendorsQuery({ search: appliedSearch, location, salesRepId, balance, status: statusFilter, acquiredBy: acquiredByFilter, vendorTypeId: vendorTypeFilter }, page, PAGE_SIZE);

  const vendors = useMemo(() => {
    if (!data?.data?.items) return [] as Vendor[];
    return data.data.items;
  }, [data]);

  const totalCount = data?.data?.totalCount ?? 0;
  const currentPage = data?.data?.page ?? page;
  const pageSize = data?.data?.pageSize ?? PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const handleSearchChange = (value: string) => {
    setSearchInput(value);
  };
  const changePage = (nextPage: number) => {
    const params = new URLSearchParams(searchParamsString);
    if (nextPage > 1) params.set('page', String(nextPage)); else params.delete('page');
    router.replace(params.toString() ? `${pathname}?${params.toString()}` : pathname, { scroll: false });
  };
  const changeStatus = (value: string) => {
    const params = new URLSearchParams(searchParamsString);
    if (value) params.set('status', value); else params.delete('status');
    params.delete('page');
    router.replace(params.toString() ? `${pathname}?${params.toString()}` : pathname, { scroll: false });
    setOpenFilter(null);
  };
  const changeFilter = (key: string, value: string) => {
    const params = new URLSearchParams(searchParamsString);
    if (value) params.set(key, value); else params.delete(key);
    params.delete('page');
    router.replace(params.toString() ? `${pathname}?${params.toString()}` : pathname, { scroll: false });
    setOpenFilter(null);
  };
  const resetFilters = () => {
    router.replace(pathname, { scroll: false });
    setSearchInput('');
    setOpenFilter(null);
  };

  const inspectSecondaryIds = () => previewMutation.mutate(undefined, { onSuccess: setCorrections });
  return (
    <div className="space-y-4">
      {isAdmin ? (
        <section aria-label="Vendor management actions" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">Administrator tools</p>
            <div className="flex flex-wrap gap-2"><BulkVendorAssignment /><BulkVendorAccountability /><button type="button" onClick={inspectSecondaryIds} disabled={previewMutation.isPending} className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-900 disabled:opacity-50">
              {previewMutation.isPending ? 'Checking secondary IDs…' : 'Correct Secondary IDs'}
            </button></div>
          </div>
          {previewMutation.isError ? <p role="alert" className="rounded-2xl bg-rose-50 p-3 text-sm text-rose-700">{previewMutation.error.message}</p> : null}
          {corrections ? <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
            <p className="font-semibold text-amber-950">{corrections.length ? `${corrections.length} secondary IDs need correction` : 'All secondary IDs match their current selections.'}</p>
            {corrections.length ? <>
              <div className="mt-3 max-h-[50vh] space-y-2 overflow-y-auto">{corrections.map((item) => <div key={item.vendor_id} className="rounded-xl bg-white/80 p-3 text-sm"><p className="font-semibold text-slate-900">{item.vendor_name} · {item.vendor_id}</p><p className="mt-1 text-slate-600">{item.acquired_by_name || 'Not specified'} · {item.current_secondary_vendor_id || 'No ID'} → {item.proposed_secondary_vendor_id}</p></div>)}</div>
              <button type="button" onClick={() => correctMutation.mutate(undefined, { onSuccess: () => setCorrections([]) })} disabled={correctMutation.isPending} className="mt-4 rounded-2xl bg-sidrah-500 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{correctMutation.isPending ? 'Correcting…' : 'Confirm Corrections'}</button>
              {correctMutation.isError ? <p role="alert" className="mt-2 text-sm text-rose-700">{correctMutation.error.message}</p> : null}
            </> : null}
          </div> : null}
        </section>
      ) : null}
      {isAdmin ? (
        <section aria-label="Vendor statistics" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Total Vendors', statistics.data?.total_vendors],
            ['Active Vendors', statistics.data?.active_vendors],
            ['Inactive Vendors', statistics.data?.inactive_vendors],
            ['Market Vendors', statistics.data?.market_vendors],
            ['Street Food Vendors', statistics.data?.street_food_vendors],
            ['Minimarkets', statistics.data?.minimarkets],
            ['Supermarkets', statistics.data?.supermarkets],
            ['Restaurants', statistics.data?.restaurants],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
              <p className="text-xs font-medium text-slate-500 sm:text-sm">{label}</p>
              <p className="mt-1 text-xl font-semibold text-slate-900 sm:text-2xl">{statistics.isLoading ? '—' : Number(value ?? 0).toLocaleString()}</p>
              {statistics.isError ? <p className="mt-1 text-xs text-rose-600">Unable to load</p> : null}
            </div>
          ))}
        </section>
      ) : null}
      <SearchBar value={searchInput} placeholder="Search by ID, name, phone, or location" onChange={(event) => handleSearchChange(event.target.value)} />
      {isAdmin ? <VendorFilterCards status={statusFilter} location={location} vendorTypeId={vendorTypeFilter} vendorTypeName={vendorTypesQuery.data?.find((item) => item.vendor_type_id === vendorTypeFilter)?.name} acquiredBy={acquiredByFilter} acquiredByName={acquiredByQuery.data?.find((item) => item.acquired_by_id === acquiredByFilter)?.name} salesRepId={salesRepId} salesRepName={salesRepsQuery.data?.find((item) => item.sales_rep_id === salesRepId)?.name} vendorTypes={(vendorTypesQuery.data ?? []).map((item) => ({ value: item.vendor_type_id, label: item.name }))} acquiredByOptions={(acquiredByQuery.data ?? []).map((item) => ({ value: item.acquired_by_id, label: item.name }))} salesRepOptions={(salesRepsQuery.data ?? []).map((item) => ({ value: item.sales_rep_id, label: item.name }))} locationOptions={[...(locationConfigurationQuery.data?.configured ?? []), ...(locationConfigurationQuery.data?.historical ?? [])].map((item) => ({ value: item, label: item }))} onChange={changeFilter} onReset={resetFilters} /> : null}
      {isLoading ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-4 text-slate-500">Loading vendors…</div>
      ) : isError ? (
        <div className="rounded-3xl border border-rose-200 bg-rose-50 p-4 text-rose-700">Unable to load vendors. Try again later.</div>
      ) : vendors.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-4 text-slate-500">No matching vendors found.</div>
      ) : (
        <div className="space-y-3">
          {vendors.map((vendor) => (
            <div key={vendor.vendor_id}>
              <Link
                href={vendorHref(vendor.vendor_id, returnTo)}
                onClick={() => window.sessionStorage.setItem(scrollKey, String(window.scrollY))}
                className="block rounded-3xl border border-slate-200 bg-white p-4 shadow-soft transition hover:border-sidrah-300"
              >
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold text-slate-900">{vendor.vendor_name ?? vendor.vendor_id}</p>
                    {vendor.secondary_vendor_id ? <p className="mt-1 text-sm font-medium text-sidrah-700">Vendor ID: {vendor.vendor_id} · Secondary ID: {vendor.secondary_vendor_id}</p> : null}
                    <p className="mt-1 text-sm text-slate-600">{vendor.location ?? ''}{vendor.location && vendor.phone ? ' • ' : ''}{vendor.phone ? cleanPhoneDisplay(vendor.phone) : ''}</p>
                    <p className="mt-1 text-sm text-slate-600">Acquired By: {vendor.acquired_by_name || 'Not specified'}</p>
                    <p className="mt-1 text-sm text-slate-600">Vendor Type: {vendor.vendor_type_name || 'Not specified'}</p>
                    <p className="mt-1 flex items-center gap-2 text-sm text-slate-600"><span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${vendor.status === 'inactive' ? 'bg-rose-500' : vendor.status === 'active' ? 'bg-emerald-500' : 'bg-amber-400'}`} />Status: {vendor.status_name || vendor.status}</p>
                    {isAdmin ? <p className="mt-1 text-sm text-slate-600">Created By: {vendor.created_by_name || vendor.created_by || 'Not recorded'} · Created On: {vendor.date_created || 'Not recorded'}</p> : null}
                    <p className="mt-1 text-xs text-slate-500">{vendor.location_latitude != null && vendor.location_longitude != null ? 'GPS location saved' : 'No GPS location'}</p>
                  </div>
                  <span className="rounded-full bg-sidrah-50 px-3 py-1 text-xs font-semibold text-sidrah-700">
                    {vendor.vendor_id}
                  </span>
                </div>
              </Link>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          className="inline-flex items-center justify-center rounded-3xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={currentPage <= 1}
          onClick={() => changePage(Math.max(1, currentPage - 1))}
        >
          Previous
        </button>
        <span className="text-sm text-slate-600">Page {currentPage} of {totalPages}</span>
        <button
          type="button"
          className="inline-flex items-center justify-center rounded-3xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={currentPage >= totalPages}
          onClick={() => changePage(Math.min(totalPages, currentPage + 1))}
        >
          Next
        </button>
      </div>
    </div>
  );
}
