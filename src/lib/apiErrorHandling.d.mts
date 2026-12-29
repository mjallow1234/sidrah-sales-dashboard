export const AMBIGUOUS_COMMIT_OUTCOME: 'AMBIGUOUS_COMMIT_OUTCOME';
export const AMBIGUOUS_WRITE_OUTCOME: 'AMBIGUOUS_WRITE_OUTCOME';

export function databaseOutcomeUnknownResponse(error: unknown): Response | null;

export class ApiRequestError extends Error {
  status: number;
  code: string | undefined;
  outcomeUnknown: boolean;
  constructor(message: string, status: number, code?: string);
}

export function createApiRequestError(status: number, body: unknown, fallbackMessage: string): ApiRequestError;
export function isOperationOutcomeUnknown(error: unknown): error is ApiRequestError;
