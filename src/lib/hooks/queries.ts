'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createProduct, getProducts, getProduct, updateProduct } from '@/lib/api/products';
import { createSalesRep, getSalesReps, getSalesRep, updateSalesRep } from '@/lib/api/salesreps';
import { getStats } from '@/lib/api/stats';
import { bulkAssignAccountability, bulkAssignVendors, correctSecondaryIds, createVendor, deleteVendor, fetchVendorById, fetchVendors, fetchPaginatedVendors, fetchVendorStatistics, previewSecondaryIdCorrections, updateVendor, type BulkAccountabilityPayload, type BulkVendorAssignmentPayload } from '@/lib/api/vendors';
import { createVisit, createSupply, getTransactions, getTransactionsByVendor, getVisitPaymentContext, type TransactionQueryFilters } from '@/lib/api/transactions';
import { addDeliveryComment, addDeliveryItems, claimDelivery, createDelivery, decideAccountabilityTransfer, getAccountabilityAgents, getAccountabilityTransfers, getDelivery, getDeliveryAccountability, getDeliveries, getDeliveryActivity, getDeliveryPreparationSummary, getForemanDeliveryPreparationSummary, getDeliveryUsers, initiateAccountabilityTransfer, markDeliveryDelivered, recordAccountabilityCollection, recordAccountabilityReturn, reassignDelivery, cancelDelivery, updateDeliveryDate, updateDeliveryDetails, type DeliveryUserOption } from '@/lib/api/deliveries';
import { reverseVisit, transferStock, retrieveStock, resolveVendorInventoryValuation, getProductObligations } from '@/lib/api/adminStock';
import { compensateStockRetrievalDisposition, getAdminActivity, getStockRetrievalReversalPreview, reverseStockRetrieval } from '@/lib/api/adminActivity';
import { getInventoryRecords, getInventoryByVendor, getVendorInventory, getAllVendorInventory, getVendorInventoryByVendorAndProduct, getVendorBalances, getVendorsOwing } from '@/lib/api/inventory';
import { getVendorIntelligence } from '@/lib/api/intelligence';
import { getFactoryInventory, getFactoryMovements, createFactoryMovement, editFactoryMovement, reverseFactoryMovement, getFactoryRevisions } from '@/lib/api/factory';
import { getFactoryContainerInventory, getFactoryContainerMovements, createFactoryContainerMovement, editFactoryContainerMovement, reverseFactoryContainerMovement, getFactoryContainerRevisions } from '@/lib/api/factoryContainers';
import { getReturnableAccounts, getReturnableHistory, getReturnableManagementOverview, getReturnableProducts, getReturnableSchemes, getReturnableSchemeVersions, type ReturnableAccount } from '@/lib/api/returnables';
import { DEFAULT_DASHBOARD_STATS, type AdminActivityRecord, type DashboardStats, type DeliveryActivity, type DeliveryItem, type DeliveryPreparationSummary, type DeliveryRecord, type FactoryContainerInventory, type FactoryContainerMovement, type FactoryInventory, type FactoryStockMovement, type Inventory, type Product, type ReverseVisitResult, type SalesRep, type Transaction, type Vendor, type VendorBalance, type VendorInventory, type VendorIntelligence, type VisitResult } from '@/lib/types';
import type { SessionVerificationResult } from '@/lib/session';
import { getVendorActivity, getVendorActivityPreferences, saveVendorActivityPreferences } from '@/lib/api/vendorActivity';
import type { VendorActivityFilters, VendorActivityPreferences } from '@/lib/vendorActivityTypes';
import { getVendorProductFinancials } from '@/lib/api/productFinancials';

export interface PaginatedResult<T> {
  status: string;
  data: {
    items: T[];
    totalCount: number;
    page: number;
    pageSize: number;
  };
}

export function useVendorActivityQuery(filters: Partial<VendorActivityFilters> & { page?: number; pageSize?: number }, enabled = true) {
  return useQuery({ queryKey: ['vendorActivity', filters], queryFn: () => getVendorActivity(filters), enabled, staleTime: 30_000 });
}

export function useVendorActivityPreferencesQuery(enabled = true) {
  return useQuery({ queryKey: ['vendorActivityPreferences'], queryFn: getVendorActivityPreferences, enabled, staleTime: 60_000 });
}

