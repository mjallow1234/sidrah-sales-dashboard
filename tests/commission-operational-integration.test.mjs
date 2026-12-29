import assert from 'node:assert/strict';
import fs from 'node:fs';

const tracking = fs.readFileSync(new URL('../src/services/productFinancialTrackingService.ts', import.meta.url), 'utf8');
const commission = fs.readFileSync(new URL('../src/services/commissionService.ts', import.meta.url), 'utf8');
const visit = fs.readFileSync(new URL('../src/services/visitService.ts', import.meta.url), 'utf8');
const handover = fs.readFileSync(new URL('../src/services/agentCashHandoverService.ts', import.meta.url), 'utf8');

assert.match(tracking, /await postCommissionEntries\(connection, input\.createdBy/);
assert.match(tracking, /INSERT INTO commission_rate_snapshots/);
assert.match(tracking, /UPDATE product_obligations SET rate_snapshot_id/);
assert.match(tracking, /await postCommissionEntries\(connection, input\.actorUserId, input\.operationId\)/);
assert.match(visit, /recordProductPayment\(connection/);
assert.match(handover, /recordAccountabilityEvidence\(connection/);
assert.match(commission, /earningOperationPrefix = 'COM_EARN'/);
assert.match(commission, /unitIndex <= row\.earned_units/);
assert.match(commission, /const earnedUnits = .*recovered \/ unit/);
assert.doesNotMatch(commission, /proportional partial-unit entitlement/);
assert.match(commission, /from_status,to_status/);
console.log('commission-operational-integration: automatic earning hooks and state transition assertions passed');
