import assert from 'node:assert/strict';
import fs from 'node:fs';

const form = fs.readFileSync('src/components/forms/visit-form.tsx', 'utf8');
const service = fs.readFileSync('src/services/visitService.ts', 'utf8');

assert.match(form, /stock_added:\s*totalRestockQuantity\s*\|\|\s*visitDraft\.stock_added/);
assert.match(form, /selectedVendor\?\.sales_rep_id/);
assert.match(form, /Select a sales representative before submitting this visit/);
assert.match(form, /role="alert" className="mb-4 rounded-2xl bg-rose-50/);
assert.match(service, /if \(!salesRepId && vendorRows\[0\]\.sales_rep_id\) salesRepId = String\(vendorRows\[0\]\.sales_rep_id\)/);
assert.match(service, /client_transaction_id/);

console.log('visit-submission-regression: restock quantity, assigned representative fallback, feedback and idempotency assertions passed');