export function useSaveVendorActivityPreferencesMutation() {
  const client = useQueryClient();
  return useMutation<VendorActivityPreferences, Error, Partial<VendorActivityPreferences>>({ mutationFn: saveVendorActivityPreferences, onSuccess: (data) => { client.setQueryData(['vendorActivityPreferences'], data); } });
}

export function useVendorsQuery(filters?: { salesRepId?: string; sales_rep_id?: string; status?: string }) {
  return useQuery({
    queryKey: ['vendors', filters],
    queryFn: () => fetchVendors(filters),
    staleTime: 5 * 60 * 1000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
}

export function useVendorProductFinancialsQuery(vendorId: string, enabled = true) {
  return useQuery({
    queryKey: ['vendorProductFinancials', vendorId],
    queryFn: () => getVendorProductFinancials(vendorId),
    enabled: enabled && Boolean(vendorId),
    staleTime: 30 * 1000,
  });
}

export function usePaginatedVendorsQuery(
  filters?: { salesRepId?: string; sales_rep_id?: string; status?: string; search?: string; location?: string; vendorTypeId?: string; acquiredBy?: string; balance?: string },
  page = 1,
  pageSize = 50,
  enabled = true
) {
  return useQuery<PaginatedResult<Vendor>>({
    queryKey: ['vendorsPage', filters, page, pageSize],
    queryFn: () => fetchPaginatedVendors({ ...filters, page, pageSize }),
    enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useBulkAssignVendorsMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (payload: BulkVendorAssignmentPayload) => bulkAssignVendors(payload), onSuccess: () => { client.invalidateQueries({ queryKey: ['vendorsPage'] }); client.invalidateQueries({ queryKey: ['vendors'] }); } });
}

export function useBulkAssignAccountabilityMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (payload: BulkAccountabilityPayload) => bulkAssignAccountability(payload), onSuccess: () => { client.invalidateQueries({ queryKey: ['vendorsPage'] }); client.invalidateQueries({ queryKey: ['vendors'] }); client.invalidateQueries({ queryKey: ['vendor'] }); } });
}

export function useVendorQuery(vendorId: string) {
  return useQuery({
    queryKey: ['vendor', vendorId],
    queryFn: () => fetchVendorById(vendorId),
    enabled: !!vendorId,
  });
}

export function useVendorStatisticsQuery(enabled = true) {
  return useQuery({
    queryKey: ['vendorStatistics'],
    queryFn: fetchVendorStatistics,
    enabled,
    staleTime: 0,
  });
}

export function useVendorIntelligenceQuery(vendorId?: string, market?: string) {
  return useQuery<VendorIntelligence>({
    queryKey: ['vendorIntelligence', vendorId, market],
    queryFn: () => getVendorIntelligence(vendorId ?? '', market),
    enabled: !!vendorId,
  });
}

export function useInventoryRecordsQuery() {
  return useQuery({
    queryKey: ['inventory'],
    queryFn: () => getInventoryRecords(),
  });
}

export function useInventoryByVendorQuery(vendorId: string) {
  return useQuery({
    queryKey: ['inventory', vendorId],
    queryFn: () => getInventoryByVendor(vendorId),
    enabled: !!vendorId,
  });
}

export function useVendorInventoryQuery(vendorId: string) {
  return useQuery({
    queryKey: ['vendorInventory', vendorId],
    queryFn: () => getVendorInventory(vendorId),
    enabled: !!vendorId,
  });
}

