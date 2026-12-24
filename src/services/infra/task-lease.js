import { createHash, randomUUID } from "node:crypto";

const LUA_RENEW_TASK_LEASE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], tonumber(ARGV[2])) else return 0 end";
const LUA_RELEASE_TASK_LEASE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const memoryLeases = new Map();

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function sanitizeKeyPart(value) {
  return String(value || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);
}

export function isRedisSetAcquired(res) {
  return res === "OK" || res === true || res === 1 || res === "1";
}

export function isRedisTruthyOne(res) {
  return res === 1 || res === "1" || res === true;
}

export function buildTaskLeaseKey(scope, ownerId, resourceId) {
  return `helmer:task-lease:${sanitizeKeyPart(scope)}:${sha256(ownerId)}:${sanitizeKeyPart(resourceId)}`;
}

export async function acquireTaskLease({
  redis = null,
  scope,
  ownerId,
  resourceId,
  ttlSeconds = 75,
  attemptId = randomUUID(),
} = {}) {
  if (!scope || !ownerId || !resourceId) {
    throw Object.assign(new Error("scope, ownerId and resourceId are required for task lease"), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  const safeTtl = Math.max(5, Math.min(600, Math.floor(Number(ttlSeconds) || 75)));
  const key = buildTaskLeaseKey(scope, ownerId, resourceId);
  const leaseController = new AbortController();

  const useRedis = Boolean(redis);
  if (useRedis && !redis.isReady) {
    throw Object.assign(new Error("Redis unavailable for task lease"), {
      code: "EXECUTION_UNAVAILABLE",
      status: 503,
      transient: true,
    });
  }

  let acquired = false;
  if (useRedis) {
    const res = await redis.set(key, attemptId, { NX: true, EX: safeTtl });
    acquired = isRedisSetAcquired(res);
  } else {
    const now = Date.now();
    const existing = memoryLeases.get(key);
    if (!existing || existing.expiresAt <= now) {
      memoryLeases.set(key, { attemptId, expiresAt: now + safeTtl * 1000 });
      acquired = true;
    }
  }

  if (!acquired) {
    return { acquired: false, key, attemptId };
  }

  let released = false;
  let renewing = false;

  const isOwned = async () => {
    if (released) return false;
    if (useRedis) {
      if (!redis.isReady) return false;
      try {
        return (await redis.get(key)) === attemptId;
      } catch {
        return false;
      }
    }
    const existing = memoryLeases.get(key);
    return Boolean(existing && existing.attemptId === attemptId && existing.expiresAt > Date.now());
  };

  const renew = async () => {
    if (released) return false;
    if (useRedis) {
      if (!redis.isReady) return false;
      if (typeof redis.eval === "function") {
        const res = await redis.eval(LUA_RENEW_TASK_LEASE, {
          keys: [key],
          arguments: [attemptId, String(safeTtl)],
        });
        return isRedisTruthyOne(res);
      }
      // Fallback strictly for minimal test mocks without eval support.
      const current = await redis.get(key);
      if (current !== attemptId) return false;
      if (typeof redis.expire === "function") {
        await redis.expire(key, safeTtl);
      }
      return true;
    }
    const existing = memoryLeases.get(key);
    if (!existing || existing.attemptId !== attemptId || existing.expiresAt <= Date.now()) {
      return false;
    }
    existing.expiresAt = Date.now() + safeTtl * 1000;
    return true;
  };

  const release = async () => {
    if (released) return false;
    released = true;
    clearInterval(heartbeat);
    if (useRedis) {
      if (!redis.isReady) return false;
      try {
        if (typeof redis.eval === "function") {
          const res = await redis.eval(LUA_RELEASE_TASK_LEASE, {
            keys: [key],
            arguments: [attemptId],
          });
          return isRedisTruthyOne(res);
        }
        const current = await redis.get(key);
        if (current !== attemptId) return false;
        await redis.del?.(key);
        return true;
      } catch {
        return false;
      }
    }
    const existing = memoryLeases.get(key);
    if (existing && existing.attemptId === attemptId) {
      memoryLeases.delete(key);
      return true;
    }
    return false;
  };

  const heartbeatIntervalMs = Math.max(1000, Math.floor((safeTtl * 1000) / 3));
  const heartbeat = setInterval(async () => {
    if (released || renewing || leaseController.signal.aborted) return;
    renewing = true;
    try {
      const ok = await renew();
      if (!ok) {
        leaseController.abort(
          Object.assign(new Error("Task lease lost"), {
            code: "TASK_LEASE_LOST",
            transient: true,
            status: 503,
          }),
        );
      }
    } catch {
      leaseController.abort(
        Object.assign(new Error("Task lease renewal failed"), {
          code: "TASK_LEASE_LOST",
          transient: true,
          status: 503,
        }),
      );
    } finally {
      renewing = false;
    }
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  return {
    acquired: true,
    key,
    attemptId,
    ttlSeconds: safeTtl,
    signal: leaseController.signal,
    isOwned,
    renew,
    release,
  };
}
