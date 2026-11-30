import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';

const enabled = process.env.RUN_MYSQL_0053_TESTS === '1';
const businessDatabase = 'u508592604_sales_platform';

function splitStatements(sql) {
  return sql.replace(/^\s*--.*$/gm, '').split(';').map((part) => part.trim()).filter(Boolean);
}

async function applyBase(connection) {
  for (const statement of splitStatements(await readFile('db/migrations/0001_create_schema.sql', 'utf8'))) await connection.query(statement);
  for (const statement of splitStatements(await readFile('db/migrations/0003_add_visit_reversal_and_admin_stock_movements.sql', 'utf8'))) await connection.query(statement);
}

async function apply0053(connection, sql = null) {
  const migration = sql ?? await readFile('db/migrations/0053_product_price_audit_and_visit_valuation_snapshots.sql', 'utf8');
  const triggerMarker = '-- These records are accounting evidence.';
  const boundary = migration.indexOf(triggerMarker);
  assert.notEqual(boundary, -1, 'migration must keep trigger definitions after table DDL');
  for (const statement of splitStatements(migration.slice(0, boundary))) await connection.query(statement);
  const triggerSql = migration.slice(boundary);
  const triggers = [...triggerSql.matchAll(/CREATE TRIGGER[\s\S]*?FOR EACH ROW\s+SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '[^']*';/g)].map((match) => match[0]);
  assert.equal(triggers.length, 8, 'expected all eight append-only triggers');
  for (const trigger of triggers) await connection.query(trigger);
}

async function insertBatch(connection, batchId, operationId) {
  const counts = [3, 4, 2, 3, '300.30', 1, 1, 2, 3, 1, 2, '200.20', 1, 1, 1, 1, 1, 1, '100.10', 0, 0];
  await connection.execute(
    `INSERT INTO visit_price_valuation_batches
       (batch_id,operation_id,manifest_path,manifest_sha256,source_fingerprint,preview_items,
        source_visit_count,source_quantity,valued_visit_count,valued_quantity,valued_total,
        unavailable_visit_count,unavailable_quantity,active_visit_count,active_quantity,
        active_valued_visit_count,active_valued_quantity,active_valued_total,
        active_unavailable_visit_count,active_unavailable_quantity,reversed_visit_count,
        reversed_quantity,reversed_valued_visit_count,reversed_valued_quantity,reversed_valued_total,
        reversed_unavailable_visit_count,reversed_unavailable_quantity,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [batchId, operationId, 'test-manifest.csv', 'a'.repeat(64), 'b'.repeat(64), JSON.stringify([{ visit_id: 'VLTEST01' }]), ...counts, 'UTEST'],
  );
}

test('migration 0053 and snapshot workflow constraints on disposable MySQL 8.0.43', { skip: !enabled }, async () => {
  const configPath = '.env.local';
  const lines = (await readFile(configPath, 'utf8')).split(/\r?\n/);
  const env = {};
  for (const key of ['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD']) {
    const line = lines.find((item) => item.trimStart().startsWith(`${key}=`));
    assert.ok(line, `${key} is configured locally`);
    let value = line.slice(line.indexOf('=') + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  assert.equal(env.MYSQL_HOST, '127.0.0.1');
  assert.equal(Number(env.MYSQL_PORT), 3306);
  assert.equal(env.MYSQL_DATABASE.toLowerCase(), businessDatabase);

  const schema = `sd_mig0053_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  // Connect without selecting the business schema. This connection is used
  // only to verify server identity and create/drop the uniquely named schema.
  const admin = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
  let testConnection;
  let created = false;
  try {
    const [[identity]] = await admin.query('SELECT @@hostname AS host, @@port AS port, VERSION() AS version, DATABASE() AS db');
    assert.equal(identity.host, 'DESKTOP-JM7V5D2');
    assert.equal(Number(identity.port), 3306);
    assert.match(identity.version, /^8\.0\.43/);
    assert.equal(identity.db, null, 'the existing business database must not be selected for test operations');
    const [exists] = await admin.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [schema]);
    assert.equal(exists.length, 0, 'generated test schema must not already exist');
    await admin.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    testConnection = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD, database: schema });
    await testConnection.query("SET SESSION sql_mode = CONCAT(@@sql_mode, ',STRICT_ALL_TABLES')");
    await applyBase(testConnection);

    // DDL auto-commits. Simulate interruption after the first migration table,
    // verify the partial state, remove only that empty test table, then retry.
    const migration = await readFile('db/migrations/0053_product_price_audit_and_visit_valuation_snapshots.sql', 'utf8');
    const firstStatement = splitStatements(migration)[0];
    await testConnection.query(firstStatement);
    const [[partial]] = await testConnection.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_price_changes'");
    const [[notYet]] = await testConnection.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'visit_price_valuation_snapshots'");
    assert.equal(Number(partial.n), 1);
    assert.equal(Number(notYet.n), 0);
    await assert.rejects(() => apply0053(testConnection, migration), /already exists|Table .* already exists/i);
    // MySQL DDL is not transactional. Recovery in this disposable schema is
    // explicit cleanup of the known empty object created before interruption,
    // followed by a fresh application of the exact migration.
    await testConnection.query('DROP TABLE product_price_changes');
    await apply0053(testConnection, migration);

    const [tables] = await testConnection.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('product_price_changes','visit_price_valuation_batches','visit_price_valuation_approvals','visit_price_valuation_snapshots')");
    assert.equal(tables.length, 4);
    const [indexes] = await testConnection.query("SELECT TABLE_NAME, INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('product_price_changes','visit_price_valuation_batches','visit_price_valuation_approvals','visit_price_valuation_snapshots')");
    for (const name of [
      'idx_product_price_changes_product_effective','idx_product_price_changes_actor_effective',
      'ux_visit_price_valuation_batch_operation','uq_visit_price_valuation_batch_operation_pair','uq_visit_price_valuation_batch_fingerprint',
      'ux_visit_price_valuation_approval_batch','ux_visit_price_valuation_approval_operation','uq_visit_price_valuation_approval_batch_pair',
      'ux_visit_price_valuation_visit_version','ux_visit_price_valuation_operation_visit','ux_visit_price_valuation_supersedes',
      'idx_visit_price_valuation_batch','idx_visit_price_valuation_approval','idx_visit_price_valuation_product','idx_visit_price_valuation_latest','idx_visit_price_valuation_status_date',
      'uq_visit_price_valuation_snapshot_visit',
    ]) assert.ok(indexes.some((row) => row.INDEX_NAME === name), `missing index ${name}`);
    const [foreignKeys] = await testConnection.query("SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL");
    for (const name of [
      'fk_product_price_changes_product','fk_product_price_changes_actor','fk_visit_price_valuation_batch_creator',
      'fk_visit_price_valuation_approval_batch','fk_visit_price_valuation_approval_actor','fk_visit_price_valuation_batch',
      'fk_visit_price_valuation_batch_operation','fk_visit_price_valuation_batch_fingerprint','fk_visit_price_valuation_approval',
      'fk_visit_price_valuation_visit','fk_visit_price_valuation_product','fk_visit_price_valuation_approver','fk_visit_price_valuation_supersedes',
    ]) assert.ok(foreignKeys.some((row) => row.CONSTRAINT_NAME === name), `missing foreign key ${name}`);
    const [referentialActions] = await testConnection.query("SELECT CONSTRAINT_NAME, UPDATE_RULE, DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()");
    const supersedesAction = referentialActions.find((row) => row.CONSTRAINT_NAME === 'fk_visit_price_valuation_supersedes');
    assert.deepEqual([supersedesAction?.UPDATE_RULE, supersedesAction?.DELETE_RULE], ['RESTRICT', 'RESTRICT']);
    const [checks] = await testConnection.query("SELECT CONSTRAINT_NAME FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()");
    for (const name of ['chk_product_price_change_values','chk_visit_price_valuation_batch_counts','chk_visit_price_valuation_version','chk_visit_price_valuation_values','chk_visit_price_valuation_source_quantity']) assert.ok(checks.some((row) => row.CONSTRAINT_NAME === name), `missing check ${name}`);
    const [triggers] = await testConnection.query("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()");
    assert.equal(triggers.length, 8);
    for (const name of [
      'trg_product_price_changes_no_update','trg_product_price_changes_no_delete',
      'trg_visit_price_valuation_batches_no_update','trg_visit_price_valuation_batches_no_delete',
      'trg_visit_price_valuation_approvals_no_update','trg_visit_price_valuation_approvals_no_delete',
      'trg_visit_price_valuation_no_update','trg_visit_price_valuation_no_delete',
    ]) assert.ok(triggers.some((row) => row.TRIGGER_NAME === name), `missing immutability trigger ${name}`);

    await testConnection.execute("INSERT INTO sales_reps (sales_rep_id,name,phone,role,status,date_created,last_updated) VALUES ('SRTEST','Test Rep','5551','agent','active','2026-01-01',NOW())");
    await testConnection.execute("INSERT INTO vendors (vendor_id,vendor_name,phone,location,sales_rep_id,date_created,last_updated,status) VALUES ('VTEST','Test Vendor','5552','Local','SRTEST','2026-01-01',NOW(),'active')");
    await testConnection.execute("INSERT INTO app_users (user_id,username,email,phone,name,role,status,password_hash,date_created,last_updated) VALUES ('UTEST','test-admin','test@example.invalid','5553','Test Admin','admin','active','test-only','2026-01-01',NOW())");
    await testConnection.execute("INSERT INTO products (product_id,sku,product_name,category,unit,default_unit_price,currency,date_created,last_updated) VALUES ('PTEST','SKU-TEST','Test product','test','unit','100.10','GMD','2026-01-01',NOW()), ('PZERO','SKU-ZERO','Zero price','test','unit','0.00','GMD','2026-01-01',NOW())");
    const addVisit = async (visitId, productId, quantity, reversed = false) => testConnection.execute(
      `INSERT INTO visit_logs (visit_id,timestamp,date,vendor_id,product_id,sales_rep_id,opening_stock,stock_sold,stock_added,cash_collected,expected_cash,unit_price,closing_stock,payment_method,date_created,last_updated,created_by,is_reversed)
       VALUES (?,NOW(),'2026-01-02','VTEST',?,'SRTEST',0,0,?,0,0,0,0,'cash',NOW(),NOW(),'UTEST',?)`,
      [visitId, productId, quantity, reversed ? 1 : 0],
    );
    await addVisit('VLTEST01','PTEST',2,false);
    await addVisit('VLTEST02','PTEST',1,true);
    await addVisit('VLTEST03','PZERO',1,false);
    await addVisit('VLTEST04','PZERO',1,false);

    const batchId = randomUUID(); const operationId = randomUUID(); const approvalId = randomUUID();
    await insertBatch(testConnection, batchId, operationId);
    await testConnection.execute('INSERT INTO visit_price_valuation_approvals (approval_id,batch_id,operation_id,approved_by,approval_reason) VALUES (?,?,?,?,?)',[approvalId,batchId,operationId,'UTEST','Disposable schema verification']);
    const insertSnapshot = async (values) => testConnection.execute(
      `INSERT INTO visit_price_valuation_snapshots
        (snapshot_id,batch_id,approval_id,operation_id,source_fingerprint,visit_id,source_product_id,source_quantity,snapshot_version,supersedes_snapshot_id,valuation_status,unit_price,expected_cash,valuation_source,approved_by,reason)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, values,
    );
    const snapshot = (id, visitId, productId, quantity, status, price, value, version = 1, supersedes = null, snapshotBatch = batchId, snapshotApproval = approvalId, snapshotOperation = operationId) => [id,snapshotBatch,snapshotApproval,snapshotOperation,'b'.repeat(64),visitId,productId,quantity,version,supersedes,status,price,value,status==='valued'?'approved_catalog_price':'reviewed_unavailable','UTEST','Disposable verification'];
    await insertSnapshot(snapshot(randomUUID(),'VLTEST01','PTEST',2,'valued','100.10','200.20'));
    await insertSnapshot(snapshot(randomUUID(),'VLTEST02','PTEST',1,'valued','100.10','100.10'));
    await insertSnapshot(snapshot(randomUUID(),'VLTEST03','PZERO',1,'unavailable',null,null));

    const errorCode = async (promise) => { try { await promise; return null; } catch (error) { return error.code; } };
    const duplicateBatch = randomUUID(); const duplicateOperation = randomUUID(); const duplicateApproval = randomUUID();
    await insertBatch(testConnection, duplicateBatch, duplicateOperation);
    await testConnection.execute('INSERT INTO visit_price_valuation_approvals (approval_id,batch_id,operation_id,approved_by,approval_reason) VALUES (?,?,?,?,?)',[duplicateApproval,duplicateBatch,duplicateOperation,'UTEST','Duplicate version test']);
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST01','PTEST',2,'valued','100.10','200.20',1,null,duplicateBatch,duplicateApproval,duplicateOperation))), 'ER_DUP_ENTRY');
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'NO_VISIT','PTEST',1,'valued','100.10','100.10'))), 'ER_NO_REFERENCED_ROW_2');
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','NO_PRODUCT',1,'valued','100.10','100.10'))), 'ER_NO_REFERENCED_ROW_2');
    const activeSnapshotId = (await testConnection.query("SELECT snapshot_id FROM visit_price_valuation_snapshots WHERE visit_id='VLTEST01'"))[0][0].snapshot_id;
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PTEST',1,'valued','100.10','100.10',2,activeSnapshotId))), 'ER_NO_REFERENCED_ROW_2');
    assert.ok((await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PZERO',1,'invalid','100.10','100.10')))));
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PTEST',1,'valued',null,'100.10'))), 'ER_CHECK_CONSTRAINT_VIOLATED');
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PTEST',1,'valued','0.00','100.10'))), 'ER_CHECK_CONSTRAINT_VIOLATED');
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PZERO',1,'unavailable',null,'0.01'))), 'ER_CHECK_CONSTRAINT_VIOLATED');
    assert.equal(await errorCode(insertSnapshot(snapshot(randomUUID(),'VLTEST04','PTEST',1,'valued','100.10','100.11'))), 'ER_CHECK_CONSTRAINT_VIOLATED');
    assert.equal(await errorCode(testConnection.execute("UPDATE visit_price_valuation_snapshots SET reason='mutated' WHERE visit_id='VLTEST01'")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("DELETE FROM visit_price_valuation_snapshots WHERE visit_id='VLTEST01'")), 'ER_SIGNAL_EXCEPTION');

    const [[totals]] = await testConnection.query(`SELECT
      SUM(CASE WHEN vl.is_reversed=0 THEN s.expected_cash ELSE 0 END) active_value,
      SUM(CASE WHEN vl.is_reversed=1 THEN s.expected_cash ELSE 0 END) reversed_value,
      SUM(CASE WHEN s.valuation_status='unavailable' AND vl.is_reversed=0 THEN s.source_quantity ELSE 0 END) active_unavailable_quantity
      FROM visit_price_valuation_snapshots s JOIN visit_logs vl ON vl.visit_id=s.visit_id`);
    assert.equal(String(totals.active_value), '200.20');
    assert.equal(String(totals.reversed_value), '100.10');
    assert.equal(String(totals.active_unavailable_quantity), '1');

    const [[pendingBeforePriceChange]] = await testConnection.execute(`SELECT COUNT(*) AS n FROM visit_logs vl
      LEFT JOIN visit_price_valuation_snapshots snapshot ON snapshot.visit_id=vl.visit_id
      WHERE vl.product_id='PTEST' AND vl.stock_added>0 AND COALESCE(vl.unit_price,0)<=0 AND snapshot.visit_id IS NULL`);
    assert.equal(Number(pendingBeforePriceChange.n), 0);
    await testConnection.beginTransaction();
    await testConnection.execute("INSERT INTO product_price_changes (price_change_id,product_id,previous_unit_price,new_unit_price,changed_by,change_reason) VALUES (UUID(),'PTEST','100.10','105.00','UTEST','Disposable price change test')");
    await testConnection.execute("UPDATE products SET default_unit_price='105.00' WHERE product_id='PTEST'");
    await testConnection.commit();
    const [[snapshotStability]] = await testConnection.query("SELECT (SELECT unit_price FROM visit_price_valuation_snapshots WHERE visit_id='VLTEST01') old_unit_price,(SELECT expected_cash FROM visit_price_valuation_snapshots WHERE visit_id='VLTEST01') old_expected_cash,(SELECT default_unit_price FROM products WHERE product_id='PTEST') new_catalogue_price");
    assert.deepEqual([String(snapshotStability.old_unit_price),String(snapshotStability.old_expected_cash),String(snapshotStability.new_catalogue_price)],['100.10','200.20','105.00']);
    await testConnection.execute("INSERT INTO visit_logs (visit_id,timestamp,date,vendor_id,product_id,sales_rep_id,opening_stock,stock_sold,stock_added,cash_collected,expected_cash,unit_price,closing_stock,payment_method,date_created,last_updated,created_by,is_reversed) VALUES ('VLTEST05',NOW(),'2026-01-03','VTEST','PTEST','SRTEST',0,0,1,0,'105.00','105.00',0,'cash',NOW(),NOW(),'UTEST',0)");
    const [[newVisitPrice]] = await testConnection.query("SELECT unit_price,expected_cash FROM visit_logs WHERE visit_id='VLTEST05'");
    assert.deepEqual([String(newVisitPrice.unit_price),String(newVisitPrice.expected_cash)],['105.00','105.00']);

    assert.equal(await errorCode(testConnection.execute("UPDATE product_price_changes SET change_reason='rewritten'")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("DELETE FROM product_price_changes")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("UPDATE visit_price_valuation_batches SET manifest_path='rewritten'")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("DELETE FROM visit_price_valuation_batches")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("UPDATE visit_price_valuation_approvals SET approval_reason='rewritten'")), 'ER_SIGNAL_EXCEPTION');
    assert.equal(await errorCode(testConnection.execute("DELETE FROM visit_price_valuation_approvals")), 'ER_SIGNAL_EXCEPTION');

    const rollbackBatch = randomUUID(); const rollbackOp = randomUUID(); const rollbackApproval = randomUUID();
    await testConnection.beginTransaction();
    await insertBatch(testConnection, rollbackBatch, rollbackOp);
    await testConnection.execute('INSERT INTO visit_price_valuation_approvals (approval_id,batch_id,operation_id,approved_by,approval_reason) VALUES (?,?,?,?,?)',[rollbackApproval,rollbackBatch,rollbackOp,'UTEST','Rollback test']);
    await insertSnapshot(snapshot(randomUUID(),'VLTEST04','PZERO',1,'unavailable',null,null,1,null,rollbackBatch,rollbackApproval,rollbackOp));
    await testConnection.rollback();
    const [[rollbackRows]] = await testConnection.query('SELECT (SELECT COUNT(*) FROM visit_price_valuation_batches WHERE batch_id=?) batches, (SELECT COUNT(*) FROM visit_price_valuation_approvals WHERE batch_id=?) approvals, (SELECT COUNT(*) FROM visit_price_valuation_snapshots WHERE operation_id=?) snapshots',[rollbackBatch,rollbackBatch,rollbackOp]);
    assert.deepEqual([Number(rollbackRows.batches),Number(rollbackRows.approvals),Number(rollbackRows.snapshots)],[0,0,0]);
  } finally {
    if (testConnection) await testConnection.end().catch(() => undefined);
    if (created) {
      const [remaining] = await admin.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [schema]);
      if (remaining.length === 1) await admin.query(`DROP DATABASE \`${schema}\``);
    }
    await admin.end();
  }
});
