import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('container movement inputs accept whole numbers and supported decimals', () => {
  const component = read('src/components/factory/factory-container-section.tsx');
  assert.equal((component.match(/type="number" min="0\.001" step="0\.001"/g) ?? []).length, 2);
});

test('container movement service accepts positive integer and decimal quantities', () => {
  const service = read('src/services/factoryContainerService.ts');
  const migration = read('db/migrations/0011_add_factory_container_tracking.sql');
  assert.match(service, /const quantity = positiveNumber\(payload\.quantity\)/);
  assert.match(service, /Number\.isFinite\(parsed\) \|\| parsed <= 0/);
  assert.match(migration, /quantity DECIMAL\(18,3\) NOT NULL/);
});
