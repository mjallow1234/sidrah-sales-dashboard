const RETRYABLE_CONNECTION_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
]);

function codeOf(error) {
  return error && typeof error === 'object' ? error.code : undefined;
}

export function isTransientConnectionError(error) {
  return RETRYABLE_CONNECTION_CODES.has(codeOf(error));
}

export function isConnectionFailure(error) {
  return isTransientConnectionError(error)
    || Boolean(error && typeof error === 'object' && error.fatal === true);
}

/**
 * Retry only simple, side-effect-free reads. Unknown SQL shapes are treated as
 * writes so a connection failure can never cause an implicit replay.
 */
export function isSafeReadStatement(sql) {
  if (typeof sql !== 'string') return false;
  const statement = sql.trim();
  if (!statement || /--|#|\/\*/.test(statement)) return false;
  if (statement.includes(';')) return false;
  if (/\b(FOR\s+(UPDATE|SHARE)|LOCK\s+IN\s+SHARE\s+MODE|INTO\b|GET_LOCK|RELEASE_LOCK|RELEASE_ALL_LOCKS|SLEEP|BENCHMARK|NEXT\s+VALUE\s+FOR)\b|:=|@\w|\b(LAST_INSERT_ID|NEXTVAL|SETVAL)\b/i.test(statement)) return false;
  if (/^EXPLAIN\s+ANALYZE\b/i.test(statement)) return false;
  return /^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i.test(statement);
}

export class DatabaseOperationError extends Error {
  constructor(message, { code, phase, outcome, operation, cause }) {
    super(message, { cause });
    this.name = 'DatabaseOperationError';
    this.code = code;
    this.status = 503;
    this.statusCode = 503;
    this.phase = phase;
    this.outcome = outcome;
    this.operation = operation;
  }
}

function destroy(connection) {
  try {
    connection.destroy();
  } catch {
    // A fatal connection is never returned to the pool, even if destroy fails.
  }
}

function release(connection) {
  try {
    connection.release();
  } catch {
    // Preserve the operation error; mysql2 removes unusable connections itself.
  }
}

function statementError(error, phase, safeRead) {
  if (phase === 'acquire') {
    return new DatabaseOperationError('Database connection is temporarily unavailable.', {
      code: 'DATABASE_UNAVAILABLE', phase, outcome: 'not_started', operation: safeRead ? 'read' : 'write', cause: error,
    });
  }
  if (!safeRead) {
    return new DatabaseOperationError('The database write outcome is unknown. Check the operation before retrying.', {
      code: 'AMBIGUOUS_WRITE_OUTCOME', phase, outcome: 'ambiguous', operation: 'write', cause: error,
    });
  }
  return new DatabaseOperationError('The database read could not be completed.', {
    code: 'DATABASE_READ_UNAVAILABLE', phase, outcome: 'not_applicable', operation: 'read', cause: error,
  });
}

export async function runPooledStatement(pool, method, sql, params = []) {
  const safeRead = isSafeReadStatement(sql);
  const maxAttempts = safeRead ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let connection;
    let phase = 'acquire';
    try {
      connection = await pool.getConnection();
      phase = 'statement';
      return await connection[method](sql, params);
    } catch (error) {
      const connectionFailure = isConnectionFailure(error);
      if (connectionFailure && connection) {
        destroy(connection);
        connection = undefined;
      }
      if (safeRead && isTransientConnectionError(error) && attempt < maxAttempts) continue;
      if (phase === 'acquire' || connectionFailure) throw statementError(error, phase, safeRead);
      throw error;
    } finally {
      if (connection) release(connection);
    }
  }

  throw new Error('Database read retry limit reached.');
}

function isRetryableTransactionError(error) {
  return Boolean(error && typeof error === 'object'
    && (error.code === 'ER_LOCK_DEADLOCK' || error.errno === 1213
      || error.code === 'ER_LOCK_WAIT_TIMEOUT' || error.errno === 1205));
}

export async function runPooledTransaction(pool, callback) {
  let connection;
  let began = false;
  let commitStarted = false;
  let destroyed = false;

  try {
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw new DatabaseOperationError('Database connection is temporarily unavailable.', {
        code: 'DATABASE_UNAVAILABLE', phase: 'acquire', outcome: 'not_started', operation: 'transaction', cause: error,
      });
    }

    await connection.beginTransaction();
    began = true;
    const result = await callback(connection);
    commitStarted = true;
    try {
      await connection.commit();
    } catch (error) {
      if (isConnectionFailure(error)) {
        destroy(connection);
        destroyed = true;
        connection = undefined;
        throw new DatabaseOperationError('The transaction commit response was lost; its outcome is unknown. Check by operation key before retrying.', {
          code: 'AMBIGUOUS_COMMIT_OUTCOME', phase: 'commit', outcome: 'ambiguous', operation: 'transaction', cause: error,
        });
      }
      throw error;
    }
    return result;
  } catch (error) {
    if (connection && isConnectionFailure(error)) {
      destroy(connection);
      destroyed = true;
      connection = undefined;
      throw new DatabaseOperationError(
        began ? 'The database connection was lost before commit; the transaction was not committed.' : 'Database connection failed before the transaction started.',
        { code: began ? 'TRANSACTION_CONNECTION_LOST' : 'DATABASE_UNAVAILABLE', phase: began ? 'transaction' : 'begin', outcome: began ? 'not_committed' : 'not_started', operation: 'transaction', cause: error },
      );
    }

    if (connection && began && !commitStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        destroy(connection);
        destroyed = true;
        connection = undefined;
        throw new DatabaseOperationError('The transaction failed and its connection could not be rolled back safely.', {
          code: 'TRANSACTION_ROLLBACK_FAILED', phase: 'rollback', outcome: 'not_committed', operation: 'transaction', cause: rollbackError,
        });
      }
    } else if (connection && began && commitStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        destroy(connection);
        destroyed = true;
        connection = undefined;
        const failure = new DatabaseOperationError('The transaction commit failed and rollback could not be confirmed.', {
          code: 'TRANSACTION_ROLLBACK_FAILED', phase: 'rollback', outcome: 'not_committed', operation: 'transaction', cause: error,
        });
        failure.rollbackCause = rollbackError;
        throw failure;
      }
    }
    throw error;
  } finally {
    if (connection && !destroyed) release(connection);
  }
}

export async function runPooledTransactionWithRetry(pool, callback, maxAttempts = 3) {
  const attempts = Math.max(1, Math.min(3, Math.floor(maxAttempts) || 1));
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await runPooledTransaction(pool, callback);
    } catch (error) {
      if (!isRetryableTransactionError(error)) throw error;
      if (attempt === attempts) {
        const retryable = new Error('The transaction encountered a database lock conflict. Retry the request.', { cause: error });
        retryable.status = 503;
        retryable.statusCode = 503;
        retryable.code = 'RETRYABLE_TRANSACTION_CONFLICT';
        throw retryable;
      }
      await new Promise((resolve) => setTimeout(resolve, 75 * attempt));
    }
  }
  throw new Error('Transaction retry limit reached.');
}
