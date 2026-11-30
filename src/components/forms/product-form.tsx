'use client';

import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { NotificationBanner } from '@/components/ui/notification';
import { useCreateProductMutation, useUpdateProductMutation } from '@/lib/hooks/queries';

const categoryOptions = ['Groundnut Products', 'Groundnut Ingredients'] as const;

const productSchema = z.object({
  product_name: z.string().min(1, 'Product name is required'),
  category: z.string().min(1, 'Category is required'),
  unit: z.string().min(1, 'Unit is required'),
  default_unit_price: z.number().min(0, 'Price must be at least 0'),
  currency: z.string().min(1, 'Currency is required'),
  low_stock_threshold: z.number().min(0, 'Low stock threshold must be 0 or greater'),
  active: z.boolean(),
});

interface ProductFormProps {
  initialValues?: Partial<{ product_name: string; category: string; unit: string; default_unit_price: number; currency: string; low_stock_threshold: number; active: boolean; sku: string }>;
  productId?: string;
  onSuccess?: () => void;
}

export function ProductForm({ initialValues, productId, onSuccess }: ProductFormProps) {
  const sku = initialValues?.sku ?? '';
  const availableCategoryOptions = initialValues?.category && !categoryOptions.includes(initialValues.category as typeof categoryOptions[number])
    ? [initialValues.category, ...categoryOptions]
    : categoryOptions;
  const [formState, setFormState] = useState({
    product_name: initialValues?.product_name ?? '',
    category: (initialValues?.category as typeof categoryOptions[number]) ?? categoryOptions[0],
    unit: initialValues?.unit ?? '',
    default_unit_price: initialValues?.default_unit_price ?? 0,
    currency: initialValues?.currency ?? 'GMD',
    low_stock_threshold: initialValues?.low_stock_threshold ?? 0,
    active: initialValues?.active ?? true,
  });
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [priceChangeConfirmed, setPriceChangeConfirmed] = useState(false);
  const [priceChangeReason, setPriceChangeReason] = useState('');
  const createMutation = useCreateProductMutation();
  const updateMutation = useUpdateProductMutation();
  const priceChanged = Boolean(productId)
    && Number(formState.default_unit_price) !== Number(initialValues?.default_unit_price ?? 0);

  function handleChange(field: keyof typeof formState, value: string | number | boolean) {
    setFormState((current) => ({ ...current, [field]: value }));
    if (field === 'default_unit_price') setPriceChangeConfirmed(false);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotification(null);

    const validation = productSchema.safeParse(formState);
    if (!validation.success) {
      setNotification({ type: 'error', message: validation.error.errors.map((item) => item.message).join(', ') });
      return;
    }
    if (priceChanged && !priceChangeConfirmed) {
      setNotification({ type: 'error', message: 'Confirm that this price change applies only to new transactions.' });
      return;
    }
    if (priceChanged && priceChangeReason.trim().length < 3) {
      setNotification({ type: 'error', message: 'Enter a reason for the price change.' });
      return;
    }

    try {
      if (productId) {
        await updateMutation.mutateAsync({
          id: productId,
          payload: {
            ...formState,
            ...(priceChanged ? { price_change_confirmed: true, price_change_reason: priceChangeReason.trim() } : {}),
          },
        });
        setPriceChangeConfirmed(false);
        setPriceChangeReason('');
        setNotification({ type: 'success', message: 'Product updated successfully' });
      } else {
        await createMutation.mutateAsync(formState);
        setNotification({ type: 'success', message: 'Product created successfully' });
        setFormState({ product_name: '', category: categoryOptions[0], unit: '', default_unit_price: 0, currency: 'GMD', low_stock_threshold: 0, active: true });
      }
      onSuccess?.();
    } catch (error) {
      setNotification({ type: 'error', message: (error as Error).message || 'Unable to save product.' });
    }
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      {notification ? <NotificationBanner type={notification.type} message={notification.message} /> : null}
      <div className="space-y-2 rounded-3xl border border-slate-200 bg-white p-4 shadow-soft">
        {productId && sku ? (
          <label className="block text-sm text-slate-700">
            SKU
            <input
              type="text"
              value={sku}
              disabled
              className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-100 px-4 py-3 text-slate-700 outline-none"
            />
          </label>
        ) : null}
        <label className="block text-sm text-slate-700">
          Product name
          <input
            type="text"
            required
            value={formState.product_name}
            onChange={(event) => handleChange('product_name', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
        </label>
        <label className="block text-sm text-slate-700">
          Category
          <select
            required
            value={formState.category}
            onChange={(event) => handleChange('category', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          >
            {availableCategoryOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm text-slate-700">
          Unit
          <input
            type="text"
            required
            value={formState.unit}
            onChange={(event) => handleChange('unit', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
        </label>
        <label className="block text-sm text-slate-700">
          Default unit price
          <input
            type="number"
            min="0"
            step="0.01"
            value={formState.default_unit_price}
            onChange={(event) => handleChange('default_unit_price', event.target.value === '' ? Number.NaN : Number(event.target.value))}
            required
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
        </label>
        {priceChanged && <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p>This change applies to new Visits only. Existing Visit price snapshots will not be recalculated. Historical Visits missing a snapshot must be reviewed before this price can be changed.</p>
          <label className="flex items-start gap-2"><input type="checkbox" checked={priceChangeConfirmed} onChange={(event) => setPriceChangeConfirmed(event.target.checked)} className="mt-1" /><span>I confirm this price change applies to new transactions only.</span></label>
          <label className="block">Reason for this price change<textarea value={priceChangeReason} onChange={(event) => setPriceChangeReason(event.target.value)} maxLength={500} required className="mt-1 block w-full rounded-xl border border-amber-400 bg-white px-3 py-2" /></label>
        </div>}
        <label className="block text-sm text-slate-700">
          Currency
          <input
            type="text"
            required
            value={formState.currency}
            onChange={(event) => handleChange('currency', event.target.value)}
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
        </label>
        <label className="block text-sm text-slate-700">
          Low stock threshold
          <input
            type="number"
            min="0"
            step="1"
            value={formState.low_stock_threshold}
            onChange={(event) => handleChange('low_stock_threshold', event.target.value === '' ? Number.NaN : Number(event.target.value))}
            required
            className="mt-2 w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none"
          />
          <p className="mt-1 text-xs text-slate-500">0 means no informational threshold is configured. It is stored as a numeric value only.</p>
        </label>
        <label className="flex items-center gap-3 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={formState.active}
            onChange={(event) => handleChange('active', event.target.checked)}
            className="h-5 w-5 rounded border-slate-300 text-sidrah-500 focus:ring-sidrah-500"
          />
          Active
        </label>
      </div>

      <Button type="submit" className="w-full" disabled={createMutation.isPending || updateMutation.isPending}>
        {productId ? (updateMutation.isPending ? 'Updating…' : 'Update Product') : (createMutation.isPending ? 'Creating…' : 'Create Product')}
      </Button>
    </form>
  );
}
