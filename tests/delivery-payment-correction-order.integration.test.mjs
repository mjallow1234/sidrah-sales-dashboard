import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const enabled = process.env.RUN_DELIVERY_PAYMENT_CORRECTION_DB_INTEGRATION === '1';

function registerTypeScriptLoader() {
  const Module = require('node:module');
  const ts = require('typescript');
  const resolveFilename = Module._resolveFilename;
  Module._resolveFilename = function resolveProjectAlias(request, parent, ...rest) {
    const resolved = request.startsWith('@/') ? path.join(repoRoot, 'src', request.slice(2)) : request;
    return resolveFilename.call(this, resolved, parent, ...rest);
  };
  for (const extension of ['.ts', '.mjs']) {
    Module._extensions[extension] = (module, filename) => {
      const source = fs.readFileSync(filename, 'utf8');
      const compiled = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          allowJs: true,
          esModuleInterop: true,
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText;
      module._compile(compiled, filename);
    };
  }
}

test('correction sequence preserves insertion order when corrected_at timestamps tie', { skip: !enabled }, async () => {
  require('@next/env').loadEnvConfig(repoRoot);
  const host = process.env.MYSQL_HOST;
  const port = Number(process.env.MYSQL_PORT || 3306);
  const configuredBusinessDatabase = String(process.env.MYSQL_DATABASE || '').toLowerCase();
  assert.equal(host, '127.0.0.1', 'integration test is restricted to the local MySQL listener');
  assert.equal(port, 3306, 'integration test is restricted to local MySQL port 3306');
  assert.equal(configuredBusinessDatabase, 'u508592604_sales_platform', 'unexpected local database configuration');

  const mysql = require('mysql2/promise');
  const testDatabase = `salesdashboard_payment_correction_order_${process.pid}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  assert.match(testDatabase, /^salesdashboard_payment_correction_order_[0-9]+_[a-f0-9]{12}$/);
  let server;
  let testDb;
  let pool;
  let created = false;
  let db;

  try {
    // No database is selected on this connection. The local business schema is not read or written.
    server = await mysql.createConnection({ host, port, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, multipleStatements: true });
    const [[identity]] = await server.query('SELECT VERSION() AS version, @@hostname AS hostname, @@port AS port, DATABASE() AS selected_database');
    assert.match(String(identity.version), /^8\.0\.43/);
    assert.equal(Number(identity.port), 3306);
    assert.equal(identity.selected_database, null);
    const [existing] = await server.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [testDatabase]);
    assert.equal(existing.length, 0, 'random test schema must not already exist');
    await server.query(`CREATE DATABASE \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    testDb = await mysql.createConnection({ host, port, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: testDatabase, multipleStatements: true });
    const [[testIdentity]] = await testDb.query('SELECT VERSION() AS version, DATABASE() AS database_name');
    assert.match(String(testIdentity.version), /^8\.0\.43/);
    assert.equal(testIdentity.database_name, testDatabase);

    await testDb.query(`
      CREATE TABLE app_users (user_id VARCHAR(32) NOT NULL PRIMARY KEY, name VARCHAR(160), username VARCHAR(160)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE deliveries (delivery_id VARCHAR(32) NOT NULL PRIMARY KEY, status VARCHAR(32) NOT NULL, customer_name VARCHAR(160) NOT NULL DEFAULT 'Test', delivery_address VARCHAR(255) NOT NULL DEFAULT 'Test location', claimed_by VARCHAR(32) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    for (const migration of [
      '0019_add_delivery_payments.sql',
      '0045_add_delivery_payment_corrections.sql',
    ]) {
      await testDb.query(fs.readFileSync(path.join(repoRoot, 'db/migrations', migration), 'utf8'));
    }

    await testDb.execute('INSERT INTO app_users (user_id,name,username) VALUES (?,?,?)', ['U_CORR_TEST', 'Correction Test', 'correction-test']);
    await testDb.execute('INSERT INTO deliveries (delivery_id,status) VALUES (?,?),(?,?),(?,?)', ['DEL_CORR_TEST', 'delivered', 'DEL_LEGACY', 'delivered', 'DEL_AMBIGUOUS', 'delivered']);
    await testDb.execute(`INSERT INTO delivery_payments (payment_id,delivery_id,payment_option_id,payment_method,amount,recorded_by)
      VALUES ('DPM_OLD','DEL_LEGACY','DPO_CASH','Cash','10.00','U_CORR_TEST'),
             ('DPM_AMBIG','DEL_AMBIGUOUS','DPO_CASH','Cash','10.00','U_CORR_TEST'),
             ('DPM_NEW','DEL_CORR_TEST','DPO_CASH','Cash','9999999999999999.99','U_CORR_TEST')`);

    // Legacy rows are retained and their DECIMAL values are preserved when the new sequence is added.
    await testDb.execute(`INSERT INTO delivery_payment_corrections
      (correction_id,operation_id,payment_id,delivery_id,previous_amount,corrected_amount,reason,corrected_by,corrected_at)
      VALUES ('DPC_OLD_A','OLD_A','DPM_OLD','DEL_LEGACY','10.00','11.00','existing A','U_CORR_TEST','2020-01-01 10:00:00'),
             ('DPC_OLD_B','OLD_B','DPM_OLD','DEL_LEGACY','11.00','12.00','existing B','U_CORR_TEST','2020-01-01 10:00:00'),
             ('DPC_AMBIG_A','AMBIG_A','DPM_AMBIG','DEL_AMBIGUOUS','10.00','11.00','ambiguous A','U_CORR_TEST','2020-01-01 10:00:00'),
             ('DPC_AMBIG_B','AMBIG_B','DPM_AMBIG','DEL_AMBIGUOUS','11.00','12.00','ambiguous B','U_CORR_TEST','2020-01-01 10:00:00')`);
    await testDb.query(fs.readFileSync(path.join(repoRoot, 'db/migrations/0052_add_delivery_payment_correction_order.sql'), 'utf8'));
    const [legacyRows] = await testDb.execute(`SELECT c.correction_id, CAST(c.previous_amount AS CHAR) previous_amount,
      CAST(c.corrected_amount AS CHAR) corrected_amount, co.correction_sequence FROM delivery_payment_corrections c
      LEFT JOIN delivery_payment_correction_order co ON co.correction_id=c.correction_id WHERE c.payment_id='DPM_OLD'`);
    assert.equal(legacyRows.length, 2);
    assert.deepEqual(new Set(legacyRows.map(row => `${row.previous_amount}:${row.corrected_amount}`)), new Set(['10.00:11.00', '11.00:12.00']));
    assert.ok(legacyRows.every(row => row.correction_sequence === null), 'migration leaves legacy order unclaimed rather than inventing chronology');

    // A pre-migration app instance does not know about the sequence table. The
    // trigger still records ordering for every post-migration insert.
    await testDb.execute(`INSERT INTO delivery_payment_corrections
      (correction_id,operation_id,payment_id,delivery_id,previous_amount,corrected_amount,reason,corrected_by,corrected_at)
      VALUES ('DPC_POST_MIGRATION','OLD_APP_WRITE','DPM_OLD','DEL_LEGACY','12.00','13.00','post-migration write','U_CORR_TEST','2026-01-01 00:00:00')`);
    const [[capturedPostMigrationWrite]] = await testDb.execute(`SELECT correction_sequence FROM delivery_payment_correction_order WHERE correction_id='DPC_POST_MIGRATION'`);
    assert.ok(capturedPostMigrationWrite.correction_sequence != null, 'database trigger records new correction order independently of application version');

    process.env.MYSQL_DATABASE = testDatabase;
    process.env.MYSQL_CONNECTION_LIMIT = '8';
    registerTypeScriptLoader();
    const service = require(path.join(repoRoot, 'src/services/deliveryPaymentService.ts'));
    const { DeliveryPaymentRepository } = require(path.join(repoRoot, 'src/repositories/DeliveryPaymentRepository.ts'));
    db = require(path.join(repoRoot, 'src/lib/db.ts'));
    pool = db.getPool();

    // Force exact timestamp equality so only correction_sequence can establish order.
    await testDb.query(`CREATE TRIGGER force_correction_test_timestamp BEFORE INSERT ON delivery_payment_corrections
      FOR EACH ROW SET NEW.corrected_at = '2026-11-14 12:00:00'`);
    const max = '9999999999999999.99';
    const amounts = ['9999999999999999.98', '9999999999999999.97', '9999999999999999.96'];
    const results = [];
    for (let index = 0; index < amounts.length; index += 1) {
      results.push(await service.correctDeliveryPayment({
        deliveryId: 'DEL_CORR_TEST',
        paymentId: 'DPM_NEW',
        amount: amounts[index],
        reason: `same-second correction ${index + 1}`,
        operationId: `CORR_TEST_${index + 1}`,
        actorUserId: 'U_CORR_TEST',
      }));
    }
    assert.deepEqual(results.map(row => row.previous_amount), [max, amounts[0], amounts[1]]);
    assert.deepEqual(results.map(row => row.corrected_amount), amounts);

    const repository = new DeliveryPaymentRepository(pool);
    await assert.rejects(repository.listCorrections('DPM_OLD'), error => error?.code === 'PAYMENT_CORRECTION_ORDER_REQUIRES_REVIEW');
    await assert.rejects(service.getDeliveryPayments('DEL_AMBIGUOUS'), error => error?.code === 'PAYMENT_CORRECTION_ORDER_REQUIRES_REVIEW');
    const legacyWithNewerKnownOrder = await service.getDeliveryPayments('DEL_LEGACY');
    assert.equal(legacyWithNewerKnownOrder.payments[0]?.amount, '13.00', 'a later sequenced correction safely supersedes ambiguous legacy ties for the current amount');
    const history = await repository.listCorrections('DPM_NEW');
    assert.deepEqual(history.map(row => row.correction_id), results.map(row => row.correction_id));
    const [[timestampCount]] = await testDb.execute('SELECT COUNT(DISTINCT corrected_at) AS n FROM delivery_payment_corrections WHERE payment_id=?', ['DPM_NEW']);
    assert.equal(Number(timestampCount.n), 1, 'all tested corrections have the exact same stored timestamp');
    assert.deepEqual(history.map(row => row.previous_amount), [max, amounts[0], amounts[1]]);
    assert.deepEqual(history.map(row => row.corrected_amount), amounts);
    assert.ok(history.every(row => typeof row.previous_amount === 'string' && typeof row.corrected_amount === 'string'));

    const paymentHistory = await service.getDeliveryPayments('DEL_CORR_TEST');
    assert.equal(paymentHistory.payments.find(row => row.payment_id === 'DPM_NEW')?.amount, amounts[2]);

    // A correction appended inside a transaction that later fails must roll back completely.
    await assert.rejects(db.transaction(async connection => {
      await new DeliveryPaymentRepository(connection).correctPayment({
        correction_id: 'DPC_ROLLBACK', operation_id: 'CORR_ROLLBACK', payment_id: 'DPM_NEW',
        delivery_id: 'DEL_CORR_TEST', corrected_amount: '9999999999999999.95', reason: 'rollback test', corrected_by: 'U_CORR_TEST',
      });
      throw new Error('forced correction rollback');
    }), /forced correction rollback/);
    const [rolledBack] = await testDb.execute('SELECT correction_id FROM delivery_payment_corrections WHERE operation_id=?', ['CORR_ROLLBACK']);
    assert.equal(rolledBack.length, 0);
    const [rolledBackOrder] = await testDb.execute(`SELECT correction_id FROM delivery_payment_correction_order WHERE correction_id='DPC_ROLLBACK'`);
    assert.equal(rolledBackOrder.length, 0, 'the trigger-created sequence record rolls back with the correction');

    const fourth = await service.correctDeliveryPayment({
      deliveryId: 'DEL_CORR_TEST', paymentId: 'DPM_NEW', amount: '9999999999999999.95',
      reason: 'after rollback', operationId: 'CORR_TEST_4', actorUserId: 'U_CORR_TEST',
    });
    assert.equal(fourth.previous_amount, amounts[2]);
    assert.equal(fourth.corrected_amount, '9999999999999999.95');
    const [finalRows] = await testDb.execute(`SELECT co.correction_sequence, CAST(c.corrected_amount AS CHAR) corrected_amount
      FROM delivery_payment_corrections c JOIN delivery_payment_correction_order co ON co.correction_id=c.correction_id
      WHERE c.payment_id='DPM_NEW' ORDER BY co.correction_sequence ASC`);
    assert.equal(finalRows.length, 4);
    assert.deepEqual(finalRows.map(row => row.corrected_amount), [...amounts, '9999999999999999.95']);

    console.log(JSON.stringify({
      mysql: String(identity.version),
      hostname: identity.hostname,
      disposableSchema: testDatabase,
      migrations: ['0019', '0045', '0052'],
      legacyRowsPreserved: legacyRows.length,
      tiedTimestamp: history[0].corrected_at,
      insertionOrder: history.map(row => row.correction_id),
      thirdPreviousAmount: results[2].previous_amount,
      exactMaximum: max,
      rollback: 'no correction row persisted; subsequent correction used the prior committed amount',
    }));
  } finally {
    try { if (pool) await pool.end(); } catch {}
    try { if (testDb) await testDb.end(); } catch {}
    try { if (created && server) await server.query(`DROP DATABASE IF EXISTS \`${testDatabase}\``); } finally { if (server) await server.end(); }
  }
});
