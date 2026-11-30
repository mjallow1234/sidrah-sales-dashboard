export function decimalToMinorUnits(value: string | number | bigint): bigint;
export function decimalStringToMinorUnitsUnbounded(value: string | number | bigint): bigint;
export function minorUnitsToDecimal(value: string | number | bigint): string;
export function sumDecimalStrings(values: Array<string | number>): string;
export function multiplyDecimalByInteger(value: string | number | bigint, factor: number): string;
export function formatDecimal(value: string | number, locale?: string, prefix?: string): string;
export function banjulDate(value?: Date): string;
export function validateReportDate(value: string, fieldName?: string): string;
export function defaultReportDateRange(now?: Date): { startDate: string; endDate: string };
