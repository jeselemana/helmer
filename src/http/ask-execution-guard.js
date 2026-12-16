import { randomUUID } from "node:crypto";
import { hasVerifiedWorkspaceIdentity } from "../auth/workspace-identity.js";
import { requireAuth } from "./auth-middleware.js";

// Ask uses one writer per chat, including across browser tabs.
// Separate per-chat admission from the platform capacity threshold.
export function createAskExecutionGuard({
  redis = null,
  allowGuest = false,
  allowParallelChats = false,
  hasActiveJobForOwner = (_ownerId) => Boolean(false),
  ownerBusyPayload = null,
  maxConcurrent = Number.parseInt(process.env.ASK_MAX_CONCURRENT || "100", 10),
  matchesRequest = req => req.method === "POST" && req.path === "/",
} = {}) {
  const activeOwners = new Map();
  const releasingTargets = new Map();
  let activeCount = 0;
  const capacity = Number.isSafeInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : 100;
  return async (req, res, next) => {
    if (!matchesRequest(req)) return next();
    if (!hasVerifiedWorkspaceIdentity(req.auth?.user) && !(allowGuest && !req.user && req.ownerId?.startsWith("guest_"))) return requireAuth(req, res, next);

    const shared = allowParallelChats && redis?.isReady && req.user && req.body?.mode !== "research";
    const rawChatId = req.body?.chatId;
    const chatId = typeof rawChatId === "string" && /^[0-9a-f-]{36}$/i.test(rawChatId) ? rawChatId.toLowerCase() : null;
    const earlyReleaseKey = shared
      ? (chatId ? `helmer:ask-lock:${req.ownerId}:chat:${chatId}` : `${req.ownerId}:shared`)
      : `helmer:ask-lock:${req.ownerId}`;
    const pendingRelease = releasingTargets.get(earlyReleaseKey);
    if (pendingRelease && !req.aborted && !res.destroyed) {
      await Promise.race([pendingRelease, new Promise((resolve) => setTimeout(resolve, 300))]);
    }
    const target = shared ? chatId || Symbol("new chat") : null;
    const active = activeOwners.get(req.ownerId) || new Set();
    if (hasActiveJobForOwner(req.ownerId) || active.has(null) ||
        (shared ? active.has(target) : active.size > 0)) {
      const busyBody = typeof ownerBusyPayload === "function" ? ownerBusyPayload(req) : ownerBusyPayload;
      return res.status(429).json(busyBody || {
        error: "Hazırda başqa tapşırıq icra olunur. Bir az sonra yenidən cəhd edin.",
        code: "EXECUTION_BUSY",
        retryable: true,
      });
    }

    // 2. Platform-wide safety backpressure ceiling (default: 100 concurrent tenants)
    if (activeCount >= capacity) {
      return res.status(429).json({
        error: "Server hazırda yüksək yüklənmə altındadır. Bir az sonra yenidən cəhd edin.",
        code: "EXECUTION_BUSY",
        retryable: true,
      });
    }

    if (process.env.NODE_ENV === 'production' && (process.env.REDIS_URL || process.env.REQUIRE_REDIS === 'true') && !redis?.isReady) return res.status(503).json({ code: 'EXECUTION_UNAVAILABLE' });
    const key = shared ? (chatId ? `helmer:ask-lock:${req.ownerId}:chat:${chatId}` : null) : `helmer:ask-lock:${req.ownerId}`;
    const platformSlotsKey = "helmer:ask:platform-slots";
    const token = randomUUID();
    active.add(target);
    activeOwners.set(req.ownerId, active);
    activeCount++;

    let locked = false;
    let platformSlotAcquired = false;
    let heartbeat;
    let releasePromise = null;
    let detached = false;
    const releaseTrackKey = key || `${req.ownerId}:shared`;

    const onSignalAbort = () => {
      if (!detached && (req.aborted || res.destroyed || res.writableEnded)) {
        void release();
      }
    };

    const onHttpClose = () => {
      if (!detached) void release();
    };

    const release = () => {
      if (releasePromise) return releasePromise;
      clearInterval(heartbeat);
      req.removeListener?.("aborted", onHttpClose);
      req.securityContext?.signal?.removeEventListener?.("abort", onSignalAbort);
      res.removeListener?.("finish", onHttpClose);
      res.removeListener?.("close", onHttpClose);
      active.delete(target);
      if (!active.size) activeOwners.delete(req.ownerId);
      activeCount--;
      const cleanup = (async () => {
        if (platformSlotAcquired && redis?.isReady) {
          await redis.zRem?.(platformSlotsKey, token).catch(() => {});
        }
        if (locked && redis?.isReady) {
          await redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            { keys: [key], arguments: [token] },
          ).catch(() => {});
        }
      })().finally(() => {
        if (releasingTargets.get(releaseTrackKey) === releasePromise) {
          releasingTargets.delete(releaseTrackKey);
        }
      });
      releasePromise = cleanup;
      releasingTargets.set(releaseTrackKey, releasePromise);
      return releasePromise;
    };

    try {
      const supportsAtomicLua = Boolean(
        redis?.isReady &&
        key &&
        typeof redis.eval === "function" &&
        typeof redis.zRem === "function" &&
        (typeof redis.sendCommand === "function" || redis.supportsAtomicLua === true)
      );
      if (supportsAtomicLua) {
        const acquireCombined = () => {
          const now = Date.now();
          return redis.eval(
            "redis.call('zremrangebyscore', KEYS[1], '-inf', ARGV[1]); if redis.call('zcard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end; if redis.call('set', KEYS[2], ARGV[4], 'NX', 'PX', 240000) == false then return -1 end; redis.call('zadd', KEYS[1], ARGV[3], ARGV[4]); redis.call('pexpire', KEYS[1], 300000); return 1",
            { keys: [platformSlotsKey, key], arguments: [String(now), String(capacity), String(now + 240000), token] },
          );
        };
        let combined = await acquireCombined();
        if (combined === -1 && !req.aborted && !res.destroyed) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          if (!req.aborted && !res.destroyed) {
            combined = await acquireCombined();
          }
        }
        if (combined === 0) {
          await release();
          return res.status(429).json({
            error: "Server hazırda yüksək yüklənmə altındadır. Bir az sonra yenidən cəhd edin.",
            code: "EXECUTION_BUSY",
            retryable: true,
          });
        }
        if (combined !== 1) {
          await release();
          return res.status(429).json({
            error: "Başqa tapşırığın bitməsini gözləyin.",
            code: "EXECUTION_BUSY",
            retryable: true,
          });
        }
        platformSlotAcquired = true;
        locked = true;
      } else {
        if (redis?.isReady && typeof redis.eval === "function" && typeof redis.zRem === "function") {
          const now = Date.now();
          const admitted = await redis.eval(
            "redis.call('zremrangebyscore', KEYS[1], '-inf', ARGV[1]); if redis.call('zcard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end; redis.call('zadd', KEYS[1], ARGV[3], ARGV[4]); redis.call('pexpire', KEYS[1], 300000); return 1",
            { keys: [platformSlotsKey], arguments: [String(now), String(capacity), String(now + 240000), token] },
          );
          if (admitted !== 1) {
            await release();
            return res.status(429).json({
              error: "Server hazırda yüksək yüklənmə altındadır. Bir az sonra yenidən cəhd edin.",
              code: "EXECUTION_BUSY",
              retryable: true,
            });
          }
          platformSlotAcquired = true;
        }
        if (key && redis?.isReady) {
          locked = await redis.set(key, token, { NX: true, PX: 240000 });
          if (!locked && !req.aborted && !res.destroyed) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            if (!req.aborted && !res.destroyed) {
              locked = await redis.set(key, token, { NX: true, PX: 240000 });
            }
          }
          if (!locked) {
            await release();
            return res.status(429).json({
              error: "Başqa tapşırığın bitməsini gözləyin.",
              code: "EXECUTION_BUSY",
              retryable: true,
            });
          }
        }
      }
      if (locked || platformSlotAcquired) {
        heartbeat = setInterval(async () => {
          try {
            if (locked) {
              const owned = await redis.eval("if redis.call('get',KEYS[1]) ~= ARGV[1] then return 0 end; return redis.call('pexpire',KEYS[1],240000)", { keys: [key], arguments: [token] });
              if (!owned) req.securityContext?.controller?.abort(Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST', status: 503 }));
            }
            if (platformSlotAcquired && typeof redis.eval === "function") {
              const now = Date.now();
              await redis.eval(
                "local expiry = redis.call('zscore', KEYS[1], ARGV[1]); if not expiry or tonumber(expiry) <= tonumber(ARGV[2]) then return 0 end; redis.call('zadd', KEYS[1], ARGV[3], ARGV[1]); redis.call('pexpire', KEYS[1], 300000); return 1",
                { keys: [platformSlotsKey], arguments: [token, String(now), String(now + 240000)] },
              );
            }
          } catch { req.securityContext?.controller?.abort(Object.assign(new Error('Execution lease unavailable'), { code: 'EXECUTION_UNAVAILABLE', status: 503 })); }
        }, 30000); heartbeat.unref();
      }
      req.detachAskExecutionGuard = () => {
        detached = true;
        return release;
      };
      req.once?.("aborted", onHttpClose);
      req.securityContext?.signal?.addEventListener?.("abort", onSignalAbort, { once: true });
      res.once("finish", onHttpClose);
      res.once("close", onHttpClose);
      if (req.aborted || res.destroyed || res.writableEnded) return release();
      return next();
    } catch {
      await release();
      return res.status(503).json({
        error: "Tapşırığı başlatmaq mümkün olmadı.",
        code: "EXECUTION_UNAVAILABLE",
        retryable: true,
      });
    }
  };
}
