import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const service = await readFile('src/services/commissionService.ts', 'utf8');
const adminPage = await readFile('src/app/commission/client-page.tsx', 'utf8');
const companyPage = await readFile('src/app/my-commission/company-overview-client.tsx', 'utf8');
const agentPage = await readFile('src/app/my-commission/page.tsx', 'utf8');
const personalPage = await readFile('src/app/my-commission/personal-commission-client.tsx', 'utf8');
const correction = await readFile('src/app/api/commission/ownership-correction/route.ts', 'utf8');

assert.match(service, /agent_breakdown/);
assert.match(service, /AND \(\? IS NULL OR user_id=\?\)/);
assert.match(service, /correctCommissionOwnership/);
assert.match(service, /NOT EXISTS \(SELECT 1 FROM commission_entries r WHERE r\.entry_type='reversal'/);
assert.match(adminPage, /Commission management/);
assert.doesNotMatch(adminPage, /All sales agents/);
assert.match(companyPage, />Commissions<\/h1>/);
assert.match(companyPage, /All sales agents/);
assert.match(companyPage, /Agent commission breakdown/);
assert.match(companyPage, /agentFilter/);
assert.match(agentPage, /CompanyCommissionOverview/);
assert.match(agentPage, /PersonalCommissionClient/);
assert.match(personalPage, /Fully recovered units/);
assert.match(personalPage, /Commission awaiting accountability/);
assert.match(correction, /isAdminRole/);

console.log('commission-agent-breakdown: administrator overview, product metrics and correction guards passed');
