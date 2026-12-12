'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { NotificationBanner } from '@/components/ui/notification';
import { useCreateVendorMutation, useSalesRepsQuery, useUpdateVendorMutation } from '@/lib/hooks/queries';
import { useAppUsersQuery } from '@/lib/hooks/userQueries';
import { useAcquiredByAgentsQuery, useVendorStatusesQuery, useVendorTypesQuery } from '@/lib/hooks/vendorManagementQueries';
import { useVendorLocationConfigurationQuery } from '@/lib/hooks/vendorLocationOptionsQueries';
import type { SalesRep, Vendor } from '@/lib/types';
import { DEFAULT_PHONE_COUNTRY, formatPhoneInput, getPhoneCountries, getPhoneInputDigits, getPhonePlaceholder, isValidPhoneNumber, normalizePhoneToE164 } from '@/lib/phoneNormalization';
import type { CountryCode } from 'libphonenumber-js';

const vendorSchema = z.object({
  vendor_name: z.string().min(1, 'Vendor name is required'),
  phone: z.string().min(1, 'Phone is required'),
  location: z.string().min(1, 'Location is required'),
  sales_rep_id: z.string().optional(),
  acquired_by: z.string().optional(),
  vendor_type_id: z.string().optional(),
  status: z.string().min(1, 'Vendor status is required'),
});

interface VendorFormProps {
  initialValues?: Partial<Vendor>;
  vendorId?: string;
  onSuccess?: () => void;
}

