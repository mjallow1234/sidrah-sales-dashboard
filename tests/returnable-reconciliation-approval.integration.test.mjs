import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const integrationEnabled = process.env.RUN_RETURNABLES_DB_INTEGRATION === '1';

function addTypeScriptRequireSupport() {
  const Module = require('node:module');
  const ts = require('typescript');
  const resolveFilename = Module._resolveFilename;
  Module._resolveFilename = function resolveReturnablesAlias(request, parent, ...rest) {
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

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

test('approval posts positive physical quantities, caps excess, prevents duplicates, and rolls back atomically', {
  skip: !integrationEnabled,
}, async () => {
  require('@next/env').loadEnvConfig(repoRoot);
  const host = process.env.MYSQL_HOST;
  const port = Number(process.env.MYSQL_PORT || 3306);
  const businessDatabase = process.env.MYSQL_DATABASE;
  assert.equal(host, '127.0.0.1', 'integration tests are restricted to the local MySQL listener');
  assert.equal(port, 3306, 'integration tests are restricted to the local MySQL port');
  assert.equal(String(businessDatabase).toLowerCase(), 'u508592604_sales_platform', 'unexpected local database configuration');

  const mysql = require('mysql2/promise');
  const testDatabase = `salesdashboard_returnables_test_${process.pid}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const testUser = `rti_${process.pid}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const testPassword = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const originalDatabase = process.env.MYSQL_DATABASE;
  const originalUser = process.env.MYSQL_USER;
  const originalPassword = process.env.MYSQL_PASSWORD;
  assert.match(testDatabase, /^salesdashboard_returnables_test_[0-9]+_[a-f0-9]{12}$/);
  assert.match(testUser, /^rti_[0-9]+_[a-f0-9]{12}$/);
  const server = await mysql.createConnection({
    host, port, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD,
    database: businessDatabase, multipleStatements: true,
  });
  let testDb;
  let service;

  try {
    const [[identity]] = await server.query('SELECT VERSION() AS version, @@hostname AS server, @@port AS port, DATABASE() AS database_name');
    assert.equal(Number(identity.port), 3306);
    assert.equal(String(identity.database_name).toLowerCase(), 'u508592604_sales_platform');
    const [existing] = await server.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [testDatabase]);
    assert.equal(existing.length, 0, 'random disposable schema name must not already exist');
    await server.query(`CREATE DATABASE \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    testDb = await mysql.createConnection({
      host, port, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD,
      database: testDatabase, multipleStatements: true,
    });

    await testDb.query(`
      CREATE TABLE app_users (user_id VARCHAR(32) NOT NULL PRIMARY KEY, name VARCHAR(160) NULL, username VARCHAR(160) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE vendors (vendor_id VARCHAR(32) NOT NULL PRIMARY KEY, secondary_vendor_id VARCHAR(32) NULL, vendor_name VARCHAR(160) NOT NULL, location VARCHAR(255) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE products (product_id VARCHAR(32) NOT NULL PRIMARY KEY, product_name VARCHAR(160) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE visit_logs (
        visit_id VARCHAR(32) NOT NULL PRIMARY KEY, vendor_id VARCHAR(32) NULL, product_id VARCHAR(32) NULL,
        stock_added DECIMAL(18,6) NOT NULL DEFAULT 0, \`timestamp\` DATETIME(6) NULL, \`date\` DATETIME NULL,
        is_reversed TINYINT(1) NOT NULL DEFAULT 0,
        CONSTRAINT test_visit_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id),
        CONSTRAINT test_visit_product FOREIGN KEY (product_id) REFERENCES products(product_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE deliveries (
        delivery_id VARCHAR(32) NOT NULL PRIMARY KEY, vendor_id VARCHAR(32) NULL, status VARCHAR(32) NOT NULL,
        CONSTRAINT test_delivery_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      CREATE TABLE delivery_empty_gallon_returns (
        return_id VARCHAR(32) NOT NULL PRIMARY KEY, delivery_id VARCHAR(32) NOT NULL,
        quantity_received INT UNSIGNED NOT NULL, recorded_by VARCHAR(32) NOT NULL,
        recorded_at DATETIME(6) NOT NULL,
        UNIQUE KEY ux_test_legacy_return_delivery (delivery_id),
        CONSTRAINT test_legacy_return_delivery FOREIGN KEY (delivery_id) REFERENCES deliveries(delivery_id),
        CONSTRAINT test_legacy_return_actor FOREIGN KEY (recorded_by) REFERENCES app_users(user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await testDb.query(fs.readFileSync(path.join(repoRoot, 'db/migrations/0040_create_permission_foundation.sql'), 'utf8'));
    await testDb.query(fs.readFileSync(path.join(repoRoot, 'db/migrations/0049_create_returnable_items_module.sql'), 'utf8'));
    await testDb.query(fs.readFileSync(path.join(repoRoot, 'db/migrations/0050_returnable_cutovers_and_legacy_integrity.sql'), 'utf8'));
    await server.query(`CREATE USER '${testUser}'@'127.0.0.1' IDENTIFIED BY '${testPassword}'`);
    await server.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${testDatabase}\`.* TO '${testUser}'@'127.0.0.1'`);

    const [returnablePermissions] = await testDb.execute("SELECT permission_key FROM access_permissions WHERE permission_key LIKE 'returnables.%' ORDER BY permission_key");
    assert.deepEqual(returnablePermissions.map((row) => row.permission_key), [
      'returnables.adjustments.manage', 'returnables.balances.view', 'returnables.history.view',
      'returnables.reconciliation.manage', 'returnables.returns.record', 'returnables.schemes.manage',
    ]);

    await testDb.execute('INSERT INTO app_users (user_id) VALUES (?)', ['U_TEST_ADMIN']);
    await testDb.execute('INSERT INTO vendors (vendor_id, vendor_name) VALUES (?, ?), (?, ?), (?, ?), (?, ?)', [
      'V_TEST_A', 'Integration Vendor A', 'V_TEST_B', 'Integration Vendor B', 'V_TEST_C', 'Integration Vendor C', 'V_TEST_D', 'Integration Vendor D',
    ]);
    await testDb.execute('INSERT INTO products (product_id, product_name) VALUES (?, ?)', ['P_TEST', 'Integration Product']);
    await testDb.execute(`INSERT INTO visit_logs (visit_id,vendor_id,product_id,stock_added,\`timestamp\`,\`date\`,is_reversed)
      VALUES
      ('VIS_A1','V_TEST_A','P_TEST',10,'2026-01-01 09:00:00','2026-01-01',0),
      ('VIS_B1','V_TEST_B','P_TEST',7,'2026-01-01 10:00:00','2026-01-01',0),
      ('VIS_A2','V_TEST_A','P_TEST',2,'2026-01-03 09:00:00','2026-01-03',0)`);
    await testDb.execute('INSERT INTO deliveries (delivery_id,vendor_id,status) VALUES (?,?,?),(?,?,?)', [
      'DEL_A1', 'V_TEST_A', 'delivered', 'DEL_A2', 'V_TEST_A', 'delivered',
    ]);
    await testDb.execute(`INSERT INTO delivery_empty_gallon_returns (return_id,delivery_id,quantity_received,recorded_by,recorded_at)
      VALUES (?,?,?,?,?),(?,?,?,?,?)`, [
      'RET_A1', 'DEL_A1', 4, 'U_TEST_ADMIN', '2026-01-02 09:00:00',
      'RET_A2', 'DEL_A2', 100, 'U_TEST_ADMIN', '2026-01-04 09:00:00',
    ]);

    const schemes = [
      { schemeId: 'RSC_TEST_MAIN', versionId: 'RSV_TEST_MAIN' },
      { schemeId: 'RSC_TEST_ROLLBACK', versionId: 'RSV_TEST_ROLLBACK' },
    ];
    for (const { schemeId, versionId } of schemes) {
      await testDb.execute('INSERT INTO returnable_schemes (scheme_id,created_by) VALUES (?,?)', [schemeId, 'U_TEST_ADMIN']);
      await testDb.execute(`INSERT INTO returnable_scheme_versions
        (scheme_version_id,scheme_id,version_number,scheme_name,issued_item_name,returned_item_name,issued_quantity_unit,returned_quantity_unit,quantity_precision,version_status,effective_from,created_by,published_by,published_at)
        VALUES (?,?,1,?,'Issued item','Returned item','units','units',0,'published','2025-01-01 00:00:00','U_TEST_ADMIN','U_TEST_ADMIN','2025-01-01 00:00:00')`, [versionId, schemeId, schemeId]);
      await testDb.execute(`INSERT INTO returnable_scheme_product_rules
        (rule_id,scheme_version_id,product_id,obligation_numerator,product_quantity_denominator)
        VALUES (?,?,?,1,1)`, [`RULE_${schemeId.slice(-4)}`, versionId, 'P_TEST']);
    }

    process.env.MYSQL_DATABASE = testDatabase;
    process.env.MYSQL_USER = testUser;
    process.env.MYSQL_PASSWORD = testPassword;
    addTypeScriptRequireSupport();
    service = require(path.join(repoRoot, 'src/services/returnableItemsService.ts'));

    const mainPreview = await service.createReconciliationPreview('RSC_TEST_MAIN', 'RSV_TEST_MAIN', 'U_TEST_ADMIN', 'Integration posting scenario', true);
    assert.equal(mainPreview.summary.exceptions, 0);
    assert.equal(mainPreview.items.length, 5);
    assert.equal(mainPreview.items.filter((item) => item.source_type === 'visit').reduce((sum, item) => sum + Number(item.proposed_quantity), 0), 19);
    assert.equal(mainPreview.items.filter((item) => item.source_type === 'delivery_request').reduce((sum, item) => sum + Number(item.actual_receipt_quantity), 0), 104);
    assert.equal(mainPreview.items.filter((item) => item.source_type === 'delivery_request').reduce((sum, item) => sum - Number(item.proposed_quantity), 0), 12);

    const rollbackPreview = await service.createReconciliationPreview('RSC_TEST_ROLLBACK', 'RSV_TEST_ROLLBACK', 'U_TEST_ADMIN', 'Integration rollback scenario', true);
    const [rollbackItems] = await testDb.execute(`SELECT source_type,source_key,visit_id,delivery_id FROM returnable_reconciliation_items
      WHERE batch_id=? AND exception_code IS NULL ORDER BY source_occurred_at,source_key`, [rollbackPreview.batch_id]);
    assert.ok(rollbackItems.length >= 2);
    const conflictItem = rollbackItems[1];
    const conflictEventKey = `reconciliation:${rollbackPreview.batch_id}:item:${hash(String(conflictItem.source_key))}`;
    const conflictPayloadHash = hash(JSON.stringify({ batchId: rollbackPreview.batch_id, sourceKey: conflictItem.source_key }));
    await testDb.execute(`INSERT INTO returnable_source_events
      (source_event_id,source_event_key,source_type,visit_id,delivery_id,payload_sha256,processing_status,processed_at)
      VALUES (?,?,?,?,?,?,'processed',UTC_TIMESTAMP())`, [
      'RSE_TEST_CONFLICT', conflictEventKey, conflictItem.source_type === 'visit' ? 'visit' : 'delivery_request',
      conflictItem.visit_id, conflictItem.delivery_id, conflictPayloadHash,
    ]);
    await assert.rejects(
      service.approveReconciliation(rollbackPreview.batch_id, 'U_TEST_ADMIN', 'Test rollback on posting conflict', true),
      (error) => error.statusCode === 409 && /already been posted/.test(error.message),
    );
    const [[rollbackBatch]] = await testDb.execute('SELECT batch_status FROM returnable_reconciliation_batches WHERE batch_id=?', [rollbackPreview.batch_id]);
    const [[rollbackState]] = await testDb.execute(`SELECT
      (SELECT COUNT(*) FROM returnable_ledger_transactions WHERE idempotency_key LIKE ?) AS ledger_rows,
      (SELECT COUNT(*) FROM returnable_vendor_accounts WHERE scheme_id='RSC_TEST_ROLLBACK') AS account_rows,
      (SELECT COUNT(*) FROM returnable_reconciliation_items WHERE batch_id=? AND approved_transaction_id IS NOT NULL) AS linked_items`, [
      `reconciliation:${rollbackPreview.batch_id}:%`, rollbackPreview.batch_id,
    ]);
    assert.equal(rollbackBatch.batch_status, 'preview');
    assert.equal(Number(rollbackState.ledger_rows), 0);
    assert.equal(Number(rollbackState.account_rows), 0);
    assert.equal(Number(rollbackState.linked_items), 0);

    const posted = await service.approveReconciliation(mainPreview.batch_id, 'U_TEST_ADMIN', 'Test approval with audited source records', true);
    assert.equal(posted.batch_id, mainPreview.batch_id);
    assert.equal(posted.approved_items, 5);

    const [ledger] = await testDb.execute(`SELECT transaction_type,source_quantity,actual_received_quantity,applied_quantity,excess_quantity,quantity_delta,balance_before,balance_after,source_visit_id,source_delivery_id
      FROM returnable_ledger_transactions WHERE idempotency_key LIKE ? ORDER BY occurred_at,transaction_id`, [`reconciliation:${mainPreview.batch_id}:%`]);
    assert.equal(ledger.length, 5);
    const obligationRows = ledger.filter((row) => row.transaction_type === 'historical_obligation');
    const receiptRows = ledger.filter((row) => row.transaction_type === 'historical_receipt');
    assert.equal(obligationRows.length, 3);
    assert.equal(receiptRows.length, 2);
    assert.equal(obligationRows.reduce((sum, row) => sum + Number(row.quantity_delta), 0), 19);
    assert.ok(obligationRows.every((row) => Number(row.source_quantity) >= 0 && Number(row.actual_received_quantity) === 0 && Number(row.applied_quantity) === 0 && Number(row.excess_quantity) === 0));
    assert.deepEqual(receiptRows.map((row) => ({
      source: Number(row.source_quantity), actual: Number(row.actual_received_quantity),
      applied: Number(row.applied_quantity), excess: Number(row.excess_quantity), delta: Number(row.quantity_delta),
    })).sort((a, b) => a.source - b.source), [
      { source: 4, actual: 4, applied: 4, excess: 0, delta: -4 },
      { source: 100, actual: 100, applied: 8, excess: 92, delta: -8 },
    ]);
    assert.ok(ledger.every((row) => Number(row.source_quantity) >= 0 && Number(row.actual_received_quantity) >= 0 && Number(row.applied_quantity) >= 0 && Number(row.excess_quantity) >= 0));

    const [[accounts]] = await testDb.execute(`SELECT COUNT(*) account_count,COALESCE(SUM(current_balance),0) total_balance,
      SUM(current_balance>0) positive_accounts,SUM(current_balance=0) zero_accounts FROM returnable_vendor_accounts WHERE scheme_id='RSC_TEST_MAIN'`);
    const [[ledgerTotals]] = await testDb.execute(`SELECT COALESCE(SUM(quantity_delta),0) balance,
      COALESCE(SUM(CASE WHEN transaction_type='historical_obligation' THEN quantity_delta ELSE 0 END),0) obligations,
      COALESCE(SUM(CASE WHEN transaction_type='historical_receipt' THEN actual_received_quantity ELSE 0 END),0) received,
      COALESCE(SUM(CASE WHEN transaction_type='historical_receipt' THEN applied_quantity ELSE 0 END),0) applied,
      COALESCE(SUM(CASE WHEN transaction_type='historical_receipt' THEN excess_quantity ELSE 0 END),0) excess
      FROM returnable_ledger_transactions WHERE idempotency_key LIKE ?`, [`reconciliation:${mainPreview.batch_id}:%`]);
    assert.equal(Number(accounts.account_count), 2);
    assert.equal(Number(accounts.total_balance), 7);
    assert.equal(Number(accounts.positive_accounts), 1);
    assert.equal(Number(accounts.zero_accounts), 1);
    assert.equal(Number(ledgerTotals.balance), 7);
    assert.equal(Number(ledgerTotals.obligations), 19);
    assert.equal(Number(ledgerTotals.received), 104);
    assert.equal(Number(ledgerTotals.applied), 12);
    assert.equal(Number(ledgerTotals.excess), 92);

    const [[approvalState]] = await testDb.execute(`SELECT b.batch_status,b.reviewed_by,b.reviewed_at,b.source_cutoff_at,c.activated_by,
      (SELECT COUNT(*) FROM returnable_source_events WHERE source_event_key LIKE ?) AS batch_events,
      (SELECT COUNT(*) FROM returnable_ledger_transactions WHERE idempotency_key LIKE ?) AS batch_ledger,
      (SELECT COUNT(*) FROM returnable_ledger_applications a JOIN returnable_ledger_transactions t ON t.transaction_id=a.debit_transaction_id WHERE t.idempotency_key LIKE ?) AS application_rows
      FROM returnable_reconciliation_batches b LEFT JOIN returnable_accounting_cutovers c ON c.batch_id=b.batch_id WHERE b.batch_id=?`, [
      `reconciliation:${mainPreview.batch_id}:%`, `reconciliation:${mainPreview.batch_id}:%`, `reconciliation:${mainPreview.batch_id}:%`, mainPreview.batch_id,
    ]);
    assert.equal(approvalState.batch_status, 'approved');
    assert.equal(approvalState.reviewed_by, 'U_TEST_ADMIN');
    assert.ok(approvalState.reviewed_at);
    assert.ok(approvalState.source_cutoff_at);
    assert.equal(approvalState.activated_by, 'U_TEST_ADMIN');
    assert.equal(Number(approvalState.batch_events), 6);
    assert.equal(Number(approvalState.batch_ledger), 5);
    assert.equal(Number(approvalState.application_rows), 3);

    await assert.rejects(
      service.approveReconciliation(mainPreview.batch_id, 'U_TEST_ADMIN', 'Duplicate integration approval', true),
      (error) => error.statusCode === 409 && /already been reviewed/.test(error.message),
    );
    const [[duplicateCheck]] = await testDb.execute(`SELECT COUNT(*) ledger_rows,COUNT(DISTINCT idempotency_key) unique_keys FROM returnable_ledger_transactions WHERE idempotency_key LIKE ?`, [`reconciliation:${mainPreview.batch_id}:%`]);
    assert.equal(Number(duplicateCheck.ledger_rows), 5);
    assert.equal(Number(duplicateCheck.unique_keys), 5);

    const { transaction } = require(path.join(repoRoot, 'src/lib/db.ts'));
    const addObligation = async (visitId, vendorId, quantity, occurredAt) => {
      await testDb.execute(`INSERT INTO visit_logs (visit_id,vendor_id,product_id,stock_added,\`timestamp\`,\`date\`,is_reversed) VALUES (?,?,?,?,?,?,0)`, [visitId, vendorId, 'P_TEST', quantity, occurredAt, occurredAt.slice(0, 10)]);
      await transaction((connection) => service.recordVisitObligations(connection, { visitId, vendorId, productId: 'P_TEST', quantity, occurredAt, actorUserId: 'U_TEST_ADMIN' }));
    };
    const standalone = (vendorId, quantity, operationId = randomUUID()) => service.recordIndependentReturn({ vendorId, schemeId: 'RSC_TEST_MAIN', actorUserId: 'U_TEST_ADMIN', quantityReceived: String(quantity), operationId });
    const correct = (vendorId, transactionId, quantity, reason, operationId = randomUUID()) => service.correctReturnableTransaction({
      vendorId, schemeId: 'RSC_TEST_MAIN', transactionId, actorUserId: 'U_TEST_ADMIN',
      correctedQuantity: String(quantity), reason, operationId,
    });

    const fullKey = randomUUID();
    const fullReturn = await standalone('V_TEST_B', 7, fullKey);
    assert.deepEqual({ actual: Number(fullReturn.actual_received_quantity), applied: Number(fullReturn.applied_quantity), excess: Number(fullReturn.excess_quantity), balance: Number(fullReturn.balance_after), replayed: fullReturn.replayed }, { actual: 7, applied: 7, excess: 0, balance: 0, replayed: false });
    const fullReplay = await standalone('V_TEST_B', 7, fullKey);
    assert.equal(fullReplay.transaction_id, fullReturn.transaction_id);
    assert.equal(fullReplay.replayed, true);
    const [[fullAudit]] = await testDb.execute(`SELECT t.vendor_id,t.scheme_id,t.source_quantity,t.actual_received_quantity,t.source_delivery_id,t.actor_user_id,t.occurred_at,e.source_type
      FROM returnable_ledger_transactions t JOIN returnable_source_events e ON e.source_event_id=t.source_event_id WHERE t.transaction_id=?`, [fullReturn.transaction_id]);
    assert.deepEqual([fullAudit.vendor_id, fullAudit.scheme_id, Number(fullAudit.source_quantity), Number(fullAudit.actual_received_quantity), fullAudit.source_delivery_id, fullAudit.actor_user_id, fullAudit.source_type], ['V_TEST_B', 'RSC_TEST_MAIN', 7, 7, null, 'U_TEST_ADMIN', 'admin']);
    assert.ok(fullAudit.occurred_at);
    await assert.rejects(standalone('V_TEST_B', 6, fullKey), (error) => error.statusCode === 409);
    const [[fullCounts]] = await testDb.execute(`SELECT COUNT(*) AS ledger_rows, COUNT(DISTINCT transaction_id) AS unique_rows FROM returnable_ledger_transactions WHERE idempotency_key=?`, [`independent-return:${fullKey}:receipt`]);
    assert.equal(Number(fullCounts.ledger_rows), 1);
    assert.equal(Number(fullCounts.unique_rows), 1);

    await addObligation('VIS_RET_PART', 'V_TEST_A', 10, '2026-01-07 09:00:00');
    const partial = await standalone('V_TEST_A', 4);
    assert.deepEqual([Number(partial.applied_quantity), Number(partial.excess_quantity), Number(partial.balance_after)], [4, 0, 6]);
    const excess = await standalone('V_TEST_A', 9);
    assert.deepEqual([Number(excess.actual_received_quantity), Number(excess.applied_quantity), Number(excess.excess_quantity), Number(excess.balance_after)], [9, 6, 3, 0]);

    await addObligation('VIS_RET_LINKED', 'V_TEST_B', 6, '2026-01-08 09:00:00');
    await testDb.execute('INSERT INTO deliveries (delivery_id,vendor_id,status) VALUES (?,?,?)', ['DEL_RET_LINKED', 'V_TEST_B', 'delivered']);
    await transaction((connection) => service.recordDeliveryRequestReceipts(connection, { deliveryId: 'DEL_RET_LINKED', vendorId: 'V_TEST_B', actorUserId: 'U_TEST_ADMIN', receipts: [{ scheme_id: 'RSC_TEST_MAIN', quantity_received: '2' }], occurredAt: '2026-01-08 10:00:00' }));
    const [[linked]] = await testDb.execute(`SELECT source_delivery_id,actual_received_quantity,applied_quantity,excess_quantity,balance_after FROM returnable_ledger_transactions WHERE source_delivery_id='DEL_RET_LINKED' AND transaction_type='receipt'`);
    assert.deepEqual([linked.source_delivery_id, Number(linked.actual_received_quantity), Number(linked.applied_quantity), Number(linked.excess_quantity), Number(linked.balance_after)], ['DEL_RET_LINKED', 2, 2, 0, 4]);

    await addObligation('VIS_RET_CONCURRENT', 'V_TEST_A', 10, '2026-01-09 09:00:00');
    const concurrentResults = await Promise.allSettled([standalone('V_TEST_A', 6), standalone('V_TEST_A', 6)]);
    assert.ok(concurrentResults.every((result) => result.status === 'fulfilled'), JSON.stringify(concurrentResults.map((result) => result.status === 'rejected' ? result.reason?.message : 'fulfilled')));
    const concurrent = concurrentResults.map((result) => result.value);
    assert.equal(concurrent.reduce((sum, row) => sum + Number(row.applied_quantity), 0), 10);
    assert.equal(concurrent.reduce((sum, row) => sum + Number(row.excess_quantity), 0), 2);
    assert.equal(Number(concurrent[0].balance_after) === 0 || Number(concurrent[1].balance_after) === 0, true);
    const [[concurrentBalance]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_A', 'RSC_TEST_MAIN']);
    assert.equal(Number(concurrentBalance.current_balance), 0);

    await addObligation('VIS_RET_DUP_CONCURRENT', 'V_TEST_B', 4, '2026-01-10 09:00:00');
    const concurrentKey = randomUUID();
    const sameOperationResults = await Promise.allSettled([standalone('V_TEST_B', 4, concurrentKey), standalone('V_TEST_B', 4, concurrentKey)]);
    assert.ok(sameOperationResults.every((result) => result.status === 'fulfilled'), JSON.stringify(sameOperationResults.map((result) => result.status === 'rejected' ? result.reason?.message : 'fulfilled')));
    const sameOperation = sameOperationResults.map((result) => result.value);
    assert.equal(sameOperation[0].transaction_id, sameOperation[1].transaction_id);
    assert.equal(sameOperation.filter((row) => row.replayed).length, 1);
    const [[sameOperationCount]] = await testDb.execute('SELECT COUNT(*) AS total FROM returnable_ledger_transactions WHERE idempotency_key=?', [`independent-return:${concurrentKey}:receipt`]);
    assert.equal(Number(sameOperationCount.total), 1);

    await addObligation('VIS_RET_ROLLBACK', 'V_TEST_B', 3, '2026-01-11 09:00:00');
    const rollbackKey = randomUUID();
    await testDb.query(`CREATE TRIGGER test_returnable_apply_failure BEFORE INSERT ON returnable_ledger_applications FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected return application failure'`);
    await assert.rejects(standalone('V_TEST_B', 1, rollbackKey), /injected return application failure/);
    await testDb.query('DROP TRIGGER test_returnable_apply_failure');
    const [[rollbackCounts]] = await testDb.execute(`SELECT
      (SELECT COUNT(*) FROM returnable_source_events WHERE source_event_key=?) AS events,
      (SELECT COUNT(*) FROM returnable_ledger_transactions WHERE idempotency_key=?) AS ledger_rows,
      (SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id='V_TEST_B' AND scheme_id='RSC_TEST_MAIN') AS balance`, [`independent-return:${rollbackKey}`, `independent-return:${rollbackKey}:receipt`]);
    assert.deepEqual([Number(rollbackCounts.events), Number(rollbackCounts.ledger_rows), Number(rollbackCounts.balance)], [0, 0, 7]);
    const rollbackRetry = await standalone('V_TEST_B', 1, rollbackKey);
    assert.deepEqual([Number(rollbackRetry.applied_quantity), Number(rollbackRetry.balance_after), rollbackRetry.replayed], [1, 6, false]);

    await addObligation('VIS_CORRECT_OBL', 'V_TEST_C', 10, '2026-02-01 09:00:00');
    const [[originalObligation]] = await testDb.execute(`SELECT transaction_id,quantity_delta FROM returnable_ledger_transactions
      WHERE source_visit_id='VIS_CORRECT_OBL' AND transaction_type='obligation'`);
    const obligationCorrection = await correct('V_TEST_C', originalObligation.transaction_id, 7, 'Correct source obligation quantity');
    assert.deepEqual([obligationCorrection.original_quantity, obligationCorrection.corrected_quantity, obligationCorrection.quantity_delta, obligationCorrection.balance_after], ['10', '7', '-3', '7']);
    await assert.rejects(correct('V_TEST_C', originalObligation.transaction_id, 8, 'Second correction attempt'), (error) => error.statusCode === 409);
    const [[obligationAudit]] = await testDb.execute(`SELECT actor_user_id,reason,occurred_at,related_transaction_id,source_quantity,quantity_delta
      FROM returnable_ledger_transactions WHERE transaction_id=?`, [obligationCorrection.transaction_id]);
    assert.deepEqual([obligationAudit.actor_user_id, obligationAudit.reason, obligationAudit.related_transaction_id, obligationAudit.source_quantity, obligationAudit.quantity_delta], ['U_TEST_ADMIN', 'Correct source obligation quantity', originalObligation.transaction_id, '7.000000', '-3.000000']);
    assert.ok(obligationAudit.occurred_at);
    await transaction((connection) => service.recordVisitReversal(connection, { visitId: 'VIS_CORRECT_OBL', actorUserId: 'U_TEST_ADMIN', reason: 'Reverse corrected test supply', occurredAt: '2026-02-02 09:00:00' }));
    const [[obligationAfterReversal]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_C', 'RSC_TEST_MAIN']);
    assert.equal(Number(obligationAfterReversal.current_balance), 0);

    await addObligation('VIS_CORRECT_INDEPENDENT', 'V_TEST_C', 10, '2026-02-03 09:00:00');
    const independentOriginal = await standalone('V_TEST_C', 5);
    const independentCorrectionKey = randomUUID();
    await testDb.query(`CREATE TRIGGER test_returnable_correction_failure BEFORE INSERT ON returnable_ledger_applications FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected correction application failure'`);
    await assert.rejects(correct('V_TEST_C', independentOriginal.transaction_id, 3, 'Correct independent return amount', independentCorrectionKey), /injected correction application failure/);
    await testDb.query('DROP TRIGGER test_returnable_correction_failure');
    const [[correctionRollback]] = await testDb.execute(`SELECT
      (SELECT COUNT(*) FROM returnable_source_events WHERE source_event_key=?) AS events,
      (SELECT COUNT(*) FROM returnable_ledger_transactions WHERE idempotency_key=?) AS corrections,
      (SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id='V_TEST_C' AND scheme_id='RSC_TEST_MAIN') AS balance`, [
      `admin:returnable-correction:${independentCorrectionKey}`, `returnable-correction:${independentCorrectionKey}`,
    ]);
    assert.deepEqual([Number(correctionRollback.events), Number(correctionRollback.corrections), Number(correctionRollback.balance)], [0, 0, 5]);
    const independentCorrection = await correct('V_TEST_C', independentOriginal.transaction_id, 3, 'Correct independent return amount', independentCorrectionKey);
    assert.deepEqual([independentCorrection.original_quantity, independentCorrection.corrected_quantity, independentCorrection.quantity_delta, independentCorrection.balance_after], ['5', '3', '2', '7']);
    const independentReplay = await correct('V_TEST_C', independentOriginal.transaction_id, 3, 'Correct independent return amount', independentCorrectionKey);
    assert.equal(independentReplay.transaction_id, independentCorrection.transaction_id);
    assert.equal(independentReplay.replayed, true);
    await assert.rejects(correct('V_TEST_C', independentOriginal.transaction_id, 4, 'Correct independent return amount', independentCorrectionKey), (error) => error.statusCode === 409);
    const [[independentApps]] = await testDb.execute(`SELECT COALESCE(SUM(applied_quantity),0) AS used FROM returnable_ledger_applications
      WHERE liability_transaction_id=(SELECT transaction_id FROM returnable_ledger_transactions WHERE idempotency_key LIKE ? AND transaction_type='obligation' LIMIT 1)`, ['visit:VIS_CORRECT_INDEPENDENT:%']);
    assert.equal(Number(independentApps.used), 3);
    const [[independentOriginalStillIntact]] = await testDb.execute('SELECT actual_received_quantity,quantity_delta FROM returnable_ledger_transactions WHERE transaction_id=?', [independentOriginal.transaction_id]);
    assert.deepEqual([independentOriginalStillIntact.actual_received_quantity, independentOriginalStillIntact.quantity_delta], ['5.000000', '-5.000000']);
    const accountHistoryAfterCorrection = await service.getReturnableAccountHistory('V_TEST_C', 'RSC_TEST_MAIN');
    const originalInHistory = accountHistoryAfterCorrection.items.find((row) => row.transaction_id === independentOriginal.transaction_id);
    const correctionInHistory = accountHistoryAfterCorrection.items.find((row) => row.transaction_id === independentCorrection.transaction_id);
    assert.equal(Number(originalInHistory.has_correction), 1);
    assert.equal(correctionInHistory.related_transaction_id, independentOriginal.transaction_id);
    assert.equal(correctionInHistory.related_actual_received_quantity, '5.000000');
    await assert.rejects(correct('V_TEST_C', independentOriginal.transaction_id, 2, 'Different correction request'), (error) => error.statusCode === 409);
    await assert.rejects(correct('V_TEST_C', independentOriginal.transaction_id, 2, ''), (error) => error.statusCode === 400);

    await addObligation('VIS_CORRECT_USED_OBL', 'V_TEST_D', 10, '2026-02-03 12:00:00');
    await standalone('V_TEST_D', 4);
    const [[usedObligation]] = await testDb.execute(`SELECT transaction_id FROM returnable_ledger_transactions
      WHERE source_visit_id='VIS_CORRECT_USED_OBL' AND transaction_type='obligation'`);
    await assert.rejects(correct('V_TEST_D', usedObligation.transaction_id, 3, 'Below already returned amount'), (error) => error.statusCode === 409 && /already returned/.test(error.message));
    const usedObligationCorrection = await correct('V_TEST_D', usedObligation.transaction_id, 8, 'Reduce remaining supply obligation');
    assert.equal(usedObligationCorrection.balance_after, '4');
    await transaction((connection) => service.recordVisitReversal(connection, { visitId: 'VIS_CORRECT_USED_OBL', actorUserId: 'U_TEST_ADMIN', reason: 'Reverse partially returned corrected supply', occurredAt: '2026-02-03 13:00:00' }));
    const [[usedObligationAfterReversal]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_D', 'RSC_TEST_MAIN']);
    assert.equal(Number(usedObligationAfterReversal.current_balance), 0);

    await addObligation('VIS_CORRECT_LINKED', 'V_TEST_C', 8, '2026-02-04 09:00:00');
    await testDb.execute('INSERT INTO deliveries (delivery_id,vendor_id,status) VALUES (?,?,?)', ['DEL_CORRECT_LINKED', 'V_TEST_C', 'delivered']);
    await transaction((connection) => service.recordDeliveryRequestReceipts(connection, { deliveryId: 'DEL_CORRECT_LINKED', vendorId: 'V_TEST_C', actorUserId: 'U_TEST_ADMIN', receipts: [{ scheme_id: 'RSC_TEST_MAIN', quantity_received: '5' }], occurredAt: '2026-02-04 10:00:00' }));
    const [[linkedOriginal]] = await testDb.execute(`SELECT transaction_id,source_delivery_id,actual_received_quantity FROM returnable_ledger_transactions
      WHERE source_delivery_id='DEL_CORRECT_LINKED' AND transaction_type='receipt'`);
    const linkedCorrection = await correct('V_TEST_C', linkedOriginal.transaction_id, 3, 'Correct Delivery Request return');
    assert.deepEqual([linkedCorrection.original_quantity, linkedCorrection.corrected_quantity, linkedCorrection.quantity_delta, linkedCorrection.balance_after], ['5', '3', '2', '12']);
    const [[linkedCorrectionRow]] = await testDb.execute('SELECT source_delivery_id,related_transaction_id,actor_user_id,reason FROM returnable_ledger_transactions WHERE transaction_id=?', [linkedCorrection.transaction_id]);
    assert.deepEqual([linkedCorrectionRow.source_delivery_id, linkedCorrectionRow.related_transaction_id, linkedCorrectionRow.actor_user_id, linkedCorrectionRow.reason], ['DEL_CORRECT_LINKED', linkedOriginal.transaction_id, 'U_TEST_ADMIN', 'Correct Delivery Request return']);
    const [[linkedUsed]] = await testDb.execute(`SELECT COALESCE(SUM(applied_quantity),0) used FROM returnable_ledger_applications
      WHERE debit_transaction_id IN (?,?)`, [linkedOriginal.transaction_id, linkedCorrection.transaction_id]);
    assert.equal(Number(linkedUsed.used), 3, `linked application total ${linkedUsed.used}`);

    await addObligation('VIS_CORRECT_CONCURRENT', 'V_TEST_C', 10, '2026-02-05 09:00:00');
    const concurrentOriginal = await standalone('V_TEST_C', 5);
    const concurrentCorrections = await Promise.allSettled([
      correct('V_TEST_C', concurrentOriginal.transaction_id, 2, 'Concurrent correction A'),
      correct('V_TEST_C', concurrentOriginal.transaction_id, 3, 'Concurrent correction B'),
    ]);
    assert.equal(concurrentCorrections.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(concurrentCorrections.filter((result) => result.status === 'rejected' && result.reason.statusCode === 409).length, 1);
    const [[concurrentCorrectionState]] = await testDb.execute(`SELECT COUNT(*) AS corrections,COALESCE(SUM(quantity_delta),0) AS correction_delta
      FROM returnable_ledger_transactions WHERE related_transaction_id=? AND transaction_type='correction'`, [concurrentOriginal.transaction_id]);
    assert.equal(Number(concurrentCorrectionState.corrections), 1);
    assert.ok([2, 3].includes(Number(concurrentCorrectionState.correction_delta)));
    const [[concurrentAccount]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_C', 'RSC_TEST_MAIN']);
    assert.equal(Number(concurrentAccount.current_balance), 17 + Number(concurrentCorrectionState.correction_delta));

    const [[balanceBeforeIncrease]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_C', 'RSC_TEST_MAIN']);
    await addObligation('VIS_CORRECT_INCREASE', 'V_TEST_C', 4, '2026-02-06 09:00:00');
    const [[increaseOriginal]] = await testDb.execute(`SELECT transaction_id FROM returnable_ledger_transactions
      WHERE source_visit_id='VIS_CORRECT_INCREASE' AND transaction_type='obligation'`);
    await correct('V_TEST_C', increaseOriginal.transaction_id, 6, 'Increase corrected obligation');
    await transaction((connection) => service.recordVisitReversal(connection, { visitId: 'VIS_CORRECT_INCREASE', actorUserId: 'U_TEST_ADMIN', reason: 'Reverse increased test supply', occurredAt: '2026-02-07 09:00:00' }));
    const [[increasedObligationReversed]] = await testDb.execute('SELECT current_balance FROM returnable_vendor_accounts WHERE vendor_id=? AND scheme_id=?', ['V_TEST_C', 'RSC_TEST_MAIN']);
    assert.equal(Number(increasedObligationReversed.current_balance), Number(balanceBeforeIncrease.current_balance));
  } finally {
    if (globalThis.__sidrahMysqlPool) {
      await globalThis.__sidrahMysqlPool.end().catch(() => undefined);
      delete globalThis.__sidrahMysqlPool;
    }
    if (testDb) await testDb.end().catch(() => undefined);
    await server.query(`DROP DATABASE IF EXISTS \`${testDatabase}\``).catch(() => undefined);
    await server.query(`DROP USER IF EXISTS '${testUser}'@'127.0.0.1'`).catch(() => undefined);
    const [remainingSchemas] = await server.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [testDatabase]).catch(() => [[]]);
    const [remainingUsers] = await server.execute('SELECT User FROM mysql.user WHERE User = ? AND Host = ?', [testUser, '127.0.0.1']).catch(() => [[]]);
    assert.equal(remainingSchemas.length, 0, 'disposable integration schema must be removed');
    assert.equal(remainingUsers.length, 0, 'restricted disposable test account must be removed');
    await server.end().catch(() => undefined);
    process.env.MYSQL_DATABASE = originalDatabase;
    process.env.MYSQL_USER = originalUser;
    process.env.MYSQL_PASSWORD = originalPassword;
  }
});
