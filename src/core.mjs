// Delivery rules, kept free of AWS calls so they can be tested directly.
export const SCENARIOS = {
  success: { failures: 0, label: 'Healthy destination' },
  flaky: { failures: 2, label: 'Fails twice, then recovers' },
  down: { failures: Infinity, label: 'Permanently down' },
};
export const MAX_ATTEMPTS = 4; // must match the queue's maxReceiveCount
export const DAILY_LIMIT = 500;
export const VISITOR_HOURLY_LIMIT = 20; // new events per visitor per hour, so one person can't use up the day
export const RESEND_AFTER_MS = 30_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Visitors choose from a fixed list; no free text is ever stored. */
export function parseRequest(body) {
  let data;
  try {
    data = JSON.parse(body || '');
  } catch {
    return { error: 'Body must be JSON' };
  }
  if (!Object.hasOwn(SCENARIOS, data?.scenario)) return { error: 'Unknown scenario' };
  if (typeof data.key !== 'string' || !UUID.test(data.key)) return { error: 'key must be a UUID' };
  return { scenario: data.scenario, key: data.key.toLowerCase() };
}

/** Exponential backoff in seconds: 5, 10, 20. */
export const backoffSeconds = (attempt) => 5 * 2 ** (attempt - 1);

export async function accept({ scenario, key }, { store, queue, now, visitor }) {
  const existing = await store.get(key);
  if (existing) {
    // The record is written before the message is sent, so a failed send leaves it queued with nothing
    // to deliver it. A client retry repairs that. The delay avoids resending work that is merely new.
    const stranded = existing.status === 'queued' && existing.attempts === 0
      && now() - new Date(existing.history[0].at) > RESEND_AFTER_MS;
    if (stranded) await queue.send(key);
    return { status: 200, body: { duplicate: true, event: existing } };
  }
  if (visitor) {
    const hour = Math.floor(now().getTime() / 3_600_000);
    if (!(await store.takeQuota(`ip#${visitor}#${hour}`, VISITOR_HOURLY_LIMIT, 2))) {
      return { status: 429, body: { error: 'That\u2019s a lot of events for one hour. Try again later.' } };
    }
  }
  const day = now().toISOString().slice(0, 10);
  if (!(await store.takeQuota(`quota#${day}`, DAILY_LIMIT, 48))) {
    return { status: 429, body: { error: 'Daily demo limit reached. Try again tomorrow.' } };
  }
  const event = { id: key, scenario, status: 'queued', attempts: 0, history: [{ at: now().toISOString(), what: 'queued' }] };
  // The conditional write is what makes two simultaneous requests safe.
  if (!(await store.create(event))) return { status: 200, body: { duplicate: true, event: await store.get(key) } };
  await queue.send(key);
  return { status: 202, body: { duplicate: false, event } };
}

/** Returns true when the message is finished with, false when it should be retried. */
export async function deliver(id, attempt, { store, now }) {
  const event = await store.get(id);
  if (!event || event.status === 'delivered') return true; // redelivery of finished work is a no-op
  const failed = attempt <= SCENARIOS[event.scenario].failures;
  let status = 'delivered';
  let what = `attempt ${attempt}: delivered`;
  if (failed && attempt >= MAX_ATTEMPTS) {
    status = 'dead-lettered';
    what = `attempt ${attempt}: failed, moved to dead-letter queue`;
  } else if (failed) {
    status = 'retrying';
    what = `attempt ${attempt}: failed, retry in ${backoffSeconds(attempt)}s`;
  }
  await store.update(id, { status, attempts: attempt, entry: { at: now().toISOString(), what } });
  return !failed;
}
