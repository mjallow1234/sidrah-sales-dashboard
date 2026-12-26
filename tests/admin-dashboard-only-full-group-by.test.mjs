import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('sales representative dashboard groups by canonical attribution identities for strict MySQL', () => {
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  assert.match(repository, /GROUP BY \$\{SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}, \$\{SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL\}/);
  assert.doesNotMatch(repository, /GROUP BY[\s\S]*vl\.sales_rep_id, au\.role, au\.sales_rep_id, au\.user_id/);
  assert.doesNotMatch(repository, /GROUP BY[\s\S]*vl\.sales_rep_id, au\.role, au\.sales_rep_id/);
  assert.match(repository, /SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL/);
  assert.match(repository, /SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL/);
});
