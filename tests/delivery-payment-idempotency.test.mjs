import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  createDeliveryPaymentFingerprint,
  isSameDeliveryPaymentRequest,
  normalizeDeliveryPaymentIdempotencyKey,
  runDeliveryPaymentIdempotentWrite,
} from '../src/lib/deliveryPaymentIdempotency.mjs';
import { canRetryDeliveryPaymentIntent, canSubmitDeliveryPayment, completeDeliveryPaymentIntent, deliveryPaymentIntentStorageKey, formatDeliveryPaymentAmount, formatDeliveryPaymentCents, inspectDeliveryPaymentIntentStorage, parseDeliveryPaymentAmount, parseDeliveryPaymentCorrectionAmount, sumDeliveryPaymentAmounts } from '../src/lib/deliveryPaymentInput.mjs';

const read = (path) => fs.readFileSync(path, 'utf8');
const route = read('src/app/api/deliveries/[deliveryId]/payments/route.ts');
const service = read('src/services/deliveryPaymentService.ts');
const paymentInput = read('src/lib/deliveryPaymentInput.mjs');
const repository = read('src/repositories/DeliveryPaymentRepository.ts');
const client = read('src/lib/api/deliveryPayments.ts');
const hook = read('src/lib/hooks/deliveryPaymentQueries.ts');
const ui = read('src/components/deliveries/delivery-details.tsx');

function fingerprint(amountCents, paymentOptionId = 'cash') {
  return createDeliveryPaymentFingerprint({
    deliveryId: 'D-1', actorUserId: 'U-1', amountCents, paymentOptionId,
  });
}

test('idempotency keys are normalized UUIDs and reject invalid values', () => {
  assert.equal(normalizeDeliveryPaymentIdempotencyKey('AABBCCDD-1234-4234-8234-123456789ABC'), 'aabbccdd-1234-4234-8234-123456789abc');
  assert.equal(normalizeDeliveryPaymentIdempotencyKey('not-a-uuid'), null);
  assert.equal(normalizeDeliveryPaymentIdempotencyKey(undefined), null);
});

test('canonical fingerprints are stable and bind amount, payment method, delivery, actor and scope', () => {
  const base = fingerprint(1250);
  assert.equal(fingerprint(1250), base);
  assert.notEqual(fingerprint(1251), base);
  assert.notEqual(fingerprint(1250, 'mobile-money'), base);
  assert.notEqual(createDeliveryPaymentFingerprint({ deliveryId: 'D-2', actorUserId: 'U-1', amountCents: 1250, paymentOptionId: 'cash' }), base);
  assert.notEqual(createDeliveryPaymentFingerprint({ deliveryId: 'D-1', actorUserId: 'U-2', amountCents: 1250, paymentOptionId: 'cash' }), base);
});

test('same-key replay matching rejects changed amount or method through its fingerprint', () => {
  const expected = { deliveryId: 'D-1', actorUserId: 'U-1', paymentOptionId: 'cash', fingerprint: fingerprint(1250) };
  const existing = { delivery_id: 'D-1', recorded_by: 'U-1', payment_option_id: 'cash', request_fingerprint: fingerprint(1250) };
  assert.equal(isSameDeliveryPaymentRequest(existing, expected), true);
  assert.equal(isSameDeliveryPaymentRequest({ ...existing, request_fingerprint: fingerprint(1251) }, expected), false);
  assert.equal(isSameDeliveryPaymentRequest({ ...existing, payment_option_id: 'mobile-money' }, expected), false);
  assert.equal(isSameDeliveryPaymentRequest({ ...existing, recorded_by: 'U-2' }, expected), false);
});

test('migration is additive, preserves historical rows, and uniquely indexes nullable keys', () => {
  const migration = read('db/migrations/0051_add_delivery_payment_idempotency.sql');
  assert.match(migration, /ALTER TABLE delivery_payments/);
  assert.match(migration, /idempotency_key CHAR\(36\).*NULL/);
  assert.match(migration, /request_fingerprint CHAR\(64\).*NULL/);
  assert.match(migration, /UNIQUE KEY uq_delivery_payments_idempotency_key \(idempotency_key\)/);
  assert.doesNotMatch(migration, /DROP|TRUNCATE|DELETE|UPDATE/i);
});

