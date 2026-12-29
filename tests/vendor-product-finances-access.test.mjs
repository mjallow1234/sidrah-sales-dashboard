import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const route = await readFile('src/app/api/product-financials/[vendorId]/route.ts', 'utf8');
const shell = await readFile('src/components/vendors/vendor-details-shell.tsx', 'utf8');

assert.match(route, /import \{ isAdminRole \} from '@\/lib\/authorization'/);
assert.match(route, /if \(!isAdminRole\(session\.role\)\) return forbiddenResponse\(\)/);
assert.match(shell, /const canViewProductFinances = isAdminRole\(session\?\.role\)/);
assert.match(shell, /useVendorProductFinancialsQuery\(vendorId, Boolean\(session\?\.valid\) && canViewProductFinances\)/);
assert.match(shell, /\{canViewProductFinances \? <section/);
assert.doesNotMatch(shell, /Tracked product obligations.*agents/);

console.log('vendor-product-finances-access: administrator-only API and UI guards passed');
