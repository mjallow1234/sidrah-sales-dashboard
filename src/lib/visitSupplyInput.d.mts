export class VisitSupplyInputError extends Error {
  code: string;
  status: number;
  statusCode: number;
  constructor(message: string, code?: string);
}
export function requiredText(value: unknown, fieldName: string): string;
export function nonNegativeInteger(value: unknown, fieldName: string, options?: { allowZero?: boolean; max?: number }): number;
export function nonNegativeMoney(value: unknown, fieldName: string): string;
export function assertVisitSnapshotFieldsUnchanged(updates: Record<string, unknown>): void;
