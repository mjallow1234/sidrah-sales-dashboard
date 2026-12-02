import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ACCESS_CATALOG, canAccessPath, roleAllowsAccess } from '../src/lib/authorization.ts';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('vendor balances shows only outstanding accounts with search, scheme filter and account action', () => {
  const accounts = read('src/components/returnables/returnable-accounts.tsx');
  const repository = read('src/repositories/ReturnableItemsRepository.ts');
  assert.match(accounts, /Search vendor name or ID/);
  assert.match(accounts, /Tracking scheme/);
  assert.match(accounts, /Open account/);
  assert.match(accounts, /Location/);
  assert.match(accounts, /Outstanding quantity/);
  assert.match(repository, /COALESCE\(a\.current_balance, 0\) > 0/);
});

test('vendor account history uses operational labels and leaves administrative controls out of the normal page', () => {
  const detail = read('src/components/returnables/returnable-account-detail.tsx');
  assert.match(detail, /Record return/);
  assert.match(detail, /Record Return/);
  assert.match(detail, /Containers supplied/);
  assert.match(detail, /Containers returned/);
  assert.match(detail, /Outstanding balance/);
  assert.doesNotMatch(detail, /Signed quantity adjustment|Establish opening balance|correction_of|Source<\/th>|Actor \/ reason/);
  assert.match(detail, /Partial returns carry forward/);
  assert.match(detail, /extra containers do not create a credit/);
});

test('vendor account detail calls preview hooks before any loading or error return', () => {
  const detail = read('src/components/returnables/returnable-account-detail.tsx');
  const component = detail.slice(detail.indexOf('export function ReturnableAccountDetail'));
  const previewHook = component.indexOf('const receiptPreview = useMemo(');
  const loadingReturn = component.indexOf('if (historyQuery.isLoading) return');
  const errorReturn = component.indexOf('if (historyQuery.isError || !data) return');
  assert.notEqual(previewHook, -1);
  assert.ok(loadingReturn > previewHook, 'the loading return must follow every hook');
  assert.ok(errorReturn > previewHook, 'the error return must follow every hook');
  assert.doesNotMatch(component.slice(loadingReturn), /\buse(?:Effect|Memo|State|Query|Callback|Ref)\s*\(/);
});

test('manual adjustments remain separate from transaction corrections and protected by admin permission', () => {
  const page = read('src/app/returnables/accounts/[vendorId]/[schemeId]/adjustments/page.tsx');
  const adminUi = read('src/components/returnables/returnable-admin-adjustments.tsx');
  const api = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/adjustments/route.ts');
  assert.match(page, /getPagePermission\('returnables\.adjustments\.manage'\)/);
  assert.match(adminUi, /Establish opening balance/);
  assert.doesNotMatch(adminUi, /Optional transaction being corrected|correction_of/);
  assert.match(adminUi, /Reason \(required\)/);
  assert.match(api, /requirePermission\(request, 'returnables\.adjustments\.manage'\)/);
  assert.match(api, /isAdminRole\(session\.role\)/);
});

test('delivery staff can view permitted returnable history while agents cannot', () => {
  const historyRoute = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/route.ts');
  assert.equal(roleAllowsAccess('delivery', ACCESS_CATALOG.returnablesHistoryView), true);
  assert.equal(roleAllowsAccess('agent', ACCESS_CATALOG.returnablesHistoryView), false);
  assert.equal(canAccessPath('delivery', '/returnables/accounts/V001/SCH1'), true);
  assert.equal(canAccessPath('delivery', '/returnables/accounts/V001/SCH1/adjustments'), false);
  assert.equal(canAccessPath('agent', '/returnables/accounts/V001/SCH1'), false);
  assert.match(historyRoute, /requirePermission\(request, 'returnables\.history\.view'\)/);
  assert.doesNotMatch(historyRoute, /isAdminRole\(session\.role\)/);
});

test('the delivery account offers a direct receipt form while Delivery Request completion stays available', () => {
  const detail = read('src/components/returnables/returnable-account-detail.tsx');
  const deliveryUi = read('src/components/deliveries/delivery-details.tsx');
  const returnRoute = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/returns/route.ts');
  assert.match(detail, /Confirm and save return/);
  assert.match(detail, /quantity_received: rawQuantity/);
  assert.match(returnRoute, /recordIndependentReturn/);
  assert.match(deliveryUi, /returnableQuantities\[scheme\.scheme_id\]/);
  assert.match(deliveryUi, /quantity_received: returnableQuantities/);
});

test('transaction corrections are presented only in the administrator-controlled account history', () => {
  const detail = read('src/components/returnables/returnable-account-detail.tsx');
  const correctionUi = read('src/components/returnables/returnable-transaction-correction.tsx');
  const route = read('src/app/api/returnables/accounts/[vendorId]/[schemeId]/transactions/[transactionId]/correction/route.ts');
  assert.match(detail, /canManageAdjustments\.data && eligible/);
  assert.match(detail, /Correct transaction/);
  assert.match(correctionUi, /Original quantity/);
  assert.match(correctionUi, /Corrected quantity/);
  assert.match(correctionUi, /Correction reason \(required\)/);
  assert.match(correctionUi, /Confirm correction/);
  assert.match(route, /requirePermission\(request, 'returnables\.adjustments\.manage'\)/);
  assert.match(route, /isAdminRole\(session\.role\)/);
});
