import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const service = fs.readFileSync('src/services/historicalValuationCorrectionService.ts', 'utf8');
const route = fs.readFileSync('src/app/api/admin-stock/historical-corrections/route.ts', 'utf8');
const movementRepo = fs.readFileSync('src/repositories/AdminStockMovementRepository.ts', 'utf8');

test('historical correction is an allow-listed, server-defined operation', () => {
  assert.match(service, /APPROVED_HISTORICAL_VALUATION_CORRECTIONS/);
  assert.match(service, /sohna_bojang_retrieval/);
  assert.match(service, /muhammed_barry_transfer/);
  assert.match(service, /sheik_jaw_transfer/);
  assert.match(service, /const APPROVED_UNIT_VALUE = 800/);
  assert.match(route, /payload\?\.correction_key/);
  assert.doesNotMatch(route, /payload\?\.(?:movement_id|vendor_id|financial_adjustment|actor)/);
});

test('correction locks and verifies the exact historical movement and balances', () => {
  assert.match(service, /FOR UPDATE/);
  assert.match(service, /Historical movement no longer matches/);
  assert.match(service, /Vendor balance .* no longer matches/);
  assert.match(service, /JSON_EXTRACT\(payload/);
});

test('correction writes D800 movement values and only approved balance adjustments', () => {
  assert.match(service, /updateValuation\(/);
  assert.match(service, /financial_adjustments: correction\.balance_adjustments/);
  assert.match(service, /inventory_quantity_changed: false/);
  assert.match(service, /updated_by: actorUserId/);
  assert.match(movementRepo, /SET unit_value = \?, total_value = \?/);
});

test('correction is transactional, audited, authorized, and idempotent', () => {
  assert.match(service, /return transaction\(async \(connection\)/);
  assert.match(service, /endpoint: '\/admin-stock\/historical-valuation-correction'/);
  assert.match(service, /correction_operation_id/);
  assert.match(route, /isAdminOrSupervisorRole\(session\.role\)/);
  assert.match(service, /alreadyCorrected: true/);
});

test('approved candidate set excludes visit-reversal movement IDs', () => {
  for (const excluded of ['ASM_6d2024643ebf', 'ASM_629a0df65d4f', 'ASM_8f6101d323a2']) {
    assert.doesNotMatch(service, new RegExp(excluded));
  }
});