export function useAllVendorInventoryQuery(enabled = true) {
  return useQuery<VendorInventory[]>({
    queryKey: ['vendorInventory', 'all'],
    queryFn: getAllVendorInventory,
    enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useVendorInventoryByVendorAndProductQuery(vendorId: string, productId: string) {
  return useQuery<VendorInventory | null>({
    queryKey: ['vendorInventory', vendorId, productId],
    queryFn: () => getVendorInventoryByVendorAndProduct(vendorId, productId),
    enabled: !!vendorId && !!productId,
  });
}

export function useVisitPaymentContextQuery(vendorId: string) {
  return useQuery({
    queryKey: ['visitPaymentContext', vendorId],
    queryFn: () => getVisitPaymentContext(vendorId),
    enabled: Boolean(vendorId),
    staleTime: 15 * 1000,
  });
}

export function useVendorBalanceQuery(vendorId: string) {
  return useQuery<VendorBalance | null>({
    queryKey: ['vendorBalance', vendorId],
    queryFn: async () => {
      const balances = await getVendorBalances(vendorId);
      return balances.length > 0 ? balances[0] : null;
    },
    enabled: !!vendorId,
  });
}

export function useTransactionsQuery(filters?: TransactionQueryFilters, enabled = true) {
  return useQuery<Transaction[]>({
    queryKey: ['transactions', filters],
    queryFn: async () => {
      const logs = await getTransactions(filters);
      return logs.map((log: any) => ({
        transaction_id: log.visit_id,
        visit_id: log.visit_id,
        timestamp: log.timestamp,
        date: log.date,
        vendor_id: log.vendor_id,
        vendor_name: log.vendor_name,
        product_id: log.product_id,
        product_name: log.product_name,
        sales_rep_id: log.sales_rep_id,
        sales_rep_name: log.sales_rep_name,
        effective_sales_rep_id: log.effective_sales_rep_id,
        effective_sales_rep_name: log.effective_sales_rep_name,
        effective_sales_rep_identity_key: log.effective_sales_rep_identity_key,
        representative_scope: log.representative_scope,
        creator_role: log.creator_role,
        creator_sales_rep_id: log.creator_sales_rep_id,
        creator_identity_key: log.creator_identity_key,
        updated_by_role: log.updated_by_role,
        updated_by_sales_rep_id: log.updated_by_sales_rep_id,
        updated_by_identity_key: log.updated_by_identity_key,
        opening_stock: Number(log.opening_stock) || 0,
        stock_added: Number(log.stock_added) || 0,
        restock_lines: Array.isArray(log.restock_lines) ? log.restock_lines : [],
        payment_allocations: Array.isArray(log.payment_allocations) ? log.payment_allocations : [],
        payment_source_recorded: Boolean(log.payment_source_recorded),
        unit_price: Number(log.unit_price) || 0,
        cash_collected: Number(log.cash_collected) || 0,
        cash_collected_exact: log.cash_collected_exact == null ? '0.00' : String(log.cash_collected_exact),
        expected_cash_exact: log.expected_cash_exact == null ? '0.00' : String(log.expected_cash_exact),
        cash_collection_date: log.cash_collection_date,
        effective_cash_collection_date: log.effective_cash_collection_date,
        effective_sales_activity_date: log.effective_sales_activity_date,
        cash_collection_date_is_fallback: Boolean(log.cash_collection_date_is_fallback),
        closing_stock: Number(log.closing_stock) || 0,
        sales_rep: log.sales_rep_id || '',
        actor: log.actor || '',
        created_by: log.created_by,
        updated_by: log.updated_by,
        updated_by_name: log.updated_by_name,
        notes: log.notes || '',
        is_reversed: Boolean(log.is_reversed),
        reversed_at: log.reversed_at,
        reversed_by: log.reversed_by,
        reversed_by_name: log.reversed_by_name,
        reversal_reason: log.reversal_reason,
        reversal_operation_id: log.reversal_operation_id,
      }));
    },
    enabled,
  });
}

export function useVendorBalancesQuery(enabled = true) {
  return useQuery({
    queryKey: ['vendorBalances'],
    queryFn: () => getVendorBalances(),
    enabled,
  });
}

export function useVendorsOwingQuery() {
  return useQuery({
    queryKey: ['vendorsOwing'],
    queryFn: () => getVendorsOwing(),
  });
}

export function useProductsQuery(filters?: { productId?: string }) {
  return useQuery({
    queryKey: ['products', filters],
    queryFn: () => getProducts(filters),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useFactoryInventoryQuery(filters?: { productId?: string }, enabled = true) {
  const [urlFilters, setUrlFilters] = useState<{ productId?: string }>({});
  useEffect(() => { const params = new URLSearchParams(window.location.search); setUrlFilters({ productId: params.get('productId') || undefined }); }, []);
  const effectiveFilters = filters ?? urlFilters;
  return useQuery<FactoryInventory[]>({ queryKey: ['factoryInventory', effectiveFilters], queryFn: () => getFactoryInventory(effectiveFilters), enabled });
}

export function useFactoryMovementsQuery(filters?: { startDate?: string; endDate?: string; productId?: string; movementType?: string }, enabled = true) {
  const [urlFilters, setUrlFilters] = useState<{ startDate?: string; endDate?: string; productId?: string }>({});
  useEffect(() => { const params = new URLSearchParams(window.location.search); setUrlFilters({ startDate: params.get('startDate') || undefined, endDate: params.get('endDate') || undefined, productId: params.get('productId') || undefined }); }, []);
  const effectiveFilters = filters ?? urlFilters;
  return useQuery<FactoryStockMovement[]>({ queryKey: ['factoryMovements', effectiveFilters], queryFn: () => getFactoryMovements(effectiveFilters), enabled });
}
export function useFactoryRevisionsQuery(eventId?: string) { return useQuery<any[]>({ queryKey: ['factoryRevisions', eventId], queryFn: () => getFactoryRevisions(eventId as string), enabled: Boolean(eventId) }); }

export function useCreateFactoryMovementMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createFactoryMovement,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['factoryInventory'] });
      queryClient.invalidateQueries({ queryKey: ['factoryMovements'] });
    },
  });
}
export function useEditFactoryMovementMutation() { const queryClient = useQueryClient(); return useMutation({ mutationFn: editFactoryMovement, onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['factoryInventory'] }); queryClient.invalidateQueries({ queryKey: ['factoryMovements'] }); } }); }
export function useReverseFactoryMovementMutation() { const queryClient = useQueryClient(); return useMutation({ mutationFn: reverseFactoryMovement, onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['factoryInventory'] }); queryClient.invalidateQueries({ queryKey: ['factoryMovements'] }); } }); }

