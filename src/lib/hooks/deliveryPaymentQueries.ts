'use client';

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { correctDeliveryPayment, createDeliveryPaymentOption, getAccountabilityPaymentOptions, getDeliveryPaymentOptions, getDeliveryPayments, getDeliveryPaymentSummary, recordDeliveryPayment, updateDeliveryPaymentOption } from '@/lib/api/deliveryPayments';
import type { DeliveryRecord } from '@/lib/types';
import { sumDeliveryPaymentAmounts } from '@/lib/deliveryPaymentInput.mjs';

export function useDeliveryPaymentOptionsQuery(includeInactive = false, enabled = true) {
  return useQuery({ queryKey: ['deliveryPaymentOptions', includeInactive], queryFn: () => getDeliveryPaymentOptions(includeInactive), enabled, staleTime: 60 * 1000 });
}

export function useAccountabilityPaymentOptionsQuery(enabled = true) {
  return useQuery({ queryKey: ['accountabilityPaymentOptions'], queryFn: getAccountabilityPaymentOptions, enabled, staleTime: 60 * 1000 });
}

export function useCreateDeliveryPaymentOptionMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: createDeliveryPaymentOption, onSuccess: () => { client.invalidateQueries({ queryKey: ['deliveryPaymentOptions'] }); } });
}

export function useUpdateDeliveryPaymentOptionMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ id, payload }: { id: string; payload: { name?: string; is_active?: boolean } }) => updateDeliveryPaymentOption(id, payload), onSuccess: () => { client.invalidateQueries({ queryKey: ['deliveryPaymentOptions'] }); } });
}

export function useDeliveryPaymentsQuery(deliveryId?: string, enabled = true) {
  return useQuery({ queryKey: ['deliveryPayments', deliveryId], queryFn: () => getDeliveryPayments(deliveryId ?? ''), enabled: Boolean(deliveryId) && enabled });
}

export function useDeliveryPaymentsSummaryQuery(deliveries: DeliveryRecord[], enabled = true) {
  const results = useQueries({
    queries: deliveries.map((delivery) => ({
      queryKey: ['deliveryPayments', delivery.delivery_id],
      queryFn: () => getDeliveryPayments(delivery.delivery_id),
      enabled,
    })),
  });
  const payments = results.flatMap((result, index) => (result.data?.payments ?? []).map((payment) => ({
    ...payment,
    delivery: deliveries[index],
  })));
  return {
    payments,
    total_amount: sumDeliveryPaymentAmounts(payments.map((payment) => payment.amount)),
    isLoading: enabled && results.some((result) => result.isLoading),
    isError: enabled && results.some((result) => result.isError),
  };
}

export function useDeliveryPaymentSummaryQuery(filters: { date: string; location?: string; vendor?: string }, enabled = true) {
  return useQuery({
    queryKey: ['deliveryPaymentSummary', filters],
    queryFn: () => getDeliveryPaymentSummary(filters),
    enabled,
  });
}

export function useRecordDeliveryPaymentMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ deliveryId, amount, paymentOptionId, idempotencyKey }: { deliveryId: string; amount: number | string; paymentOptionId: string; idempotencyKey: string }) => recordDeliveryPayment(deliveryId, Number(amount), paymentOptionId, idempotencyKey), onSuccess: (_data, variables) => { client.invalidateQueries({ queryKey: ['deliveryPayments', variables.deliveryId] }); client.invalidateQueries({ queryKey: ['deliveryPaymentSummary'] }); } });
}

export function useCorrectDeliveryPaymentMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ deliveryId, paymentId, amount, reason, operationId }: { deliveryId: string; paymentId: string; amount: number; reason: string; operationId?: string }) => correctDeliveryPayment(deliveryId, paymentId, amount, reason, operationId),
    onSuccess: (_data, variables) => {
      client.invalidateQueries({ queryKey: ['deliveryPayments', variables.deliveryId] });
      client.invalidateQueries({ queryKey: ['deliveryPaymentSummary'] });
    },
  });
}
