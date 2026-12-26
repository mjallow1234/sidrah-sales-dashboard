import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getDistinctSalesActivityIdentityLines, resolveEffectiveSalesRepresentative, SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL } from '../src/lib/dashboard/salesActivityAttribution.mjs';
import { parseSalesActivityDetailFilter } from '../src/lib/dashboard/salesActivityDetailFilter.mjs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function detailParams(scope, value) {
  const params = new URLSearchParams({ salesActivityDetail: '1', representativeScope: scope });
  if (scope === 'id') params.set('activitySalesRepId', value);
  if (scope === 'agent_creator') params.set('activityCreatorUserId', value);
  return params;
}

test('NULL representative uses the original agent creator and their linked representative', () => {
  assert.deepEqual(resolveEffectiveSalesRepresentative({
    salesRepId: null,
    creator: { user_id: 'U-AGENT', role: 'agent', name: 'Aji Agent', sales_rep_id: 'SR-7' },
  }), {
    salesRepId: 'SR-7', salesRepName: 'Aji Agent', scope: 'id', filterId: 'SR-7', identityKey: 'rep:SR-7', status: 'assigned',
  });
});

test('NULL representative with an administrator, unresolved creator or agent without a rep mapping stays safely scoped', () => {
  assert.equal(resolveEffectiveSalesRepresentative({ salesRepId: null, creator: { user_id: 'U-ADMIN', role: 'admin', name: 'Administrator' } }).salesRepName, 'Unassigned sales representative');
  assert.deepEqual(resolveEffectiveSalesRepresentative({ salesRepId: null, creator: null }), {
    salesRepId: undefined, salesRepName: 'Unassigned sales representative', scope: 'unassigned', filterId: undefined, identityKey: undefined, status: 'unassigned',
  });
  assert.deepEqual(resolveEffectiveSalesRepresentative({ salesRepId: null, creator: { user_id: 'U-LEGACY', role: 'agent', name: 'Legacy Agent', sales_rep_id: null } }), {
    salesRepId: undefined, salesRepName: 'Legacy Agent', scope: 'agent_creator', filterId: 'U-LEGACY', identityKey: 'user:U-LEGACY', status: 'assigned',
  });
});

test('an administrator creator remains recorded by while the sales representative stays unassigned', () => {
  const attribution = resolveEffectiveSalesRepresentative({ salesRepId: null, creator: { user_id: 'U-ADMIN', role: 'admin', name: 'Administrator' } });
  const lines = getDistinctSalesActivityIdentityLines({
    representativeName: attribution.salesRepName, representativeStatus: attribution.status, creatorName: 'Administrator',
    creatorIdentityKey: 'user:U-ADMIN', hasModifier: false,
  });
  assert.deepEqual(lines, [
    { label: 'Sales representative', value: 'Unassigned' },
    { label: 'Recorded by', value: 'Administrator' },
  ]);
});

test('an existing representative ID takes precedence and unresolved non-NULL IDs are preserved', () => {
  assert.deepEqual(resolveEffectiveSalesRepresentative({
    salesRepId: 'SR-EXISTING', salesRepName: 'Assigned Rep',
    creator: { user_id: 'U-OTHER', role: 'agent', name: 'Other Agent', sales_rep_id: 'SR-OTHER' },
  }), {
    salesRepId: 'SR-EXISTING', salesRepName: 'Assigned Rep', scope: 'id', filterId: 'SR-EXISTING', identityKey: 'rep:SR-EXISTING', status: 'assigned',
  });
  assert.deepEqual(resolveEffectiveSalesRepresentative({ salesRepId: 'SR-MISSING', salesRepName: null, creator: { user_id: 'U-AGENT', role: 'agent', name: 'Agent', sales_rep_id: 'SR-AGENT' } }), {
    salesRepId: 'SR-MISSING', salesRepName: 'Representative unavailable', scope: 'id', filterId: 'SR-MISSING', identityKey: 'rep:SR-MISSING', status: 'unresolved',
  });
  assert.equal(resolveEffectiveSalesRepresentative({ salesRepId: 'SR-MISSING', salesRepName: 'Representative unavailable', creator: null }).status, 'unresolved');
});

