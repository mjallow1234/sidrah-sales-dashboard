import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSafeReadStatement,
  runPooledStatement,
  runPooledTransaction,
  runPooledTransactionWithRetry,
} from '../src/lib/dbConnectionSafety.mjs';

function mysqlError(code, errno) {
  return Object.assign(new Error(code), { code, errno });
}

function connection(overrides = {}) {
  const counts = { query: 0, execute: 0, begin: 0, commit: 0, rollback: 0, release: 0, destroy: 0 };
  const conn = {
    counts,
    async query() { counts.query += 1; return [[{ ok: 1 }], []]; },
    async execute() { counts.execute += 1; return [{ affectedRows: 1 }, []]; },
    async beginTransaction() { counts.begin += 1; },
    async commit() { counts.commit += 1; },
    async rollback() { counts.rollback += 1; },
    release() { counts.release += 1; },
    destroy() { counts.destroy += 1; },
    ...overrides,
  };
  return conn;
}

function poolWith(...connections) {
  let acquisitions = 0;
  return {
    get acquisitions() { return acquisitions; },
    async getConnection() {
      acquisitions += 1;
      const next = connections.shift();
      if (!next) throw new Error('No fake connection available.');
      return next;
    },
  };
}

test('only simple side-effect-free read statements are eligible for retry', () => {
  assert.equal(isSafeReadStatement('SELECT vendor_id FROM vendors WHERE vendor_id = ?'), true);
  assert.equal(isSafeReadStatement('SHOW STATUS'), true);
  assert.equal(isSafeReadStatement('SELECT * FROM visits FOR UPDATE'), false);
  assert.equal(isSafeReadStatement('SELECT * FROM visits FOR SHARE'), false);
  assert.equal(isSafeReadStatement('SELECT /*! GET_LOCK(\'x\', 1) */ 1'), false);
  assert.equal(isSafeReadStatement('SELECT @session_value'), false);
  assert.equal(isSafeReadStatement('SELECT value INTO OUTFILE \'x\' FROM t'), false);
  assert.equal(isSafeReadStatement('SELECT LAST_INSERT_ID(10)'), false);
  assert.equal(isSafeReadStatement('SELECT LAST_INSERT_ID()'), false);
  assert.equal(isSafeReadStatement('SELECT NEXT VALUE FOR visit_sequence'), false);
  assert.equal(isSafeReadStatement('SELECT SETVAL(sequence_name, 10)'), false);
  assert.equal(isSafeReadStatement('EXPLAIN ANALYZE SELECT * FROM visits'), false);
  assert.equal(isSafeReadStatement('SELECT @next := 10'), false);
  assert.equal(isSafeReadStatement('-- comment\nSELECT * FROM visits'), false);
  assert.equal(isSafeReadStatement('WITH rows AS (SELECT 1) SELECT * FROM rows'), false);
  assert.equal(isSafeReadStatement('INSERT INTO t (id) VALUES (?)'), false);
  assert.equal(isSafeReadStatement('UPDATE t SET value = ?'), false);
  assert.equal(isSafeReadStatement('DELETE FROM t'), false);
});

test('a transient read connection failure is retried once and the bad connection is destroyed', async () => {
  const first = connection({ async query() { this.counts.query += 1; throw mysqlError('ECONNRESET'); } });
  const second = connection();
  const pool = poolWith(first, second);

  const [rows] = await runPooledStatement(pool, 'query', 'SELECT 1');

  assert.deepEqual(rows, [{ ok: 1 }]);
  assert.equal(pool.acquisitions, 2);
  assert.equal(first.counts.query, 1);
  assert.equal(first.counts.destroy, 1);
  assert.equal(first.counts.release, 0);
  assert.equal(second.counts.query, 1);
  assert.equal(second.counts.release, 1);
});

test('a write with an ambiguous connection failure is not replayed', async () => {
  const failed = connection({ async execute() { this.counts.execute += 1; throw mysqlError('PROTOCOL_CONNECTION_LOST'); } });
  const pool = poolWith(failed, connection());

  await assert.rejects(
    runPooledStatement(pool, 'execute', 'INSERT INTO payments (payment_id) VALUES (?)', ['p1']),
    (error) => error.code === 'AMBIGUOUS_WRITE_OUTCOME' && error.outcome === 'ambiguous' && error.status === 503,
  );
  assert.equal(pool.acquisitions, 1);
  assert.equal(failed.counts.execute, 1);
  assert.equal(failed.counts.destroy, 1);
  assert.equal(failed.counts.release, 0);
});

test('a connection loss during COMMIT is reported as ambiguous and is never retried', async () => {
  const failed = connection({ async commit() { this.counts.commit += 1; throw mysqlError('ECONNRESET'); } });
  const pool = poolWith(failed, connection());
  let callbackCount = 0;

  await assert.rejects(
    runPooledTransactionWithRetry(pool, async () => { callbackCount += 1; return 'written'; }, 3),
    (error) => error.code === 'AMBIGUOUS_COMMIT_OUTCOME' && error.outcome === 'ambiguous' && error.phase === 'commit',
  );
  assert.equal(callbackCount, 1);
  assert.equal(pool.acquisitions, 1);
  assert.equal(failed.counts.commit, 1);
  assert.equal(failed.counts.rollback, 0);
  assert.equal(failed.counts.destroy, 1);
  assert.equal(failed.counts.release, 0);
});

test('a deadlocked transaction is rolled back, released, and retried', async () => {
  const first = connection({ async execute() { this.counts.execute += 1; throw mysqlError('ER_LOCK_DEADLOCK', 1213); } });
  const second = connection();
  const pool = poolWith(first, second);
  let callbackCount = 0;

  const result = await runPooledTransactionWithRetry(pool, async (conn) => {
    callbackCount += 1;
    await conn.execute('UPDATE inventory SET quantity = quantity + 1');
    return 'committed';
  }, 2);

  assert.equal(result, 'committed');
  assert.equal(callbackCount, 2);
  assert.equal(first.counts.rollback, 1);
  assert.equal(first.counts.release, 1);
  assert.equal(first.counts.destroy, 0);
  assert.equal(second.counts.commit, 1);
  assert.equal(second.counts.release, 1);
});

test('ordinary transaction errors roll back and release; rollback failures destroy the connection', async () => {
  const ordinary = connection();
  await assert.rejects(runPooledTransaction(poolWith(ordinary), async () => { throw new Error('validation failure'); }), /validation failure/);
  assert.equal(ordinary.counts.rollback, 1);
  assert.equal(ordinary.counts.release, 1);
  assert.equal(ordinary.counts.destroy, 0);

  const rollbackFailed = connection({ async rollback() { this.counts.rollback += 1; throw mysqlError('PROTOCOL_CONNECTION_LOST'); } });
  await assert.rejects(
    runPooledTransaction(poolWith(rollbackFailed), async () => { throw new Error('write failed'); }),
    (error) => error.code === 'TRANSACTION_ROLLBACK_FAILED' && error.status === 503,
  );
  assert.equal(rollbackFailed.counts.destroy, 1);
  assert.equal(rollbackFailed.counts.release, 0);
});

test('a connection acquisition failure does not execute a write or leak a connection', async () => {
  let acquisitions = 0;
  const pool = { async getConnection() { acquisitions += 1; throw mysqlError('ECONNREFUSED'); } };
  await assert.rejects(
    runPooledStatement(pool, 'execute', 'DELETE FROM payments WHERE payment_id = ?', ['p1']),
    (error) => error.code === 'DATABASE_UNAVAILABLE' && error.outcome === 'not_started',
  );
  assert.equal(acquisitions, 1);
});