export function useFactoryContainerInventoryQuery(enabled = true) {
  return useQuery<FactoryContainerInventory[]>({ queryKey: ['factoryContainerInventory'], queryFn: getFactoryContainerInventory, enabled });
}

export function useFactoryContainerMovementsQuery() {
  return useQuery<FactoryContainerMovement[]>({ queryKey: ['factoryContainerMovements'], queryFn: getFactoryContainerMovements });
}
export function useFactoryContainerRevisionsQuery(movementId?: string) { return useQuery<any[]>({ queryKey: ['factoryContainerRevisions', movementId], queryFn: () => getFactoryContainerRevisions(movementId as string), enabled: Boolean(movementId) }); }

export function useCreateFactoryContainerMovementMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createFactoryContainerMovement,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['factoryContainerInventory'] });
      queryClient.invalidateQueries({ queryKey: ['factoryContainerMovements'] });
    },
  });
}
export function useEditFactoryContainerMovementMutation() { const queryClient = useQueryClient(); return useMutation({ mutationFn: editFactoryContainerMovement, onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['factoryContainerInventory'] }); queryClient.invalidateQueries({ queryKey: ['factoryContainerMovements'] }); } }); }
export function useReverseFactoryContainerMovementMutation() { const queryClient = useQueryClient(); return useMutation({ mutationFn: reverseFactoryContainerMovement, onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['factoryContainerInventory'] }); queryClient.invalidateQueries({ queryKey: ['factoryContainerMovements'] }); } }); }

