import assert from 'node:assert/strict';
import fs from 'node:fs';

const repository = fs.readFileSync(new URL('../src/repositories/AgentAccountabilityRepository.ts', import.meta.url), 'utf8');
const handoverRepository = fs.readFileSync(new URL('../src/repositories/AgentCashHandoverRepository.ts', import.meta.url), 'utf8');
const handoverService = fs.readFileSync(new URL('../src/services/agentCashHandoverService.ts', import.meta.url), 'utf8');
const productRepository = fs.readFileSync(new URL('../src/repositories/ProductFinancialTrackingRepository.ts', import.meta.url), 'utf8');
const reconciliationService = fs.readFileSync(new URL('../src/services/accountabilityReconciliationService.ts', import.meta.url), 'utf8');
const reconciliationRoute = fs.readFileSync(new URL('../src/app/api/accountability/reconciliation/route.ts', import.meta.url), 'utf8');

assert.match(repository, /SUM\(vb\.balance_owed\)/);
assert.doesNotMatch(repository, /SUM\(vb\.balance_owed \+/);
assert.match(repository, /cash_outstanding: outstanding/);
assert.match(repository, /e\.collector_user_id = u\.user_id/);
assert.match(repository, /e\.collector_user_id = :agent_user_id/);
assert.match(handoverRepository, /e\.collector_user_id = u\.user_id/);
assert.match(handoverRepository, /e\.collector_user_id = :agent_user_id/);
assert.match(handoverService, /collection_event\.collector_user_id = \?/);
assert.match(handoverService, /collection_event\.source_visit_id = pps\.source_visit_id/);
assert.match(productRepository, /recovered_awaiting_accountability/);
assert.match(productRepository, /partially_accounted_units/);
assert.match(reconciliationService, /collector_user_id/);
assert.match(reconciliationService, /recordAccountabilityEvidence/);
assert.match(reconciliationService, /audit_logs/);
assert.match(reconciliationService, /handover_reconciled/);
assert.match(reconciliationService, /obligationAccounted/);
assert.match(reconciliationRoute, /isAdminRole/);

console.log('accountability-stock-reconciliation.test.mjs passed');
