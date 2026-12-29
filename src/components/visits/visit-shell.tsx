'use client';

import { VisitForm } from '@/components/forms/visit-form';
import { useAuthQuery, useVendorsQuery } from '@/lib/hooks/queries';
import { useSearchParams } from 'next/navigation';
import { getSafeReturnTo } from '@/lib/navigation/vendorNavigation';

export function VisitShell() {
  const searchParams = useSearchParams();
  const initialVendorId = searchParams.get('vendorId') || undefined;
  const requestedReturnTo = searchParams.get('returnTo');
  const returnTo = requestedReturnTo ? getSafeReturnTo(requestedReturnTo, '/visits') : undefined;
  const { data: vendors, isLoading, isError } = useVendorsQuery({ status: 'active' });
  const auth = useAuthQuery();

  if (isLoading || auth.isLoading) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-6 text-slate-600 shadow-soft">
        Loading vendor list…
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-rose-700 shadow-soft">
        Unable to load vendors. Please refresh.
      </div>
    );
  }

  const visibleVendors = auth.data?.role === 'agent'
    ? (vendors ?? []).filter((vendor) => !vendor.sales_rep_id || vendor.sales_rep_id === auth.data?.sales_rep_id)
    : (vendors ?? []);

  return <VisitForm vendors={visibleVendors} initialVendorId={initialVendorId} returnTo={returnTo} />;
}
