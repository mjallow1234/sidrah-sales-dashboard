export const AMBIGUOUS_COMMIT_OUTCOME = 'AMBIGUOUS_COMMIT_OUTCOME';
export const AMBIGUOUS_WRITE_OUTCOME = 'AMBIGUOUS_WRITE_OUTCOME';

const OUTCOME_UNKNOWN_CODES = new Set([AMBIGUOUS_COMMIT_OUTCOME, AMBIGUOUS_WRITE_OUTCOME]);
const SAFE_OUTCOME_MESSAGE = 'We could not confirm whether this operation completed. Check its current status before trying again.';

function errorCode(error) {
  return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : undefined;
}

/** Return a safe JSON response only for database outcomes that may have committed. */
export function databaseOutcomeUnknownResponse(error) {
  const internalCode = errorCode(error);
  if (!internalCode || !OUTCOME_UNKNOWN_CODES.has(internalCode)) return null;

  return Response.json({
    status: 'error',
    code: internalCode,
    outcome: 'unknown',
    operationMayHaveSucceeded: true,
    retryable: false,
    message: SAFE_OUTCOME_MESSAGE,
  }, {
    status: 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export class ApiRequestError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.outcomeUnknown = Boolean(code && OUTCOME_UNKNOWN_CODES.has(code));
  }
}

export function createApiRequestError(status, body, fallbackMessage) {
  const message = body && typeof body.message === 'string' && body.message ? body.message : fallbackMessage;
  const code = body && typeof body.code === 'string' ? body.code : undefined;
  return new ApiRequestError(message, status, code);
}

export function isOperationOutcomeUnknown(error) {
  return error instanceof ApiRequestError && error.outcomeUnknown;
}
