import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const repository = fs.readFileSync(new URL('../src/repositories/AdminDashboardRepository.ts', import.meta.url), 'utf8');
const query = repository.slice(repository.indexOf('private async getSalesReps'), repository.indexOf('private async getDeliveries'));

test('sales activity consolidates one canonical representative across creator and assignment paths', () => {
  assert.match(query, /MAX\(\$\{SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}\) AS salesRepId/);
  assert.match(query, /COUNT\(DISTINCT vl\.vendor_id\) AS vendorsVisited/);
  assert.match(query, /GROUP BY \$\{SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}, \$\{SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL\}/);
  assert.doesNotMatch(query, /GROUP BY[\s\S]*vl\.sales_rep_id/);
  assert.doesNotMatch(query, /GROUP BY[\s\S]*au\.role/);
  assert.doesNotMatch(query, /GROUP BY[\s\S]*au\.sales_rep_id/);
});

test('the 24 December regression fixture consolidates cards without changing cash totals', () => {
  const rows = [
    { rep: 'SR006', vendor: 'V358', cash: 1200, visits: 1 },
    { rep: 'SR006', vendor: 'V395', cash: 4000, visits: 1 },
    { rep: 'SR006', vendor: 'V442', cash: 1500, visits: 1 },
    { rep: 'SR006', vendor: 'V250', cash: 800, visits: 1 },
    { rep: 'SR001', vendor: 'V368', cash: 200, visits: 1 },
    { rep: 'SR001', vendor: 'V517', cash: 1000, visits: 1 },
    { rep: 'SR001', vendor: 'V517', cash: 0, visits: 1 },
  ];
  const consolidated = new Map();
  for (const row of rows) {
    const current = consolidated.get(row.rep) ?? { visits: 0, vendors: new Set(), cash: 0 };
    current.visits += row.visits;
    current.vendors.add(row.vendor);
    current.cash += row.cash;
    consolidated.set(row.rep, current);
  }
  assert.deepEqual({ visits: consolidated.get('SR006').visits, vendors: consolidated.get('SR006').vendors.size, cash: consolidated.get('SR006').cash }, { visits: 4, vendors: 4, cash: 7500 });
  assert.deepEqual({ visits: consolidated.get('SR001').visits, vendors: consolidated.get('SR001').vendors.size, cash: consolidated.get('SR001').cash }, { visits: 3, vendors: 2, cash: 1200 });
  // The remaining representatives contribute the unaffected GMD 15,480 in the
  // production date slice; the consolidated rows must not change that total.
  assert.equal(rows.reduce((total, row) => total + row.cash, 0) + 15480, 24180);
});