test('summary attribution and detail filters use the same ID, agent-creator and unassigned scopes', () => {
  const repository = read('src/repositories/AdminDashboardRepository.ts');
  const route = read('src/app/api/transactions/route.ts');
  const idFilter = parseSalesActivityDetailFilter(detailParams('id', 'SR-7'));
  const creatorFilter = parseSalesActivityDetailFilter(detailParams('agent_creator', 'U-LEGACY'));
  const unassignedFilter = parseSalesActivityDetailFilter(detailParams('unassigned'));
  assert.equal(idFilter.values.activitySalesRepId, 'SR-7');
  assert.match(idFilter.where, /vl\.sales_rep_id[\s\S]*au\.role = 'agent'/);
  assert.match(creatorFilter.where, /vl\.sales_rep_id IS NULL AND au\.role = 'agent'/);
  assert.match(unassignedFilter.where, /au\.role <> 'agent'/);
  assert.match(repository, /MAX\(\$\{SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}\) AS salesRepId/);
  assert.match(repository, /GROUP BY \$\{SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}, \$\{SALES_ACTIVITY_REPRESENTATIVE_CREATOR_FILTER_ID_SQL\}/);
  assert.match(route, /SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL} AS effective_sales_rep_id/);
  assert.match(route, /SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL\}`/);
  assert.match(SALES_ACTIVITY_EFFECTIVE_REP_ID_SQL, /WHEN au\.role = 'agent' THEN au\.sales_rep_id/);
});

test('same effective representative and creator identities appear only once', () => {
  const lines = getDistinctSalesActivityIdentityLines({
    representativeName: 'Aji Agent', representativeStatus: 'assigned', representativeIdentityKey: 'rep:SR-7',
    creatorName: 'Aji Agent', creatorIdentityKey: 'rep:SR-7', modifierName: 'Aji Agent', modifierIdentityKey: 'rep:SR-7', hasModifier: true,
  });
  assert.deepEqual(lines, [{ label: 'Sales representative', value: 'Aji Agent' }]);
});

test('every pairwise duplicate is suppressed without hiding the distinct identity', () => {
  const cases = [
    { representativeIdentityKey: 'rep:1', creatorIdentityKey: 'rep:1', modifierIdentityKey: 'user:3', expected: ['Sales representative', 'Last modified by'] },
    { representativeIdentityKey: 'rep:1', creatorIdentityKey: 'user:2', modifierIdentityKey: 'rep:1', expected: ['Sales representative', 'Recorded by'] },
    { representativeIdentityKey: 'rep:1', creatorIdentityKey: 'user:2', modifierIdentityKey: 'user:2', expected: ['Sales representative', 'Recorded by'] },
  ];
  for (const entry of cases) {
    const lines = getDistinctSalesActivityIdentityLines({
      representativeName: 'Rep', representativeStatus: 'assigned', representativeIdentityKey: entry.representativeIdentityKey,
      creatorName: 'Creator', creatorIdentityKey: entry.creatorIdentityKey, modifierName: 'Modifier', modifierIdentityKey: entry.modifierIdentityKey,
      hasModifier: true,
    });
    assert.deepEqual(lines.map((line) => line.label), entry.expected);
  }
});

test('different people remain visible and unresolved creator/modifier records are labelled honestly', () => {
  const distinct = getDistinctSalesActivityIdentityLines({
    representativeName: 'Rep A', representativeStatus: 'assigned', representativeIdentityKey: 'rep:1',
    creatorName: 'Admin B', creatorIdentityKey: 'user:2', modifierName: 'User C', modifierIdentityKey: 'user:3', hasModifier: true,
  });
  assert.deepEqual(distinct.map((line) => line.value), ['Rep A', 'Admin B', 'User C']);
  const unresolved = getDistinctSalesActivityIdentityLines({
    representativeName: 'Unassigned sales representative', representativeStatus: 'unassigned',
    creatorName: '', creatorIdentityKey: 'user:missing', modifierName: null, modifierIdentityKey: 'user:unknown', hasModifier: true,
  });
  assert.deepEqual(unresolved, [
    { label: 'Sales representative', value: 'Unassigned' },
    { label: 'Recorded by', value: 'Unknown user' },
    { label: 'Last modified by', value: 'Unknown user' },
  ]);

  const unresolvedRepresentative = getDistinctSalesActivityIdentityLines({
    representativeName: 'Representative unavailable', representativeStatus: 'unresolved',
    representativeIdentityKey: undefined, creatorName: 'Known agent', creatorIdentityKey: 'rep:missing-sales-rep',
    hasModifier: false,
  });
  assert.deepEqual(unresolvedRepresentative, [
    { label: 'Sales representative', value: 'Representative unavailable' },
    { label: 'Recorded by', value: 'Known agent' },
  ]);
});

test('missing creator is reported as unknown and an absent modifier is not fabricated', () => {
  const lines = getDistinctSalesActivityIdentityLines({
    representativeName: 'Unassigned sales representative', representativeStatus: 'unassigned',
    creatorName: '', hasModifier: false,
  });
  assert.deepEqual(lines, [
    { label: 'Sales representative', value: 'Unassigned' },
    { label: 'Recorded by', value: 'Unknown user' },
  ]);
});
