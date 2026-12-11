import { randomUUID } from "node:crypto";

/**
 * Execute a periodic maintenance task under a short-lived distributed Redis NX lock
 * so Cloud Run multi-replica deployments do not storm shared R2/Redis simultaneously.
 */
export async function runWithLeaderLock({ redis = null, key, ttlMs = 60000, fn }) {
  if (typeof fn !== "function") return { ran: false, skipped: true };
  if (!redis?.isReady || typeof redis.set !== "function" || !key) {
    const result = await fn();
    return { ran: true, skipped: false, result };
  }

  const token = randomUUID();
  let acquired = false;
  try {
    const res = await redis.set(key, token, { NX: true, PX: Math.max(1000, Math.ceil(ttlMs)) });
    acquired = Boolean(res);
  } catch {
    // If Redis transiently fails, skip this periodic tick rather than causing a thundering herd.
    return { ran: false, skipped: true };
  }

  if (!acquired) {
    return { ran: false, skipped: true };
  }

  try {
    const result = await fn();
    return { ran: true, skipped: false, result };
  } finally {
    if (redis?.isReady) {
      if (typeof redis.eval === "function") {
        await redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          { keys: [key], arguments: [token] },
        ).catch(() => {});
      } else if (typeof redis.del === "function" && typeof redis.get === "function") {
        try {
          if (await redis.get(key) === token) await redis.del(key);
        } catch {}
      }
    }
  }
}

/**
 * Non-blocking Redis key enumeration via SCAN / scanIterator.
 * Falls back to redis.keys(pattern) only on lightweight in-memory test mocks.
 */
export async function scanRedisKeys(redis, pattern, count = 200) {
  if (!redis?.isReady) return [];
  const found = new Set();

  if (typeof redis.scanIterator === "function") {
    try {
      for await (const raw of redis.scanIterator({ MATCH: pattern, COUNT: count })) {
        if (Array.isArray(raw)) {
          for (const k of raw) if (typeof k === "string" && k) found.add(k);
        } else if (typeof raw === "string" && raw) {
          found.add(raw);
        }
      }
      return [...found];
    } catch {}
  }

  if (typeof redis.scan === "function") {
    let cursor = "0";
    try {
      do {
        const res = await redis.scan(cursor, { MATCH: pattern, COUNT: count });
        cursor = String(res?.cursor ?? "0");
        const keys = Array.isArray(res?.keys) ? res.keys : [];
        for (const k of keys) if (typeof k === "string" && k) found.add(k);
      } while (cursor !== "0");
      return [...found];
    } catch {}
  }

  if (typeof redis.keys === "function") {
    const keys = await redis.keys(pattern).catch(() => []);
    return Array.isArray(keys) ? keys : [];
  }

  return [];
}
