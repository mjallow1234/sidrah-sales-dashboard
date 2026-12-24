import type { VendorActivityFilters, VendorActivityPreferences, VendorActivityReport } from '@/lib/vendorActivityTypes';

function query(filters: Partial<VendorActivityFilters> & { page?: number; pageSize?: number }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  return params.toString();
}

export async function getVendorActivity(filters: Partial<VendorActivityFilters> & { page?: number; pageSize?: number }): Promise<VendorActivityReport> {
  const response = await fetch(`/api/vendor-activity?${query(filters)}`);
  const json = await response.json();
  if (!response.ok) throw new Error(json?.message || 'Unable to load vendor activity.');
  return json.data;
}

export async function getVendorActivityPreferences(): Promise<VendorActivityPreferences> {
  const response = await fetch('/api/vendor-activity/preferences'); const json = await response.json();
  if (!response.ok) throw new Error(json?.message || 'Unable to load vendor activity preferences.'); return json.data;
}

export async function saveVendorActivityPreferences(input: Partial<VendorActivityPreferences>): Promise<VendorActivityPreferences> {
  const response = await fetch('/api/vendor-activity/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }); const json = await response.json();
  if (!response.ok) throw new Error(json?.message || 'Unable to save vendor activity preferences.'); return json.data;
}


