import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { TenantLockManager } from "../repositories/tenant-lock.js";
import { writeJsonAtomically } from "../repositories/atomic-json-store.js";
import { isR2Configured, readTenantObject, writeTenantObject } from "./r2-storage.js";

function requireReadyRedis(redis, requireRedisAuthority) {
  if (requireRedisAuthority && redis && !redis.isReady) {
    throw Object.assign(new Error("Execution state is unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
  }
}

export async function readExecutionStatus({ ownerId, idempotencyKey, operation, redis = undefined, locksDir = undefined, storage = undefined, requireRedisAuthority = undefined }) {
  requireReadyRedis(redis, requireRedisAuthority);
  const identifier = `${ownerId}:${operation}:${idempotencyKey}`;
  const safeId = createHash("sha256").update(identifier).digest("hex");
  if (redis?.isReady) {
    const [encoded, token] = await Promise.all([
      redis.get(`marketify:result:strat:${safeId}`),
      redis.get(`marketify:lock:strat:${identifier}`),
    ]);
    const result = encoded ? JSON.parse(encoded) : null;
    return { result: result?.expiresAt > Date.now() ? result : null, running: Boolean(token) };
  }
  const cloud = storage || (isR2Configured() ? { read: readTenantObject } : null);
  if (cloud) {
    const { record } = await cloud.read(`strategy-locks-v1/${safeId}.json`, { force: true });
    return {
      result: record?.result?.expiresAt > Date.now() ? record.result : null,
      running: Boolean(record?.token && record.expiresAt > Date.now()),
    };
  }
  const baseDir = locksDir || path.join(process.cwd(), "data", ".strategy-locks");
  const optional = promise => promise.catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const [encoded, markers] = await Promise.all([
    optional(fs.readFile(path.join(baseDir, `${safeId}.result.json`), "utf8")),
    optional(fs.readdir(path.join(baseDir, ".tenant-locks", `${safeId}.lock`))),
  ]);
  const result = encoded ? JSON.parse(encoded) : null;
  return { result: result?.expiresAt > Date.now() ? result : null, running: Boolean(markers?.length) };
}

// A lease must renew while work is running, and cancellation must propagate if it is lost.
export async function acquireIdempotencyLock({ ownerId, idempotencyKey, operation, redis = undefined, locksDir = undefined, timeoutMs = 120000, storage = undefined, requireRedisAuthority = undefined }) {
  requireReadyRedis(redis, requireRedisAuthority);
  const token = randomUUID();
  const identifier = `${ownerId}:${operation}:${idempotencyKey}`;
  const controller = new AbortController();
  /** @type {(() => Promise<boolean | number>) | undefined} */
  let renewBackend;
  let releaseBackend, readResult, saveResult;
  const resultTtl = 15 * 60 * 1000;
  const safeId = createHash("sha256").update(identifier).digest("hex");
  const loseLease = () => {
    const error = Object.assign(new Error("Execution lock was lost."), {
      code: "EXECUTION_LOCK_LOST",
      status: 503,
    });
    controller.abort(error);
  };

  if (redis?.isReady) {
    const key = `marketify:lock:strat:${identifier}`;
    if (!await redis.set(key, token, { NX: true, PX: timeoutMs })) return null;
    renewBackend = () => redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
      { keys: [key], arguments: [token, String(timeoutMs)] },
    );
    releaseBackend = () => redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      { keys: [key], arguments: [token] },
    );
    const resultKey = `marketify:result:strat:${safeId}`;
    readResult = async () => {
      const raw = await redis.get(resultKey);
      return raw ? JSON.parse(raw) : null;
    };
    saveResult = async value => {
      const payload = JSON.stringify({ ...value, ownerToken: token, expiresAt: Date.now() + resultTtl });
      const ok = await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[2], ARGV[2], 'PX', ARGV[3]); return 1 else return 0 end",
        { keys: [key, resultKey], arguments: [token, payload, String(resultTtl)] },
      );
      if (!ok) {
        loseLease();
        controller.signal.throwIfAborted();
      }
    };
  } else {
    const cloud = storage || (isR2Configured() ? { read: readTenantObject, write: writeTenantObject } : null);
    if (cloud) {
      // Store both lease state and replay result in ONE object so single-object R2 ETag CAS is atomic.
      const key = `strategy-locks-v1/${safeId}.json`;
      const current = await cloud.read(key, { force: true });
      if (current.record?.token && current.record.expiresAt > Date.now()) return null;
      const existingResult = current.record?.result?.expiresAt > Date.now() ? current.record.result : undefined;
      if (!await cloud.write(key, { token, expiresAt: Date.now() + timeoutMs, ...(existingResult ? { result: existingResult } : {}) }, current.etag)) {
        return null;
      }
      renewBackend = async () => {
        const fresh = await cloud.read(key, { force: true });
        if (fresh.record?.token !== token || fresh.record.expiresAt <= Date.now()) return false;
        const freshResult = fresh.record?.result?.expiresAt > Date.now() ? fresh.record.result : undefined;
        return cloud.write(key, { token, expiresAt: Date.now() + timeoutMs, ...(freshResult ? { result: freshResult } : {}) }, fresh.etag);
      };
      releaseBackend = async () => {
        const fresh = await cloud.read(key, { force: true });
        if (fresh.record?.token === token) {
          const freshResult = fresh.record?.result?.expiresAt > Date.now() ? fresh.record.result : undefined;
          await cloud.write(key, { token: null, expiresAt: 0, ...(freshResult ? { result: freshResult } : {}) }, fresh.etag);
        }
      };
      readResult = async () => (await cloud.read(key, { force: true })).record?.result || null;
      saveResult = async value => {
        const fresh = await cloud.read(key, { force: true });
        if (fresh.record?.token !== token || fresh.record.expiresAt <= Date.now()) {
          loseLease();
          controller.signal.throwIfAborted();
        }
        const ok = await cloud.write(
          key,
          {
            token,
            expiresAt: fresh.record.expiresAt,
            result: { ...value, ownerToken: token, expiresAt: Date.now() + resultTtl },
          },
          fresh.etag
        );
        if (!ok) {
          loseLease();
          controller.signal.throwIfAborted();
        }
      };
    } else {
      const baseDir = locksDir || path.join(process.cwd(), "data", ".strategy-locks");
      const manager = new TenantLockManager(baseDir, { timeoutMs: 0, staleMs: timeoutMs });
      let lock;
      try { lock = await manager.acquire(safeId); }
      catch (error) { if (error.code === "STORAGE_BUSY") return null; throw error; }
      releaseBackend = lock.release;
      const resultPath = path.join(baseDir, `${safeId}.result.json`);
      readResult = async () => {
        try { return JSON.parse(await fs.readFile(resultPath, "utf8")); }
        catch (error) { if (error.code === "ENOENT") return null; throw error; }
      };
      saveResult = value => writeJsonAtomically(resultPath, { ...value, expiresAt: Date.now() + resultTtl });
    }
  }

  let renewal = Promise.resolve(), released = false, renewing = false;
  const renewLease = () => {
    if (renewing || released || controller.signal.aborted) return renewal;
    renewing = true;
    renewal = Promise.resolve().then(renewBackend).then(ok => {
      if (!ok) loseLease();
    }, loseLease).finally(() => { renewing = false; });
    return renewal;
  };
  const heartbeat = renewBackend ? setInterval(renewLease, Math.max(5, Math.floor(timeoutMs / 3))) : null;
  heartbeat?.unref();
  return {
    token,
    signal: controller.signal,
    assertOwned: async () => {
      if (released) loseLease();
      if (renewBackend) {
        if (renewing) await renewal;
        if (!controller.signal.aborted && !released) {
          const ok = await Promise.resolve().then(renewBackend).catch(() => false);
          if (!ok) loseLease();
        }
      }
      controller.signal.throwIfAborted();
    },
    readResult: async () => {
      const result = await readResult();
      return result?.expiresAt > Date.now() ? result : null;
    },
    saveResult: async value => {
      controller.signal.throwIfAborted();
      await saveResult(value);
      controller.signal.throwIfAborted();
    },
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      await renewal;
      await releaseBackend();
    },
  };
}