export function useAuthQuery() {
  return useQuery<SessionVerificationResult>({
    queryKey: ['auth'],
    queryFn: async () => {
      const response = await fetch('/api/auth');
      if (!response.ok) {
        throw new Error('Unable to fetch auth session.');
      }
      return response.json() as Promise<SessionVerificationResult>;
    },
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useSalesRepsQuery(enabled = true) {
  return useQuery({
    queryKey: ['salesReps'],
    queryFn: () => getSalesReps(),
    enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useDeliveriesQuery(filters?: { status?: string; productId?: string; unassigned?: boolean; vendor?: string; location?: string; dateDelivered?: string }, enabled = true) {
  return useQuery<DeliveryRecord[]>({
    queryKey: ['deliveries', filters],
    queryFn: () => getDeliveries(filters),
    enabled,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useDeliveryQuery(deliveryId?: string) {
  return useQuery<DeliveryRecord | null>({
    queryKey: ['delivery', deliveryId],
    queryFn: () => getDelivery(deliveryId ?? ''),
    enabled: !!deliveryId,
  });
}

export function useDeliveryUsersQuery(enabled = true) {
  return useQuery<DeliveryUserOption[]>({
    queryKey: ['deliveryUsers'],
    queryFn: () => getDeliveryUsers(),
    enabled,
  });
}

export function useProductQuery(productId: string) {
  return useQuery({
    queryKey: ['product', productId],
    queryFn: () => getProduct(productId),
    enabled: !!productId,
  });
}

export function useSalesRepQuery(salesRepId: string) {
  return useQuery({
    queryKey: ['salesRep', salesRepId],
    queryFn: () => getSalesRep(salesRepId),
    enabled: !!salesRepId,
  });
}

export function useStatsQuery(
  filters?: { vendorId?: string; salesRepId?: string; productId?: string; startDate?: string; endDate?: string; market?: string },
  options?: { enabled?: boolean }
): UseQueryResult<DashboardStats, Error> {
  return useQuery<DashboardStats, Error, DashboardStats>({
    queryKey: ['stats', filters],
    queryFn: () => getStats(filters),
    initialData: DEFAULT_DASHBOARD_STATS,
    enabled: options?.enabled,
  });
}

export function useTransactionsByVendorQuery(vendorId: string) {
  return useQuery<Transaction[]>({
    queryKey: ['transactions', vendorId],
    queryFn: async () => {
      const logs = await getTransactionsByVendor(vendorId);
      return logs.map((log: any) => ({
        transaction_id: log.visit_id,
        visit_id: log.visit_id,
        timestamp: log.timestamp,
        date: log.date,
        vendor_id: log.vendor_id,
        vendor_name: log.vendor_name,
        product_id: log.product_id,
        product_name: log.product_name,
        sales_rep_id: log.sales_rep_id,
        sales_rep_name: log.sales_rep_name,
        opening_stock: Number(log.opening_stock) || 0,
        stock_added: Number(log.stock_added) || 0,
        restock_lines: Array.isArray(log.restock_lines) ? log.restock_lines : [],
        payment_allocations: Array.isArray(log.payment_allocations) ? log.payment_allocations : [],
        payment_source_recorded: Boolean(log.payment_source_recorded),
        cash_collected: Number(log.cash_collected) || 0,
        cash_collection_date: log.cash_collection_date,
        effective_cash_collection_date: log.effective_cash_collection_date,
        cash_collection_date_is_fallback: Boolean(log.cash_collection_date_is_fallback),
        closing_stock: Number(log.closing_stock) || 0,
        sales_rep: log.sales_rep_id || '',
        actor: log.actor || '',
        created_by: log.created_by,
        notes: log.notes || '',
        is_reversed: Boolean(log.is_reversed),
        reversed_at: log.reversed_at,
        reversed_by: log.reversed_by,
        reversed_by_name: log.reversed_by_name,
        reversal_reason: log.reversal_reason,
        reversal_operation_id: log.reversal_operation_id,
      }));
    },
    enabled: !!vendorId,
  });
}

export function useCreateVendorMutation() {
  const queryClient = useQueryClient();
  return useMutation<Vendor, Error, Parameters<typeof createVendor>[0]>({
    mutationFn: createVendor,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useUpdateVendorMutation() {
  const queryClient = useQueryClient();
  return useMutation<Vendor, Error, { id: string; payload: Parameters<typeof updateVendor>[1] }>({
    mutationFn: ({ id, payload }) => updateVendor(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
      queryClient.invalidateQueries({ queryKey: ['vendor'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useDeleteVendorMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vendorId: string) => deleteVendor(vendorId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
    },
  });
}

export function usePreviewSecondaryIdCorrectionsMutation() {
  return useMutation({ mutationFn: previewSecondaryIdCorrections });
}

export function useCorrectSecondaryIdsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: correctSecondaryIds,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
    },
  });
}

export function useCreateDeliveryMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, Parameters<typeof createDelivery>[0]>({
    mutationFn: createDelivery,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deliveries'] });
      queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
    },
  });
}

export function useDeliveryAccountabilityQuery(deliveryId?: string, enabled = true) {
  return useQuery({
    queryKey: ['deliveryAccountability', deliveryId],
    queryFn: () => getDeliveryAccountability(deliveryId ?? ''),
    enabled: enabled && !!deliveryId,
  });
}

export function useRecordAccountabilityCollectionMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ deliveryId, payload }: { deliveryId: string; payload: Parameters<typeof recordAccountabilityCollection>[1] }) => recordAccountabilityCollection(deliveryId, payload), onSuccess: (_data, variables) => { client.invalidateQueries({ queryKey: ['deliveryAccountability', variables.deliveryId] }); client.invalidateQueries({ queryKey: ['delivery', variables.deliveryId] }); } });
}

export function useRecordAccountabilityReturnMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ deliveryId, payload }: { deliveryId: string; payload: Parameters<typeof recordAccountabilityReturn>[1] }) => recordAccountabilityReturn(deliveryId, payload), onSuccess: (_data, variables) => { client.invalidateQueries({ queryKey: ['deliveryAccountability', variables.deliveryId] }); client.invalidateQueries({ queryKey: ['delivery', variables.deliveryId] }); } });
}

