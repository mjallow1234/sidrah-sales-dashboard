export function formatReturnableQuantity(value: string | number | null | undefined, precision?: number): string;
export function isReturnableQuantityValid(
  value: string | number | null | undefined,
  precision?: number,
  options?: { allowNegative?: boolean; allowZero?: boolean },
): boolean;
export function sumReturnableQuantities(values: Array<string | number | null | undefined>): string;
