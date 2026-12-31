'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  useAuthQuery,
  useAddDeliveryCommentMutation,
  useAddDeliveryItemsMutation,
  useCancelDeliveryMutation,
  useClaimDeliveryMutation,
  useDeliveryQuery,
  useDeliveryActivityQuery,
  useDeliveryUsersQuery,
  useMarkDeliveryDeliveredMutation,
  useReassignDeliveryMutation,
  useProductsQuery,
  useUpdateDeliveryDateMutation,
  useUpdateDeliveryDetailsMutation,
  useReturnableSchemesQuery,
  useReturnableAccountsQuery,
} from '@/lib/hooks/queries';
import { useCorrectDeliveryPaymentMutation, useDeliveryPaymentOptionsQuery, useDeliveryPaymentsQuery, useRecordDeliveryPaymentMutation } from '@/lib/hooks/deliveryPaymentQueries';
import { canRecordDeliveryPayment, isAdminRole } from '@/lib/authorization';
import { useEffectivePermissionQuery } from '@/lib/hooks/userQueries';
import type { DeliveryItem } from '@/lib/types';
import { DeliveryLocationReporter } from './delivery-location-reporter';
import { DeliveryNavigationActions } from './delivery-navigation-actions';
import { formatDateOnly } from '@/lib/dateOnly';
import { canSubmitDeliveryPayment, completeDeliveryPaymentIntent, deliveryPaymentIntentStorageKey, formatDeliveryPaymentAmount, formatDeliveryPaymentCents, inspectDeliveryPaymentIntentStorage, parseDeliveryPaymentAmount } from '@/lib/deliveryPaymentInput.mjs';

interface DeliveryDetailsProps {
  deliveryId: string;
}

const statusLabels: Record<string, string> = {
  pending: 'Pending',
  ongoing: 'Ongoing',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const statusClassNames: Record<string, string> = {
  pending: 'bg-rose-100 text-rose-700',
  ongoing: 'bg-blue-100 text-blue-700',
  delivered: 'bg-emerald-100 text-emerald-700',
};

const priorityLabels: Record<string, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'Urgent',
};

