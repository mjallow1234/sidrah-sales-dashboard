'use client';

import { useQuery } from '@tanstack/react-query';
import { getVendorLocationConfiguration } from '@/lib/api/vendorLocations';

export function useVendorLocationConfigurationQuery(enabled = true) {
  return useQuery({ queryKey: ['vendorLocationConfiguration'], queryFn: getVendorLocationConfiguration, enabled, staleTime: 30 * 1000 });
}