test('repository atomically stores key and fingerprint on the payment row and can read it by unique key', () => {
  assert.match(repository, /SELECT payment_id, delivery_id, payment_option_id, request_fingerprint, recorded_by\s+FROM delivery_payments WHERE idempotency_key = \?/);
  assert.match(repository, /INSERT INTO delivery_payments \(payment_id, delivery_id, payment_option_id, payment_method, amount, recorded_by, recorded_at, idempotency_key, request_fingerprint\)/);
  assert.match(service, /await transaction\(async \(connection\)/);
});

test('service delegates the payment transaction to the injectable idempotency flow', () => {
  assert.match(service, /runDeliveryPaymentIdempotentWrite/);
  assert.match(service, /onMismatch: \(\) => new DeliveryPaymentIdempotencyError\(409/);
  assert.match(service, /onOutcomeUnknown: \(\) => new DeliveryPaymentOutcomeUnknownError\(\)/);
  assert.match(service, /IDEMPOTENCY_KEY_REUSED/);
  assert.match(service, /PAYMENT_OUTCOME_UNKNOWN/);
});

test('route preserves permission checks and responds with replay metadata and same-key uncertainty details', () => {
  assert.match(route, /canRecordDeliveryPayment\(session\.role\)/);
  assert.match(route, /request\.headers\.get\('Idempotency-Key'\)/);
  assert.match(route, /result\.replayed \? 200 : 201/);
  assert.match(route, /retryPolicy: 'same_key_same_payload'/);
  assert.match(route, /\.\.\.\(code \? \{ code \} : \{\}\)/);
  assert.match(service, /IDEMPOTENCY_KEY_REUSED/);
});

test('frontend persists and restores scoped intents fail-closed without auto-submit', () => {
  assert.match(ui, /deliveryPaymentIntentStorageKey\(currentUserId, delivery\.delivery_id, key\)/);
  assert.match(ui, /window\.localStorage\.setItem\(intent\.storageKey, JSON\.stringify\(intent\)\)/);
  assert.match(ui, /inspectDeliveryPaymentIntentStorage\(window\.localStorage, deliveryId, currentUserId\)/);
  const newPaymentHandler = ui.slice(ui.indexOf('const handleRecordPayment ='));
  assert.ok(newPaymentHandler.indexOf('if (!canSubmitDeliveryPayment(') < newPaymentHandler.indexOf('recordPaymentMutation.mutate'), 'blocked intent guard must run before any payment request');
  assert.match(ui, /idempotencyKey: key/);
  assert.match(ui, /paymentIntentKey|paymentIntentBlocked/);
  assert.match(ui, /An earlier payment may have been recorded/);
  assert.match(ui, /Refresh payment history/);
  assert.match(ui, /Retry this saved payment/);
  assert.match(ui, /completeDeliveryPaymentIntent\(window\.localStorage, intent, result\.payment_id\)/);
  assert.match(client, /'Idempotency-Key': idempotencyKey/);
  assert.match(hook, /idempotencyKey: string/);
  assert.match(ui, /if \(inspected\.status === 'blocked'\)[\s\S]*?setPaymentIntentBlocked\(true\)/);
  assert.match(ui, /if \(inspected\.status === 'restore' && inspected\.intents\.length > 0\)[\s\S]*?setPaymentIntentKey\(intent\.key\)/);
  assert.match(paymentInput, /storage\.removeItem\(intent\.storageKey\)/);
  assert.match(paymentInput, /return \{ status: 'blocked', reason: 'other-user' \}/);
});

test('payment amount parsing normalizes common decimal values exactly to cents', () => {
  const cases = [
    ['1.00', '100', '1.00'], ['1.10', '110', '1.10'], ['1.15', '115', '1.15'],
    ['10.25', '1025', '10.25'], ['100.99', '10099', '100.99'], ['0.01', '1', '0.01'],
    [1.1, '110', '1.10'], [1.15, '115', '1.15'],
    ['9999999999999999.99', '999999999999999999', '9999999999999999.99'],
  ];
  for (const [input, cents, decimal] of cases) assert.deepEqual(parseDeliveryPaymentAmount(input), { amountCents: cents, amount: decimal });
  assert.equal(parseDeliveryPaymentAmount('0'), null);
  assert.equal(parseDeliveryPaymentAmount(0), null);
  assert.equal(parseDeliveryPaymentAmount('-1.00'), null);
  assert.equal(parseDeliveryPaymentAmount(-1), null);
  assert.equal(parseDeliveryPaymentAmount(''), null);
  assert.equal(parseDeliveryPaymentAmount('1.155'), null);
  assert.equal(parseDeliveryPaymentAmount('9999999999999999.999'), null);
  assert.equal(parseDeliveryPaymentAmount('10000000000000000.00'), null);
  assert.equal(parseDeliveryPaymentAmount('not an amount'), null);
  assert.equal(parseDeliveryPaymentAmount('1e2'), null);
  assert.equal(parseDeliveryPaymentAmount(Number.POSITIVE_INFINITY), null);
});

test('frontend and backend share exact cents and fingerprint normalization', () => {
  const fromInput = parseDeliveryPaymentAmount('1.15');
  const fromJsonNumber = parseDeliveryPaymentAmount(1.15);
  assert.equal(fromInput.amountCents, fromJsonNumber.amountCents);
  assert.equal(createDeliveryPaymentFingerprint({ deliveryId: 'D-1', actorUserId: 'U-1', amountCents: fromInput.amountCents, paymentOptionId: 'cash' }),
    createDeliveryPaymentFingerprint({ deliveryId: 'D-1', actorUserId: 'U-1', amountCents: fromJsonNumber.amountCents, paymentOptionId: 'cash' }));
  assert.match(service, /parseDeliveryPaymentAmount\(value\)/);
  assert.match(service, /amountCents = normalizedPayment\.amountCents/);
  assert.match(service, /amount = Number\(normalizedPayment\.amount\)/);
  assert.equal(formatDeliveryPaymentCents('115'), '1.15');
});

function fakeStorage(values) {
  const entries = [...values.entries()];
  return {
    get length() { return entries.length; },
    key(index) { return entries[index]?.[0] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
  };
}

function validStoredIntent(overrides = {}) {
  return JSON.stringify({ key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '115', paymentOptionId: 'cash', ...overrides });
}

test('malformed, incomplete, invalid-key, and invalid-amount intents fail closed and remain stored across remounts', () => {
  const invalidRecords = [
    '{broken json',
    JSON.stringify({ deliveryId: 'D-1', actorUserId: 'U-1' }),
    validStoredIntent({ key: 'not-a-uuid' }),
    validStoredIntent({ amountCents: '1.155' }),
    validStoredIntent({ amountCents: '0' }),
  ];
  for (const value of invalidRecords) {
    const key = 'delivery-payment-intent:U-1:D-1';
    const values = new Map([[key, value]]);
    const firstMount = inspectDeliveryPaymentIntentStorage(fakeStorage(values), 'D-1', 'U-1');
    const remount = inspectDeliveryPaymentIntentStorage(fakeStorage(values), 'D-1', 'U-1');
    assert.equal(firstMount.status, 'blocked');
    assert.equal(remount.status, 'blocked');
    assert.equal(values.get(key), value, 'unreadable entry must remain unchanged');
    assert.equal(canSubmitDeliveryPayment(true), false);
  }
});

test('a different authenticated user cannot bypass another user’s unresolved delivery intent', () => {
  const values = new Map([['delivery-payment-intent:U-1:D-1', validStoredIntent()]]);
  const result = inspectDeliveryPaymentIntentStorage(fakeStorage(values), 'D-1', 'U-2');
  assert.deepEqual(result, { status: 'blocked', reason: 'other-user' });
  assert.equal(canRetryDeliveryPaymentIntent({ deliveryId: 'D-1', actorUserId: 'U-1' }, 'D-1', 'U-2'), false);
  assert.equal(canRetryDeliveryPaymentIntent({ deliveryId: 'D-1', actorUserId: 'U-2' }, 'D-1', 'U-2'), true);
  let requests = 0;
  if (canSubmitDeliveryPayment(result.status === 'blocked')) requests += 1;
  assert.equal(requests, 0, 'blocked storage must not issue a replacement request');
  assert.equal(values.size, 1);
});

test('storage access failures also block submission without discarding saved entries', () => {
  const storage = { length: 1, key() { return 'delivery-payment-intent:U-1:D-1'; }, getItem() { throw new Error('storage unavailable'); } };
  const result = inspectDeliveryPaymentIntentStorage(storage, 'D-1', 'U-1');
  assert.deepEqual(result, { status: 'blocked', reason: 'unreadable' });
  assert.equal(canSubmitDeliveryPayment(result.status === 'blocked'), false);
});

test('payment history keeps using original amount or latest correction amount', () => {
  assert.match(repository, /latestCorrectionAmount/);
  assert.match(repository, /orderedCorrectionRows/);
  assert.match(repository, /sumDeliveryPaymentAmounts\(payments\.map\(\(payment\) => payment\.amount\)\)/);
  assert.match(hook, /sumDeliveryPaymentAmounts\(payments\.map\(\(payment\) => payment\.amount\)\)/);
});

test('each concurrent payment intent has its own storage identity and success removes only that key', () => {
  const storage = new Map();
  const a = { key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '100', paymentOptionId: 'cash' };
  const b = { key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '200', paymentOptionId: 'cash' };
  a.storageKey = deliveryPaymentIntentStorageKey(a.actorUserId, a.deliveryId, a.key);
  b.storageKey = deliveryPaymentIntentStorageKey(b.actorUserId, b.deliveryId, b.key);
  storage.set(a.storageKey, JSON.stringify(a));
  storage.set(b.storageKey, JSON.stringify(b));
  completeDeliveryPaymentIntent({ removeItem: (key) => storage.delete(key), setItem: (key, value) => storage.set(key, value) }, a, 'PAY_A');
  assert.equal(storage.has(a.storageKey), false);
  assert.equal(storage.has(b.storageKey), true, 'A completion cannot delete B');
  completeDeliveryPaymentIntent({ removeItem: (key) => storage.delete(key), setItem: (key, value) => storage.set(key, value) }, b, 'PAY_B');
  assert.equal(storage.size, 0, 'B completion cannot delete any unrelated intent');
});

test('intent B can succeed first without removing unresolved intent A', () => {
  const values = new Map();
  const a = { key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '100', paymentOptionId: 'cash' };
  const b = { key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '200', paymentOptionId: 'cash' };
  a.storageKey = deliveryPaymentIntentStorageKey('U-1', 'D-1', a.key);
  b.storageKey = deliveryPaymentIntentStorageKey('U-1', 'D-1', b.key);
  values.set(a.storageKey, JSON.stringify(a));
  values.set(b.storageKey, JSON.stringify(b));
  const storage = fakeMutableStorage(values);
  completeDeliveryPaymentIntent(storage, b, 'PAY_B');
  assert.equal(values.has(b.storageKey), false);
  assert.equal(values.has(a.storageKey), true);
  assert.deepEqual(inspectDeliveryPaymentIntentStorage(storage, 'D-1', 'U-1').intents.map((intent) => intent.key), [a.key]);
});

test('refresh and component remount restore all unresolved intents without submitting them', () => {
  const values = new Map();
  for (const [key, cents] of [['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '100'], ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '200']]) {
    const intent = { key, deliveryId: 'D-1', actorUserId: 'U-1', amountCents: cents, paymentOptionId: 'cash' };
    values.set(deliveryPaymentIntentStorageKey('U-1', 'D-1', key), JSON.stringify(intent));
  }
  const storage = fakeMutableStorage(values);
  const refreshed = inspectDeliveryPaymentIntentStorage(storage, 'D-1', 'U-1');
  const remounted = inspectDeliveryPaymentIntentStorage(storage, 'D-1', 'U-1');
  assert.equal(refreshed.status, 'restore');
  assert.equal(remounted.status, 'restore');
  assert.equal(refreshed.intents.length, 2);
  assert.deepEqual(remounted.intents.map((intent) => intent.key), refreshed.intents.map((intent) => intent.key));
  assert.equal(values.size, 2, 'restoring is read-only and does not auto-submit or discard intents');
});

test('another tab can add intent B during A request and completing A preserves B for refresh', () => {
  const values = new Map();
  const a = { key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '100', paymentOptionId: 'cash' };
  a.storageKey = deliveryPaymentIntentStorageKey('U-1', 'D-1', a.key);
  values.set(a.storageKey, JSON.stringify(a));
  const b = { key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', deliveryId: 'D-1', actorUserId: 'U-1', amountCents: '250', paymentOptionId: 'mobile' };
  b.storageKey = deliveryPaymentIntentStorageKey('U-1', 'D-1', b.key);
  values.set(b.storageKey, JSON.stringify(b)); // created in another tab while A is in flight
  completeDeliveryPaymentIntent(fakeMutableStorage(values), a, 'PAY_A');
  const afterRefresh = inspectDeliveryPaymentIntentStorage(fakeMutableStorage(values), 'D-1', 'U-1');
  assert.equal(afterRefresh.status, 'restore');
  assert.deepEqual(afterRefresh.intents.map((intent) => intent.key), [b.key]);
});

test('exact payment history formatting and summation retain cents beyond DECIMAL(18,2) total size', () => {
  const maximum = '9999999999999999.99';
  assert.equal(formatDeliveryPaymentAmount(maximum), '9,999,999,999,999,999.99');
  assert.equal(sumDeliveryPaymentAmounts([maximum, maximum]), '19999999999999999.98');
  assert.equal(formatDeliveryPaymentAmount(sumDeliveryPaymentAmounts([maximum, maximum])), '19,999,999,999,999,999.98');
  assert.equal(formatDeliveryPaymentAmount('1.10'), '1.10');
  assert.equal(formatDeliveryPaymentAmount('1.15'), '1.15');
  assert.equal(formatDeliveryPaymentAmount('0.01'), '0.01');
  assert.equal(parseDeliveryPaymentAmount('10000000000000000.00'), null, 'one dollar above the database ceiling is rejected');
  assert.deepEqual(parseDeliveryPaymentCorrectionAmount(maximum), { amountCents: '999999999999999999', amount: maximum });
  assert.equal(parseDeliveryPaymentCorrectionAmount('10000000000000000.00'), null);
  assert.equal(JSON.stringify({ amount: maximum, total_amount: sumDeliveryPaymentAmounts([maximum, maximum]) }), '{"amount":"9999999999999999.99","total_amount":"19999999999999999.98"}');
  assert.match(repository, /amount: String\(row\.amount\)/);
  assert.doesNotMatch(repository, /SUM\s*\(/i, 'payment totals are added as integer cents, not SQL floating point');
  assert.match(ui, /formatDeliveryPaymentAmount\(String\(payment\.amount\)\)/);
});

function fakeMutableStorage(values) {
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

class PaymentFlowError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function flowInput(store, overrides = {}) {
  const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const amountCents = 1250;
  const paymentOptionId = 'cash';
  const deliveryId = 'D-1';
  const actorUserId = 'U-1';
  const requestFingerprint = createDeliveryPaymentFingerprint({ deliveryId, actorUserId, amountCents, paymentOptionId });
  const makeRepository = (connection) => ({
    async findIdempotentPayment(idempotencyKey) { return (connection?.pending ?? store).get(idempotencyKey) ?? null; },
    async ensureDelivery() {},
    async findActiveOption(id) { return { payment_option_id: id, name: 'Cash' }; },
    async createPayment(row) {
      const target = connection?.pending ?? store;
      if (target.has(row.idempotency_key) || (!connection?.pending && store.has(row.idempotency_key))) {
        throw Object.assign(new Error('duplicate key'), { code: 'ER_DUP_ENTRY' });
      }
      const payment = { ...row, request_fingerprint: row.request_fingerprint, delivery_id: row.delivery_id, recorded_by: row.recorded_by };
      target.set(row.idempotency_key, payment);
    },
    async listPayments() {
      const values = [...(connection?.pending ?? store).values()];
      return { payments: values.map((value) => ({ payment_id: value.payment_id, amount: String(value.amount) })), total_amount: sumDeliveryPaymentAmounts(values.map((value) => String(value.amount))) };
    },
  });
  return {
    transaction: async (callback) => callback({}),
    createRepository: makeRepository,
    createFreshRepository: () => makeRepository(null),
    deliveryId, actorUserId, paymentOptionId, amount: 12.5, idempotencyKey: key,
    fingerprint: requestFingerprint, paymentId: 'DPM_original', mismatchErrorClass: PaymentFlowError,
    onMismatch: () => new PaymentFlowError(409, 'IDEMPOTENCY_KEY_REUSED'),
    onOutcomeUnknown: () => new PaymentFlowError(503, 'PAYMENT_OUTCOME_UNKNOWN'),
    ...overrides,
  };
}

test('injected payment flow replays the same key and payload without inserting twice', async () => {
  const store = new Map();
  const input = flowInput(store);
  const first = await runDeliveryPaymentIdempotentWrite(input);
  const replay = await runDeliveryPaymentIdempotentWrite(input);
  assert.equal(first.payment_id, 'DPM_original');
  assert.equal(first.replayed, false);
  assert.equal(replay.payment_id, 'DPM_original');
  assert.equal(replay.replayed, true);
  assert.equal(store.size, 1);
});

test('injected payment flow rejects the same key with a changed amount or method', async () => {
  for (const changed of [
    { amount: 12.51, fingerprint: fingerprint(1251) },
    { paymentOptionId: 'mobile-money', fingerprint: fingerprint(1250, 'mobile-money') },
  ]) {
    const store = new Map();
    const original = flowInput(store);
    await runDeliveryPaymentIdempotentWrite(original);
    const retry = { ...original, ...changed };
    await assert.rejects(runDeliveryPaymentIdempotentWrite(retry), (error) => error.status === 409 && error.code === 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(store.size, 1);
  }
});

test('two concurrent injected requests serialize on the unique key and return one payment ID', async () => {
  const store = new Map();
  let readers = 0;
  let releaseReaders;
  const bothRead = new Promise((resolve) => { releaseReaders = resolve; });
  const input = flowInput(store);
  const originalCreateRepository = input.createRepository;
  input.createRepository = (connection) => {
    const repository = originalCreateRepository(connection);
    const find = repository.findIdempotentPayment;
    repository.findIdempotentPayment = async (key) => {
      if (readers < 2) {
        readers += 1;
        if (readers === 2) releaseReaders();
        await bothRead;
      }
      return find(key);
    };
    return repository;
  };
  const results = await Promise.all([runDeliveryPaymentIdempotentWrite(input), runDeliveryPaymentIdempotentWrite(input)]);
  assert.equal(store.size, 1);
  assert.equal(results[0].payment_id, results[1].payment_id);
  assert.equal(results.filter((result) => !result.replayed).length, 1);
});

test('a pre-commit transaction failure leaves no key/payment and a same-key retry can create it', async () => {
  const store = new Map();
  let failBeforeCommit = true;
  const base = flowInput(store);
  base.transaction = async (callback) => {
    const connection = { pending: new Map() };
    const result = await callback(connection);
    if (failBeforeCommit) { failBeforeCommit = false; throw new Error('simulated failure before commit'); }
    for (const [key, value] of connection.pending) store.set(key, value);
    return result;
  };
  base.createRepository = (connection) => {
    const pendingStore = connection?.pending ?? store;
    return {
      async findIdempotentPayment(key) { return pendingStore.get(key) ?? null; },
      async ensureDelivery() {},
      async findActiveOption(id) { return { payment_option_id: id, name: 'Cash' }; },
      async createPayment(row) { pendingStore.set(row.idempotency_key, { ...row, delivery_id: row.delivery_id, recorded_by: row.recorded_by }); },
      async listPayments() { return { payments: [], total_amount: 0 }; },
    };
  };
  base.createFreshRepository = () => base.createRepository(null);
  await assert.rejects(runDeliveryPaymentIdempotentWrite(base), /simulated failure/);
  assert.equal(store.size, 0);
  const result = await runDeliveryPaymentIdempotentWrite(base);
  assert.equal(result.replayed, false);
  assert.equal(store.size, 1);
});

test('ambiguous commit checks durable key and returns original; absent key returns payment-specific uncertainty', async () => {
  const committedStore = new Map();
  const committedInput = flowInput(committedStore, {
    transaction: async (callback) => {
      await callback({});
      throw Object.assign(new Error('lost commit reply'), { code: 'AMBIGUOUS_COMMIT_OUTCOME' });
    },
  });
  const found = await runDeliveryPaymentIdempotentWrite(committedInput);
  assert.equal(found.payment_id, 'DPM_original');
  assert.equal(found.replayed, true);

  const emptyStore = new Map();
  const absentInput = flowInput(emptyStore, {
    transaction: async () => { throw Object.assign(new Error('lost commit reply'), { code: 'AMBIGUOUS_COMMIT_OUTCOME' }); },
  });
  await assert.rejects(runDeliveryPaymentIdempotentWrite(absentInput), (error) => error.status === 503 && error.code === 'PAYMENT_OUTCOME_UNKNOWN');
});

test('a lost response followed by a new client attempt returns the durable payment after process restart', async () => {
  const durableStore = new Map();
  const request = flowInput(durableStore);
  const committed = await runDeliveryPaymentIdempotentWrite(request);
  assert.equal(committed.replayed, false);
  // A new helper invocation represents a retry after the previous response was lost and
  // does not depend on process-local state.
  const afterRestart = await runDeliveryPaymentIdempotentWrite(flowInput(durableStore));
  assert.equal(afterRestart.payment_id, committed.payment_id);
  assert.equal(afterRestart.replayed, true);
  assert.equal(durableStore.size, 1);
});
