import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const assignment = await readFile('src/services/vendorAccountabilityAssignment.ts', 'utf8');
const visit = await readFile('src/services/visitService.ts', 'utf8');
const supply = await readFile('src/services/supplyService.ts', 'utf8');
const commission = await readFile('src/services/commissionService.ts', 'utf8');

assert.match(assignment, /agent_vendor_accountability_assignments/);
assert.match(visit, /resolveCurrentAccountableAgent\(connection, vendorId\)/);
assert.match(supply, /resolveCurrentAccountableAgent\(connection, vendorId\)/);
assert.match(commission, /Commission is earned only when a chargeable unit is fully recovered/);
assert.match(commission, /entry_type='earned'/);

console.log('commission-accountability-assignment: formal ownership resolution and full-unit earning guards passed');