export function useAccountabilityAgentsQuery(enabled = true) {
  return useQuery({ queryKey: ['accountabilityAgents'], queryFn: getAccountabilityAgents, enabled, staleTime: 60 * 1000 });
}

export function useAccountabilityTransfersQuery(enabled = true) {
  return useQuery({ queryKey: ['accountabilityTransfers'], queryFn: getAccountabilityTransfers, enabled, staleTime: 15 * 1000 });
}

export function useInitiateAccountabilityTransferMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ deliveryId, payload }: { deliveryId: string; payload: Parameters<typeof initiateAccountabilityTransfer>[1] }) => initiateAccountabilityTransfer(deliveryId, payload), onSuccess: () => { client.invalidateQueries({ queryKey: ['accountabilityTransfers'] }); client.invalidateQueries({ queryKey: ['deliveryAccountability'] }); client.invalidateQueries({ queryKey: ['delivery'] }); } });
}

export function useDecideAccountabilityTransferMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ transferId, action, reason }: { transferId: string; action: 'accept' | 'reject' | 'cancel'; reason?: string }) => decideAccountabilityTransfer(transferId, action, reason), onSuccess: () => { client.invalidateQueries({ queryKey: ['accountabilityTransfers'] }); client.invalidateQueries({ queryKey: ['deliveryAccountability'] }); client.invalidateQueries({ queryKey: ['delivery'] }); } });
}

export function useAddDeliveryItemsMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; items: DeliveryItem[] }>({
    mutationFn: ({ deliveryId, items }) => addDeliveryItems(deliveryId, items),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['deliveries'] });
      queryClient.invalidateQueries({ queryKey: ['delivery', variables.deliveryId] });
      queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
    },
  });
}

export function useUpdateDeliveryDateMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; deliveryDate: string }>({
    mutationFn: ({ deliveryId, deliveryDate }) => updateDeliveryDate(deliveryId, deliveryDate),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['deliveries'] });
      queryClient.invalidateQueries({ queryKey: ['delivery', variables.deliveryId] });
    },
  });
}

export function useUpdateDeliveryDetailsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ deliveryId, deliveryDate, cookingLocation }: { deliveryId: string; deliveryDate: string; cookingLocation?: 'Home' | 'Workplace' }) => updateDeliveryDetails(deliveryId, { delivery_date: deliveryDate, ...(cookingLocation ? { cooking_location: cookingLocation } : {}) }),
    onSuccess: (delivery) => {
      queryClient.setQueryData(['delivery', delivery.delivery_id], delivery);
      queryClient.invalidateQueries({ queryKey: ['deliveries'] });
    },
  });
}

export function useClaimDeliveryMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; comment?: string }>(
    {
      mutationFn: ({ deliveryId, comment }) => claimDelivery(deliveryId, comment),
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: ['deliveries'] });
        queryClient.invalidateQueries({ queryKey: ['delivery'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryActivity', variables.deliveryId] });
      },
    }
  );
}

export function useMarkDeliveryDeliveredMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; comment?: string; emptyGallonsReceived?: number; returnableReceipts?: Array<{ scheme_id: string; quantity_received: string }> }>(
    {
      mutationFn: ({ deliveryId, comment, emptyGallonsReceived, returnableReceipts }) => markDeliveryDelivered(deliveryId, comment, emptyGallonsReceived ?? 0, returnableReceipts),
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: ['deliveries'] });
        queryClient.invalidateQueries({ queryKey: ['delivery'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
        queryClient.invalidateQueries({ queryKey: ['returnableAccounts'] });
        queryClient.invalidateQueries({ queryKey: ['returnableHistory'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryActivity', variables.deliveryId] });
      },
    }
  );
}

export function useReturnableSchemesQuery(includeInactive = false, enabled = true) {
  return useQuery({ queryKey: ['returnableSchemes', includeInactive], queryFn: () => getReturnableSchemes(includeInactive), staleTime: 60_000, enabled });
}
export function useReturnableProductsQuery(enabled = true) {
  return useQuery({ queryKey: ['returnableProducts'], queryFn: getReturnableProducts, enabled, staleTime: 60_000 });
}
export function useReturnableSchemeVersionsQuery(schemeId: string, enabled = true) {
  return useQuery({ queryKey: ['returnableSchemeVersions', schemeId], queryFn: () => getReturnableSchemeVersions(schemeId), enabled: enabled && Boolean(schemeId) });
}
export function useReturnableAccountsQuery(filters: { search?: string; schemeId?: string; page?: number; pageSize?: number }, enabled = true) {
  return useQuery<{ items: ReturnableAccount[]; total: number }>({
    queryKey: ['returnableAccounts', filters], queryFn: () => getReturnableAccounts(filters),
    staleTime: 15_000, refetchOnWindowFocus: true, enabled,
  });
}
export function useReturnableManagementOverviewQuery(enabled = true) {
  return useQuery({
    queryKey: ['returnableManagementOverview'],
    queryFn: getReturnableManagementOverview,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    enabled,
  });
}
export function useReturnableHistoryQuery(vendorId: string, schemeId: string, page = 1, enabled = true) {
  return useQuery({ queryKey: ['returnableHistory', vendorId, schemeId, page], queryFn: () => getReturnableHistory(vendorId, schemeId, page), enabled });
}

export function useReassignDeliveryMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; deliveryUserId: string; comment?: string }>(
    {
      mutationFn: ({ deliveryId, deliveryUserId, comment }) => reassignDelivery(deliveryId, deliveryUserId, comment),
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: ['deliveries'] });
        queryClient.invalidateQueries({ queryKey: ['delivery'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryActivity', variables.deliveryId] });
      },
    }
  );
}

export function useCancelDeliveryMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryRecord, Error, { deliveryId: string; comment?: string }>(
    {
      mutationFn: ({ deliveryId, comment }) => cancelDelivery(deliveryId, comment),
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: ['deliveries'] });
        queryClient.invalidateQueries({ queryKey: ['delivery'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryPreparationSummary'] });
        queryClient.invalidateQueries({ queryKey: ['deliveryActivity', variables.deliveryId] });
      },
    }
  );
}

