import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  AMBIGUOUS_COMMIT_OUTCOME,
  AMBIGUOUS_WRITE_OUTCOME,
  createApiRequestError,
  databaseOutcomeUnknownResponse,
  isOperationOutcomeUnknown,
} from '../src/lib/apiErrorHandling.mjs';

test('ambiguous transaction commit maps to a safe JSON 503 response', async () => {
  const internalError = Object.assign(new Error('SQL text and connection secret must not escape'), {
    code: AMBIGUOUS_COMMIT_OUTCOME,
    cause: new Error('internal driver detail'),
    sql: 'UPDATE sensitive_table SET value = 1',
  });
  const response = databaseOutcomeUnknownResponse(internalError);

  assert.ok(response);
  assert.equal(response.status, 503);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/i);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.code, AMBIGUOUS_COMMIT_OUTCOME);
  assert.equal(body.outcome, 'unknown');
  assert.equal(body.operationMayHaveSucceeded, true);
  assert.equal(body.retryable, false);
  assert.match(body.message, /could not confirm whether this operation completed/i);
  assert.doesNotMatch(JSON.stringify(body), /SQL text|sensitive_table|driver detail|secret/i);
});

test('ambiguous autocommit writes use the same explicit uncertain-outcome contract', async () => {
  const response = databaseOutcomeUnknownResponse({ code: AMBIGUOUS_WRITE_OUTCOME, message: 'private driver text' });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, AMBIGUOUS_WRITE_OUTCOME);
  assert.equal(body.operationMayHaveSucceeded, true);
  assert.doesNotMatch(JSON.stringify(body), /private driver text/i);
});

test('ordinary database errors keep existing route behavior and are not relabeled as ambiguous', () => {
  assert.equal(databaseOutcomeUnknownResponse(Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' })), null);
  const apiError = createApiRequestError(409, { message: 'That record already exists.' }, 'Request failed.');
  assert.equal(apiError.status, 409);
  assert.equal(apiError.message, 'That record already exists.');
  assert.equal(apiError.code, undefined);
  assert.equal(isOperationOutcomeUnknown(apiError), false);
});

test('frontend request errors expose a distinct uncertain outcome state', () => {
  const uncertain = createApiRequestError(503, {
    code: AMBIGUOUS_COMMIT_OUTCOME,
    message: 'Check the operation status before trying again.',
  }, 'Request failed.');
  const ordinary = createApiRequestError(503, { message: 'Service unavailable.' }, 'Request failed.');

  assert.equal(isOperationOutcomeUnknown(uncertain), true);
  assert.equal(uncertain.outcomeUnknown, true);
  assert.equal(uncertain.code, AMBIGUOUS_COMMIT_OUTCOME);
  assert.equal(isOperationOutcomeUnknown(ordinary), false);
  assert.equal(ordinary.outcomeUnknown, false);
});

test('only selected state-changing routes opt into ambiguous-outcome mapping', () => {
  const routes = [
    'src/app/api/deliveries/[deliveryId]/payments/route.ts',
    'src/app/api/deliveries/[deliveryId]/payments/[paymentId]/route.ts',
    'src/app/api/deliveries/[deliveryId]/deliver/route.ts',
    'src/app/api/admin-stock/route.ts',
    'src/app/api/visit/route.ts',
    'src/app/api/visit/reverse/route.ts',
    'src/app/api/supply/route.ts',
  ];
  for (const route of routes) {
    assert.match(fs.readFileSync(route, 'utf8'), /databaseOutcomeUnknownResponse\(error\)/, `${route} should map ambiguous database outcomes`);
  }
});

test('clients for mapped transaction routes preserve typed ambiguous outcomes', () => {
  for (const client of [
    'src/lib/api/adminStock.ts',
    'src/lib/api/deliveryPayments.ts',
    'src/lib/api/deliveries.ts',
    'src/lib/api/transactions.ts',
  ]) {
    assert.match(fs.readFileSync(client, 'utf8'), /createApiRequestError\(response\.status/, `${client} should preserve API error codes`);
  }
});
