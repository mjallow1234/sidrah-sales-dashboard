import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('historical valuation dashboard exposes all eight sections without refetching or generating on section changes', async () => {
  const source = await readFile('src/components/reports/historical-valuation-management.tsx', 'utf8');
  for (const section of [
    'Overview', 'By Product', 'By Customer/Vendor', 'By Sales Representative',
    'Visit Details', 'Unavailable Valuations', 'Reversed Visits', 'Approval History',
  ]) assert.ok(source.includes(`'${section}'`), `section ${section} is present`);
  assert.match(source, /onClick=\{\(\) => setSection\(key\)\}/);
  assert.match(source, /const pageSize = 50/);
  assert.match(source, /Object\.values\(row\)\.some/);

  const detailPanel = source.slice(source.indexOf('function BatchDetails'), source.indexOf('export function HistoricalValuationManagement'));
  assert.doesNotMatch(detailPanel, /useQuery\s*\(/, 'tab changes do not create per-section data queries');
  assert.doesNotMatch(detailPanel, /createHistoricalValuationPreview\s*\(/, 'tab changes do not generate previews');
  assert.match(source, /const generatePreview = async/);
  assert.match(source, /onClick=\{generatePreview\}/, 'preview generation is a deliberate button action');
});

test('pending approval is confirmation and reason gated while approved batches are read-only', async () => {
  const source = await readFile('src/components/reports/historical-valuation-management.tsx', 'utf8');
  assert.match(source, /batch\.status !== 'pending'/);
  assert.match(source, /reason\.trim\(\)\.length < 3/);
  assert.match(source, /checked=\{confirmed\}/);
  assert.match(source, /batch\.status === 'approved'/);
  assert.match(source, /No approval action is available/);
  assert.match(source, /approval_reason/);
});

test('representative aggregation has an explicit unassigned bucket for nullable source attribution', async () => {
  const service = await readFile('src/services/historicalVisitValuationService.ts', 'utf8');
  assert.match(service, /sales_rep_id \?\? '__unassigned__'/);
  assert.match(service, /row\.key === '__unassigned__' \? 'Unassigned'/);
});
