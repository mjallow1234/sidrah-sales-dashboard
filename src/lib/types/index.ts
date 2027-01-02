export type UserRole = 'agent' | 'supervisor' | 'admin' | 'delivery' | 'foreman';

export interface User {
  id: string;
  name: string;
  phone: string;
  role: UserRole;
  password?: string;
}

export interface Vendor {
  vendor_id: string;
  secondary_vendor_id?: string;
  secondary_vendor_id_assignment_issue?: string;
  vendor_name: string;
  phone: string;
  location: string;
  sales_rep?: string;
  sales_rep_id?: string;
  sales_rep_name?: string;
  acquired_by?: string;
  acquired_by_name?: string;
  vendor_type_id?: string;
  vendor_type_name?: string;
  assigned_date?: string;
  assigned_by?: string;
  date_created: string;
  last_updated?: string;
  status: string;
  status_name?: string;
  created_by?: string;
  created_by_name?: string;
  updated_by?: string;
  location_latitude?: number | null;
  location_longitude?: number | null;
  location_updated_at?: string | null;
  location_updated_by?: string | null;
  location_updated_by_name?: string;
  pending_location_request?: VendorLocationRequest | null;
  last_visit_date?: string | null;
}

export interface VendorStatistics {
  total_vendors: number;
  active_vendors: number;
  inactive_vendors: number;
  market_vendors: number;
  street_food_vendors: number;
  minimarkets: number;
  supermarkets: number;
  restaurants: number;
}

export type VendorLocationRequestStatus = 'pending' | 'approved' | 'rejected';

export interface VendorLocationRequest {
  request_id: string;
  vendor_id: string;
  vendor_name?: string;
  proposed_latitude: number;
  proposed_longitude: number;
  current_latitude?: number | null;
  current_longitude?: number | null;
  requested_by: string;
  requested_by_name?: string;
  requested_at: string;
  status: VendorLocationRequestStatus;
  reviewed_by?: string | null;
  reviewed_by_name?: string;
  reviewed_at?: string | null;
  decision_reason?: string | null;
}

export interface Product {
  product_id: string;
  sku: string;
  product_name: string;
  category: string;
  unit: string;
  default_unit_price: number;
  currency: string;
  low_stock_threshold: number;
  active: boolean;
  date_created: string;
  last_updated: string;
  created_by?: string;
  updated_by?: string;
}

export interface SalesRep {
  sales_rep_id: string;
  name: string;
  phone: string;
  role: string;
  status: 'active' | 'inactive';
  date_created: string;
  last_updated: string;
}

export interface Inventory {
  inventory_id: string;
  vendor_id: string;
  product_id?: string;
  total_stock_supplied: number;
  total_stock_sold: number;
  current_stock: number;
  expected_cash?: number;
  cash_collected?: number;
  balance_owed?: number;
  date_created?: string;
  last_updated?: string;
}

export interface VendorInventory {
  vendor_inventory_id: string;
  vendor_id: string;
  product_id: string;
  current_stock: number;
  total_stock_received: number;
  total_stock_sold: number;
  average_unit_value: number;
  last_supplied_quantity: number;
  transfer_in_quantity?: number;
  transfer_out_quantity?: number;
  retrieval_quantity?: number;
  created_at: string;
  updated_at: string;
}

export interface VendorBalance {
  vendor_id: string;
  total_expected_cash: number;
  cash_collected: number;
  balance_owed: number;
  /** False means no authoritative balance row exists; it is not a zero balance. */
  balance_exists?: boolean;
  date_created: string;
  last_updated: string;
  opening_balance_locked_at?: string | null;
}

export interface VendorOwing {
  vendor_id: string;
  secondary_vendor_id?: string;
  vendor_name: string;
  balance_owed: number;
  last_visit_date: string;
}

export type SignalStatus = 'ok' | 'no_history' | 'insufficient_data' | 'sparse_data';

export interface Evidence {
  sourceTable: string;
  sourceColumns: string[];
  filterDescription: string;
  rowCount: number;
  dateRange?: { start: string; end: string };
  note?: string;
}

export type IntelligenceConfidence = 'strong' | 'moderate' | 'limited';

export interface IntelligenceSummary {
  headline: string;
  explanation: string;
  whatIsHappening: string;
  whyItMatters: string;
  whatToDo: string;
  confidence: IntelligenceConfidence;
  evidence: Evidence[];
}

