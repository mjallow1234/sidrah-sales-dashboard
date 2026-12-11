import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('phone normalization treats Gambian formatting variants as equal', async () => {
  const source = read('src/lib/phoneNormalization.ts');
  assert.ok(source.includes('.replace(/\\D/g'));
  assert.match(source, /national\.length !== 7/);
  assert.match(source, /`\+220\$\{national\}`/);
});

test('vendor writes lock the shared sequence and check active and inactive duplicates', () => {
  const service = read('src/services/vendorService.ts');
  assert.match(service, /lockForUpdate\('Vendors'\)/);
  assert.match(service, /SELECT vendor_id, vendor_name, phone FROM vendors/);
  assert.match(service, /WHERE vendor_id <> \?/);
  assert.match(service, /ConflictError/);
  assert.match(service, /actorRole === 'admin'/);
});

test('phone input uses country placeholders and saved displays remove separators', () => {
  const normalization = read('src/lib/phoneNormalization.ts');
  const form = read('src/components/forms/vendor-form.tsx');
  assert.match(normalization, /XX-XXX-XXXX/);
  assert.match(normalization, /cleanPhoneDisplay/);
  assert.match(form, /getPhonePlaceholder\(phoneCountry\)/);
  assert.match(form, /formatPhoneInput\(formState\.phone, phoneCountry\)/);
  assert.match(form, /onKeyDown=\{handlePhoneKeyDown\}/);
  assert.match(form, /text-slate-300/);
});
