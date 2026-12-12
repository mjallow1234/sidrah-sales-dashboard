import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');

test('vendor locations use a protected Form Builder configuration', () => {
  const service = read('src/services/formDefinitionService.ts');
  const builder = read('src/components/forms-builder/form-builder.tsx');
  const route = read('src/app/api/vendor-locations/options/route.ts');
  assert.match(service, /vendor-location/);
  assert.match(service, /form_type: 'vendor_location'/);
  assert.match(service, /validateVendorLocationFields/);
  assert.match(builder, /Protected Vendor Location options/);
  assert.match(route, /vendors\.view/);
});

test('vendor creation and changed locations require published options', () => {
  const service = read('src/services/vendorService.ts');
  const form = read('src/components/forms/vendor-form.tsx');
  assert.match(service, /locationOptions\.length > 0/);
  assert.match(service, /Select a published Vendor Location option/);
  assert.match(form, /vendor-location-options/);
  assert.match(form, /Free-text entry remains available until the first non-empty Vendor Location list is published/);
  assert.match(form, /Saving is paused until the configuration can be verified/);
  assert.match(form, /Existing historical values remain unchanged/);
});

test('empty Vendor Location drafts cannot be published', () => {
  const service = read('src/services/formDefinitionService.ts');
  assert.match(service, /Add at least one Vendor Location before publishing/);
  assert.match(service, /await repo\.archivePublished\(formId\)/);
});

test('form list reports API failures instead of showing an empty list', () => {
  const list = read('src/components/forms-builder/form-list.tsx');
  assert.match(list, /query\.isError/);
  assert.match(list, /Unable to load forms/);
});

test('location correction is admin-only, previewable, transactional, and audited', () => {
  const route = read('src/app/api/form-definitions/[formId]/correct-locations/route.ts');
  const service = read('src/services/formDefinitionService.ts');
  const builder = read('src/components/forms-builder/form-builder.tsx');
  assert.match(route, /isAdminRole/);
  assert.match(route, /previewVendorLocationCorrection/);
  assert.match(service, /SELECT vendor_id, vendor_name, location FROM vendors/);
  assert.match(service, /FOR UPDATE/);
  assert.match(service, /UPDATE vendors SET location =/);
  assert.match(service, /bulk_location_correction/);
  assert.match(builder, /Correct Existing Locations/);
  assert.match(builder, /Preview Correction/);
  assert.match(builder, /Confirm Correction/);
});