export type OverallAssessment = 'Healthy' | 'Watch' | 'At Risk' | 'Insufficient Data';

export type TrendDirection = 'up' | 'down' | 'flat' | 'insufficient_data';

export type DeliveryStatus = 'pending' | 'ongoing' | 'delivered' | 'cancelled';
export type DeliveryPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface DeliveryPreparationSummaryItem {
  product_id: string;
  product_name: string;
  sku?: string;
  unit: string;
  quantity: number;
  request_count: number;
}

export interface VendorType {
  vendor_type_id: string;
  name: string;
  is_active: boolean;
}

export interface VendorStatus {
  status_id: string;
  name: string;
  is_active: boolean;
}

export interface AcquiredByAgent {
  acquired_by_id: string;
  name: string;
  is_active: boolean;
  date_added?: string;
}

export interface DeliveryPreparationSummary {
  items: DeliveryPreparationSummaryItem[];
  total_quantity: number;
  request_count: number;
}

export interface DeliveryItem {
  product_id?: string;
  product_name?: string;
  sku?: string;
  description?: string;
  quantity: number;
}

export interface DeliveryRecord {
  delivery_id: string;
  vendor_id?: string;
  vendor_secondary_vendor_id?: string;
  customer_name: string;
  customer_phone: string;
  delivery_address: string;
  items: DeliveryItem[];
  notes?: string;
  status: DeliveryStatus;
  priority: DeliveryPriority;
  delivery_date?: string;
  cooking_location?: 'Home' | 'Workplace';
  created_by: string;
  created_by_name?: string;
  date_created: string;
  updated_by?: string;
  last_updated: string;
  claimed_by?: string;
  claimed_by_name?: string;
  claimed_at?: string;
  delivered_at?: string;
  empty_gallons_received?: number;
  cancelled_at?: string;
  cancelled_by?: string;
  cancelled_by_name?: string;
  vendor_location_latitude?: number | null;
  vendor_location_longitude?: number | null;
  accountable_agent_user_id?: string;
  accountable_agent_name?: string;
  accountability_status?: 'pending' | 'active' | 'closed' | 'voided';
  accountability_pending_value?: number;
  accountability_active_value?: number;
  accountability_cash_collected?: number;
  accountability_stock_returned?: number;
  accountability_remaining_value?: number;
  latest_comment?: string;
  latest_comment_at?: string;
  latest_comment_actor_name?: string;
}

export type AgentAccountabilityEventType = 'pending_delivery' | 'delivery_activation' | 'cash_collection' | 'stock_return' | 'transfer_out' | 'transfer_in' | 'cash_handover' | 'correction' | 'reversal';

export interface AgentAccountabilityEvent {
  event_id: string;
  operation_id: string;
  case_id: string;
  event_type: AgentAccountabilityEventType;
  event_status: 'pending' | 'posted' | 'reversed';
  agent_user_id: string;
  agent_name?: string;
  vendor_id: string;
  delivery_id?: string;
  product_id?: string;
  product_name?: string;
  quantity?: number;
  unit_value?: number;
  amount_delta: number;
  currency: string;
  source_reference?: string;
  reason?: string;
  occurred_at: string;
  recorded_by: string;
  recorded_by_name?: string;
  payment_option_id?: string;
  payment_method?: string;
  source_payment_id?: string;
  source_visit_id?: string;
  collector_user_id?: string;
  collector_name?: string;
}

export interface AgentAccountabilityDetail {
  case_id: string;
  delivery_id: string;
  vendor_id: string;
  accountable_agent_user_id: string;
  accountable_agent_name?: string;
  status: 'pending' | 'active' | 'closed' | 'voided';
  pending_value: number;
  active_value: number;
  cash_collected: number;
  stock_returned: number;
  remaining_value: number;
  events: AgentAccountabilityEvent[];
}

export type AgentAccountabilityTransferStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled';

export interface AgentAccountabilityTransfer {
  transfer_id: string;
  operation_id: string;
  case_id: string;
  delivery_id: string;
  vendor_id: string;
  from_agent_user_id: string;
  from_agent_name?: string;
  to_agent_user_id: string;
  to_agent_name?: string;
  vendor_name?: string;
  requested_amount: number;
  accepted_amount?: number;
  status: AgentAccountabilityTransferStatus;
  reason?: string;
  initiated_by: string;
  initiated_by_name?: string;
  initiated_at: string;
  decided_by?: string;
  decided_by_name?: string;
  decided_at?: string;
  decision_reason?: string;
  current_remaining_value: number;
}

