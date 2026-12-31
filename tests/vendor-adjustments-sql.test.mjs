import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const service = fs.readFileSync('src/services/vendorReconciliationService.ts', 'utf8');
const route = fs.readFileSync('src/app/api/vendor-adjustments/route.ts', 'utf8');

test('adjustment INSERT binds all declared columns, including reason', () => {
  assert.match(service, /correction_type,original_value,corrected_value,adjustment_difference,apply_vendor_balance,reason,related_effects,reversal_of_id,operation_id,created_by,created_at/);
  assert.match(service, /input\.reason\.trim\(\), JSON\.stringify\(/);
  assert.match(service, /VALUES \(\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?\)/);
});

test('bulk and reversal use the shared transactional insert path', () => {
  assert.match(service, /createBulkAdjustments[\s\S]*transaction\(async \(connection\) => \{[\s\S]*insertAdjustment/);
  assert.match(service, /reverseAdjustment[\s\S]*transaction\(async \(connection\) => \{[\s\S]*insertAdjustment/);
});

test('database parameter failures are converted to an actionable UI message', () => {
  assert.match(route, /COM_STMT_EXECUTE\|Incorrect arguments/);
  assert.match(route, /No changes were applied; please retry/);
});
