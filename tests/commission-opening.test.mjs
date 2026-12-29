import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(new URL('../db/migrations/0061_commission_historical_openings.sql', import.meta.url), 'utf8');
const service = fs.readFileSync(new URL('../src/services/commissionOpeningService.ts', import.meta.url), 'utf8');
const route = fs.readFileSync(new URL('../src/app/api/commission/openings/route.ts', import.meta.url), 'utf8');

assert.match(migration, /source_fingerprint CHAR\(64\)/);
assert.match(migration, /data_quality_status ENUM\('verified','excluded','needs_review'\)/);
assert.match(migration, /UNIQUE KEY ux_commission_opening_batch_operation/);
assert.match(migration, /commission opening items are append-only/);
assert.match(service, /No verified opening items are available for approval/);
assert.match(service, /source_type,source_reference/);
assert.match(service, /is_historical/);
assert.match(service, /existingOperation/);
assert.match(route, /Historical Opening is disabled by policy/);
assert.doesNotMatch(route, /prepareCommissionOpening\(/);
assert.doesNotMatch(route, /approveCommissionOpening\(/);
console.log('commission-opening: all assertions passed');