export interface AgentAccountabilitySummary {
  agent_user_id: string;
  agent_name: string;
  total_accountability: number;
  pending_stock_accountability: number;
  active_stock_accountability: number;
  stock_accountability: number;
  stock_returned: number;
  cash_collected: number;
  cash_handed_over: number;
  cash_outstanding: number;
  cash_status: 'outstanding' | 'reconciled' | 'excess';
  active_case_count: number;
  status: 'outstanding' | 'reconciled' | 'excess';
}

export interface AgentAccountabilityCaseSummary {
  case_id: string;
  delivery_id: string;
  vendor_id: string;
  vendor_name: string;
  delivery_date: string;
  accountable_agent_user_id: string;
  accountable_agent_name?: string;
  status: 'pending' | 'active' | 'closed' | 'voided';
  original_value: number;
  cash_collected: number;
  stock_returned: number;
  remaining_value: number;
}

export interface AgentCashHandoverRecord {
  handover_id: string;
  operation_id: string;
  agent_user_id: string;
  agent_name: string;
  amount: number;
  expected_amount: number;
  variance: number;
  status: 'reconciled' | 'short' | 'excess';
  company_receiver?: string;
  handover_at: string;
  recorded_by: string;
  recorded_by_name?: string;
  notes?: string;
  product_breakdown?: Array<{ product_id: string; product_name: string; amount: number }>;
}

export interface DeliveryTrackingLocation {
  delivery_id: string;
  delivery_user_id: string;
  delivery_user_name?: string;
  delivery_user_username?: string;
  vendor_name: string;
  delivery_address: string;
  latitude: number;
  longitude: number;
  location_updated_at: string;
  is_stale: boolean;
}

export type FactoryExpenseStatus = 'active' | 'voided';
export type FactoryExpensePaymentMethod = string;

export interface FactoryExpenseCategory {
  category_id: string;
  name: string;
  category_group?: string | null;
  is_active: boolean;
}

export interface FactoryExpensePaymentMethodOption {
  payment_method_id: string;
  name: string;
  is_active: boolean;
}

export interface FactoryExpense {
  expense_id: string;
  expense_date: string;
  category_id: string;
  category_name: string;
  category_group?: string | null;
  description?: string | null;
  amount: number;
  quantity?: number | null;
  unit?: string | null;
  unit_price?: number | null;
  paid_to?: string | null;
  payment_method: FactoryExpensePaymentMethod;
  reference?: string | null;
  notes?: string | null;
  status: FactoryExpenseStatus;
  recorded_by: string;
  recorded_by_name?: string;
  created_at: string;
  updated_at: string;
  voided_by?: string | null;
  voided_by_name?: string | null;
  voided_at?: string | null;
  void_reason?: string | null;
}

export interface FactoryExpenseSummary {
  today: number;
  this_month: number;
  total: number;
  count: number;
}

export interface DeliveryPaymentOption {
  payment_option_id: string;
  name: string;
  is_active: boolean;
  date_created?: string;
  last_updated?: string;
}

export interface DeliveryPayment {
  payment_id: string;
  delivery_id: string;
  payment_option_id: string;
  payment_method: string;
  amount: number | string;
  recorded_by: string;
  recorded_by_name?: string;
  recorded_at: string;
}

export interface DeliveryPaymentCorrection {
  correction_id: string;
  operation_id: string;
  payment_id: string;
  delivery_id: string;
  previous_amount: string;
  corrected_amount: string;
  reason: string;
  corrected_by: string;
  corrected_by_name?: string;
  corrected_at: string;
}

export interface DeliveryPaymentHistory {
  payments: DeliveryPayment[];
  total_amount: number | string;
}

export interface DeliveryPaymentSummaryEntry extends DeliveryPayment {
  customer_name: string;
  delivery_address: string;
  claimed_by_name?: string;
}

export interface DeliveryPaymentSummary {
  date: string;
  locations: string[];
  payments: DeliveryPaymentSummaryEntry[];
  total_amount: number | string;
}

export type DeliveryActivityType = 'created' | 'claimed' | 'assigned' | 'reassigned' | 'delivered' | 'cancelled' | 'comment';

