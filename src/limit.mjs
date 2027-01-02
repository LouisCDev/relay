// Per-visitor request limit kept in the function's memory: free (no database write per request)
// and enough to blunt a flood from one address. Each warm instance counts separately, and the
// account's concurrency cap bounds how many instances there can be. Visitors are identified by
// a shortened SHA-256 of their IP, never the IP itself.
import { createHash } from 'node:crypto';

export const visitorId = (ip) => createHash('sha256').update(String(ip ?? 'unknown')).digest('hex').slice(0, 16);

export function createLimiter({ limit, windowMs, now = Date.now, maxKeys = 5000 }) {
  const hits = new Map(); // visitor -> { start, count }
  return function allow(visitor) {
    const t = now();
    let entry = hits.get(visitor);
    if (!entry || t - entry.start >= windowMs) {
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
        if (hits.size >= maxKeys) hits.clear(); // a flood of distinct addresses: start over rather than grow
      }
      entry = { start: t, count: 0 };
      hits.set(visitor, entry);
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}
