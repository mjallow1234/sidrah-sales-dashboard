import mysql from 'mysql2/promise';
import { runPooledStatement, runPooledTransaction, runPooledTransactionWithRetry } from './dbConnectionSafety.mjs';

export interface DbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionLimit: number;
}

function getEnvVar(key: string, fallback?: string): string {
  const value = process.env[key] ?? fallback;
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function parsePositiveInt(value: string, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function getDbConfig(): DbConfig {
  return {
    host: getEnvVar('MYSQL_HOST'),
    port: parsePositiveInt(process.env.MYSQL_PORT ?? '', 3306),
    user: getEnvVar('MYSQL_USER'),
    password: getEnvVar('MYSQL_PASSWORD'),
    database: getEnvVar('MYSQL_DATABASE'),
    connectionLimit: parsePositiveInt(process.env.MYSQL_CONNECTION_LIMIT ?? '', 10),
  };
}

export type QueryParams = readonly unknown[] | Record<string, unknown>;

declare global {
  // eslint-disable-next-line no-var
  var __sidrahMysqlPool: mysql.Pool | undefined;
}

function createPool() {
  const config = getDbConfig();
  return mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: config.connectionLimit,
    waitForConnections: true,
    queueLimit: 0,
    namedPlaceholders: true,
  });
}

function getPoolInternal(): mysql.Pool {
  if (!global.__sidrahMysqlPool) {
    global.__sidrahMysqlPool = createPool();
  }
  return global.__sidrahMysqlPool;
}

export async function execute<T = any>(sql: string, params: QueryParams = []): Promise<[T, mysql.FieldPacket[]]> {
  return runPooledStatement<T>(getPoolInternal(), 'execute', sql, params);
}

export async function query<T = any>(sql: string, params: QueryParams = []): Promise<[T, mysql.FieldPacket[]]> {
  return runPooledStatement<T>(getPoolInternal(), 'query', sql, params);
}

export async function transaction<T>(callback: (connection: mysql.PoolConnection) => Promise<T>): Promise<T> {
  return runPooledTransaction<T>(getPoolInternal(), callback);
}

/**
 * Retries a complete, rolled-back transaction a bounded number of times for
 * transient InnoDB lock conflicts. Callbacks must keep side effects in the
 * database transaction and use the operation's existing idempotency guards.
 */
export async function transactionWithRetry<T>(
  callback: (connection: mysql.PoolConnection) => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  return runPooledTransactionWithRetry<T>(getPoolInternal(), callback, maxAttempts);
}

export function getPool(): mysql.Pool {
  return getPoolInternal();
}