export interface DeliveryActivity {
  activity_id: string;
  delivery_id: string;
  activity_type: DeliveryActivityType;
  previous_status?: DeliveryStatus;
  new_status?: DeliveryStatus;
  comment?: string;
  actor_user_id: string;
  actor_name?: string;
  related_user_id?: string;
  related_user_name?: string;
  occurred_at: string;
}

export interface TrendSignal {
  name: string;
  label: string;
  currentValue?: number;
  previousValue?: number;
  direction: TrendDirection;
  note: string;
  evidence: Evidence[];
}

export type IntelligenceSignalLevel = 'critical' | 'high' | 'watch' | 'opportunity' | 'healthy';

export interface IntelligenceSignal {
  title: string;
  level: IntelligenceSignalLevel;
  summary: string;
  detail: string;
  action?: string;
  evidence: Evidence[];
}

export interface IntelligenceAction {
  title: string;
  description: string;
  evidence?: Evidence[];
}

export interface ProductIntelligence {
  productId: string;
  productName?: string;
  category?: string;
  unit?: string;
  currentStock: number;
  unitsPurchased: number;
  purchaseValue: number;
  expectedValue: number;
  purchaseShare?: number;
  averageUnitPrice?: number;
  coverageDays?: number;
  movementClassification?: 'fast' | 'normal' | 'slow' | 'not_moving';
  trendDirection: TrendDirection;
  trendLabel: string;
  coverageNote?: string;
  recommendedAction?: string;
  evidence: Evidence[];
}

export interface Signal<T> {
  name: string;
  value: T;
  status: SignalStatus;
  evidence: Evidence[];
}

export interface VendorIntelligenceOptions {
  startDate?: string;
  endDate?: string;
  productId?: string;
  salesRepId?: string;
  market?: string;
}

export interface ProductPerformanceOptions {
  startDate?: string;
  endDate?: string;
  salesRepId?: string;
  market?: string;
  minSalesDays?: number;
}

export interface ProductPerformance {
  productId: string;
  productName?: string;
  category?: string;
  unit?: string;
  unitsPurchased: number;
  purchaseValue: number;
  expectedValue: number;
  purchaseShare?: number;
  averageUnitPrice?: number;
  currentStock: number;
  stockRemainingDays?: number;
  movementClassification?: 'fast' | 'normal' | 'slow' | 'not_moving';
  visitCount: number;
  firstPurchaseDate?: string;
  lastPurchaseDate?: string;
}

export interface VendorIntelligence {
  vendorId: string;
  vendorName?: string;
  summary: IntelligenceSummary;
  assessment: OverallAssessment;
  topSignals: IntelligenceSignal[];
  trendSignals: TrendSignal[];
  statusSummary: {
    currentStock: number;
    recentPurchases: number;
    balanceOwed: number;
    collectionRate?: number;
    stockCoverageDays?: number;
  };
  purchaseVolume: Signal<{
    totalUnitsPurchased: number;
    totalPurchaseValue: number;
    totalCashCollected: number;
  }>;
  purchaseVelocity: Signal<{
    averageDailyUnits?: number;
    averageDailyValue?: number;
    visitCount: number;
    windowDays: number;
  }>;
  currentInventory: Signal<{
    totalStockUnits: number;
    totalProducts: number;
  }>;
  stockRemaining: Signal<{
    daysRemaining?: number;
    method?: 'averageDailyPurchases';
    coverageNote?: string;
  }>;
  lastVisit: Signal<{ lastVisitDate?: string }>;
  visitFrequency: Signal<{
    visitCount: number;
    distinctVisitDays: number;
    averageDaysBetweenVisits?: number;
  }>;
  outstandingBalance: Signal<{
    balanceOwed: number;
    positiveReceivables: number;
    vendorCredits: number;
    totalExpectedCash: number;
    totalCashCollected: number;
  }>;
  paymentMetrics: Signal<{
    totalCashCollected: number;
    totalExpectedCash: number;
    collectionRate?: number;
    paymentMethodBreakdown: Record<string, number>;
  }>;
  productPerformance: Signal<ProductPerformance[]>;
  risks: IntelligenceSignal[];
  opportunities: IntelligenceSignal[];
  productIntelligence: ProductIntelligence[];
  dataQualitySignals?: IntelligenceSignal[];
}

export interface VisitResult {
  visitLog: Record<string, unknown>;
  inventory: Inventory | null;
  vendorInventory: VendorInventory | null;
  vendorBalance: VendorBalance;
}

