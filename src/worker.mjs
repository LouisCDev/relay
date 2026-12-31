// SQS consumer. A failed record is reported back so SQS redelivers it after the backoff delay.
import { backoffSeconds, deliver } from './core.mjs';
import { queue, store } from './aws.mjs';

export async function handler({ Records }) {
  const batchItemFailures = [];
  for (const record of Records) {
    const attempt = Number(record.attributes.ApproximateReceiveCount);
    const done = await deliver(record.body, attempt, { store, now: () => new Date() });
    if (!done) {
      await queue.delay(record.receiptHandle, backoffSeconds(attempt));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}
