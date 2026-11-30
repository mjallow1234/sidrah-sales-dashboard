import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, extname, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import mysql from 'mysql2/promise';
import { rowsToCsv } from '../src/lib/reporting/csv.mjs';

const enabled = process.env.RUN_MYSQL_0053_SERVICE_TESTS === '1';
const businessDatabase = 'u508592604_sales_platform';
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function statements(sql) {
  return sql.replace(/^\s*--.*$/gm, '').split(';').map((part) => part.trim()).filter(Boolean);
}

async function applyBase(connection) {
  for (const name of ['0001_create_schema.sql', '0003_add_visit_reversal_and_admin_stock_movements.sql']) {
    for (const statement of statements(await readFile(`db/migrations/${name}`, 'utf8'))) await connection.query(statement);
  }
}

async function apply0053(connection) {
  const migration = await readFile('db/migrations/0053_product_price_audit_and_visit_valuation_snapshots.sql', 'utf8');
  const marker = '-- These records are accounting evidence.';
  const boundary = migration.indexOf(marker);
  assert.notEqual(boundary, -1);
  for (const statement of statements(migration.slice(0, boundary))) await connection.query(statement);
  const triggers = [...migration.slice(boundary).matchAll(/CREATE TRIGGER[\s\S]*?FOR EACH ROW\s+SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '[^']*';/g)].map((match) => match[0]);
  assert.equal(triggers.length, 8);
  for (const trigger of triggers) await connection.query(trigger);
}

function insertSql(table, columns, count) {
  const one = `(${columns.map(() => '?').join(',')})`;
  return `INSERT INTO ${table} (${columns.join(',')}) VALUES ${Array.from({ length: count }, () => one).join(',')}`;
}

function chunked(items, size, callback) {
  return (async () => { for (let i = 0; i < items.length; i += size) await callback(items.slice(i, i + size)); })();
}

async function seedManifest(connection, rows) {
  await connection.execute("INSERT INTO sales_reps (sales_rep_id,name,phone,role,status,date_created,last_updated) VALUES ('SRTEST','Test Rep','555100','agent','active','2020-01-01',NOW())");
  await connection.execute("INSERT INTO app_users (user_id,username,email,phone,name,role,status,password_hash,date_created,last_updated) VALUES ('UTEST','test-admin','admin@test.invalid','555101','Test Admin','admin','active','test-only','2020-01-01',NOW())");

  const vendors = [...new Set(rows.map((row) => row['Vendor ID']))];
  await chunked(vendors, 100, async (ids) => {
    const values = ids.flatMap((id, i) => [id, `Test ${id}`, `555${String(vendors.indexOf(id)).padStart(6, '0')}`, 'Disposable', 'SRTEST', '2020-01-01', '2020-01-01 00:00:00', 'active']);
    await connection.execute(insertSql('vendors', ['vendor_id','vendor_name','phone','location','sales_rep_id','date_created','last_updated','status'], ids.length), values);
  });

  const productMap = new Map();
  for (const row of rows) {
    const id = row['Product ID'];
    const item = { id, name: row['Product name'], price: row['Current catalogue price'] };
    const prior = productMap.get(id);
    assert.ok(!prior || (prior.name === item.name && prior.price === item.price), `manifest product ${id} is consistent`);
    productMap.set(id, item);
  }
  const products = [...productMap.values()];
  await chunked(products, 100, async (items) => {
    const values = items.flatMap((item, i) => [item.id, `SKU-${i}-${item.id}`, item.name, 'test', 'unit', item.price, 'GMD', item.id === 'P001' ? '2026-01-01' : '2020-01-01', '2020-01-01 00:00:00']);
    await connection.execute(insertSql('products', ['product_id','sku','product_name','category','unit','default_unit_price','currency','date_created','last_updated'], items.length), values);
  });

  await chunked(rows, 100, async (items) => {
    const values = items.flatMap((row) => {
      const reversed = row.Reversed === '1';
      return [row['Visit ID'], `${row['Visit date']} 12:00:00`, row['Visit date'], row['Vendor ID'], row['Product ID'], 'SRTEST', 0, 0, Number(row['Supplied quantity']), '0.00', '0.00', '0.00', Number(row['Supplied quantity']), 'supply', row['Visit date'], `${row['Visit date']} 12:00:00`, 'UTEST', reversed ? 1 : 0, reversed ? row['Reversed at'] || null : null, reversed ? 'UTEST' : null, reversed ? 'Disposable reversal fixture' : null];
    });
    await connection.execute(insertSql('visit_logs', ['visit_id','timestamp','date','vendor_id','product_id','sales_rep_id','opening_stock','stock_sold','stock_added','cash_collected','expected_cash','unit_price','closing_stock','payment_method','date_created','last_updated','created_by','is_reversed','reversed_at','reversed_by','reversal_reason'], items.length), values);
  });
  return { productMap, vendors };
}

function fakeRequest(body = {}) { return { json: async () => body }; }

function syntheticSourceRows() {
  return [
    { 'Visit ID': 'VISIT-A', 'Vendor ID': 'V001', 'Product ID': 'P001', 'Product name': 'Test Product A', 'Visit date': '2025-01-02', 'Supplied quantity': '2', 'Existing Visit unit_price': '0.00', 'Existing Visit expected_cash': '0.00', Reversed: '0', 'Reversed at': '', 'Current catalogue price': '10.25', 'Proposed historical value': '20.50', 'Proposed action': 'candidate_approved_catalog_snapshot' },
    { 'Visit ID': 'VISIT-B', 'Vendor ID': 'V002', 'Product ID': 'P002', 'Product name': 'Test Product B', 'Visit date': '2025-01-03', 'Supplied quantity': '3', 'Existing Visit unit_price': '0.00', 'Existing Visit expected_cash': '0.00', Reversed: '0', 'Reversed at': '', 'Current catalogue price': '0.00', 'Proposed historical value': '0.00', 'Proposed action': 'unvalued_zero_price_requires_review' },
    { 'Visit ID': 'VISIT-C', 'Vendor ID': 'V001', 'Product ID': 'P001', 'Product name': 'Test Product A', 'Visit date': '2025-01-01', 'Supplied quantity': '4', 'Existing Visit unit_price': '0.00', 'Existing Visit expected_cash': '0.00', Reversed: '1', 'Reversed at': '2025-02-01 12:00:00', 'Current catalogue price': '10.25', 'Proposed historical value': '41.00', 'Proposed action': 'candidate_approved_catalog_snapshot' },
  ];
}

test('historical valuation TypeScript service and reporting repository on disposable MySQL 8.0.43', { skip: !enabled }, async () => {
  const env = {};
  for (const line of (await readFile('.env.local', 'utf8')).split(/\r?\n/)) {
    const match = line.match(/^\s*(MYSQL_HOST|MYSQL_PORT|MYSQL_DATABASE|MYSQL_USER|MYSQL_PASSWORD)=\s*(.*)\s*$/);
    if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '');
  }
  assert.equal(env.MYSQL_HOST, '127.0.0.1');
  assert.equal(Number(env.MYSQL_PORT), 3306);
  assert.equal(env.MYSQL_DATABASE.toLowerCase(), businessDatabase);
  const schema = `sd_valsvc_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const admin = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
  let connection; let created = false; let appDb; let temporaryCwd = null;
  try {
    const [[identity]] = await admin.query('SELECT @@hostname AS host, @@port AS port, VERSION() AS version, DATABASE() AS db');
    assert.equal(identity.host, 'DESKTOP-JM7V5D2');
    assert.equal(Number(identity.port), 3306);
    assert.match(identity.version, /^8\.0\.43/);
    assert.equal(identity.db, null, 'no business schema is selected for setup');
    const [prior] = await admin.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?', [schema]);
    assert.equal(prior.length, 0);
    await admin.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    connection = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD, database: schema, decimalNumbers: false });
    await applyBase(connection);
    await apply0053(connection);
    const manifest = syntheticSourceRows();
    const { productMap } = await seedManifest(connection, manifest);

    process.env.MYSQL_HOST = env.MYSQL_HOST;
    process.env.MYSQL_PORT = String(env.MYSQL_PORT);
    process.env.MYSQL_USER = env.MYSQL_USER;
    process.env.MYSQL_PASSWORD = env.MYSQL_PASSWORD;
    process.env.MYSQL_DATABASE = schema;
    process.env.MYSQL_CONNECTION_LIMIT = '6';
    temporaryCwd = fs.mkdtempSync(resolve(tmpdir(), 'valuation-without-manifest-'));
    process.chdir(temporaryCwd);
    assert.equal(fs.existsSync(resolve(temporaryCwd, 'docs/financial-report-historical-valuation-preview-2026-11-17.csv')), false);

    const sessionStub = `data:text/javascript,${encodeURIComponent(`export async function getVerifiedSession(){return globalThis.__valuationSession??null}; export function forbiddenResponse(){return Response.json({status:'error'}, {status:403})}; export function unauthorizedResponse(){return Response.json({status:'error'}, {status:401})}`)}`;
    const permissionStub = `data:text/javascript,${encodeURIComponent(`export async function requirePermission(){const s=globalThis.__valuationSession; return s??Response.json({status:'error'}, {status:401})}`)}`;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
        if (specifier === '@/lib/session') return { url: sessionStub, shortCircuit: true };
        if (specifier === '@/lib/server/permissionEvaluator') return { url: permissionStub, shortCircuit: true };
        if (specifier.startsWith('@/')) {
          const file = resolve(repoRoot, 'src', specifier.slice(2));
          return nextResolve(pathToFileURL(extname(file) ? file : `${file}.ts`).href, context);
        }
        if (specifier.startsWith('.') && !context.conditions?.includes('require') && context.parentURL?.startsWith('file:') && !extname(specifier)) {
          const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
          const file = ['.ts', '.tsx', '.mjs', '.js'].map((extension) => `${base}${extension}`).find((candidate) => existsSync(candidate));
          if (file) return nextResolve(pathToFileURL(file).href, context);
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url.endsWith('.ts')) {
          const source = fs.readFileSync(new URL(url), 'utf8');
          return { format: 'module', source: ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText, shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });

    const service = await import('../src/services/historicalVisitValuationService.ts');
    const dbModule = await import('../src/lib/db.ts');
    appDb = dbModule.getPool();
    const preview = await service.createHistoricalVisitValuationPreview('UTEST');
    assert.equal(preview.summary.source_visit_count, 3);
    assert.equal(preview.summary.source_quantity, '9');
    assert.equal(preview.summary.active_visit_count, 2);
    assert.equal(preview.summary.active_valued_total, '20.50');
    assert.equal(preview.summary.active_unavailable_quantity, '3');
    assert.equal(preview.summary.reversed_visit_count, 1);
    assert.equal(preview.summary.reversed_quantity, '4');
    assert.equal(preview.summary.reversed_valued_total, '41.00');
    const [preProductDateRows] = await appDb.execute(`SELECT vl.visit_id FROM visit_logs vl JOIN products p ON p.product_id=vl.product_id WHERE vl.date < p.date_created ORDER BY vl.visit_id`);
    assert.deepEqual(preProductDateRows.map((row) => row.visit_id), ['VISIT-A', 'VISIT-C']);
    const [[savedPreview]] = await appDb.execute('SELECT * FROM visit_price_valuation_batches WHERE batch_id=?', [preview.batch_id]);
    assert.equal(Number(savedPreview.source_visit_count), 3);
    const previewItems = typeof savedPreview.preview_items === 'string' ? JSON.parse(savedPreview.preview_items) : savedPreview.preview_items;
    assert.equal(previewItems.length, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(previewItems)), previewItems, 'database JSON retrieval preserves the complete preview item structure');
    assert.equal(previewItems.filter((item) => item.valuation_status === 'unavailable').length, 1);
    const previewVisitIds = new Set(previewItems.map((item) => item.visit_id));
    assert.deepEqual([...previewVisitIds].sort(), ['VISIT-A', 'VISIT-B', 'VISIT-C']);
    assert.ok(previewVisitIds.has('VISIT-A'), 'active Visits before linked product creation remain eligible');

    const { VisitPriceValuationRepository } = await import('../src/repositories/VisitPriceValuationRepository.ts');
    const valuationRepository = new VisitPriceValuationRepository(appDb);
    const largeCount = 5000;
    const largePreviewItems = Array.from({ length: largeCount }, (_, index) => ({
      visit_id: `LARGE-VISIT-${index}`,
      product_id: 'P001',
      source_quantity: 1,
      valuation_status: 'unavailable',
      review_context: 'x'.repeat(128),
    }));
    const largeSummary = {
      source_visit_count: largeCount, source_quantity: String(largeCount),
      valued_visit_count: 0, valued_quantity: '0', valued_total: '0.00',
      unavailable_visit_count: largeCount, unavailable_quantity: String(largeCount),
      active_visit_count: largeCount, active_quantity: String(largeCount),
      active_valued_visit_count: 0, active_valued_quantity: '0', active_valued_total: '0.00',
      active_unavailable_visit_count: largeCount, active_unavailable_quantity: String(largeCount),
      reversed_visit_count: 0, reversed_quantity: '0',
      reversed_valued_visit_count: 0, reversed_valued_quantity: '0', reversed_valued_total: '0.00',
      reversed_unavailable_visit_count: 0, reversed_unavailable_quantity: '0',
    };
    const largeBatchId = randomUUID();
    await valuationRepository.createPreviewBatch({
      batchId: largeBatchId, operationId: randomUUID(), manifestPath: 'database://disposable-test',
      manifestSha256: 'a'.repeat(64), sourceFingerprint: 'b'.repeat(64), previewItems: largePreviewItems,
      summary: largeSummary, actorUserId: 'UTEST',
    });
    const [[largeStored]] = await appDb.execute('SELECT preview_items, source_visit_count FROM visit_price_valuation_batches WHERE batch_id=?', [largeBatchId]);
    const restoredLargeItems = typeof largeStored.preview_items === 'string' ? JSON.parse(largeStored.preview_items) : largeStored.preview_items;
    assert.equal(Number(largeStored.source_visit_count), largeCount);
    assert.equal(restoredLargeItems.length, largeCount);
    assert.deepEqual(restoredLargeItems.at(-1), largePreviewItems.at(-1));

    await assert.rejects(
      () => valuationRepository.createPreviewBatch({
        batchId: randomUUID(), operationId: randomUUID(), manifestPath: 'database://disposable-test',
        manifestSha256: 'c'.repeat(64), sourceFingerprint: 'd'.repeat(64),
        previewItems: [{ visit_id: 'INVALID-VISIT', product_id: 'P001', unsupported: 1n }],
        summary: largeSummary, actorUserId: 'UTEST',
      }),
      /cannot be represented as JSON/,
    );
    const [[invalidPayloadCount]] = await appDb.execute(
      "SELECT COUNT(*) AS n FROM visit_price_valuation_batches WHERE manifest_path='database://disposable-test' AND manifest_sha256=?",
      ['c'.repeat(64)],
    );
    assert.equal(Number(invalidPayloadCount.n), 0, 'non-JSON-compatible payload is rejected before database insertion');

    await assert.rejects(
      () => appDb.execute(
        `INSERT INTO visit_price_valuation_batches
          (batch_id,operation_id,manifest_path,manifest_sha256,source_fingerprint,preview_items,
           source_visit_count,source_quantity,valued_visit_count,valued_quantity,valued_total,
           unavailable_visit_count,unavailable_quantity,active_visit_count,active_quantity,
           active_valued_visit_count,active_valued_quantity,active_valued_total,
           active_unavailable_visit_count,active_unavailable_quantity,reversed_visit_count,
           reversed_quantity,reversed_valued_visit_count,reversed_valued_quantity,reversed_valued_total,
           reversed_unavailable_visit_count,reversed_unavailable_quantity,created_by)
         VALUES (?,?,'database://invalid-json',?,?,?,0,0,0,0,'0.00',0,0,0,0,0,0,'0.00',0,0,0,0,0,0,'0.00',0,0,'UTEST')`,
        [randomUUID(), randomUUID(), 'e'.repeat(64), 'f'.repeat(64), '{invalid json'],
      ),
      /JSON|json/i,
      'the database JSON column rejects invalid serialized text even if application validation is bypassed',
    );

    const approvalRoute = await import('../src/app/api/reports/supplies/valuation-batches/[batchId]/approve/route.ts');
    globalThis.__valuationSession = { userId: 'UTEST', role: 'agent' };
    const denied = await approvalRoute.POST(fakeRequest({ reason: 'Not authorized' }), { params: Promise.resolve({ batchId: preview.batch_id }) });
    assert.equal(denied.status, 403);
    globalThis.__valuationSession = { userId: 'UTEST', role: 'admin' };
    const noReason = await approvalRoute.POST(fakeRequest({}), { params: Promise.resolve({ batchId: preview.batch_id }) });
    assert.equal(noReason.status, 400);
    const [[notYetApproved]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_approvals WHERE batch_id=?', [preview.batch_id]);
    assert.equal(Number(notYetApproved.n), 0);

    const staleSource = await service.createHistoricalVisitValuationPreview('UTEST');
    const staleVisitId = manifest[0]['Visit ID'];
    await appDb.execute('UPDATE visit_logs SET stock_added=stock_added+1 WHERE visit_id=?', [staleVisitId]);
    await assert.rejects(() => service.approveHistoricalVisitValuationBatch(staleSource.batch_id, 'UTEST', 'Review source change'), /changed since the manifest/);
    await appDb.execute('UPDATE visit_logs SET stock_added=? WHERE visit_id=?', [Number(manifest[0]['Supplied quantity']), staleVisitId]);

    const stalePrice = await service.createHistoricalVisitValuationPreview('UTEST');
    const staleProduct = manifest[0]['Product ID'];
    const originalPrice = productMap.get(staleProduct).price;
    const changedPrice = originalPrice === '0.00' ? '0.01' : (Number(originalPrice) + 0.01).toFixed(2);
    await appDb.execute('UPDATE products SET default_unit_price=? WHERE product_id=?', [changedPrice, staleProduct]);
    await assert.rejects(() => service.approveHistoricalVisitValuationBatch(stalePrice.batch_id, 'UTEST', 'Review price change'), /changed since the manifest/);
    await appDb.execute('UPDATE products SET default_unit_price=? WHERE product_id=?', [originalPrice, staleProduct]);

    const staleSet = await service.createHistoricalVisitValuationPreview('UTEST');
    await seedManifestVisit(connection, {
      'Visit ID': 'VISIT-Z', 'Vendor ID': 'V001', 'Product ID': 'P001', 'Visit date': '2025-01-04',
      'Supplied quantity': '1', Reversed: '0', 'Reversed at': '',
    });
    await assert.rejects(() => service.approveHistoricalVisitValuationBatch(staleSet.batch_id, 'UTEST', 'Review newly added source'), /source set changed/);
    await appDb.execute('DELETE FROM visit_logs WHERE visit_id=?', ['VISIT-Z']);

    const missingSource = await service.createHistoricalVisitValuationPreview('UTEST');
    const missingVisit = manifest.at(-1);
    await appDb.execute('DELETE FROM visit_logs WHERE visit_id=?', [missingVisit['Visit ID']]);
    await assert.rejects(() => service.approveHistoricalVisitValuationBatch(missingSource.batch_id, 'UTEST', 'Review missing source'), /source set changed/);
    await seedManifestVisit(connection, missingVisit);

    const rollbackPreview = await service.createHistoricalVisitValuationPreview('UTEST');
    const failVisitId = rollbackPreview.items?.at(-1)?.visit_id ?? previewItems.at(-1).visit_id;
    await appDb.query(`CREATE TRIGGER trg_test_fail_snapshot BEFORE INSERT ON visit_price_valuation_snapshots FOR EACH ROW BEGIN IF NEW.visit_id = '${failVisitId.replaceAll("'", "''")}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected disposable failure'; END IF; END`);
    await assert.rejects(() => service.approveHistoricalVisitValuationBatch(rollbackPreview.batch_id, 'UTEST', 'Rollback verification'));
    await appDb.query('DROP TRIGGER trg_test_fail_snapshot');
    const [[rollbackState]] = await appDb.execute('SELECT (SELECT COUNT(*) FROM visit_price_valuation_approvals WHERE batch_id=?) approvals,(SELECT COUNT(*) FROM visit_price_valuation_snapshots WHERE batch_id=?) snapshots', [rollbackPreview.batch_id, rollbackPreview.batch_id]);
    assert.deepEqual([Number(rollbackState.approvals), Number(rollbackState.snapshots)], [0, 0]);

    const approvedPreview = await service.createHistoricalVisitValuationPreview('UTEST');
    const duplicateFingerprintPreview = await service.createHistoricalVisitValuationPreview('UTEST');
    assert.equal(duplicateFingerprintPreview.source_fingerprint, approvedPreview.source_fingerprint);
    const listingRoute = await import('../src/app/api/reports/supplies/valuation-batches/route.ts');
    const detailRoute = await import('../src/app/api/reports/supplies/valuation-batches/[batchId]/route.ts');
    globalThis.__valuationSession = { userId: 'UTEST', role: 'agent' };
    assert.equal((await listingRoute.GET(fakeRequest())).status, 403);
    assert.equal((await detailRoute.GET(fakeRequest(), { params: Promise.resolve({ batchId: approvedPreview.batch_id }) })).status, 403);
    globalThis.__valuationSession = { userId: 'UTEST', role: 'admin' };
    const [[beforeReadOnlyRoutes]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_batches');
    const listedResponse = await listingRoute.GET(fakeRequest());
    const listedBody = await listedResponse.json();
    assert.equal(listedResponse.status, 200, JSON.stringify(listedBody));
    assert.equal(listedResponse.headers.get('cache-control'), 'private, no-store');
    const listed = listedBody.data;
    assert.ok(listed.some((batch) => batch.batch_id === approvedPreview.batch_id && batch.status === 'pending'));
    assert.ok(listed.some((batch) => batch.batch_id === duplicateFingerprintPreview.batch_id && batch.status === 'pending'));
    assert.deepEqual(listed.slice(0, 2).map((batch) => batch.created_at).sort().reverse(), listed.slice(0, 2).map((batch) => batch.created_at));
    const detailResponse = await detailRoute.GET(fakeRequest(), { params: Promise.resolve({ batchId: approvedPreview.batch_id }) });
    assert.equal(detailResponse.status, 200);
    assert.equal(detailResponse.headers.get('cache-control'), 'private, no-store');
    const detail = (await detailResponse.json()).data;
    assert.equal(detail.validation.status, 'current');
    assert.equal(detail.items.length, 3);
    assert.equal(detail.batch.created_by_name, 'Test Admin');
    assert.equal(detail.product_breakdown.reduce((sum, row) => sum + Number(row.visit_count), 0), 3);
    assert.equal(detail.customer_breakdown.reduce((sum, row) => sum + Number(row.visit_count), 0), 3);
    assert.equal(detail.sales_representative_breakdown.reduce((sum, row) => sum + Number(row.visit_count), 0), 3);
    assert.equal(detail.sales_representative_breakdown.length, 1);
    assert.equal(detail.sales_representative_breakdown[0].sales_rep_name, 'Test Rep');
    assert.equal(detail.attribution_note.includes('not part of the valuation source fingerprint'), true);
    assert.equal(detail.items.filter((item) => item.source_is_reversed).length, 1);
    assert.equal(detail.items.filter((item) => item.valuation_status === 'unavailable').length, 1);
    assert.ok(detail.items.filter((item) => item.source_is_reversed).every((item) => item.accounting_class === 'historical_reversed_excluded_from_active_totals'));
    const [[afterReadOnlyRoutes]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_batches');
    assert.equal(Number(afterReadOnlyRoutes.n), Number(beforeReadOnlyRoutes.n), 'listing and inspection do not create batches');
    const concurrent = await Promise.all([
      approvalRoute.POST(fakeRequest({ reason: 'Approved after review' }), { params: Promise.resolve({ batchId: approvedPreview.batch_id }) }),
      approvalRoute.POST(fakeRequest({ reason: 'Competing same fingerprint' }), { params: Promise.resolve({ batchId: duplicateFingerprintPreview.batch_id }) }),
    ]);
    assert.deepEqual(concurrent.map((response) => response.status).sort(), [200, 409]);
    const winningResponse = concurrent.find((response) => response.status === 200);
    const winningReason = winningResponse === concurrent[0] ? 'Approved after review' : 'Competing same fingerprint';
    const winningOutcome = await winningResponse.json();
    const winningBatchId = winningOutcome.data.batch_id;
    const replay = await approvalRoute.POST(fakeRequest({ reason: 'Approval replay' }), { params: Promise.resolve({ batchId: winningBatchId }) });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).data.already_approved, true);
    const concurrentReplays = await Promise.all([
      approvalRoute.POST(fakeRequest({ reason: 'Concurrent replay one' }), { params: Promise.resolve({ batchId: winningBatchId }) }),
      approvalRoute.POST(fakeRequest({ reason: 'Concurrent replay two' }), { params: Promise.resolve({ batchId: winningBatchId }) }),
    ]);
    assert.deepEqual(concurrentReplays.map((response) => response.status), [200, 200]);
    assert.ok((await Promise.all(concurrentReplays.map((response) => response.json()))).every((result) => result.data.already_approved));
    const approvedDetailResponse = await detailRoute.GET(fakeRequest(), { params: Promise.resolve({ batchId: winningBatchId }) });
    assert.equal(approvedDetailResponse.status, 200);
    const approvedDetail = (await approvedDetailResponse.json()).data;
    assert.equal(approvedDetail.batch.status, 'approved');
    assert.equal(approvedDetail.batch.approval_reason, winningReason);
    assert.equal(approvedDetail.batch.approved_by_name, 'Test Admin');
    assert.ok(approvedDetail.batch.approved_at);
    const [[posted]] = await appDb.execute('SELECT COUNT(*) AS snapshots, COUNT(DISTINCT visit_id) AS visits, COUNT(DISTINCT operation_id) AS operations FROM visit_price_valuation_snapshots WHERE batch_id=?', [winningBatchId]);
    assert.deepEqual([Number(posted.snapshots), Number(posted.visits), Number(posted.operations)], [3, 3, 1]);
    const [[approvalCount]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_approvals WHERE batch_id=?', [winningBatchId]);
    assert.equal(Number(approvalCount.n), 1);
    const [[sameFingerprintApprovals]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_batches b INNER JOIN visit_price_valuation_approvals a ON a.batch_id=b.batch_id WHERE b.source_fingerprint=?', [approvedPreview.source_fingerprint]);
    assert.equal(Number(sameFingerprintApprovals.n), 1);

    const { FinancialReportsRepository } = await import('../src/repositories/reports/FinancialReportsRepository.ts');
    const reportRepo = new FinancialReportsRepository(appDb);
    const filters = { startDate: '2020-01-01', endDate: '2030-12-31', page: 1, pageSize: 1000 };
    const beforeChangeReport = await reportRepo.getSupplyReport(filters);
    assert.equal(beforeChangeReport.summary.supplied_value, '20.50');
    assert.equal(beforeChangeReport.summary.unvalued_quantity, '3');
    assert.equal(beforeChangeReport.summary.excluded_reversed_visit_count, 1);
    assert.equal(beforeChangeReport.summary.excluded_reversed_value, '41.00');
    const zeroRow = beforeChangeReport.transactions.items.find((item) => item.valuation_status === 'reviewed_unavailable');
    assert.ok(zeroRow);
    assert.equal(zeroRow.supplied_value, null);

    const { updateProduct } = await import('../src/services/productService.ts');
    const valuedProduct = [...productMap.values()].find((product) => product.price !== '0.00');
    const snapshotBefore = beforeChangeReport.transactions.items.find((item) => item.product_id === valuedProduct.id && item.supplied_value !== null);
    assert.ok(snapshotBefore);
    const nextPrice = (Number(valuedProduct.price) + 1).toFixed(2);
    await updateProduct(valuedProduct.id, { default_unit_price: nextPrice, price_change_confirmed: true, price_change_reason: 'Disposable integration test', updated_by: 'UTEST' });
    const afterChangeReport = await reportRepo.getSupplyReport(filters);
    const sameRow = afterChangeReport.transactions.items.find((item) => item.visit_id === snapshotBefore.visit_id);
    assert.equal(sameRow.unit_price, snapshotBefore.unit_price);
    assert.equal(sameRow.supplied_value, snapshotBefore.supplied_value);
    assert.equal(afterChangeReport.summary.supplied_value, beforeChangeReport.summary.supplied_value);
    await appDb.execute('UPDATE products SET product_name=? WHERE product_id=?', ['Renamed test product', valuedProduct.id]);
    const approvedAfterCatalogEdit = await service.getHistoricalVisitValuationBatch(winningBatchId, 'UTEST');
    assert.equal(approvedAfterCatalogEdit.validation.status, 'current');
    assert.ok(approvedAfterCatalogEdit.items.some((item) => item.product_id === valuedProduct.id && item.product_name === valuedProduct.name));

    const csvRows = afterChangeReport.transactions.items;
    const csvOutput = rowsToCsv([{ key: 'visit_id', label: 'Visit ID' }, { key: 'unit_price', label: 'Unit price' }, { key: 'supplied_value', label: 'Supplied value' }, { key: 'valuation_status', label: 'Status' }], csvRows);
    assert.ok(csvOutput.includes(`"${snapshotBefore.visit_id}"`));
    assert.ok(csvOutput.includes(`"${snapshotBefore.supplied_value}"`));
    assert.ok(csvOutput.includes('"reviewed_unavailable"'));

    const [[beforeEmptyPreview]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_batches');
    await assert.rejects(() => service.createHistoricalVisitValuationPreview('UTEST'), /No unvalued historical supply Visits/);
    const [[afterEmptyPreview]] = await appDb.execute('SELECT COUNT(*) AS n FROM visit_price_valuation_batches');
    assert.equal(Number(afterEmptyPreview.n), Number(beforeEmptyPreview.n), 'an empty business source set does not persist an empty preview batch');
  } finally {
    delete globalThis.__valuationSession;
    if (appDb) await appDb.end().catch(() => undefined);
    if (connection) await connection.end().catch(() => undefined);
    if (created) {
      const [remaining] = await admin.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?', [schema]);
      if (remaining.length === 1) await admin.query(`DROP DATABASE \`${schema}\``);
    }
    await admin.end();
  }
});

async function seedManifestVisit(connection, row) {
  const reversed = row.Reversed === '1';
  await connection.execute(
    `INSERT INTO visit_logs (visit_id,timestamp,date,vendor_id,product_id,sales_rep_id,opening_stock,stock_sold,stock_added,cash_collected,expected_cash,unit_price,closing_stock,payment_method,date_created,last_updated,created_by,is_reversed,reversed_at,reversed_by,reversal_reason)
     VALUES (?,?, ?,?,?, 'SRTEST',0,0,?,'0.00','0.00','0.00',?,'supply',?,?, 'UTEST',?,?,?,?)`,
    [row['Visit ID'], `${row['Visit date']} 12:00:00`, row['Visit date'], row['Vendor ID'], row['Product ID'], Number(row['Supplied quantity']), Number(row['Supplied quantity']), row['Visit date'], `${row['Visit date']} 12:00:00`, reversed ? 1 : 0, reversed ? row['Reversed at'] || null : null, reversed ? 'UTEST' : null, reversed ? 'Disposable reversal fixture' : null],
  );
}
