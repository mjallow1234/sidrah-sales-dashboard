export type HistoricalValuationResolution = {
  status: 'valued' | 'free' | 'unavailable';
  unit_price: string | null;
  chargeable_value: string | null;
  reason: 'explicit_free_stock' | 'explicit_chargeable_value' | 'stored_unit_price' | 'stable_product_default_price' | 'missing_product_price';
};

export function resolveHistoricalLineValuation(input: {
  quantity: number | string;
  explicitChargeableValue?: number | string | null;
  unitPriceSnapshot?: number | string | null;
  catalogueUnitPrice?: number | string | null;
  explicitFreeQuantity?: number | string | null;
}): HistoricalValuationResolution;
