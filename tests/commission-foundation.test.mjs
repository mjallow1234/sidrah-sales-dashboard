import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(new URL('../db/migrations/0054_commission_foundation.sql', import.meta.url), 'utf8');
const service = fs.readFileSync(new URL('../src/services/commissionFoundationService.ts', import.meta.url), 'utf8');
const repository = fs.readFileSync(new URL('../src/repositories/CommissionFoundationRepository.ts', import.meta.url), 'utf8');

assert.match(migration, /CREATE TABLE product_obligations/);
assert.match(migration, /supplied_quantity = chargeable_quantity \+ free_quantity/);
assert.match(migration, /original_chargeable_value = original_unit_price \* chargeable_quantity/);
assert.match(migration, /UNIQUE KEY ux_product_obligation_source_operation/);
assert.match(migration, /commission_amount DECIMAL\(18,2\) NOT NULL/);
assert.match(migration, /current_mode ENUM\('DISABLED','PREPARATION','CAPTURING','SUSPENDED','INACTIVE','ACTIVE'\)/);
assert.match(migration, /VALUES \('product_tracking', 'DISABLED'\), \('commission_management', 'INACTIVE'\)/);
assert.match(migration, /UNIQUE KEY ux_commission_activation_transition_operation/);
assert.match(migration, /commission_amount >= 0/);
assert.match(service, /cannot be backdated/);
assert.match(service, /findApplicableOverride/);
assert.match(service, /source: 'undefined'/);
assert.match(service, /validateActivationTransition/);
assert.doesNotMatch(service, /app\/api/);
assert.match(repository, /findObligationBySource/);
assert.match(repository, /createRateSnapshot/);
assert.match(repository, /initializeActivationStates/);

console.log('commission-foundation.test.mjs passed');
