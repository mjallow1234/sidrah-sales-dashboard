export type DormancyMode = 'stock' | 'payment' | 'overall';
export type VendorActivityClassification = 'active' | 'dormant' | 'never_active' | 'inactive';
export type BalanceState = 'all' | 'owing' | 'paid' | 'credit' | 'range';
export type ProductScope = 'vendor' | 'product';

export interface VendorActivityFilters {
  mode: DormancyMode;
  thresholdDays: number;
  classification?: VendorActivityClassification;
  registrationMinDays?: number;
  registrationMaxDays?: number;
  salesRepId?: string;
  vendorTypeId?: string;
  productId?: string;
  productScope: ProductScope;
  balanceState: BalanceState;
  balanceMin?: number;
  balanceMax?: number;
  location?: string;
  lastCashFrom?: string;
  lastCashTo?: string;
  lastSupplyFrom?: string;
  lastSupplyTo?: string;
  includeFreeStock: boolean;
  includeIncomingTransfers: boolean;
  search?: string;
  sortBy: 'vendor_name' | 'last_supply_date' | 'last_payment_date' | 'days_dormant' | 'balance_owed' | 'classification' | 'registration_age_days';
  sortDirection: 'asc' | 'desc';
}

export interface VendorActivityRow {
  vendor_id: string;
  vendor_name: string;
  location: string;
  vendor_type_id: string | null;
  vendor_type_name: string | null;
  sales_rep_id: string | null;
  sales_rep_name: string | null;
  status: string;
  classification: VendorActivityClassification;
  registration_date: string;
  registration_age_days: number;
  last_supply_date: string | null;
  last_payment_date: string | null;
  days_dormant: number | null;
  balance_owed: string | null;
  balance_status: 'known' | 'unknown';
  product_data_status: 'not_applicable' | 'confirmed' | 'insufficient';
  dormancy_reason: string | null;
  retrieval_count: number;
  last_retrieval_date: string | null;
  incoming_transfer_count: number;
}

export interface VendorActivitySummary {
  active: number;
  dormant: number;
  never_active: number;
  inactive: number;
  insufficient_data: number;
}

export interface VendorActivityReport {
  items: VendorActivityRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  filters: VendorActivityFilters;
  summary: VendorActivitySummary;
}

export interface VendorActivityPreferences {
  mode: DormancyMode;
  thresholdDays: number;
  includeFreeStock: boolean;
  includeIncomingTransfers: boolean;
}


