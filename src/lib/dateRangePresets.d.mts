export type DateRangePresetId = 'yesterday' | 'today' | 'lastWeek' | 'thisWeek' | 'last30Days' | 'lastQuarter' | 'lastYear';
export interface DateRange { startDate: string; endDate: string }
export const DATE_RANGE_PRESETS: ReadonlyArray<{ id: DateRangePresetId; label: string }>;
export function getDateRangeForPreset(preset: DateRangePresetId, now?: Date): DateRange;
export function matchingDatePreset(range: Partial<DateRange>, now?: Date): DateRangePresetId | undefined;