export function VendorForm({ initialValues, vendorId, onSuccess }: VendorFormProps) {
  const initialPhone = initialValues?.phone ?? '';
  const [formState, setFormState] = useState({
    vendor_name: initialValues?.vendor_name ?? '',
    phone: getPhoneInputDigits(initialPhone, DEFAULT_PHONE_COUNTRY),
    location: initialValues?.location ?? '',
    sales_rep_id: initialValues?.sales_rep_id ?? '',
    acquired_by: initialValues?.acquired_by ?? '',
    vendor_type_id: initialValues?.vendor_type_id ?? '',
    status: initialValues?.status ?? 'active',
    accountable_agent_user_id: '',
  });
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [phoneCountry, setPhoneCountry] = useState<CountryCode>(DEFAULT_PHONE_COUNTRY);
  const [countrySearch, setCountrySearch] = useState('');
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const canAssignVendor = userRole === 'supervisor' || userRole === 'admin' || userRole === 'super_admin';
  const salesRepsQuery = useSalesRepsQuery(canAssignVendor);
  const acquiredByAgentsQuery = useAcquiredByAgentsQuery(true);
  const vendorTypesQuery = useVendorTypesQuery(true);
  const vendorStatusesQuery = useVendorStatusesQuery(true);
  const locationConfigurationQuery = useVendorLocationConfigurationQuery(true);
  const appUsersQuery = useAppUsersQuery(canAssignVendor);
  const createMutation = useCreateVendorMutation();
  const updateMutation = useUpdateVendorMutation();

  const salesReps: SalesRep[] = Array.isArray(salesRepsQuery.data)
    ? salesRepsQuery.data
    : Array.isArray((salesRepsQuery.data as any)?.items)
    ? (salesRepsQuery.data as any).items
    : [];
  const acquiringAgents = acquiredByAgentsQuery.data ?? [];
  const vendorTypes = vendorTypesQuery.data ?? [];
  const vendorStatuses = vendorStatusesQuery.data ?? [];
  const accountableAgents = (appUsersQuery.data ?? []).filter((user) => user.role === 'agent' && user.status === 'active');
  const locationOptions = useMemo(() => {
    const options = [...(locationConfigurationQuery.data?.configured ?? [])];
    if (initialValues?.location && !options.includes(initialValues.location)) options.push(initialValues.location);
    return options;
  }, [initialValues?.location, locationConfigurationQuery.data?.configured]);
  const locationConfigurationActive = (locationConfigurationQuery.data?.configured.length ?? 0) > 0;
  const phoneCountries = useMemo(() => getPhoneCountries(), []);
  const selectedPhoneCountry = phoneCountries.find((country) => country.code === phoneCountry) ?? phoneCountries.find((country) => country.code === DEFAULT_PHONE_COUNTRY)!;
  const filteredPhoneCountries = phoneCountries.filter((country) => `${country.name} ${country.code} ${country.callingCode}`.toLowerCase().includes(countrySearch.toLowerCase()));
  const acquiringOptions = useMemo(() => {
    if (!initialValues?.acquired_by || !initialValues.acquired_by_name || acquiringAgents.some((agent) => agent.acquired_by_id === initialValues.acquired_by)) {
      return acquiringAgents;
    }
    return [{ acquired_by_id: initialValues.acquired_by, name: `${initialValues.acquired_by_name} (inactive)`, is_active: false }, ...acquiringAgents];
  }, [acquiringAgents, initialValues?.acquired_by, initialValues?.acquired_by_name]);

  const showSalesRepSelect = canAssignVendor;

  function handleChange(field: keyof typeof formState, value: string) {
    setFormState((current) => ({ ...current, [field]: value }));
  }

  function handlePhoneChange(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const beforeCursor = input.value.slice(0, input.selectionStart ?? input.value.length);
    const digitIndex = beforeCursor.replace(/\D/g, '').length;
    const digits = getPhoneInputDigits(input.value, phoneCountry);
    handleChange('phone', digits);
    requestAnimationFrame(() => {
      const target = phoneInputRef.current;
      if (!target) return;
      const masked = formatPhoneInput(digits, phoneCountry);
      let position = 0;
      let seen = 0;
      while (position < masked.length && seen < digitIndex) {
        if (/\d/.test(masked[position])) seen += 1;
        position += 1;
      }
      target.setSelectionRange(position, position);
    });
  }

  function handlePhoneKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Backspace' && event.key !== 'Delete') return;
    const input = event.currentTarget;
    if (input.selectionStart !== input.selectionEnd) return;
    const masked = formatPhoneInput(formState.phone, phoneCountry);
    const cursor = input.selectionStart ?? 0;
    let targetIndex = event.key === 'Backspace' ? cursor - 1 : cursor;
    const step = event.key === 'Backspace' ? -1 : 1;
    while (targetIndex >= 0 && targetIndex < masked.length && !/\d/.test(masked[targetIndex])) targetIndex += step;
    if (targetIndex < 0 || targetIndex >= masked.length || !/\d/.test(masked[targetIndex])) return;
    event.preventDefault();
    const digits = getPhoneInputDigits(formState.phone, phoneCountry).split('');
    const digitIndex = masked.slice(0, targetIndex).replace(/\D/g, '').length;
    if (digitIndex >= 0) digits.splice(digitIndex, 1);
    const next = digits.join('');
    handleChange('phone', next);
    requestAnimationFrame(() => {
      const target = phoneInputRef.current;
      if (target) {
        const nextMasked = formatPhoneInput(next, phoneCountry);
        target.value = nextMasked;
        const nextCursor = event.key === 'Backspace' ? targetIndex : cursor;
        target.setSelectionRange(Math.min(nextCursor, nextMasked.length), Math.min(nextCursor, nextMasked.length));
      }
    });
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotification(null);

    if (locationConfigurationQuery.isError) {
      setNotification({ type: 'error', message: 'Unable to verify Vendor Location configuration. Try again before saving.' });
      return;
    }

    const validation = vendorSchema.safeParse(formState);
    if (!validation.success) {
      setNotification({ type: 'error', message: validation.error.errors.map((item) => item.message).join(', ') });
      return;
    }
    const phoneChanged = !vendorId || normalizePhoneToE164(formState.phone, phoneCountry) !== normalizePhoneToE164(initialPhone, phoneCountry);
    if (phoneChanged && !isValidPhoneNumber(formState.phone, phoneCountry)) {
      setNotification({ type: 'error', message: 'Enter a valid phone number for the selected country.' });
      return;
    }
    const submittedPhone = !phoneChanged ? formState.phone : normalizePhoneToE164(formState.phone, phoneCountry) ?? formState.phone;

    try {
      if (vendorId) {
        const updated = await updateMutation.mutateAsync({ id: vendorId, payload: { ...formState, phone: submittedPhone, phone_country: phoneCountry } });
        if (formState.accountable_agent_user_id) {
          await fetch(`/api/vendors/${encodeURIComponent(vendorId)}/accountability`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_user_id: formState.accountable_agent_user_id }) });
        }
        setNotification({
          type: 'success',
          message: updated.secondary_vendor_id_assignment_issue
            ? `Vendor updated successfully. ${updated.secondary_vendor_id_assignment_issue}`
            : 'Vendor updated successfully',
        });
      } else {
        const creationPayload: {
          vendor_name: string;
          phone: string;
          phone_country?: CountryCode;
          location: string;
          status: string;
          sales_rep_id?: string;
          acquired_by?: string;
          vendor_type_id?: string;
        } = {
          vendor_name: formState.vendor_name,
          phone: submittedPhone,
          phone_country: phoneCountry,
          location: formState.location,
          status: formState.status,
        };

        if (canAssignVendor && formState.sales_rep_id) {
          creationPayload.sales_rep_id = formState.sales_rep_id;
        }
        if (formState.acquired_by) {
          creationPayload.acquired_by = formState.acquired_by;
        }
        if (formState.vendor_type_id) creationPayload.vendor_type_id = formState.vendor_type_id;

        const created = await createMutation.mutateAsync(creationPayload);
        if (formState.accountable_agent_user_id && created?.vendor_id) {
          await fetch(`/api/vendors/${encodeURIComponent(created.vendor_id)}/accountability`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_user_id: formState.accountable_agent_user_id }) });
        }
        setNotification({ type: 'success', message: 'Vendor created successfully' });
        setFormState({ vendor_name: '', phone: '', location: '', sales_rep_id: '', acquired_by: '', vendor_type_id: '', status: 'active', accountable_agent_user_id: '' });
        setPhoneCountry(DEFAULT_PHONE_COUNTRY);
      }
      onSuccess?.();
    } catch (error) {
      setNotification({ type: 'error', message: (error as Error).message || 'Unable to save vendor.' });
    }
  }

  useEffect(() => {
    let active = true;

    async function loadSessionRole() {
      try {
        const response = await fetch('/api/auth');
        const data = await response.json();
        if (active && data?.valid) {
          setUserRole(data.role ?? null);
        }
      } catch {
        if (active) {
          setUserRole(null);
        }
      }
    }

    loadSessionRole();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!vendorId || !canAssignVendor) return;
    fetch(`/api/vendors/${encodeURIComponent(vendorId)}/accountability`)
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        const active = Array.isArray(payload?.data) ? payload.data.find((item: any) => item.status === 'active') : null;
        if (active) setFormState((current) => ({ ...current, accountable_agent_user_id: String(active.agent_user_id) }));
      })
      .catch(() => undefined);
  }, [vendorId, canAssignVendor]);

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      {notification ? <NotificationBanner type={notification.type} message={notification.message} /> : null}
      <div className="space-y-2 rounded-3xl border border-slate-200 bg-white p-4 shadow-soft">
        <label className="block text-sm text-slate-700">
          Vendor name
          <input
            type="text"
            value={formState.vendor_name}
            onChange={(event) => handleChange('vendor_name', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
        </label>
        <label className="block text-sm text-slate-700">Phone<div className="mt-2 flex gap-2"><div className="relative"><button type="button" onClick={() => setCountryPickerOpen((open) => !open)} className="h-full min-w-[112px] rounded-3xl border border-slate-200 bg-slate-50 px-3 py-3 text-left text-sm">{selectedPhoneCountry.flag} {selectedPhoneCountry.callingCode}</button>{countryPickerOpen ? <div className="absolute left-0 top-full z-30 mt-2 w-72 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl"><input autoFocus value={countrySearch} onChange={(event) => setCountrySearch(event.target.value)} placeholder="Search country or code" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none" /><div className="mt-2 max-h-60 overflow-y-auto">{filteredPhoneCountries.map((country) => <button type="button" key={country.code} onClick={() => { setPhoneCountry(country.code); setCountryPickerOpen(false); setCountrySearch(''); }} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50"><span>{country.flag}</span><span className="flex-1">{country.name}</span><span className="text-slate-500">{country.callingCode}</span></button>)}</div></div> : null}</div><div className="relative min-w-0 flex-1 overflow-hidden rounded-3xl border border-slate-200 bg-slate-50"><div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center whitespace-pre px-4 py-3 font-sans text-sm"><span className="text-slate-900">{formatPhoneInput(formState.phone, phoneCountry).replace(/X.*$/, '')}</span><span className="text-slate-300">{formatPhoneInput(formState.phone, phoneCountry).slice(formatPhoneInput(formState.phone, phoneCountry).replace(/X.*$/, '').length)}</span></div><input ref={phoneInputRef} type="tel" value={formatPhoneInput(formState.phone, phoneCountry)} placeholder={getPhonePlaceholder(phoneCountry)} onChange={handlePhoneChange} onKeyDown={handlePhoneKeyDown} className="relative z-10 w-full bg-transparent px-4 py-3 text-sm text-transparent caret-slate-900 outline-none placeholder:text-transparent" /></div></div><span className="mt-1 block text-xs text-slate-500">Numbers are checked internationally; The Gambia defaults to +220.</span></label>
        <label className="block text-sm text-slate-700">
          Location
          <input list={locationConfigurationActive ? 'vendor-location-options' : undefined} disabled={locationConfigurationQuery.isError} value={formState.location} onChange={(event) => handleChange('location', event.target.value)} placeholder={locationConfigurationQuery.isLoading ? 'Loading locations…' : locationConfigurationQuery.isError ? 'Location configuration unavailable' : locationConfigurationActive ? 'Search approved locations' : 'Enter location until options are published'} className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none disabled:cursor-not-allowed disabled:opacity-60" />
          {locationConfigurationActive ? <datalist id="vendor-location-options">{locationOptions.map((location) => <option key={location} value={location} />)}</datalist> : null}
          {locationConfigurationQuery.isError ? <span className="mt-1 block text-xs text-rose-600">Unable to load approved locations. Saving is paused until the configuration can be verified.</span> : locationConfigurationActive ? <span className="mt-1 block text-xs text-slate-500">Choose a published location. Existing historical values remain unchanged.</span> : <span className="mt-1 block text-xs text-slate-500">Free-text entry remains available until the first non-empty Vendor Location list is published.</span>}
        </label>
        <label className="block text-sm text-slate-700">
          Vendor Type
          <select value={formState.vendor_type_id} onChange={(event) => handleChange('vendor_type_id', event.target.value)} className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none">
            <option value="">Not specified</option>
            {vendorTypes.map((type) => <option key={type.vendor_type_id} value={type.vendor_type_id}>{type.name}</option>)}
          </select>
        </label>
        {showSalesRepSelect ? (
          <label className="block text-sm text-slate-700">
            Sales rep
            <select
              value={formState.sales_rep_id}
              onChange={(event) => handleChange('sales_rep_id', event.target.value)}
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
            >
              <option value="">Unassigned</option>
              {salesReps.length > 0 ? (
                salesReps.map((rep) => (
                  <option key={rep.sales_rep_id} value={rep.sales_rep_id}>
                    {rep.name}
                  </option>
                ))
              ) : null}
            </select>
          </label>
        ) : null}
        <label className="block text-sm text-slate-700">
          Acquired By
          <select
            value={formState.acquired_by}
            onChange={(event) => handleChange('acquired_by', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          >
            <option value="">Not specified</option>
            {acquiringOptions.map((agent) => (
              <option key={agent.acquired_by_id} value={agent.acquired_by_id} disabled={!agent.is_active}>{agent.name}</option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-slate-500">Independent of the sales representative and the user recording this vendor.</span>
        </label>
        {showSalesRepSelect ? (
          <label className="block text-sm text-slate-700">
            Accountable agent
            <select value={formState.accountable_agent_user_id} onChange={(event) => handleChange('accountable_agent_user_id', event.target.value)} className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none">
              <option value="">No accountability assignment</option>
              {accountableAgents.map((agent) => <option key={agent.user_id} value={agent.user_id}>{agent.name}</option>)}
            </select>
            <span className="mt-1 block text-xs text-slate-500">Snapshots the current vendor balance; independent of Sales Representative.</span>
          </label>
        ) : null}
        <label className="block text-sm text-slate-700">
          Status
          <select
            value={formState.status}
            onChange={(event) => handleChange('status', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          >
            {vendorStatuses.map((status) => <option key={status.status_id} value={status.status_id}>{status.name}</option>)}
          </select>
        </label>
      </div>

      <Button type="submit" className="w-full" disabled={createMutation.isPending || updateMutation.isPending || salesRepsQuery.isLoading}>
        {vendorId ? (updateMutation.isPending ? 'Updating…' : 'Update Vendor') : (createMutation.isPending ? 'Creating…' : 'Create Vendor')}
      </Button>
    </form>
  );
}
