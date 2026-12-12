'use client';

import { useState } from 'react';
import type { Vendor } from '@/lib/types';
import { useAccountabilityAgentsQuery, useBulkAssignAccountabilityMutation, usePaginatedVendorsQuery, useSalesRepsQuery } from '@/lib/hooks/queries';
import { useAcquiredByAgentsQuery, useVendorTypesQuery } from '@/lib/hooks/vendorManagementQueries';
import type { BulkAccountabilityVendor, BulkVendorAssignmentFilters } from '@/lib/api/vendors';

const PAGE_SIZE = 50;

export function BulkVendorAccountability() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<BulkVendorAssignmentFilters>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [target, setTarget] = useState('__unset__');
  const [preview, setPreview] = useState<BulkAccountabilityVendor[] | null>(null);
  const agents = useAccountabilityAgentsQuery(open).data ?? [];
  const reps = useSalesRepsQuery(open).data ?? [];
  const acquiredBy = useAcquiredByAgentsQuery(open).data ?? [];
  const vendorTypes = useVendorTypesQuery(open).data ?? [];
  const vendorsQuery = usePaginatedVendorsQuery({ location: filters.location, status: filters.status, search: filters.search, vendorTypeId: filters.vendor_type_id, acquiredBy: filters.acquired_by, salesRepId: filters.sales_rep_id }, page, PAGE_SIZE, open);
  const mutation = useBulkAssignAccountabilityMutation();
  const vendors: Vendor[] = vendorsQuery.data?.data?.items ?? [];
  const total = vendorsQuery.data?.data?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const selectedCount = selectAllMatching ? total : selected.size;
  const updateFilter = (key: keyof BulkVendorAssignmentFilters, value: string) => { setFilters((current) => ({ ...current, [key]: value || undefined })); setPage(1); setSelected(new Set()); setSelectAllMatching(false); setPreview(null); };
  const togglePage = () => { const ids = vendors.map((vendor) => vendor.vendor_id); const all = ids.length > 0 && ids.every((id) => selected.has(id)); setSelectAllMatching(false); setSelected((current) => { const next = new Set(current); ids.forEach((id) => all ? next.delete(id) : next.add(id)); return next; }); };
  const toggleVendor = (id: string) => { setSelectAllMatching(false); setSelected((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next; }); };
  const payload = { vendor_ids: [...selected], select_all_matching: selectAllMatching, filters, agent_user_id: target === '__unset__' ? null : target };
  const previewAssignment = async () => { if (target === '__unset__') return; setPreview(await mutation.mutateAsync({ ...payload, preview: true })); };
  const confirmAssignment = async () => { if (target === '__unset__') return; await mutation.mutateAsync(payload); setPreview(null); setSelected(new Set()); setSelectAllMatching(false); setTarget('__unset__'); setOpen(false); };
  const targetName = target === '' ? 'No accountable agent' : agents.find((agent) => agent.user_id === target)?.name || 'the selected agent';

  return <>
    <button type="button" onClick={() => setOpen(true)} className="rounded-2xl border border-sidrah-200 bg-white px-4 py-3 text-sm font-semibold text-sidrah-700">Bulk Accountable Agent</button>
    {open ? <div role="dialog" aria-modal="true" aria-label="Bulk accountable agent assignment" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"><div className="max-h-[92vh] w-full max-w-3xl space-y-4 overflow-y-auto rounded-3xl bg-white p-5 shadow-xl">
      <div className="flex items-center justify-between gap-3"><div><h2 className="text-lg font-semibold text-slate-900">Bulk Accountable Agent</h2><p className="text-sm text-slate-600">Choose matching vendors and update accountability only.</p></div><button type="button" onClick={() => setOpen(false)} className="rounded-xl border border-slate-200 px-3 py-2 text-sm">Close</button></div>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm text-slate-700">Location<input value={filters.location ?? ''} onChange={(e) => updateFilter('location', e.target.value)} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2" /></label><label className="text-sm text-slate-700">Vendor type<select value={filters.vendor_type_id ?? ''} onChange={(e) => updateFilter('vendor_type_id', e.target.value)} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2"><option value="">All types</option>{vendorTypes.map((item) => <option key={item.vendor_type_id} value={item.vendor_type_id}>{item.name}</option>)}</select></label><label className="text-sm text-slate-700">Status<select value={filters.status ?? ''} onChange={(e) => updateFilter('status', e.target.value)} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2"><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label><label className="text-sm text-slate-700">Acquired By<select value={filters.acquired_by ?? ''} onChange={(e) => updateFilter('acquired_by', e.target.value)} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2"><option value="">All Acquired By</option>{acquiredBy.map((item) => <option key={item.acquired_by_id} value={item.acquired_by_id}>{item.name}</option>)}</select></label><label className="text-sm text-slate-700">Assigned sales agent<select value={filters.sales_rep_id ?? ''} onChange={(e) => updateFilter('sales_rep_id', e.target.value)} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2"><option value="">All agents</option>{reps.map((item) => <option key={item.sales_rep_id} value={item.sales_rep_id}>{item.name}</option>)}</select></label></div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-slate-100 py-3"><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={vendors.length > 0 && vendors.every((vendor) => selected.has(vendor.vendor_id))} onChange={togglePage} /> Select current page</label><span className="text-sm text-slate-600">{selectedCount} selected of {total}</span></div>
      {vendors.length > 0 && vendors.every((vendor) => selected.has(vendor.vendor_id)) && total > vendors.length && !selectAllMatching ? <button type="button" onClick={() => setSelectAllMatching(true)} className="text-sm font-semibold text-sidrah-700">Select all {total} matching vendors across pagination</button> : null}
      <div className="max-h-[32vh] space-y-2 overflow-y-auto">{vendors.map((vendor) => <label key={vendor.vendor_id} className="flex items-start gap-3 rounded-2xl border border-slate-100 p-3"><input type="checkbox" checked={selected.has(vendor.vendor_id) || selectAllMatching} onChange={() => toggleVendor(vendor.vendor_id)} className="mt-1" /><span className="text-sm"><strong>{vendor.vendor_name}</strong> · {vendor.vendor_id}<br /><span className="text-slate-500">{vendor.location || 'No location'} · {vendor.sales_rep_id || 'Unassigned'}</span></span></label>)}</div>
      <div className="flex items-end gap-3"><label className="flex-1 text-sm font-semibold text-slate-700">Accountable agent<select value={target} onChange={(e) => { setTarget(e.target.value); setPreview(null); }} className="mt-1 w-full rounded-2xl border border-slate-200 px-3 py-2"><option value="__unset__">Select an action</option><option value="">Remove accountability assignment</option>{agents.map((agent) => <option key={agent.user_id} value={agent.user_id}>{agent.name}</option>)}</select></label><button type="button" onClick={previewAssignment} disabled={!selectedCount || target === '__unset__' || mutation.isPending} className="rounded-2xl bg-sidrah-500 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">Preview</button></div>
      {preview ? <div className="space-y-3 rounded-2xl border border-sidrah-200 bg-sidrah-50 p-4"><p className="font-semibold text-slate-900">Confirm {preview.length} vendor{preview.length === 1 ? '' : 's'} → {targetName}?</p><div className="max-h-[24vh] space-y-1 overflow-y-auto text-sm">{preview.map((item) => <p key={item.vendor_id}>{item.vendor_name} · {item.vendor_id} <span className="text-slate-500">({item.previous_accountable_agent_name || 'Unassigned'} → {item.new_accountable_agent_name || 'Unassigned'})</span></p>)}</div><button type="button" onClick={confirmAssignment} disabled={mutation.isPending} className="rounded-2xl bg-sidrah-500 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{mutation.isPending ? 'Updating…' : 'Confirm Assignment'}</button></div> : null}
      {mutation.isError ? <p role="alert" className="text-sm text-rose-700">{mutation.error.message}</p> : null}
      <div className="flex items-center justify-between text-sm"><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)} className="rounded-xl border border-slate-200 px-3 py-2 disabled:opacity-50">Previous</button><span>Page {page} of {totalPages}</span><button type="button" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)} className="rounded-xl border border-slate-200 px-3 py-2 disabled:opacity-50">Next</button></div>
    </div></div> : null}
  </>;
}
