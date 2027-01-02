// Public HTTP API behind a Lambda function URL. CORS is handled by the function URL.
import { accept, parseRequest } from './core.mjs';
import { queue, store } from './aws.mjs';
import { createLimiter, visitorId } from './limit.mjs';

// Status polling is one request every 2 s per event, so 120 a minute leaves room for several at once
const allow = createLimiter({ limit: 120, windowMs: 60_000 });

const reply = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

export async function handler(event) {
  const method = event.requestContext.http.method;
  const visitor = visitorId(event.requestContext.http.sourceIp);
  if (!allow(visitor)) return reply(429, { error: 'Too many requests, slow down a little.' });
  if (method === 'GET') {
    const item = await store.get(String(event.queryStringParameters?.id ?? '').slice(0, 36).toLowerCase() || 'none');
    return item ? reply(200, { event: item }) : reply(404, { error: 'Not found' });
  }
  if (method !== 'POST') return reply(405, { error: 'Method not allowed' });
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body;
  if ((raw?.length ?? 0) > 200) return reply(413, { error: 'Body too large' });
  const request = parseRequest(raw);
  if (request.error) return reply(400, { error: request.error });
  const result = await accept(request, { store, queue, now: () => new Date(), visitor });
  return reply(result.status, result.body);
}
