import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DATE_RANGE_PRESETS, getDateRangeForPreset, matchingDatePreset } from '../src/lib/dateRangePresets.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('all seven presets return inclusive calendar dates in the Banjul calendar', () => {
  const now = new Date('2026-03-08T15:30:00.000Z'); // Sunday
  assert.deepEqual(DATE_RANGE_PRESETS.map(({ id }) => id), ['yesterday', 'today', 'lastWeek', 'thisWeek', 'last30Days', 'lastQuarter', 'lastYear']);
  assert.deepEqual(getDateRangeForPreset('yesterday', now), { startDate: '2026-03-07', endDate: '2026-03-07' });
  assert.deepEqual(getDateRangeForPreset('today', now), { startDate: '2026-03-08', endDate: '2026-03-08' });
  assert.deepEqual(getDateRangeForPreset('lastWeek', now), { startDate: '2026-02-23', endDate: '2026-02-28' });
  assert.deepEqual(getDateRangeForPreset('thisWeek', now), { startDate: '2026-03-02', endDate: '2026-03-08' });
  assert.deepEqual(getDateRangeForPreset('last30Days', now), { startDate: '2026-02-07', endDate: '2026-03-08' });
  assert.deepEqual(getDateRangeForPreset('lastQuarter', now), { startDate: '2025-10-01', endDate: '2025-12-31' });
  assert.deepEqual(getDateRangeForPreset('lastYear', now), { startDate: '2025-01-01', endDate: '2025-12-31' });
});

test('Last Week is Monday through Saturday for Monday, Saturday and Sunday inputs', () => {
  for (const instant of ['2026-03-02T12:00:00Z', '2026-03-07T12:00:00Z', '2026-03-08T12:00:00Z']) {
    assert.deepEqual(getDateRangeForPreset('lastWeek', new Date(instant)), { startDate: '2026-02-23', endDate: '2026-02-28' });
  }
  assert.deepEqual(getDateRangeForPreset('thisWeek', new Date('2026-03-08T12:00:00Z')), { startDate: '2026-03-02', endDate: '2026-03-08' });
});

test('month, year, quarter transitions and leap days are handled as calendar dates', () => {
  assert.deepEqual(getDateRangeForPreset('lastQuarter', new Date('2024-04-01T11:00:00Z')), { startDate: '2024-01-01', endDate: '2024-03-31' });
  assert.deepEqual(getDateRangeForPreset('lastQuarter', new Date('2025-01-01T11:00:00Z')), { startDate: '2024-10-01', endDate: '2024-12-31' });
  assert.deepEqual(getDateRangeForPreset('lastYear', new Date('2025-02-01T11:00:00Z')), { startDate: '2024-01-01', endDate: '2024-12-31' });
  assert.deepEqual(getDateRangeForPreset('last30Days', new Date('2024-03-01T11:00:00Z')), { startDate: '2024-02-01', endDate: '2024-03-01' });
});

test('Banjul day boundaries are selected without browser-local or UTC offset drift', () => {
  assert.deepEqual(getDateRangeForPreset('today', new Date('2026-12-01T23:59:59.000Z')), { startDate: '2026-12-01', endDate: '2026-12-01' });
  assert.deepEqual(getDateRangeForPreset('today', new Date('2026-12-02T00:00:00.000Z')), { startDate: '2026-12-02', endDate: '2026-12-02' });
});

test('manual date edits clear or update preset selection, and both dashboards use the shared utility', () => {
  const now = new Date('2026-03-08T12:00:00Z');
  assert.equal(matchingDatePreset(getDateRangeForPreset('lastWeek', now), now), 'lastWeek');
  assert.equal(matchingDatePreset({ startDate: '2026-03-03', endDate: '2026-03-08' }, now), undefined);
  assert.equal(matchingDatePreset(getDateRangeForPreset('today', now), now), 'today');
  const transactions = read('src/components/transactions/transaction-history-dashboard.tsx');
  const admin = read('src/components/dashboard/admin-control-center.tsx');
  for (const source of [transactions, admin]) {
    assert.match(source, /DATE_RANGE_PRESETS/);
    assert.match(source, /getDateRangeForPreset/);
    assert.match(source, /matchingDatePreset/);
  }
  assert.match(admin, /Current-state cards stay current; date range controls selected-period activity and trends/);
});
