import test from 'node:test';
import assert from 'node:assert/strict';
import { accept, backoffSeconds, DAILY_LIMIT, deliver, MAX_ATTEMPTS, parseRequest } from '../src/core.mjs';

const key = '3f2b8c1e-9d4a-4e6b-8a1c-0123456789ab';
const now = () => new Date('2026-01-01T00:00:00Z');

function fakes({ quota = true } = {}) {
  const events = new Map();
  const sent = [];
  return {
    events,
    sent,
    now,
    queue: { send: async (id) => sent.push(id) },
    store: {
      get: async (id) => events.get(id),
      create: async (e) => (events.has(e.id) ? false : Boolean(events.set(e.id, structuredClone(e)))),
      takeQuota: async (_day, limit) => (assert.equal(limit, DAILY_LIMIT), quota),
      update: async (id, { status, attempts, entry }) => {
        const e = events.get(id);
        if (e.status === 'delivered' || e.attempts >= attempts) return false; // mirrors the DynamoDB condition
        Object.assign(e, { status, attempts });
        e.history.push(entry);
        return true;
      },
    },
  };
}

test('rejects anything outside the fixed request shape', () => {
  for (const body of ['', 'x', '{}', `{"scenario":"toString","key":"${key}"}`, '{"scenario":"success","key":"abc"}']) {
    assert.ok(parseRequest(body).error, body);
  }
  assert.deepEqual(parseRequest(JSON.stringify({ scenario: 'flaky', key: key.toUpperCase() })), { scenario: 'flaky', key });
});

test('the same idempotency key is queued only once', async () => {
  const deps = fakes();
  assert.equal((await accept({ scenario: 'success', key }, deps)).status, 202);
  const again = await accept({ scenario: 'success', key }, deps);
  assert.equal(again.body.duplicate, true);
  assert.deepEqual(deps.sent, [key]);
});

test('stops at the daily limit without queueing', async () => {
  const deps = fakes({ quota: false });
  assert.equal((await accept({ scenario: 'success', key }, deps)).status, 429);
  assert.equal(deps.sent.length, 0);
});

test('a flaky destination recovers on the third attempt', async () => {
  const deps = fakes();
  await accept({ scenario: 'flaky', key }, deps);
  assert.equal(await deliver(key, 1, deps), false);
  assert.equal(await deliver(key, 2, deps), false);
  assert.equal(await deliver(key, 3, deps), true);
  assert.equal(deps.events.get(key).status, 'delivered');
});

test('a dead destination is dead-lettered on the last attempt', async () => {
  const deps = fakes();
  await accept({ scenario: 'down', key }, deps);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) assert.equal(await deliver(key, attempt, deps), false);
  assert.equal(deps.events.get(key).status, 'dead-lettered');
});

test('redelivering a finished event changes nothing', async () => {
  const deps = fakes();
  await accept({ scenario: 'success', key }, deps);
  await deliver(key, 1, deps);
  await deliver(key, 2, deps);
  assert.equal(deps.events.get(key).history.length, 2);
});

test('two consumers handling the same delivery record it once', async () => {
  const deps = fakes();
  await accept({ scenario: 'flaky', key }, deps);
  const stale = structuredClone(deps.events.get(key));
  deps.store.get = async () => structuredClone(stale); // both read before either writes
  await deliver(key, 1, deps);
  await deliver(key, 1, deps);
  assert.equal(deps.events.get(key).history.length, 2);
});

test('backoff doubles', () => assert.deepEqual([1, 2, 3].map(backoffSeconds), [5, 10, 20]));

test('an event whose enqueue failed is sent again when the client retries', async () => {
  const deps = fakes();
  const working = deps.queue.send;
  deps.queue.send = async () => { throw new Error('queue unavailable'); };
  await assert.rejects(accept({ scenario: 'success', key }, deps));
  deps.queue.send = working;
  const later = { ...deps, now: () => new Date('2026-01-01T00:01:00Z') };
  const retry = await accept({ scenario: 'success', key }, later);
  assert.equal(retry.body.duplicate, true);
  assert.deepEqual(deps.sent, [key]);
});

test('a quick repeat of a freshly queued event does not send it twice', async () => {
  const deps = fakes();
  await accept({ scenario: 'success', key }, deps);
  await accept({ scenario: 'success', key }, deps);
  assert.deepEqual(deps.sent, [key]);
});
