import { banjulDate } from './reporting/financialDecimal.mjs';

export const DATE_RANGE_PRESETS = Object.freeze([
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'today', label: 'Today' },
  { id: 'lastWeek', label: 'Last Week' },
  { id: 'thisWeek', label: 'This Week' },
  { id: 'last30Days', label: 'Last 30 Days' },
  { id: 'lastQuarter', label: 'Last Quarter' },
  { id: 'lastYear', label: 'Last Year' },
]);

function shiftDays(dateText, days) {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function getDateRangeForPreset(preset, now = new Date()) {
  const today = banjulDate(now);
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const weekday = (todayDate.getUTCDay() + 6) % 7; // Monday = 0
  switch (preset) {
    case 'yesterday': return { startDate: shiftDays(today, -1), endDate: shiftDays(today, -1) };
    case 'today': return { startDate: today, endDate: today };
    case 'lastWeek': {
      const thisMonday = shiftDays(today, -weekday);
      return { startDate: shiftDays(thisMonday, -7), endDate: shiftDays(thisMonday, -2) };
    }
    case 'thisWeek': return { startDate: shiftDays(today, -weekday), endDate: today };
    case 'last30Days': return { startDate: shiftDays(today, -29), endDate: today };
    case 'lastQuarter': {
      const month = todayDate.getUTCMonth();
      const currentQuarterStartMonth = Math.floor(month / 3) * 3;
      const currentQuarterStart = new Date(Date.UTC(todayDate.getUTCFullYear(), currentQuarterStartMonth, 1));
      const previousQuarterEnd = shiftDays(currentQuarterStart.toISOString().slice(0, 10), -1);
      const previousQuarterEndDate = new Date(`${previousQuarterEnd}T00:00:00.000Z`);
      const startDate = new Date(Date.UTC(previousQuarterEndDate.getUTCFullYear(), previousQuarterEndDate.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
      return { startDate, endDate: previousQuarterEnd };
    }
    case 'lastYear': {
      const year = todayDate.getUTCFullYear() - 1;
      return { startDate: `${year}-01-01`, endDate: `${year}-12-31` };
    }
    default: throw new TypeError(`Unsupported date range preset: ${preset}`);
  }
}

export function matchingDatePreset(range, now = new Date()) {
  if (!range?.startDate || !range?.endDate) return undefined;
  return DATE_RANGE_PRESETS.find(({ id }) => {
    const expected = getDateRangeForPreset(id, now);
    return expected.startDate === range.startDate && expected.endDate === range.endDate;
  })?.id;
}