export interface ReverseVisitResult {
  visitLog: Record<string, unknown>;
  inventory: Inventory;
  vendorInventory: VendorInventory;
  vendorBalance: VendorBalance;
}

export interface AppUser {
  user_id: string;
  username: string;
  email: string;
  phone: string;
  name: string;
  role: 'super_admin' | 'admin' | 'supervisor' | 'agent' | 'delivery' | 'foreman';
  status: 'active' | 'inactive' | 'suspended';
  sales_rep_id?: string;
  password_hash: string;
  password_reset_required: string;
  last_login: string;
  is_system_user: string;
  failed_login_count: number;
  last_failed_login: string;
  lockout_until: string;
  created_by: string;
  updated_by: string;
  password_changed_at: string;
  date_created: string;
  last_updated: string;
}

export interface Permission {
  permission_id: string;
  role: string;
  resource: string;
  action: string;
  allowed: boolean;
  description: string;
  date_created: string;
  last_updated: string;
}

export interface AuthAuditLog {
  auth_audit_id: string;
  timestamp: string;
  user_id: string;
  email: string;
  event: string;
  status: string;
  ip_address?: string;
  user_agent?: string;
  details?: string;
  date_created: string;
}

export interface PasswordResetToken {
  token_id: string;
  user_id: string;
  email: string;
  token_hash: string;
  expires_at: string;
  used: boolean;
  created_by: string;
  date_created: string;
  last_updated: string;
}

export interface Transaction {
  transaction_id: string;
  visit_id?: string;
  timestamp?: string;
  date: string;
  vendor_id: string;
  secondary_vendor_id?: string;
  vendor_name?: string;
  product_id?: string;
  product_name?: string;
  sales_rep_id?: string;
  sales_rep_name?: string;
  effective_sales_rep_id?: string;
  effective_sales_rep_name?: string;
  effective_sales_rep_identity_key?: string;
  representative_scope?: 'id' | 'agent_creator' | 'unassigned';
  creator_role?: string;
  creator_sales_rep_id?: string;
  creator_identity_key?: string;
  created_by?: string | null;
  updated_by?: string | null;
  updated_by_name?: string;
  updated_by_role?: string;
  updated_by_sales_rep_id?: string;
  updated_by_identity_key?: string;
  opening_stock: number;
  stock_added: number;
  stock_sold?: number;
  restock_lines?: Array<{
    product_id: string;
    product_name?: string;
    quantity: number;
    free_quantity: number;
    chargeable_value: string;
    unit_price: string;
  }>;
  restock_date?: string;
  payment_allocations?: Array<{ product_id: string; amount: string }>;
  payment_source_recorded?: boolean;
  unit_price?: number;
  cash_collected: number;
  cash_collected_exact?: string;
  expected_cash_exact?: string;
  cash_collection_date?: string | null;
  effective_cash_collection_date?: string;
  effective_sales_activity_date?: string;
  cash_collection_date_is_fallback?: boolean;
  closing_stock: number;
  sales_rep: string;
  actor: string;
  notes: string;
  is_reversed?: boolean;
  reversed_at?: string;
  reversed_by?: string;
  reversed_by_name?: string;
  reversal_reason?: string;
  reversal_operation_id?: string;
}

export interface AdminStockMovement {
  admin_stock_movement_id: string;
  operation_id: string;
  movement_type: 'transfer' | 'retrieval';
  product_id: string;
  source_vendor_id?: string | null;
  destination_vendor_id?: string | null;
  quantity: number;
  unit_value: number;
  total_value: number;
  admin_id: string;
  timestamp: string;
  notes?: string | null;
  created_at: string;
}

export interface AdminActivityRecord {
  admin_stock_movement_id?: string;
  operation_id: string;
  action_type: 'transfer' | 'retrieval' | 'reversal';
  product_id: string;
  product_name: string;
  quantity: number;
  admin_id: string;
  admin_name: string;
  source_vendor_id?: string | null;
  source_vendor_name?: string | null;
  destination_vendor_id?: string | null;
  destination_vendor_name?: string | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
  notes?: string | null;
  timestamp: string;
  created_at: string;
  reversal_visit_id?: string | null;
  original_visit_timestamp?: string | null;
  original_visit_date?: string | null;
  original_sales_rep_id?: string | null;
  original_sales_rep_name?: string | null;
  original_actor?: string | null;
  reversed_by_name?: string | null;
  reversal_reason?: string | null;
  status?: string | null;
  stock_reversal_reason?: string | null;
  stock_reversal_id?: string | null;
}

