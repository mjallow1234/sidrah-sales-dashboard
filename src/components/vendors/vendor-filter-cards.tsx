'use client';

import { useState } from 'react';

type Option = { value: string; label: string };

interface Props {
  status?: string;
  location?: string;
  vendorTypeId?: string;
  vendorTypeName?: string;
  acquiredBy?: string;
  acquiredByName?: string;
  salesRepId?: string;
  salesRepName?: string;
  vendorTypes: Option[];
  acquiredByOptions: Option[];
  salesRepOptions: Option[];
  locationOptions: Option[];
  onChange: (key: string, value: string) => void;
  onReset: () => void;
}

export function VendorFilterCards(props: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const filters = [
    { key: 'status', name: 'Status', value: props.status, label: props.status ? `${props.status[0].toUpperCase()}${props.status.slice(1)}` : 'All', options: [{ value: '', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }] },
    { key: 'location', name: 'Location', value: props.location, label: props.location || 'All locations', options: [{ value: '', label: 'All locations' }, ...props.locationOptions] },
    { key: 'vendorTypeId', name: 'Vendor Type', value: props.vendorTypeId, label: props.vendorTypeName || 'All types', options: [{ value: '', label: 'All types' }, ...props.vendorTypes] },
    { key: 'acquiredBy', name: 'Acquired By', value: props.acquiredBy, label: props.acquiredByName || 'All', options: [{ value: '', label: 'All' }, ...props.acquiredByOptions] },
    { key: 'salesRepId', name: 'Assigned Sales Agent', value: props.salesRepId, label: props.salesRepName || 'All agents', options: [{ value: '', label: 'All agents' }, ...props.salesRepOptions] },
  ];
  return <div className="space-y-3"><div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{filters.map((filter) => <div key={filter.key} className="relative"><button type="button" onClick={() => setOpen(open === filter.key ? null : filter.key)} className={`w-full rounded-2xl border p-3 text-left shadow-sm transition ${filter.value ? 'border-sidrah-400 bg-sidrah-50' : 'border-slate-200 bg-white hover:border-sidrah-300'}`}><span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">{filter.name}</span><span className="mt-1 block truncate text-sm font-semibold text-slate-900">{filter.label}</span></button>{open === filter.key ? <div className="absolute left-0 top-full z-20 mt-2 max-h-72 w-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">{filter.key === 'location' ? <input autoFocus list="vendor-filter-location-options" value={props.location ?? ''} onChange={(event) => props.onChange('location', event.target.value)} placeholder="Search locations" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none" /> : null}<datalist id="vendor-filter-location-options">{props.locationOptions.map((option) => <option key={option.value} value={option.label} />)}</datalist>{filter.options.map((option) => <button type="button" key={option.value} onClick={() => { props.onChange(filter.key, option.value); setOpen(null); }} className="w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50">{option.label}</button>)}</div> : null}</div>)}</div><div className="flex justify-end"><button type="button" onClick={() => { props.onReset(); setOpen(null); }} className="text-sm font-semibold text-slate-600 hover:text-sidrah-700">Reset Filters</button></div></div>;
}