export function useCreateProductMutation() {
  const queryClient = useQueryClient();
  return useMutation<Product, Error, Parameters<typeof createProduct>[0]>({
    mutationFn: createProduct,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useUpdateProductMutation() {
  const queryClient = useQueryClient();
  return useMutation<Product, Error, { id: string; payload: Parameters<typeof updateProduct>[1] }>({
    mutationFn: ({ id, payload }) => updateProduct(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useCreateSalesRepMutation() {
  const queryClient = useQueryClient();
  return useMutation<SalesRep, Error, Parameters<typeof createSalesRep>[0]>({
    mutationFn: createSalesRep,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['salesReps'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useUpdateSalesRepMutation() {
  const queryClient = useQueryClient();
  return useMutation<SalesRep, Error, { id: string; payload: Parameters<typeof updateSalesRep>[1] }>({
    mutationFn: ({ id, payload }) => updateSalesRep(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['salesReps'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });
}

export function useCreateVisitMutation() {
  const queryClient = useQueryClient();

  return useMutation<VisitResult, Error, Parameters<typeof createVisit>[0]>({
    mutationFn: createVisit,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorInventory'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
    },
  });
}

export function useReverseVisitMutation() {
  const queryClient = useQueryClient();
  return useMutation<ReverseVisitResult, Error, Parameters<typeof reverseVisit>[0]>({
    mutationFn: reverseVisit,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['vendorInventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalance'] });
      queryClient.invalidateQueries({ queryKey: ['vendor'] });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalances'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsOwing'] });
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsPage'] });
      queryClient.invalidateQueries({ queryKey: ['vendorStatistics'] });
    },
  });
}

export function useDeliveryActivityQuery(deliveryId?: string) {
  return useQuery({
    queryKey: ['deliveryActivity', deliveryId],
    queryFn: () => getDeliveryActivity(deliveryId ?? ''),
    enabled: !!deliveryId,
  });
}

export function useAddDeliveryCommentMutation() {
  const queryClient = useQueryClient();
  return useMutation<DeliveryActivity[], Error, { deliveryId: string; comment: string }>({
    mutationFn: ({ deliveryId, comment }) => addDeliveryComment(deliveryId, comment),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['deliveryActivity', variables.deliveryId] });
      queryClient.invalidateQueries({ queryKey: ['deliveries'] });
      queryClient.invalidateQueries({ queryKey: ['delivery', variables.deliveryId] });
    },
  });
}

export function useDeliveryPreparationSummaryQuery(enabled = true) {
  return useQuery<DeliveryPreparationSummary>({
    queryKey: ['deliveryPreparationSummary'],
    queryFn: getDeliveryPreparationSummary,
    enabled,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useForemanDeliveryPreparationSummaryQuery(enabled = true) {
  return useQuery<DeliveryPreparationSummary>({
    queryKey: ['foremanDeliveryPreparationSummary'],
    queryFn: getForemanDeliveryPreparationSummary,
    enabled,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useTransferStockMutation() {
  const queryClient = useQueryClient();
  return useMutation<any, Error, Parameters<typeof transferStock>[0]>({
    mutationFn: transferStock,
    onSuccess: (_data, variables) => {
      for (const vendorId of [variables.source_vendor_id, variables.destination_vendor_id]) {
        queryClient.invalidateQueries({ queryKey: ['vendorInventory', vendorId] });
        queryClient.invalidateQueries({ queryKey: ['vendorBalance', vendorId] });
        queryClient.invalidateQueries({ queryKey: ['vendor', vendorId] });
        queryClient.invalidateQueries({ queryKey: ['inventory', vendorId] });
      }
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalances'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsOwing'] });
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
    },
  });
}

export function useProductObligationsQuery(vendorId: string, productId: string, enabled = true) {
  return useQuery({
    queryKey: ['productObligations', vendorId, productId],
    queryFn: () => getProductObligations(vendorId, productId),
    enabled: enabled && Boolean(vendorId && productId),
    staleTime: 0,
  });
}

export function useRetrieveStockMutation() {
  const queryClient = useQueryClient();
  return useMutation<any, Error, Parameters<typeof retrieveStock>[0]>({
    mutationFn: retrieveStock,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['vendorInventory', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalance', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['vendor', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['inventory', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalances'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsOwing'] });
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
    },
  });
}

export function useResolveVendorInventoryValuationMutation() {
  const queryClient = useQueryClient();
  return useMutation<any, Error, Parameters<typeof resolveVendorInventoryValuation>[0]>({
    mutationFn: resolveVendorInventoryValuation,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['vendorInventory', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalance', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['vendor', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
    },
  });
}

export function useCreateSupplyMutation() {
  const queryClient = useQueryClient();

  return useMutation<any, Error, Parameters<typeof createSupply>[0]>({
    mutationFn: createSupply,
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['vendorInventory', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['vendor', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['visitLogs', variables.vendor_id] });
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
    },
  });
}

export function useAdminActivityQuery(filters?: { startDate?: string; endDate?: string; actionType?: string; adminId?: string; vendorId?: string; sourceVendorId?: string; productId?: string; search?: string }, options?: { enabled?: boolean }) {
  return useQuery<AdminActivityRecord[]>({
    queryKey: ['adminActivity', filters],
    queryFn: () => getAdminActivity(filters),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled: options?.enabled ?? true,
  });
}

export function useStockRetrievalReversalPreviewQuery(movementId: string | null) {
  return useQuery({
    queryKey: ['stockRetrievalReversalPreview', movementId],
    queryFn: () => getStockRetrievalReversalPreview(movementId as string),
    enabled: Boolean(movementId),
    staleTime: 0,
  });
}

export function useReverseStockRetrievalMutation() {
  const queryClient = useQueryClient();
  return useMutation<any, Error, { movement_id: string; reason: string; operation_id?: string }>({
    mutationFn: reverseStockRetrieval,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
      queryClient.invalidateQueries({ queryKey: ['vendorInventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalance'] });
      queryClient.invalidateQueries({ queryKey: ['vendorProductFinancials'] });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['vendorsOwing'] });
    },
  });
}

export function useCompensateStockRetrievalDispositionMutation() {
  const queryClient = useQueryClient();
  return useMutation<any, Error, { movement_id: string; reason: string }>({
    mutationFn: compensateStockRetrievalDisposition,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['adminActivity'] });
      queryClient.invalidateQueries({ queryKey: ['vendorBalance'] });
      queryClient.invalidateQueries({ queryKey: ['vendorProductFinancials'] });
      queryClient.invalidateQueries({ queryKey: ['transactionsByVendor'] });
    },
  });
}
