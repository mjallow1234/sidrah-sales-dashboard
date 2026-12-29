import type { FieldPacket, Pool, PoolConnection } from 'mysql2/promise';

export function isTransientConnectionError(error: unknown): boolean;
export function isConnectionFailure(error: unknown): boolean;
export function isSafeReadStatement(sql: string): boolean;

export class DatabaseOperationError extends Error {
  code: string;
  status: 503;
  statusCode: 503;
  phase: string;
  outcome: 'not_started' | 'not_committed' | 'ambiguous' | 'not_applicable';
  operation: 'read' | 'write' | 'transaction';
  constructor(message: string, details: { code: string; phase: string; outcome: 'not_started' | 'not_committed' | 'ambiguous' | 'not_applicable'; operation: 'read' | 'write' | 'transaction'; cause: unknown });
}

export function runPooledStatement<T = any>(pool: Pool, method: 'execute' | 'query', sql: string, params?: unknown): Promise<[T, FieldPacket[]]>;
export function runPooledTransaction<T>(pool: Pool, callback: (connection: PoolConnection) => Promise<T>): Promise<T>;
export function runPooledTransactionWithRetry<T>(pool: Pool, callback: (connection: PoolConnection) => Promise<T>, maxAttempts?: number): Promise<T>;