export type FactoryMovementType = 'production' | 'leaving_factory' | 'returned_factory';

export interface FactoryMovementItem {
  product_id: string;
  quantity: number;
}

export interface FactoryInventory {
  factory_inventory_id: string;
  product_id: string;
  product_name?: string;
  unit?: string;
  current_quantity: number;
  created_at: string;
  updated_at: string;
}

export interface FactoryStockMovement {
  movement_id: string;
  event_id?: string;
  operation_id: string;
  movement_type: FactoryMovementType;
  product_id: string;
  product_name?: string;
  unit?: string;
  quantity: number;
  occurred_at: string;
  recorded_at: string;
  actor_user_id: string;
  actor_name?: string;
  raw_material?: string | null;
  temperature_c?: number | null;
  processing_duration_hours?: number | null;
  processing_duration_minutes?: number | null;
  reason_comment?: string | null;
  batch_reference?: string | null;
  input_quantity?: number | null;
  input_unit?: string | null;
  status?: 'active' | 'reversed';
  reversed_by?: string | null;
  reversed_by_name?: string | null;
  reversed_at?: string | null;
  reversal_reason?: string | null;
  reversal_operation_id?: string | null;
  edited_by?: string | null;
  edited_at?: string | null;
  has_edits?: boolean;
}

export type FactoryContainerType = 'gallon' | 'bucket_5l' | 'bucket_1kg';
export type FactoryContainerMovementType = 'received' | 'leaving_factory' | 'returned_factory';

export interface FactoryContainerInventory {
  container_type: FactoryContainerType;
  current_quantity: number;
  created_at: string;
  updated_at: string;
}

export interface FactoryContainerMovement {
  movement_id: string;
  operation_id: string;
  container_type: FactoryContainerType;
  movement_type: FactoryContainerMovementType;
  quantity: number;
  occurred_at: string;
  recorded_at: string;
  actor_user_id: string;
  actor_name?: string;
  reason_comment?: string | null;
  status?: 'active' | 'reversed';
  reversed_by?: string | null;
  reversed_by_name?: string | null;
  reversed_at?: string | null;
  reversal_reason?: string | null;
  reversal_operation_id?: string | null;
  edited_by?: string | null;
  edited_at?: string | null;
  has_edits?: boolean;
}

export interface ReverseVisitResult {
  visitLog: Record<string, unknown>;
  inventory: Inventory;
  vendorInventory: VendorInventory;
  vendorBalance: VendorBalance;
}

export interface DashboardFilters {
  startDate: string;
  endDate: string;
  salesRepId: string;
  vendorId: string;
  productId: string;
  market: string;
}

export interface DashboardStats {
  vendorsVisited: number;
  bucketsSupplied: number;
  cashCollected: number;
  lowStockVendors: number;
  outstandingBalances: number;
  totalAmountOwed: number;
  totalVendorReceivables: number;
  vendorCredits: number;
  averageSalesPerVendor: number;
  totalActiveVendors: number;
  newVendorsInRange: number;
  totalBucketsOutThere: number;
  totalBucketsOutThereByProduct?: Array<{ productName: string; quantity: number }>;
  salesBySalesRep?: Array<{ sales_rep_id: string; cash_collected: number; stock_added: number }>;
  collectionsBySalesRep?: Array<{ sales_rep_id: string; cash_collected: number }>;
  top10VendorsBySales?: Array<{ vendor_id: string; cash_collected: number }>;
}

export const DEFAULT_DASHBOARD_STATS: DashboardStats = {
  vendorsVisited: 0,
  bucketsSupplied: 0,
  cashCollected: 0,
  lowStockVendors: 0,
  outstandingBalances: 0,
  totalAmountOwed: 0,
  totalVendorReceivables: 0,
  vendorCredits: 0,
  averageSalesPerVendor: 0,
  totalActiveVendors: 0,
  newVendorsInRange: 0,
  totalBucketsOutThere: 0,
};

export function normalizeDashboardStats(stats?: Partial<DashboardStats>): DashboardStats {
  return {
    ...DEFAULT_DASHBOARD_STATS,
    ...(stats || {}),
  };
}
