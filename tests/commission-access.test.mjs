import assert from 'node:assert/strict';
import { canAccessPath, canViewLink } from '../src/lib/authorization.ts';
import fs from 'node:fs';

for (const role of ['agent']) {
  assert.equal(canAccessPath(role, '/commission'), false);
  assert.equal(canViewLink(role, '/commission'), false);
  assert.equal(canViewLink(role, '/my-commission'), true);
}
for (const role of ['admin', 'super_admin']) {
  assert.equal(canAccessPath(role, '/commission'), true);
  assert.equal(canViewLink(role, '/commission'), true);
}

const page = fs.readFileSync(new URL('../src/app/commission/page.tsx', import.meta.url), 'utf8');
assert.match(page, /isAdminRole/);
assert.match(page, /redirect\('\/my-commission'\)/);
const summary = fs.readFileSync(new URL('../src/app/api/commission/summary/route.ts', import.meta.url), 'utf8');
assert.match(summary, /requested && !admin && requested !== session\.userId/);
const adminRoutes = ['/rates/route.ts', '/approvals/route.ts', '/payments/route.ts', '/openings/route.ts', '/activation/route.ts'];
for (const route of adminRoutes) {
  const source = fs.readFileSync(new URL(`../src/app/api/commission${route}`, import.meta.url), 'utf8');
  assert.match(source, /isAdminRole\(session\.role\)/, route);
}
console.log('commission-access: role navigation, page guard and API authorization assertions passed');
