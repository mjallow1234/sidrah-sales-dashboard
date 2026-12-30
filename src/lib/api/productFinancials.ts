async function getJson(path: string) {
  const response = await fetch(path);
  const json = await response.json();
  if (!response.ok) throw new Error(json?.message ?? 'Unable to load product finances.');
  return json.data;
}

export async function getVendorProductFinancials(vendorId: string) {
  return getJson(`/api/product-financials/${encodeURIComponent(vendorId)}`) as Promise<{
    products: Array<Record<string, any>>;
    unappliedAmount: string;
    accountedCredit: string;
    totalPaymentsReceived: string;
    totalAccounted: string;
    awaitingAccountability: string;
    authoritativeBalance: string | null;
    trackedNetBalance: string;
    reconciliationDifference: string | null;
  } | null>;
}