export function DeliveryDetails({ deliveryId }: DeliveryDetailsProps) {
  const authQuery = useAuthQuery();
  const { data: delivery, isLoading, isError } = useDeliveryQuery(deliveryId);
  const { data: activities = [], isLoading: activitiesLoading } = useDeliveryActivityQuery(deliveryId);
  const claimMutation = useClaimDeliveryMutation();
  const deliverMutation = useMarkDeliveryDeliveredMutation();
  const reassignMutation = useReassignDeliveryMutation();
  const cancelMutation = useCancelDeliveryMutation();
  const addCommentMutation = useAddDeliveryCommentMutation();
  const addItemsMutation = useAddDeliveryItemsMutation();
  const updateDeliveryDateMutation = useUpdateDeliveryDateMutation();
  const updateDeliveryDetailsMutation = useUpdateDeliveryDetailsMutation();
  const recordPaymentMutation = useRecordDeliveryPaymentMutation();
  const correctPaymentMutation = useCorrectDeliveryPaymentMutation();
  const { data: products = [], isLoading: productsLoading, isError: productsError } = useProductsQuery();

  const currentUserId = authQuery.data?.userId ?? '';
  const currentRole = authQuery.data?.role;
  const isDeliveryUser = currentRole === 'delivery';
  const isAdminOrSupervisor = currentRole === 'admin' || currentRole === 'super_admin' || currentRole === 'supervisor';
  const deliverPermission = useEffectivePermissionQuery('deliveries.deliver', Boolean(currentRole));
  const returnablePermission = useEffectivePermissionQuery('returnables.returns.record', Boolean(currentRole));
  const paymentOptionsQuery = useDeliveryPaymentOptionsQuery(false, Boolean(currentRole));
  const paymentsQuery = useDeliveryPaymentsQuery(deliveryId, Boolean(currentRole));

  const isActionable = delivery?.status === 'pending' || delivery?.status === 'ongoing';
  const canClaim = isDeliveryUser && delivery?.status === 'pending';
  const canDeliverSelf = isDeliveryUser && delivery?.status === 'ongoing' && delivery?.claimed_by === currentUserId;
  const canCompleteAsAdmin = isAdminOrSupervisor && isActionable;
  const canMarkDelivered = deliverPermission.data === true && (canDeliverSelf || canCompleteAsAdmin);
  const canReassign = isAdminOrSupervisor && isActionable;
  const canCancel = isAdminOrSupervisor && isActionable;
  const canAddItems = (currentRole === 'agent' || isAdminOrSupervisor) && isActionable;
  const canRecordPayment = canRecordDeliveryPayment(currentRole);
  const canUseReturnableWorkflow = returnablePermission.data === true;
  const returnableSchemesQuery = useReturnableSchemesQuery(false, canUseReturnableWorkflow && canMarkDelivered);
  const returnableSchemes = (returnableSchemesQuery.data ?? []).filter((scheme) => scheme.current_version);
  const returnableBalancesQuery = useReturnableAccountsQuery(
    { search: delivery?.vendor_id ?? undefined, page: 1, pageSize: 100 },
    canUseReturnableWorkflow && canMarkDelivered && Boolean(delivery?.vendor_id),
  );
  const returnableBalances = returnableBalancesQuery.data?.items ?? [];

  const { data: deliveryUsers = [] } = useDeliveryUsersQuery(canReassign);
  const [reassignTarget, setReassignTarget] = useState('');
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [actionComment, setActionComment] = useState('');
  const [returnableQuantities, setReturnableQuantities] = useState<Record<string, string>>({});
  const [standaloneComment, setStandaloneComment] = useState('');
  const [showCommentForm, setShowCommentForm] = useState(false);
  const [showItemsForm, setShowItemsForm] = useState(false);
  const [additionalItems, setAdditionalItems] = useState([{ product_id: '', quantity: 1 }]);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentOptionId, setPaymentOptionId] = useState('');
  const [paymentIntentKey, setPaymentIntentKey] = useState<string | null>(null);
  const [paymentIntentBlocked, setPaymentIntentBlocked] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [editingPaymentAmount, setEditingPaymentAmount] = useState('');
  const [editingPaymentReason, setEditingPaymentReason] = useState('');
  const [editingDeliveryDate, setEditingDeliveryDate] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState('');
  const [cookingLocation, setCookingLocation] = useState<'Home' | 'Workplace' | ''>('');

  useEffect(() => {
    if (delivery) {
      setDeliveryDate(delivery.delivery_date ?? '');
      setCookingLocation(delivery.cooking_location ?? '');
    }
  }, [delivery]);

  useEffect(() => {
    if (!currentUserId || !deliveryId || typeof window === 'undefined') return;
    const inspected = inspectDeliveryPaymentIntentStorage(window.localStorage, deliveryId, currentUserId);
    if (inspected.status === 'blocked') {
      setPaymentIntentBlocked(true);
      return;
    }
    if (inspected.status === 'restore' && inspected.intents.length > 0) {
      const intent = inspected.intents[0];
      setPaymentIntentKey(intent.key);
      setPaymentAmount(formatDeliveryPaymentCents(intent.amountCents) ?? '');
      setPaymentOptionId(intent.paymentOptionId);
    }
  }, [currentUserId, deliveryId]);

  useEffect(() => {
    if (!returnableSchemes.length) return;
    setReturnableQuantities((current) => {
      const next = { ...current };
      for (const scheme of returnableSchemes) if (next[scheme.scheme_id] === undefined) next[scheme.scheme_id] = '0';
      return next;
    });
  }, [returnableSchemes]);

  const assignedToLabel = useMemo(() => {
    if (!delivery?.claimed_by) {
      return 'Unassigned';
    }
    return delivery.claimed_by_name || 'Unknown user';
  }, [delivery]);

  const canAddComment = currentRole === 'agent' || currentRole === 'admin' || currentRole === 'super_admin' || currentRole === 'supervisor' || (currentRole === 'delivery' && (delivery?.status === 'pending' || delivery?.claimed_by === currentUserId));
  const validReturnableQuantities = returnableSchemes.every((scheme) => {
    const raw = returnableQuantities[scheme.scheme_id] ?? '0';
    const numeric = Number(raw);
    const precision = scheme.current_version?.quantity_precision ?? 0;
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
    return raw.trim() !== '' && Number.isFinite(numeric) && numeric >= 0 && decimals <= precision;
  });

  if (isLoading) {
    return <div className="rounded-3xl border border-slate-200 bg-white p-6 text-slate-600">Loading delivery details…</div>;
  }

  if (isError || !delivery) {
    return <div className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-rose-700">Unable to load delivery details.</div>;
  }

  const handleDeliver = () => {
    if (canUseReturnableWorkflow && (!validReturnableQuantities || returnableSchemesQuery.isLoading || returnableSchemesQuery.isError || (Boolean(delivery.vendor_id) && (returnableBalancesQuery.isLoading || returnableBalancesQuery.isError)))) return;
    deliverMutation.mutate({
      deliveryId: delivery.delivery_id,
      comment: actionComment,
      ...(canUseReturnableWorkflow ? { returnableReceipts: delivery.vendor_id ? returnableSchemes.map((scheme) => ({ scheme_id: scheme.scheme_id, quantity_received: returnableQuantities[scheme.scheme_id] ?? '0' })) : [] } : {}),
    });
  };

  const handleReassign = () => {
    if (!reassignTarget) {
      return;
    }
    reassignMutation.mutate({ deliveryId: delivery.delivery_id, deliveryUserId: reassignTarget, comment: actionComment });
  };

  const handleCancel = () => {
    cancelMutation.mutate({ deliveryId: delivery.delivery_id, comment: actionComment });
    setShowCancelConfirm(false);
  };

  const handleAdditionalItemChange = (index: number, field: 'product_id' | 'quantity', value: string) => {
    setAdditionalItems((current) => current.map((item, itemIndex) => itemIndex === index ? {
      ...item,
      [field]: field === 'quantity' ? Number(value) : value,
    } : item));
  };

  const handleAddItems = () => {
    const items: DeliveryItem[] = additionalItems.map((item) => {
      const product = products.find((option) => option.product_id === item.product_id);
      return { product_id: item.product_id, product_name: product?.product_name ?? '', sku: product?.sku, quantity: item.quantity };
    });
    addItemsMutation.mutate({ deliveryId: delivery.delivery_id, items }, {
      onSuccess: () => {
        setAdditionalItems([{ product_id: '', quantity: 1 }]);
        setShowItemsForm(false);
      },
    });
  };

  const handleRecordPayment = () => {
    const parsed = parseDeliveryPaymentAmount(paymentAmount);
    if (!canSubmitDeliveryPayment(paymentIntentBlocked) || !paymentOptionId || !parsed) return;
    const key = paymentIntentKey ?? crypto.randomUUID();
    const intent = { key, deliveryId: delivery.delivery_id, actorUserId: currentUserId, amountCents: parsed.amountCents, amount: parsed.amount, paymentOptionId, storageKey: deliveryPaymentIntentStorageKey(currentUserId, delivery.delivery_id, key) };
    setPaymentIntentKey(key);
    window.localStorage.setItem(intent.storageKey, JSON.stringify(intent));
    recordPaymentMutation.mutate({ deliveryId: delivery.delivery_id, amount: parsed.amount, paymentOptionId, idempotencyKey: key }, {
      onSuccess: (result: any) => { completeDeliveryPaymentIntent(window.localStorage, intent, result.payment_id); setPaymentAmount(''); setPaymentOptionId(''); setPaymentIntentKey(null); },
    });
  };

  const handleCorrectPayment = (paymentId: string) => {
    const amount = Number(editingPaymentAmount);
    if (!Number.isFinite(amount) || amount < 0 || Math.round(amount * 100) !== amount * 100 || !editingPaymentReason.trim()) return;
    if (!window.confirm(`Correct this payment to ${amount.toLocaleString()}? The original amount will remain in the correction history.`)) return;
    correctPaymentMutation.mutate({ deliveryId: delivery.delivery_id, paymentId, amount, reason: editingPaymentReason.trim() }, {
      onSuccess: () => { setEditingPaymentId(null); setEditingPaymentAmount(''); setEditingPaymentReason(''); },
    });
  };

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-sm uppercase tracking-[0.22em] text-sidrah-500">Delivery details</p>
            <h1 className="mt-2 text-2xl font-semibold text-slate-900">{delivery.customer_name}</h1>
            {delivery.vendor_id || delivery.vendor_secondary_vendor_id ? <p className="mt-1 text-sm font-medium text-sidrah-700">Vendor ID: {delivery.vendor_id || 'Not available'}{delivery.vendor_secondary_vendor_id ? ` · Secondary ID: ${delivery.vendor_secondary_vendor_id}` : ''}</p> : null}
          </div>
          <div className="space-y-2 text-sm text-slate-700">
            <div>
              Status:{' '}
              <span className={`inline-flex px-2 py-1 text-xs font-semibold capitalize ${statusClassNames[delivery.status] ?? ''}`}>
                {statusLabels[delivery.status] ?? delivery.status}
              </span>
            </div>
            <div>Priority: <span className="font-semibold">{priorityLabels[delivery.priority] ?? 'Normal'}</span></div>
            <div>Created: {new Date(delivery.date_created).toLocaleString()}</div>
            <div>Delivery Date: {formatDateOnly(delivery.delivery_date)}</div>
            {delivery.cooking_location ? <div>Cooking Location: <span className={`font-semibold ${delivery.cooking_location === 'Home' ? 'text-emerald-700' : 'text-blue-700'}`}>{delivery.cooking_location}</span></div> : null}
            <div>Created by: {delivery.created_by_name || 'Unknown user'}</div>
            <div>Assigned to: {assignedToLabel}</div>
            {delivery.claimed_at ? <div>Claimed at: {new Date(delivery.claimed_at).toLocaleString()}</div> : null}
            {delivery.delivered_at ? <div>Delivered at: {new Date(delivery.delivered_at).toLocaleString()}</div> : null}
            {delivery.status === 'cancelled' ? (
              <>
                {delivery.cancelled_at ? <div>Cancelled at: {new Date(delivery.cancelled_at).toLocaleString()}</div> : null}
                <div>Cancelled by: {delivery.cancelled_by_name || 'Unknown user'}</div>
              </>
            ) : null}
          </div>
        </div>
        <div className="mt-5 border-t border-slate-100 pt-5">
          <p className="mb-2 text-sm font-semibold text-slate-900">Vendor location</p>
          {isDeliveryUser && delivery.claimed_by === currentUserId ? <DeliveryNavigationActions latitude={delivery.vendor_location_latitude} longitude={delivery.vendor_location_longitude} /> : <p className="rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-600">Directions are available to the assigned delivery user.</p>}
        </div>
      </div>

      {isAdminOrSupervisor && isActionable ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900">Delivery Date</h2>
            {!editingDeliveryDate ? <Button type="button" variant="secondary" onClick={() => setEditingDeliveryDate(true)}>Edit date</Button> : null}
          </div>
          {editingDeliveryDate ? (
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <label className="text-sm font-semibold text-slate-900">Delivery Date<input type="date" required value={deliveryDate} onChange={(event) => setDeliveryDate(event.target.value)} className="mt-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 font-normal" /></label>
              <label className="text-sm font-semibold text-slate-900">Cooking Location<select value={cookingLocation} onChange={(event) => setCookingLocation(event.target.value as typeof cookingLocation)} className="mt-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 font-normal"><option value="">Not specified</option><option value="Home">Home</option><option value="Workplace">Workplace</option></select></label>
              <Button type="button" onClick={() => updateDeliveryDetailsMutation.mutate({ deliveryId: delivery.delivery_id, deliveryDate, cookingLocation: cookingLocation || undefined }, { onSuccess: () => setEditingDeliveryDate(false) })} disabled={!deliveryDate || updateDeliveryDetailsMutation.isPending}>{updateDeliveryDetailsMutation.isPending ? 'Saving…' : 'Save details'}</Button>
              <Button type="button" variant="secondary" onClick={() => { setDeliveryDate(delivery.delivery_date ?? ''); setCookingLocation(delivery.cooking_location ?? ''); setEditingDeliveryDate(false); }}>Cancel</Button>
              {updateDeliveryDetailsMutation.error ? <p className="w-full text-sm text-rose-600">{updateDeliveryDetailsMutation.error.message}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <DeliveryLocationReporter
        deliveryId={delivery.delivery_id}
        active={isDeliveryUser && delivery.status === 'ongoing' && delivery.claimed_by === currentUserId}
      />

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft [&>div:nth-last-child(1)]:hidden">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Payments received</h2>
          <p className="mt-1 text-sm text-slate-600">Total received: <span className="font-semibold">{formatDeliveryPaymentAmount(String(paymentsQuery.data?.total_amount ?? 0)) ?? '0.00'}</span></p>
          </div>
        </div>
        {canRecordPayment ? (
          <div className="mt-4 grid gap-3 rounded-2xl border border-sidrah-100 bg-sidrah-50/40 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label className="text-sm font-semibold text-slate-900">Amount received<input type="number" min="0.01" step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 font-normal" /></label>
            <label className="text-sm font-semibold text-slate-900">Payment method<select value={paymentOptionId} onChange={(event) => setPaymentOptionId(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 font-normal"><option value="">Select method</option>{(paymentOptionsQuery.data ?? []).map((option) => <option key={option.payment_option_id} value={option.payment_option_id}>{option.name}</option>)}</select></label>
            <Button type="button" onClick={handleRecordPayment} disabled={!canSubmitDeliveryPayment(paymentIntentBlocked) || !paymentAmount || !paymentOptionId || !parseDeliveryPaymentAmount(paymentAmount) || recordPaymentMutation.isPending}>{recordPaymentMutation.isPending ? 'Recording…' : 'Record payment'}</Button>
            {recordPaymentMutation.error ? <p className="text-sm text-rose-600 sm:col-span-3">{recordPaymentMutation.error.message}</p> : null}
            {paymentIntentBlocked ? <p className="text-sm text-rose-600 sm:col-span-3">An earlier payment may have been recorded or could not be read safely. Refresh payment history before retrying.</p> : null}
            {paymentIntentKey && recordPaymentMutation.error && !paymentIntentBlocked ? <button type="button" className="text-left text-sm font-semibold text-sidrah-700 underline sm:col-span-3" onClick={handleRecordPayment}>Retry this saved payment</button> : null}
          </div>
        ) : null}
        {paymentsQuery.isLoading ? <p className="mt-4 text-sm text-slate-500">Loading payment history…</p> : null}
        {paymentsQuery.isError ? <p className="mt-4 text-sm text-rose-600">Unable to load payment history.</p> : null}
        {!paymentsQuery.isLoading && !paymentsQuery.isError && (paymentsQuery.data?.payments.length ?? 0) === 0 ? <p className="mt-4 text-sm text-slate-500">No payments recorded.</p> : null}
        <div className="mt-4 max-h-96 overflow-y-auto space-y-3">
          {(paymentsQuery.data?.payments ?? []).map((payment) => {
            const editing = editingPaymentId === payment.payment_id;
            const canEdit = isAdminRole(currentRole) && delivery.status === 'delivered';
            return <div key={payment.payment_id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-slate-900">{formatDeliveryPaymentAmount(String(payment.amount)) ?? payment.amount} · {payment.payment_method}</span><span className="text-xs text-slate-500">{new Date(payment.recorded_at).toLocaleString()}</span></div>
              <p className="mt-1 text-slate-600">Recorded by {payment.recorded_by_name || 'Unknown user'}</p>
              {canEdit && !editing ? <Button type="button" variant="secondary" className="mt-3" onClick={() => { setEditingPaymentId(payment.payment_id); setEditingPaymentAmount(String(payment.amount)); setEditingPaymentReason(''); correctPaymentMutation.reset(); }}>Edit payment</Button> : null}
              {editing ? <div className="mt-3 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs text-amber-800">Original amount: <span className="font-semibold">{formatDeliveryPaymentAmount(String(payment.amount)) ?? payment.amount}</span></p>
                <label className="block text-sm font-semibold text-slate-900">Corrected amount<input type="number" min="0" step="0.01" value={editingPaymentAmount} onChange={(event) => setEditingPaymentAmount(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 font-normal" /></label>
                <label className="block text-sm font-semibold text-slate-900">Reason<textarea required maxLength={2000} rows={3} value={editingPaymentReason} onChange={(event) => setEditingPaymentReason(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 font-normal" /></label>
                <div className="flex flex-wrap gap-2"><Button type="button" onClick={() => handleCorrectPayment(payment.payment_id)} disabled={correctPaymentMutation.isPending || !editingPaymentReason.trim()}>{correctPaymentMutation.isPending ? 'Saving...' : 'Confirm correction'}</Button><Button type="button" variant="secondary" onClick={() => { setEditingPaymentId(null); setEditingPaymentAmount(''); setEditingPaymentReason(''); }}>Cancel</Button></div>
                {correctPaymentMutation.error ? <p className="text-sm text-rose-600">{correctPaymentMutation.error.message}</p> : null}
              </div> : null}
            </div>;
          })}
        </div>
        <div className="mt-4 space-y-3">{(paymentsQuery.data?.payments ?? []).map((payment) => <div key={payment.payment_id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-slate-900">{formatDeliveryPaymentAmount(String(payment.amount)) ?? payment.amount} · {payment.payment_method}</span><span className="text-xs text-slate-500">{new Date(payment.recorded_at).toLocaleString()}</span></div><p className="mt-1 text-slate-600">Recorded by {payment.recorded_by_name || 'Unknown user'}</p></div>)}</div>
      </div>

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-900">Activity</h2>
          {canAddComment ? <Button type="button" variant="secondary" onClick={() => setShowCommentForm((value) => !value)}>+ Add comment</Button> : null}
        </div>
        {showCommentForm && canAddComment ? (
          <div className="mt-4 rounded-2xl border border-sidrah-100 bg-sidrah-50/40 p-4">
            <label htmlFor="standalone-delivery-comment" className="text-sm font-semibold text-slate-900">Add comment</label>
            <textarea id="standalone-delivery-comment" value={standaloneComment} onChange={(event) => setStandaloneComment(event.target.value)} maxLength={2000} rows={4} className="mt-3 w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-sidrah-500" placeholder="Add operational context" />
            <div className="mt-2 flex items-center justify-between text-xs text-slate-500"><span>{standaloneComment.length} / 2000</span>{addCommentMutation.error ? <span className="text-rose-600">{addCommentMutation.error.message}</span> : null}</div>
            <div className="mt-3 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => { setShowCommentForm(false); setStandaloneComment(''); addCommentMutation.reset(); }}>Cancel</Button><Button type="button" onClick={() => addCommentMutation.mutate({ deliveryId: delivery.delivery_id, comment: standaloneComment }, { onSuccess: () => { setStandaloneComment(''); setShowCommentForm(false); } })} disabled={!standaloneComment.trim() || addCommentMutation.isPending}>{addCommentMutation.isPending ? 'Adding…' : 'Add comment'}</Button></div>
          </div>
        ) : null}
        {activitiesLoading ? <p className="mt-4 text-sm text-slate-500">Loading activity…</p> : null}
        {!activitiesLoading && activities.length === 0 ? <p className="mt-4 text-sm text-slate-500">No activity recorded yet.</p> : null}
        <div className="mt-4 space-y-4">
          {activities.map((activity) => {
            const labels: Record<string, string> = { created: 'Created', claimed: 'Claimed', assigned: 'Assigned', reassigned: 'Reassigned', delivered: 'Delivered', cancelled: 'Cancelled', comment: 'Comment' };
            return (
              <div key={activity.activity_id} className="border-l-2 border-sidrah-200 pl-4">
                <p className="font-semibold text-slate-900">{labels[activity.activity_type] ?? 'Activity'}</p>
                <p className="text-xs text-slate-500">{new Date(activity.occurred_at).toLocaleString()} · {activity.actor_name || 'Unknown user'}</p>
                {activity.previous_status || activity.new_status ? <p className="mt-1 text-xs text-slate-600">{activity.previous_status ? statusLabels[activity.previous_status] : 'Created'}{activity.new_status ? ` → ${statusLabels[activity.new_status]}` : ''}</p> : null}
                {activity.related_user_name ? <p className="mt-1 text-sm text-slate-700">Assigned to {activity.related_user_name}</p> : null}
                {activity.comment ? <p className="mt-2 rounded-2xl bg-slate-50 p-3 text-sm text-slate-700">{activity.comment}</p> : null}
              </div>
            );
          })}
        </div>
      </div>

      {canAddItems ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900">Products</h2>
            <Button type="button" variant="secondary" onClick={() => setShowItemsForm((value) => !value)}>+ Add products</Button>
          </div>
          {showItemsForm ? (
            <div className="mt-4 space-y-3 rounded-2xl border border-sidrah-100 bg-sidrah-50/40 p-4">
              {additionalItems.map((item, index) => (
                <div key={index} className="grid gap-3 sm:grid-cols-[1fr_9rem_auto]">
                  <select value={item.product_id} onChange={(event) => handleAdditionalItemChange(index, 'product_id', event.target.value)} disabled={productsLoading} className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm">
                    <option value="">Select product</option>
                    {products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}
                  </select>
                  <input type="number" min={1} value={item.quantity} onChange={(event) => handleAdditionalItemChange(index, 'quantity', event.target.value)} className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm" aria-label={`Quantity ${index + 1}`} />
                  <Button type="button" variant="secondary" onClick={() => setAdditionalItems((current) => current.filter((_, itemIndex) => itemIndex !== index))} disabled={additionalItems.length === 1}>Remove</Button>
                </div>
              ))}
              {productsError ? <p className="text-sm text-rose-600">Unable to load products.</p> : null}
              {addItemsMutation.error ? <p className="text-sm text-rose-600">{addItemsMutation.error.message}</p> : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setAdditionalItems((current) => [...current, { product_id: '', quantity: 1 }])}>Add another product</Button>
                <Button type="button" onClick={handleAddItems} disabled={productsLoading || additionalItems.some((item) => !item.product_id || !Number.isFinite(item.quantity) || item.quantity <= 0) || addItemsMutation.isPending}>{addItemsMutation.isPending ? 'Adding…' : 'Add products'}</Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <h2 className="text-lg font-semibold text-slate-900">Customer</h2>
          <div className="mt-4 space-y-3 text-sm text-slate-700">
            <div>
              <p className="font-semibold text-slate-900">Phone</p>
              <p>{delivery.customer_phone}</p>
            </div>
            <div>
              <p className="font-semibold text-slate-900">Address</p>
              <p>{delivery.delivery_address}</p>
            </div>
          </div>
        </div>

        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <h2 className="text-lg font-semibold text-slate-900">Items</h2>
          <div className="mt-4 space-y-3 text-sm text-slate-700">
            {delivery.items.map((item, index) => (
              <div key={index} className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                <p className="font-semibold text-slate-900">{item.product_name || item.description || 'Unknown product'}{item.sku ? ` (${item.sku})` : ''}</p>
                <p>Quantity: {item.quantity}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
        <h2 className="text-lg font-semibold text-slate-900">Notes</h2>
        <p className="mt-4 text-sm text-slate-700">{delivery.notes ?? 'No additional notes.'}</p>
      </div>

      {canReassign ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          <h2 className="text-lg font-semibold text-slate-900">Assign to delivery user</h2>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <select
              value={reassignTarget}
              onChange={(event) => setReassignTarget(event.target.value)}
              className="w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none sm:max-w-xs"
            >
              <option value="">Select delivery user</option>
              {deliveryUsers.map((user) => (
                <option key={user.user_id} value={user.user_id}>
                  {user.name || user.username}
                </option>
              ))}
            </select>
            <Button type="button" onClick={handleReassign} disabled={!reassignTarget || reassignMutation.isPending}>
              {reassignMutation.isPending ? 'Assigning…' : 'Assign / Reassign'}
            </Button>
          </div>
        </div>
      ) : null}

      {isActionable && (canClaim || canMarkDelivered || canReassign || canCancel) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
          {canMarkDelivered ? (
            canUseReturnableWorkflow ? (
              <div className="mb-5 space-y-4">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Returnable items received</p>
                  <p className="mt-1 text-xs text-slate-500">Record actual quantities received. Returns are applied to outstanding balances when this delivery is completed.</p>
                </div>
                {!delivery.vendor_id ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">This request has no direct vendor link, so returnable quantities cannot be attributed automatically.</p> : null}
                {returnableSchemesQuery.isLoading ? <p className="text-sm text-slate-500">Loading active tracking schemes…</p> : null}
                {returnableSchemesQuery.isError ? <p role="alert" className="text-sm text-rose-700">Unable to load tracking schemes. Retry before completing this request.</p> : null}
                {delivery.vendor_id && returnableBalancesQuery.isLoading ? <p className="text-sm text-slate-500">Loading the vendor’s current returnable balances…</p> : null}
                {delivery.vendor_id && returnableBalancesQuery.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-800"><span>Unable to verify current returnable balances. Retry before completing this request.</span><button type="button" className="underline" onClick={() => returnableBalancesQuery.refetch()}>Retry</button></div> : null}
                {delivery.vendor_id && returnableSchemes.map((scheme) => {
                  const precision = scheme.current_version?.quantity_precision ?? 0;
                  const step = precision ? `0.${'0'.repeat(precision - 1)}1` : '1';
                  return (
                    <label key={scheme.scheme_id} htmlFor={`returnable-${scheme.scheme_id}`} className="block text-sm font-medium text-slate-800">
                      {scheme.current_version?.returned_item_name} ({scheme.current_version?.returned_quantity_unit})
                      <span className="mt-1 block text-xs font-normal text-slate-600">Current outstanding: {returnableBalances.find((account) => account.scheme_id === scheme.scheme_id)?.current_balance ?? '0'} {scheme.current_version?.returned_quantity_unit}</span>
                      <input id={`returnable-${scheme.scheme_id}`} type="number" min="0" step={step} inputMode="decimal" value={returnableQuantities[scheme.scheme_id] ?? '0'} onChange={(event) => setReturnableQuantities((current) => ({ ...current, [scheme.scheme_id]: event.target.value }))} className="mt-2 block w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 font-normal outline-none focus:ring-2 focus:ring-sidrah-500 sm:max-w-xs" />
                    </label>
                  );
                })}
                {!returnableSchemesQuery.isLoading && !returnableSchemesQuery.isError && returnableSchemes.length === 0 ? <p className="text-sm text-slate-500">No active tracking schemes currently apply.</p> : null}
              </div>
            ) : null
          ) : null}
          <label htmlFor="delivery-action-comment" className="text-sm font-semibold text-slate-900">Activity comment <span className="font-normal text-slate-500">(optional)</span></label>
          <textarea id="delivery-action-comment" value={actionComment} onChange={(event) => setActionComment(event.target.value)} maxLength={2000} rows={3} className="mt-3 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-sidrah-500" placeholder="Add context for this action" />
        </div>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        {canClaim ? (
          <Button type="button" onClick={() => claimMutation.mutate({ deliveryId: delivery.delivery_id, comment: actionComment })} disabled={claimMutation.isPending}>
            {claimMutation.isPending ? 'Claiming…' : 'Claim Delivery'}
          </Button>
        ) : null}
        {canMarkDelivered ? (
          <Button type="button" onClick={handleDeliver} disabled={deliverMutation.isPending || (canUseReturnableWorkflow && (!validReturnableQuantities || returnableSchemesQuery.isLoading || returnableSchemesQuery.isError || (Boolean(delivery.vendor_id) && (returnableBalancesQuery.isLoading || returnableBalancesQuery.isError))))}>
            {deliverMutation.isPending ? 'Marking…' : 'Mark as Delivered'}
          </Button>
        ) : null}
        {canCancel ? (
          showCancelConfirm ? (
            <div className="flex items-center gap-3 rounded-3xl border border-rose-200 bg-rose-50 px-4 py-3">
              <span className="text-sm font-semibold text-rose-700">Cancel this delivery?</span>
              <Button type="button" variant="secondary" onClick={() => setShowCancelConfirm(false)}>
                Keep Delivery
              </Button>
              <Button type="button" onClick={handleCancel} disabled={cancelMutation.isPending}>
                {cancelMutation.isPending ? 'Cancelling…' : 'Cancel Delivery'}
              </Button>
            </div>
          ) : (
            <Button type="button" variant="secondary" onClick={() => setShowCancelConfirm(true)}>
              Cancel Delivery
            </Button>
          )
        ) : null}
      </div>
    </div>
  );
}
