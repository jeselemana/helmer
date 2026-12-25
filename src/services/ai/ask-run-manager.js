import { ASK_RESPONSES_MODEL } from "./responses-config.js";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_CANCEL_TOMBSTONE_TTL_MS = 30 * 1000;
const MAX_PARTIAL_CONTENT_CHARS = 200_000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const ASK_CANCEL_CHANNEL = "helmer:ask:cancel:events";
const askEventsChannel = (runId) => `helmer:ask:events:${runId}`;

function hashIdempotencyKey(value) {
  if (!value || typeof value !== "string") return "";
  return createHash("sha256").update(value.trim()).digest("hex");
}

function sanitizeError(err) {
  if (!err || typeof err !== "object") return null;
  return {
    code: typeof err.code === "string" ? err.code.slice(0, 80) : "ASK_FAILED",
    message: typeof err.message === "string" ? err.message.slice(0, 500) : "Sorğunu tamamlamaq mümkün olmadı.",
    retryable: err.retryable !== false,
  };
}

function sanitizeRunMetadata(record) {
  if (!record || typeof record !== "object") return null;
  return {
    runId: record.runId,
    chatId: record.chatId || null,
    status: record.status || "running",
    stage: record.stage || record.status || "running",
    statusText: typeof record.statusText === "string" ? record.statusText : "",
    model: record.model || ASK_RESPONSES_MODEL,
    thinkingLevel: typeof record.thinkingLevel === "string" ? record.thinkingLevel : null,
    promptPreview: typeof record.promptPreview === "string" ? record.promptPreview : "",
    partialContent: typeof record.partialContent === "string" ? record.partialContent : "",
    sequence: Number.isInteger(record.sequence) ? record.sequence : 0,
    dispatchState: record.dispatchState || "pre_dispatch",
    dispatchUncertain: Boolean(record.dispatchUncertain),
    startedAt: record.startedAt,
    updatedAt: record.updatedAt || record.startedAt,
    completedAt: record.completedAt || null,
    chatRevision: Number.isInteger(record.chatRevision) ? record.chatRevision : null,
    error: sanitizeError(record.error),
  };
}

function serializeRunRecord(record) {
  return JSON.stringify({
    runId: record.runId,
    ownerId: record.ownerId,
    chatId: record.chatId || null,
    status: record.status || "running",
    stage: record.stage || record.status || "running",
    statusText: typeof record.statusText === "string" ? record.statusText.slice(0, 500) : "",
    model: record.model || ASK_RESPONSES_MODEL,
    thinkingLevel: typeof record.thinkingLevel === "string" ? record.thinkingLevel : null,
    promptPreview: typeof record.promptPreview === "string" ? record.promptPreview : "",
    partialContent: typeof record.partialContent === "string"
      ? record.partialContent.slice(0, MAX_PARTIAL_CONTENT_CHARS)
      : "",
    sequence: Number.isInteger(record.sequence) ? record.sequence : 0,
    dispatchState: record.dispatchState || "pre_dispatch",
    dispatchMode: record.dispatchMode || null,
    activeAttemptId: record.activeAttemptId || null,
    dispatchUncertain: Boolean(record.dispatchUncertain),
    startedAt: record.startedAt,
    updatedAt: record.updatedAt || record.startedAt,
    completedAt: record.completedAt || null,
    chatRevision: Number.isInteger(record.chatRevision) ? record.chatRevision : null,
    error: sanitizeError(record.error),
    workerInstanceId: record.workerInstanceId || null,
  });
}

const ACTIVE_LIST_STATUSES = new Set(["queued", "retry_pending", "running"]);

async function awaitPublishWithTimeout(promise, timeoutMs = 1500) {
  if (!promise) return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function safeRedisSet(redis, key, value, ttlSeconds) {
  if (!redis?.isReady || typeof redis.set !== "function") return;
  try {
    await redis.set(key, value, { EX: Math.max(10, Math.ceil(ttlSeconds)) });
  } catch {
    // Non-fatal: in-process tracking still handles the active replica
  }
}

async function safeRedisGet(redis, key) {
  if (!redis?.isReady || typeof redis.get !== "function") return null;
  try {
    return await redis.get(key);
  } catch {
    return null;
  }
}

async function safeRedisDel(redis, key) {
  if (!redis?.isReady || !key || typeof redis.del !== "function") return;
  try {
    await redis.del(key);
  } catch {}
}

async function safeRedisDelIfEqual(redis, key, expectedValue) {
  if (!redis?.isReady || !key || expectedValue === undefined || expectedValue === null) return;
  try {
    if (typeof redis.eval === "function") {
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        { keys: [key], arguments: [expectedValue] }
      );
      return;
    }
    if (typeof redis.del === "function" && typeof redis.get === "function") {
      const current = await redis.get(key);
      if (current === expectedValue) await redis.del(key);
    }
  } catch {
    // Best-effort cleanup; TTL bounds lifetime
  }
}

export function createAskRunManager({
  redis = null,
  pubsubHub = null,
  cancelPollIntervalMs = 500,
  snapshotFlushIntervalMs = 250,
  terminalTtlSeconds = 900,
  workerInstanceId = process.env.K_REVISION ? `${process.env.K_REVISION}:${randomUUID().slice(0, 8)}` : randomUUID().slice(0, 12),
} = {}) {
  const runsById = new Map();
  const recentCancels = new Map(); // key -> { ts: number, expiresAt: number }
  const recentTerminalByChat = new Map(); // `${ownerId}:${chatId}` -> { record, expiresAt }
  const recentTerminalById = new Map(); // `${ownerId}:${runId}` -> { record, expiresAt }
  const externalListeners = new Map(); // runId -> Set<{ ownerId, listener }>
  let cancelHubUnsub = null;
  let cancelHubPromise = null;
  let disposed = false;

  const activeRunKey = (ownerId, runId) => `helmer:ask:run:${ownerId}:${runId.toLowerCase()}`;
  const activeChatKey = (ownerId, chatId) => `helmer:ask:active-chat:${ownerId}:${chatId.toLowerCase()}`;
  const chatTerminalKey = (ownerId, chatId) => `helmer:ask:chat-terminal:${ownerId}:${chatId.toLowerCase()}`;
  const latestRunKey = (ownerId) => `helmer:ask:latest-run:${ownerId}`;
  const cancelRunKey = (ownerId, runId) => `helmer:ask:cancel:${ownerId}:${runId.toLowerCase()}`;
  const cancelChatKey = (ownerId, chatId) => `helmer:ask:cancel-chat:${ownerId}:${chatId.toLowerCase()}`;
  const cancelIdemKey = (ownerId, idemHash) => `helmer:ask:cancel-idem:${ownerId}:${idemHash}`;

  const pruneLocalCaches = (now = Date.now()) => {
    for (const [k, entry] of recentCancels.entries()) {
      if (!entry || entry.expiresAt <= now) recentCancels.delete(k);
    }
    for (const [k, entry] of recentTerminalByChat.entries()) {
      if (!entry || entry.expiresAt <= now) recentTerminalByChat.delete(k);
    }
    for (const [k, entry] of recentTerminalById.entries()) {
      if (!entry || entry.expiresAt <= now) recentTerminalById.delete(k);
    }
  };

  const recordLocalCancel = (key, ts = Date.now()) => {
    pruneLocalCaches(ts);
    recentCancels.set(key, { ts, expiresAt: ts + LOCAL_CANCEL_TOMBSTONE_TTL_MS });
  };

  const rememberLocalTerminal = (ownerId, record) => {
    const expiresAt = Date.now() + terminalTtlSeconds * 1000;
    recentTerminalById.set(`${ownerId}:${record.runId.toLowerCase()}`, { record, expiresAt });
    if (record.chatId) {
      recentTerminalByChat.set(`${ownerId}:${record.chatId.toLowerCase()}`, { record, expiresAt });
    }
    if (recentTerminalById.size > 512) {
      const oldest = recentTerminalById.keys().next().value;
      if (oldest) recentTerminalById.delete(oldest);
    }
    if (recentTerminalByChat.size > 512) {
      const oldest = recentTerminalByChat.keys().next().value;
      if (oldest) recentTerminalByChat.delete(oldest);
    }
  };

  const triggerMatchingLocalCancels = (ownerId, { runId = null, chatId = null, idemHash = "", allForOwner = false } = {}) => {
    const normRunId = runId && UUID_RE.test(runId) ? runId.toLowerCase() : null;
    const normChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
    const matched = [];
    for (const entry of runsById.values()) {
      if (entry.ownerId !== ownerId) continue;
      const matches = allForOwner ||
        (normRunId && entry.runId.toLowerCase() === normRunId) ||
        (normChatId && entry.chatId && entry.chatId.toLowerCase() === normChatId) ||
        (idemHash && entry.idemHash && entry.idemHash === idemHash);
      if (matches) matched.push(entry);
    }
    for (const entry of matched) {
      entry.onCancel?.(null);
    }
    return matched;
  };

  const ensureCancelHubSubscription = () => {
    if (disposed || cancelHubUnsub || cancelHubPromise || !pubsubHub?.isSupported?.()) return;
    cancelHubPromise = pubsubHub.subscribe(ASK_CANCEL_CHANNEL, (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (!msg?.ownerId) return;
        const cancelTs = Number(msg.ts) || Date.now();
        if (msg.runId) recordLocalCancel(cancelRunKey(msg.ownerId, msg.runId), cancelTs);
        if (msg.chatId && !msg.runId && !msg.idemHash) recordLocalCancel(cancelChatKey(msg.ownerId, msg.chatId), cancelTs);
        if (msg.idemHash) recordLocalCancel(cancelIdemKey(msg.ownerId, msg.idemHash), cancelTs);
        triggerMatchingLocalCancels(msg.ownerId, msg);
      } catch {}
    }).then((unsub) => {
      cancelHubUnsub = unsub;
    }).catch(() => {}).finally(() => {
      cancelHubPromise = null;
    });
  };

  const hasCancelSignal = async ({ ownerId, runId, chatId, idemHash, requestStartedAt }) => {
    const now = Date.now();
    pruneLocalCaches(now);

    const runCancelKey = runId ? cancelRunKey(ownerId, runId) : null;
    const idemCancelKey = idemHash ? cancelIdemKey(ownerId, idemHash) : null;
    const chatCancelKey = chatId ? cancelChatKey(ownerId, chatId) : null;

    if (runCancelKey && recentCancels.has(runCancelKey)) return true;
    if (idemCancelKey && recentCancels.has(idemCancelKey)) return true;
    if (chatCancelKey) {
      const chatEntry = recentCancels.get(chatCancelKey);
      if (chatEntry && chatEntry.ts >= requestStartedAt) return true;
    }

    if (!redis?.isReady) return false;

    const checks = [];
    if (runCancelKey) checks.push({ type: "exact", promise: safeRedisGet(redis, runCancelKey) });
    if (idemCancelKey) checks.push({ type: "exact", promise: safeRedisGet(redis, idemCancelKey) });
    if (chatCancelKey) checks.push({ type: "ts", promise: safeRedisGet(redis, chatCancelKey) });
    if (!checks.length) return false;

    const results = await Promise.all(checks.map((c) => c.promise));
    for (let i = 0; i < checks.length; i += 1) {
      const raw = results[i];
      if (!raw) continue;
      if (checks[i].type === "exact") return true;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && Number(parsed.ts) >= requestStartedAt) return true;
      } catch {
        // Ignore stale or malformed marker
      }
    }
    return false;
  };

  return {
    async registerQueuedRun({
      runId,
      ownerId,
      chatId = null,
      idempotencyKey = "",
      prompt = "",
      model = ASK_RESPONSES_MODEL,
      thinkingLevel = null,
      requestTimeoutMs = 180000,
      requestStartedAt = Date.now(),
    }) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) {
        throw Object.assign(new Error("Invalid run registration"), { code: "VALIDATION_ERROR", status: 400 });
      }
      const normalizedRunId = runId.toLowerCase();
      const normalizedChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
      const idemHash = hashIdempotencyKey(idempotencyKey);
      const runCancel = cancelRunKey(ownerId, normalizedRunId);
      const idemCancel = idemHash ? cancelIdemKey(ownerId, idemHash) : null;
      const chatCancel = normalizedChatId ? cancelChatKey(ownerId, normalizedChatId) : null;
      const supportsAtomicLua = Boolean(
        redis?.isReady &&
        typeof redis.eval === "function" &&
        (typeof redis.sendCommand === "function" || redis.supportsAtomicLua === true)
      );

      let localCancelled = Boolean(recentCancels.has(runCancel) || (idemCancel && recentCancels.has(idemCancel)));
      if (!localCancelled && chatCancel) {
        const chatEntry = recentCancels.get(chatCancel);
        if (chatEntry && chatEntry.ts >= requestStartedAt) localCancelled = true;
      }
      if (localCancelled) {
        return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true };
      }

      const effectiveTtl = Math.max(60, Math.ceil((Number(requestTimeoutMs) || 180000) / 1000) + 180);
      const startedIso = new Date(requestStartedAt).toISOString();
      const record = {
        runId: normalizedRunId,
        ownerId,
        chatId: normalizedChatId,
        status: "queued",
        stage: "queued",
        statusText: "",
        model: String(model || ASK_RESPONSES_MODEL).slice(0, 100),
        thinkingLevel: typeof thinkingLevel === "string" ? thinkingLevel.slice(0, 20) : null,
        promptPreview: String(prompt || "").trim().slice(0, 2000),
        partialContent: "",
        sequence: 0,
        dispatchState: "pre_dispatch",
        dispatchMode: "cloud_tasks",
        activeAttemptId: null,
        dispatchUncertain: false,
        startedAt: startedIso,
        updatedAt: startedIso,
        completedAt: null,
        chatRevision: null,
        error: null,
        workerInstanceId,
      };
      const serialized = serializeRunRecord(record);

      if (supportsAtomicLua) {
        const keys = [
          runCancel,
          idemCancel || "",
          chatCancel || "",
          activeRunKey(ownerId, normalizedRunId),
          latestRunKey(ownerId),
          ...(normalizedChatId ? [activeChatKey(ownerId, normalizedChatId)] : []),
        ];
        const registered = await redis.eval(`
          if redis.call('get', KEYS[1]) then return 0 end
          if KEYS[2] ~= '' and redis.call('get', KEYS[2]) then return 0 end
          if KEYS[3] ~= '' then
            local raw = redis.call('get', KEYS[3])
            if raw then
              local ts = tonumber(string.match(raw, '"ts"%s*:%s*(%d+)'))
              if ts and ts >= tonumber(ARGV[1]) then return 0 end
            end
          end
          redis.call('set', KEYS[4], ARGV[2], 'EX', tonumber(ARGV[3]))
          redis.call('set', KEYS[5], ARGV[2], 'EX', tonumber(ARGV[3]))
          if KEYS[6] then
            redis.call('set', KEYS[6], ARGV[2], 'EX', tonumber(ARGV[3]))
          end
          return 1
        `, {
          keys,
          arguments: [String(requestStartedAt), serialized, String(effectiveTtl)],
        });
        if (registered === 0) {
          return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true };
        }
      } else {
        if (await hasCancelSignal({
          ownerId,
          runId: normalizedRunId,
          chatId: normalizedChatId,
          idemHash,
          requestStartedAt,
        })) {
          return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true };
        }
        const writes = [
          safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), serialized, effectiveTtl),
          safeRedisSet(redis, latestRunKey(ownerId), serialized, effectiveTtl),
        ];
        if (normalizedChatId) {
          writes.push(safeRedisSet(redis, activeChatKey(ownerId, normalizedChatId), serialized, effectiveTtl));
        }
        await Promise.all(writes);
      }

      if (normalizedChatId) {
        recentTerminalByChat.delete(`${ownerId}:${normalizedChatId}`);
        await awaitPublishWithTimeout(safeRedisDel(redis, chatTerminalKey(ownerId, normalizedChatId)), 1500);
      }
      return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: false };
    },

    async clearQueuedRun({ ownerId, runId, chatId = null } = {}) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) return;
      const normalizedRunId = runId.toLowerCase();
      const normalizedChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
      const raw = await safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId));
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.ownerId !== ownerId || parsed?.status !== "queued") return;
      } catch {
        return;
      }
      const deletes = [
        safeRedisDelIfEqual(redis, activeRunKey(ownerId, normalizedRunId), raw),
        safeRedisDelIfEqual(redis, latestRunKey(ownerId), raw),
      ];
      if (normalizedChatId) {
        deletes.push(safeRedisDelIfEqual(redis, activeChatKey(ownerId, normalizedChatId), raw));
      }
      await awaitPublishWithTimeout(Promise.all(deletes), 1500);
      externalListeners.delete(normalizedRunId);
    },

    async isRunCancelled({ ownerId, runId = null, chatId = null, idempotencyKey = "", requestStartedAt = 0 } = {}) {
      if (!ownerId) return false;
      return hasCancelSignal({
        ownerId,
        runId: runId && UUID_RE.test(runId) ? runId.toLowerCase() : null,
        chatId: chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null,
        idemHash: hashIdempotencyKey(idempotencyKey),
        requestStartedAt: Number(requestStartedAt) || 0,
      });
    },

    async markRetryPending({ ownerId, runId, chatId = null, expectedAttemptId = null, reasonCode = null, ttlSeconds = 900 } = {}) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) return false;
      const normalizedRunId = runId.toLowerCase();
      const normalizedChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
      const raw = await safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId));
      if (!raw) return false;
      let current;
      try {
        current = JSON.parse(raw);
      } catch {
        return false;
      }
      if (!current || current.ownerId !== ownerId || TERMINAL_STATUSES.has(current.status)) {
        return false;
      }
      if (current.activeAttemptId && expectedAttemptId && current.activeAttemptId !== expectedAttemptId) {
        return false;
      }
      const next = {
        ...current,
        status: "retry_pending",
        stage: "retry_pending",
        statusText: "",
        dispatchState: "pre_dispatch",
        dispatchMode: current.dispatchMode || "cloud_tasks",
        activeAttemptId: null,
        error: reasonCode ? sanitizeError({ code: reasonCode, message: "Sorğu yenidən cəhd edilir.", retryable: true }) : null,
        updatedAt: new Date().toISOString(),
        sequence: (Number.isInteger(current.sequence) ? current.sequence : 0) + 1,
      };
      const serialized = serializeRunRecord(next);
      const effectiveTtl = Math.max(60, Math.ceil(Number(ttlSeconds) || 900));
      const writes = [
        safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), serialized, effectiveTtl),
        safeRedisSet(redis, latestRunKey(ownerId), serialized, effectiveTtl),
      ];
      if (normalizedChatId || next.chatId) {
        writes.push(safeRedisSet(redis, activeChatKey(ownerId, normalizedChatId || next.chatId), serialized, effectiveTtl));
      }
      await awaitPublishWithTimeout(Promise.all(writes), 1500);
      return true;
    },

    async markTerminalExternal({
      ownerId,
      runId,
      chatId = null,
      status = "stopped",
      stage = status,
      code = "ASK_INTERRUPTED",
      message = "Sorğunu tamamlamaq mümkün olmadı.",
      retryable = true,
      dispatchUncertain = false,
      expectedAttemptId = null,
    } = {}) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) return false;
      const normalizedRunId = runId.toLowerCase();
      const raw = await safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId));
      let current = null;
      if (raw) {
        try {
          current = JSON.parse(raw);
        } catch {
          current = null;
        }
      }
      if (current && current.ownerId !== ownerId) return false;
      if (current && TERMINAL_STATUSES.has(current.status)) return false;
      if (current?.activeAttemptId && expectedAttemptId && current.activeAttemptId !== expectedAttemptId) {
        return false;
      }
      const nowIso = new Date().toISOString();
      const effectiveChatId = (chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null) || current?.chatId || null;
      const safeStatus = ["completed", "failed", "cancelled", "interrupted", "stopped"].includes(status) ? status : "failed";
      const next = {
        runId: normalizedRunId,
        ownerId,
        chatId: effectiveChatId,
        status: safeStatus,
        stage: String(stage || safeStatus).slice(0, 60),
        statusText: "",
        model: current?.model || ASK_RESPONSES_MODEL,
        thinkingLevel: current?.thinkingLevel || null,
        promptPreview: current?.promptPreview || "",
        partialContent: current?.partialContent || "",
        sequence: (Number.isInteger(current?.sequence) ? current.sequence : 0) + 1,
        dispatchState: safeStatus === "interrupted" && dispatchUncertain ? "dispatched" : "settled",
        dispatchMode: current?.dispatchMode || "cloud_tasks",
        activeAttemptId: null,
        dispatchUncertain: Boolean(dispatchUncertain),
        startedAt: current?.startedAt || nowIso,
        updatedAt: nowIso,
        completedAt: nowIso,
        chatRevision: current?.chatRevision || null,
        error: safeStatus === "completed" ? null : sanitizeError({ code, message, retryable }),
        workerInstanceId,
      };
      const serialized = serializeRunRecord(next);
      rememberLocalTerminal(ownerId, sanitizeRunMetadata(next));
      const writes = [
        safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), serialized, terminalTtlSeconds),
      ];
      if (effectiveChatId) {
        writes.push(safeRedisSet(redis, chatTerminalKey(ownerId, effectiveChatId), serialized, terminalTtlSeconds));
        if (raw) writes.push(safeRedisDelIfEqual(redis, activeChatKey(ownerId, effectiveChatId), raw));
      }
      if (raw) writes.push(safeRedisDelIfEqual(redis, latestRunKey(ownerId), raw));
      await awaitPublishWithTimeout(Promise.all(writes), 1500);

      const eventPayload = {
        type: safeStatus === "stopped" ? "failed" : safeStatus,
        runId: normalizedRunId,
        chatId: effectiveChatId,
        status: safeStatus,
        stage: next.stage,
        code: next.error?.code || code,
        error: next.error?.message || message,
        retryable: next.error?.retryable !== false,
        dispatchUncertain: Boolean(dispatchUncertain),
        partialContent: next.partialContent,
        sequence: next.sequence,
      };
      const listeners = externalListeners.get(normalizedRunId);
      if (listeners) {
        for (const item of listeners) {
          if (item.ownerId === ownerId) {
            try { item.listener(eventPayload); } catch {}
          }
        }
      }
      if (redis?.isReady && typeof redis.publish === "function") {
        await awaitPublishWithTimeout(
          redis.publish(askEventsChannel(normalizedRunId), JSON.stringify({ ...eventPayload, ownerId })),
          1500,
        );
      }
      return true;
    },

    async registerRun({
      runId,
      ownerId,
      chatId = null,
      idempotencyKey = "",
      prompt = "",
      model = ASK_RESPONSES_MODEL,
      thinkingLevel = null,
      requestTimeoutMs = 180000,
      requestStartedAt = Date.now(),
      attemptId = null,
      dispatchMode = null,
      onCancel = null,
    }) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) {
        throw Object.assign(new Error("Invalid run registration"), { code: "VALIDATION_ERROR", status: 400 });
      }
      const normalizedRunId = runId.toLowerCase();
      const normalizedChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
      const idemHash = hashIdempotencyKey(idempotencyKey);

      ensureCancelHubSubscription();

      const runCancel = cancelRunKey(ownerId, normalizedRunId);
      const idemCancel = idemHash ? cancelIdemKey(ownerId, idemHash) : null;
      const chatCancel = normalizedChatId ? cancelChatKey(ownerId, normalizedChatId) : null;
      const supportsAtomicLua = Boolean(
        redis?.isReady &&
        typeof redis.eval === "function" &&
        (typeof redis.sendCommand === "function" || redis.supportsAtomicLua === true)
      );

      let localCancelled = Boolean(recentCancels.has(runCancel) || (idemCancel && recentCancels.has(idemCancel)));
      if (!localCancelled && chatCancel) {
        const chatEntry = recentCancels.get(chatCancel);
        if (chatEntry && chatEntry.ts >= requestStartedAt) localCancelled = true;
      }
      if (localCancelled) {
        onCancel?.();
        return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true, checkCancelled: async () => true, finish: async () => {} };
      }

      const ttlSeconds = Math.ceil((Number(requestTimeoutMs) || 180000) / 1000) + 60;
      const effectiveTtl = Math.max(10, Math.ceil(ttlSeconds));
      const startedIso = new Date(requestStartedAt).toISOString();
      const entry = {
        runId: normalizedRunId,
        ownerId,
        chatId: normalizedChatId,
        status: "running",
        stage: "running",
        statusText: "",
        model: String(model || ASK_RESPONSES_MODEL).slice(0, 100),
        thinkingLevel: typeof thinkingLevel === "string" ? thinkingLevel.slice(0, 20) : null,
        promptPreview: String(prompt || "").trim().slice(0, 2000),
        partialContent: "",
        sequence: 0,
        dispatchState: "pre_dispatch",
        dispatchMode: dispatchMode || null,
        activeAttemptId: attemptId || null,
        dispatchUncertain: false,
        startedAt: startedIso,
        updatedAt: startedIso,
        completedAt: null,
        chatRevision: null,
        error: null,
        workerInstanceId,
        idemHash,
        requestStartedAt,
        emitter: new EventEmitter(),
        onCancel: null,
        stopPoll: null,
        donePromise: null,
      };
      entry.emitter.setMaxListeners(0);

      const initialSerialized = serializeRunRecord(entry);

      if (supportsAtomicLua) {
        try {
          const keys = [
            runCancel,
            idemCancel || "",
            chatCancel || "",
            activeRunKey(ownerId, normalizedRunId),
            latestRunKey(ownerId),
            ...(normalizedChatId ? [activeChatKey(ownerId, normalizedChatId)] : []),
          ];
          const registered = await redis.eval(`
            if redis.call('get', KEYS[1]) then return 0 end
            if KEYS[2] ~= '' and redis.call('get', KEYS[2]) then return 0 end
            if KEYS[3] ~= '' then
              local raw = redis.call('get', KEYS[3])
              if raw then
                local ts = tonumber(string.match(raw, '"ts"%s*:%s*(%d+)'))
                if ts and ts >= tonumber(ARGV[1]) then return 0 end
              end
            end
            redis.call('set', KEYS[4], ARGV[2], 'EX', tonumber(ARGV[3]))
            redis.call('set', KEYS[5], ARGV[2], 'EX', tonumber(ARGV[3]))
            if KEYS[6] then
              redis.call('set', KEYS[6], ARGV[2], 'EX', tonumber(ARGV[3]))
            end
            return 1
          `, {
            keys,
            arguments: [String(requestStartedAt), initialSerialized, String(effectiveTtl)],
          });
          if (registered === 0) {
            onCancel?.();
            return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true, checkCancelled: async () => true, finish: async () => {} };
          }
        } catch {
          // Non-fatal: in-process tracking still handles the active replica
        }
      } else if (await hasCancelSignal({
        ownerId,
        runId: normalizedRunId,
        chatId: normalizedChatId,
        idemHash,
        requestStartedAt,
      })) {
        onCancel?.();
        return { runId: normalizedRunId, chatId: normalizedChatId, alreadyCancelled: true, checkCancelled: async () => true, finish: async () => {} };
      }

      if (normalizedChatId) {
        recentTerminalByChat.delete(`${ownerId}:${normalizedChatId}`);
        void safeRedisDel(redis, chatTerminalKey(ownerId, normalizedChatId));
      }

      let resolveDone;
      const donePromise = new Promise((resolve) => {
        resolveDone = resolve;
      });
      let finished = false;
      let cancelTriggered = false;
      let terminalPersisted = false;
      let pollTimer = null;
      let flushTimer = null;
      let unFlushedChars = 0;
      let lastSerializedActive = initialSerialized;
      let flushChain = Promise.resolve();

      const triggerCancel = (reason = null) => {
        if (cancelTriggered || finished) return;
        cancelTriggered = true;
        clearInterval(pollTimer);
        pollTimer = null;
        try {
          onCancel?.(reason);
        } catch {}
      };

      entry.onCancel = triggerCancel;
      entry.stopPoll = () => {
        clearInterval(pollTimer);
        pollTimer = null;
        clearTimeout(flushTimer);
        flushTimer = null;
      };
      entry.donePromise = donePromise;
      runsById.set(normalizedRunId, entry);

      if (!supportsAtomicLua) {
        const writes = [
          safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), initialSerialized, effectiveTtl),
          safeRedisSet(redis, latestRunKey(ownerId), initialSerialized, effectiveTtl),
        ];
        if (normalizedChatId) {
          writes.push(safeRedisSet(redis, activeChatKey(ownerId, normalizedChatId), initialSerialized, effectiveTtl));
        }
        await Promise.all(writes);
      }

      if (redis?.isReady && cancelPollIntervalMs > 0) {
        let polling = false;
        pollTimer = setInterval(async () => {
          if (polling || finished || cancelTriggered) return;
          polling = true;
          try {
            const cancelled = await hasCancelSignal({
              ownerId,
              runId: normalizedRunId,
              chatId: normalizedChatId,
              idemHash,
              requestStartedAt,
            });
            if (cancelled) triggerCancel();
          } finally {
            polling = false;
          }
        }, cancelPollIntervalMs);
        pollTimer.unref?.();
      }

      const emitEvent = (event) => {
        const localPayload = { ...event, runId: normalizedRunId, chatId: normalizedChatId };
        try {
          entry.emitter.emit("event", localPayload);
        } catch {}
        const ext = externalListeners.get(normalizedRunId);
        if (ext) {
          for (const item of ext) {
            if (item.ownerId === ownerId) {
              try { item.listener(localPayload); } catch {}
            }
          }
        }
        if (redis?.isReady && typeof redis.publish === "function") {
          const wirePayload = { ...localPayload, ownerId };
          return redis.publish(askEventsChannel(normalizedRunId), JSON.stringify(wirePayload)).catch(() => {});
        }
        return null;
      };

      const runFlush = async ({ terminal = false } = {}) => {
        clearTimeout(flushTimer);
        flushTimer = null;
        unFlushedChars = 0;
        entry.updatedAt = new Date().toISOString();
        const serialized = serializeRunRecord(entry);
        if (terminal) {
          terminalPersisted = true;
          rememberLocalTerminal(ownerId, sanitizeRunMetadata(entry));
          const writes = [
            safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), serialized, terminalTtlSeconds),
          ];
          if (normalizedChatId) {
            writes.push(safeRedisSet(redis, chatTerminalKey(ownerId, normalizedChatId), serialized, terminalTtlSeconds));
          }
          await Promise.all(writes);
          return;
        }
        if (finished) return;
        lastSerializedActive = serialized;
        const writes = [
          safeRedisSet(redis, activeRunKey(ownerId, normalizedRunId), serialized, effectiveTtl),
          safeRedisSet(redis, latestRunKey(ownerId), serialized, effectiveTtl),
        ];
        if (normalizedChatId) {
          writes.push(safeRedisSet(redis, activeChatKey(ownerId, normalizedChatId), serialized, effectiveTtl));
        }
        await Promise.all(writes);
      };

      const flushSnapshot = (opts = {}) => {
        flushChain = flushChain.then(() => runFlush(opts)).catch(() => {});
        return flushChain;
      };

      const scheduleFlush = () => {
        if (finished || TERMINAL_STATUSES.has(entry.status)) return;
        if (unFlushedChars >= 512) {
          void flushSnapshot();
          return;
        }
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          void flushSnapshot();
        }, snapshotFlushIntervalMs);
        flushTimer.unref?.();
      };

      const finish = async () => {
        if (finished) return;
        finished = true;
        clearInterval(pollTimer);
        pollTimer = null;
        clearTimeout(flushTimer);
        flushTimer = null;
        await flushChain.catch(() => {});
        runsById.delete(normalizedRunId);

        const deletes = [
          safeRedisDelIfEqual(redis, latestRunKey(ownerId), lastSerializedActive),
        ];
        if (normalizedChatId) {
          deletes.push(safeRedisDelIfEqual(redis, activeChatKey(ownerId, normalizedChatId), lastSerializedActive));
        }
        if (!terminalPersisted) {
          deletes.push(safeRedisDelIfEqual(redis, activeRunKey(ownerId, normalizedRunId), lastSerializedActive));
        }
        await Promise.all(deletes);
        entry.emitter.removeAllListeners();
        resolveDone();
      };

      return {
        runId: normalizedRunId,
        chatId: normalizedChatId,
        alreadyCancelled: false,
        async markDispatched() {
          if (finished || TERMINAL_STATUSES.has(entry.status)) return;
          entry.dispatchState = "dispatched";
          await flushSnapshot();
        },
        setModel(nextModel) {
          if (finished || TERMINAL_STATUSES.has(entry.status) || typeof nextModel !== "string" || !nextModel.trim()) return;
          entry.model = nextModel.trim().slice(0, 100);
        },
        updateStatus(stage, statusText = "") {
          if (finished || TERMINAL_STATUSES.has(entry.status)) return;
          entry.stage = String(stage || "running").slice(0, 60);
          entry.statusText = typeof statusText === "string" ? statusText.slice(0, 500) : "";
          entry.sequence += 1;
          entry.updatedAt = new Date().toISOString();
          emitEvent({
            type: "status",
            status: entry.status,
            stage: entry.stage,
            statusText: entry.statusText,
            model: entry.model,
            sequence: entry.sequence,
          });
          scheduleFlush();
        },
        appendChunk(chunk, groundingMetadata = null) {
          if (finished || TERMINAL_STATUSES.has(entry.status) || typeof chunk !== "string" || !chunk) return;
          entry.stage = "streaming";
          entry.statusText = "";
          if (entry.partialContent.length < MAX_PARTIAL_CONTENT_CHARS) {
            entry.partialContent += chunk.slice(0, MAX_PARTIAL_CONTENT_CHARS - entry.partialContent.length);
          }
          entry.sequence += 1;
          unFlushedChars += chunk.length;
          entry.updatedAt = new Date().toISOString();
          emitEvent({
            type: "chunk",
            chunk,
            model: entry.model,
            ...(groundingMetadata ? { groundingMetadata } : {}),
            sequence: entry.sequence,
          });
          scheduleFlush();
        },
        async complete({
          chatId: savedChatId = normalizedChatId,
          chatRevision = null,
          reply = "",
          interactionId = null,
          model: finalModel = entry.model,
          fallbackFromModel = undefined,
          groundingMetadata = undefined,
          searchVerificationOffer = undefined,
          agentHandoff = undefined,
          restrictedFeature = undefined,
        } = {}) {
          if (TERMINAL_STATUSES.has(entry.status)) return;
          entry.status = "completed";
          entry.stage = "completed";
          entry.statusText = "";
          entry.dispatchState = "settled";
          entry.dispatchUncertain = false;
          entry.model = String(finalModel || entry.model).slice(0, 100);
          if (typeof reply === "string" && reply) {
            entry.partialContent = reply.slice(0, MAX_PARTIAL_CONTENT_CHARS);
          }
          if (savedChatId && UUID_RE.test(savedChatId)) entry.chatId = savedChatId.toLowerCase();
          if (Number.isInteger(chatRevision)) entry.chatRevision = chatRevision;
          entry.completedAt = new Date().toISOString();
          entry.sequence += 1;
          await flushSnapshot({ terminal: true });
          await awaitPublishWithTimeout(emitEvent({
            type: "done",
            done: true,
            status: "completed",
            stage: "completed",
            chatId: entry.chatId,
            chatRevision: entry.chatRevision,
            reply: typeof reply === "string" ? reply : entry.partialContent,
            interactionId,
            model: entry.model,
            ...(fallbackFromModel ? { fallbackFromModel } : {}),
            ...(groundingMetadata ? { groundingMetadata } : {}),
            ...(searchVerificationOffer !== undefined ? { searchVerificationOffer: Boolean(searchVerificationOffer) } : {}),
            ...(agentHandoff ? { agentHandoff } : {}),
            ...(restrictedFeature ? { restrictedFeature: true } : {}),
            sequence: entry.sequence,
          }), 1500);
        },
        async fail({ code = "ASK_FAILED", message = "Cavabı hazırlamaq mümkün olmadı.", retryable = true } = {}) {
          if (TERMINAL_STATUSES.has(entry.status)) return;
          entry.status = "failed";
          entry.stage = "failed";
          entry.statusText = "";
          entry.dispatchState = "settled";
          entry.error = sanitizeError({ code, message, retryable });
          entry.completedAt = new Date().toISOString();
          entry.sequence += 1;
          await flushSnapshot({ terminal: true });
          await awaitPublishWithTimeout(emitEvent({
            type: "failed",
            status: "failed",
            stage: "failed",
            code: entry.error.code,
            error: entry.error.message,
            retryable: entry.error.retryable,
            partialContent: entry.partialContent,
            sequence: entry.sequence,
          }), 1500);
        },
        async markCancelled() {
          if (TERMINAL_STATUSES.has(entry.status)) return;
          entry.status = "cancelled";
          entry.stage = "cancelled";
          entry.statusText = "";
          entry.dispatchState = "settled";
          entry.error = sanitizeError({ code: "ASK_CANCELLED", message: "Sorğu dayandırıldı.", retryable: false });
          entry.completedAt = new Date().toISOString();
          entry.sequence += 1;
          await flushSnapshot({ terminal: true });
          await awaitPublishWithTimeout(emitEvent({
            type: "cancelled",
            status: "cancelled",
            stage: "cancelled",
            code: "ASK_CANCELLED",
            error: entry.error.message,
            partialContent: entry.partialContent,
            sequence: entry.sequence,
          }), 1500);
        },
        async markInterrupted({
          code = "ASK_INTERRUPTED",
          message = "Server yeniləndiyi üçün cavab yarımçıq qaldı. Yenidən cəhd edin.",
          dispatchUncertain = entry.dispatchState === "dispatched",
        } = {}) {
          if (TERMINAL_STATUSES.has(entry.status)) return;
          entry.status = "interrupted";
          entry.stage = "interrupted";
          entry.statusText = "";
          entry.dispatchUncertain = Boolean(dispatchUncertain);
          entry.error = sanitizeError({ code, message, retryable: true });
          entry.completedAt = new Date().toISOString();
          entry.sequence += 1;
          await flushSnapshot({ terminal: true });
          await awaitPublishWithTimeout(emitEvent({
            type: "interrupted",
            status: "interrupted",
            stage: "interrupted",
            code: entry.error.code,
            error: entry.error.message,
            dispatchUncertain: entry.dispatchUncertain,
            partialContent: entry.partialContent,
            sequence: entry.sequence,
          }), 1500);
        },
        checkCancelled: async () => {
          if (cancelTriggered) return true;
          const cancelled = await hasCancelSignal({
            ownerId,
            runId: normalizedRunId,
            chatId: normalizedChatId,
            idemHash,
            requestStartedAt,
          });
          if (cancelled) triggerCancel();
          return cancelled;
        },
        finish,
      };
    },

    async cancelRun(ownerId, { runId = null, chatId = null, idempotencyKey = null } = {}) {
      if (!ownerId) return { cancelled: false };
      const normalizedRunId = runId && UUID_RE.test(runId) ? runId.toLowerCase() : null;
      const normalizedChatId = chatId && UUID_RE.test(chatId) ? chatId.toLowerCase() : null;
      const idemHash = hashIdempotencyKey(idempotencyKey);
      const cancelTs = Date.now();
      const cancelMarker = JSON.stringify({ ts: cancelTs, cancelled: true });

      const redisWrites = [];
      if (normalizedRunId) {
        const key = cancelRunKey(ownerId, normalizedRunId);
        recordLocalCancel(key, cancelTs);
        redisWrites.push(safeRedisSet(redis, key, cancelMarker, 180));
      }
      if (normalizedChatId && !normalizedRunId && !idemHash) {
        const key = cancelChatKey(ownerId, normalizedChatId);
        recordLocalCancel(key, cancelTs);
        redisWrites.push(safeRedisSet(redis, key, cancelMarker, 180));
      }
      if (idemHash) {
        const key = cancelIdemKey(ownerId, idemHash);
        recordLocalCancel(key, cancelTs);
        redisWrites.push(safeRedisSet(redis, key, cancelMarker, 180));
      }

      const matchingEntries = triggerMatchingLocalCancels(ownerId, {
        runId: normalizedRunId,
        chatId: normalizedChatId,
        idemHash,
      });

      if (redis?.isReady && typeof redis.publish === "function") {
        redisWrites.push(
          redis.publish(
            ASK_CANCEL_CHANNEL,
            JSON.stringify({
              ownerId,
              runId: normalizedRunId,
              chatId: normalizedChatId,
              idemHash,
              ts: cancelTs,
            }),
          ).catch(() => {}),
        );
      }

      await Promise.all(redisWrites);

      if (matchingEntries.length > 0) {
        await Promise.race([
          Promise.allSettled(matchingEntries.map((entry) => entry.donePromise)),
          new Promise((resolve) => setTimeout(resolve, 600)),
        ]);
        return { cancelled: true };
      }

      const remoteChecks = [];
      if (normalizedRunId) remoteChecks.push(safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId)));
      if (normalizedChatId) remoteChecks.push(safeRedisGet(redis, activeChatKey(ownerId, normalizedChatId)));
      const remoteValues = remoteChecks.length ? await Promise.all(remoteChecks) : [];
      const remoteMatched = remoteValues.some((raw) => {
        if (!raw) return false;
        try {
          return JSON.parse(raw)?.ownerId === ownerId;
        } catch {
          return false;
        }
      });

      return { cancelled: remoteMatched || Boolean(normalizedRunId || normalizedChatId || idemHash) };
    },

    async cancelOwnerRuns(ownerId) {
      if (!ownerId) return;
      triggerMatchingLocalCancels(ownerId, { allForOwner: true });
      if (redis?.isReady && typeof redis.publish === "function") {
        await redis.publish(
          ASK_CANCEL_CHANNEL,
          JSON.stringify({ ownerId, allForOwner: true, ts: Date.now() }),
        ).catch(() => {});
      }
    },

    async getRunInternal(ownerId, runId) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) return null;
      const normalizedRunId = runId.toLowerCase();
      // Read authoritative Redis state first so cross-replica takeovers are never masked by stale localEntry.
      const raw = await safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId));
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ownerId === ownerId && String(parsed.runId || "").toLowerCase() === normalizedRunId) {
            return parsed;
          }
        } catch {}
      }
      const localEntry = runsById.get(normalizedRunId);
      if (localEntry && localEntry.ownerId === ownerId) {
        return {
          ...sanitizeRunMetadata(localEntry),
          ownerId: localEntry.ownerId,
          activeAttemptId: localEntry.activeAttemptId || null,
          dispatchMode: localEntry.dispatchMode || null,
        };
      }
      pruneLocalCaches();
      const cached = recentTerminalById.get(`${ownerId}:${normalizedRunId}`);
      return cached ? { ...cached.record, ownerId } : null;
    },

    async getRun(ownerId, runId) {
      if (!ownerId || !runId || !UUID_RE.test(runId)) return null;
      const normalizedRunId = runId.toLowerCase();
      const localEntry = runsById.get(normalizedRunId);
      if (localEntry && localEntry.ownerId === ownerId) {
        return sanitizeRunMetadata(localEntry);
      }
      const raw = await safeRedisGet(redis, activeRunKey(ownerId, normalizedRunId));
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ownerId === ownerId && String(parsed.runId || "").toLowerCase() === normalizedRunId) {
            return sanitizeRunMetadata(parsed);
          }
        } catch {}
      }
      pruneLocalCaches();
      const cached = recentTerminalById.get(`${ownerId}:${normalizedRunId}`);
      return cached ? sanitizeRunMetadata(cached.record) : null;
    },

    async getLatestTerminalRunForChat(ownerId, chatId) {
      if (!ownerId || !chatId || !UUID_RE.test(chatId)) return null;
      const normalizedChatId = chatId.toLowerCase();
      pruneLocalCaches();
      const raw = await safeRedisGet(redis, chatTerminalKey(ownerId, normalizedChatId));
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ownerId === ownerId && String(parsed.chatId || "").toLowerCase() === normalizedChatId) {
            return sanitizeRunMetadata(parsed);
          }
        } catch {}
      }
      const cached = recentTerminalByChat.get(`${ownerId}:${normalizedChatId}`);
      return cached ? sanitizeRunMetadata(cached.record) : null;
    },

    async getActiveRunForChat(ownerId, chatId) {
      if (!ownerId || !chatId || !UUID_RE.test(chatId)) return null;
      const normalizedChatId = chatId.toLowerCase();

      for (const entry of runsById.values()) {
        if (entry.ownerId === ownerId && entry.chatId && entry.chatId.toLowerCase() === normalizedChatId) {
          return sanitizeRunMetadata(entry);
        }
      }

      const raw = await safeRedisGet(redis, activeChatKey(ownerId, normalizedChatId));
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.ownerId === ownerId && String(parsed.chatId || "").toLowerCase() === normalizedChatId) {
          return sanitizeRunMetadata(parsed);
        }
      } catch {}
      return null;
    },

    async listActiveRuns(ownerId) {
      if (!ownerId) return [];
      const result = new Map();
      for (const entry of runsById.values()) {
        if (entry.ownerId === ownerId) {
          result.set(entry.runId, sanitizeRunMetadata(entry));
        }
      }
      const rawLatest = await safeRedisGet(redis, latestRunKey(ownerId));
      if (rawLatest) {
        try {
          const parsed = JSON.parse(rawLatest);
          if (parsed && parsed.ownerId === ownerId && parsed.runId && !result.has(parsed.runId) && ACTIVE_LIST_STATUSES.has(parsed.status)) {
            result.set(parsed.runId, sanitizeRunMetadata(parsed));
          }
        } catch {}
      }
      return [...result.values()];
    },

    async subscribeRun(ownerId, runId, listener) {
      if (!ownerId || !runId || !UUID_RE.test(runId) || typeof listener !== "function") return null;
      const normalizedRunId = runId.toLowerCase();
      const snapshot = await this.getRun(ownerId, normalizedRunId);
      if (!snapshot) return null;

      if (pubsubHub?.isSupported?.()) {
        return pubsubHub.subscribe(askEventsChannel(normalizedRunId), (raw) => {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || parsed.ownerId !== ownerId) return;
            const { ownerId: _ignoredOwner, ...publicEvent } = parsed;
            listener(publicEvent);
          } catch {}
        });
      }

      const localEntry = runsById.get(normalizedRunId);
      if (localEntry && localEntry.ownerId === ownerId) {
        localEntry.emitter.on("event", listener);
        return () => {
          localEntry.emitter.off("event", listener);
        };
      }

      const item = { ownerId, listener };
      let set = externalListeners.get(normalizedRunId);
      if (!set) {
        set = new Set();
        externalListeners.set(normalizedRunId, set);
      }
      set.add(item);
      return () => {
        const cur = externalListeners.get(normalizedRunId);
        if (!cur) return;
        cur.delete(item);
        if (cur.size === 0) externalListeners.delete(normalizedRunId);
      };
    },

    async shutdown({ drainMs = 3500 } = {}) {
      disposed = true;
      try { cancelHubUnsub?.(); } catch {}
      cancelHubUnsub = null;

      const active = [...runsById.values()];
      const flushWrites = [];
      for (const entry of active) {
        try {
          entry.stopPoll?.();
        } catch {}
        if (!TERMINAL_STATUSES.has(entry.status)) {
          entry.status = "interrupted";
          entry.stage = "interrupted";
          entry.statusText = "";
          entry.dispatchUncertain = entry.dispatchState === "dispatched";
          entry.error = sanitizeError({
            code: "ASK_INTERRUPTED",
            message: "Server yeniləndiyi üçün cavab yarımçıq qaldı. Yenidən cəhd edin.",
            retryable: true,
          });
          entry.completedAt = new Date().toISOString();
          entry.sequence += 1;
          const serialized = serializeRunRecord(entry);
          rememberLocalTerminal(entry.ownerId, sanitizeRunMetadata(entry));
          flushWrites.push(safeRedisSet(redis, activeRunKey(entry.ownerId, entry.runId), serialized, terminalTtlSeconds));
          if (entry.chatId) {
            flushWrites.push(safeRedisSet(redis, chatTerminalKey(entry.ownerId, entry.chatId), serialized, terminalTtlSeconds));
          }
          const payload = {
            type: "interrupted",
            runId: entry.runId,
            chatId: entry.chatId,
            status: "interrupted",
            stage: "interrupted",
            code: entry.error.code,
            error: entry.error.message,
            dispatchUncertain: entry.dispatchUncertain,
            partialContent: entry.partialContent,
            sequence: entry.sequence,
          };
          try { entry.emitter.emit("event", payload); } catch {}
          if (redis?.isReady && typeof redis.publish === "function") {
            flushWrites.push(redis.publish(askEventsChannel(entry.runId), JSON.stringify(payload)).catch(() => {}));
          }
        }
        const shutdownReason = Object.assign(new Error("Server shutting down"), { name: "AbortError", code: "SERVER_SHUTDOWN" });
        try {
          entry.onCancel?.(shutdownReason);
        } catch {}
      }

      const waiters = [
        Promise.allSettled(flushWrites),
        ...active.map((entry) => entry.donePromise).filter(Boolean),
      ];
      if (waiters.length) {
        let timer;
        await Promise.race([
          Promise.allSettled(waiters),
          new Promise((resolve) => {
            timer = setTimeout(resolve, drainMs);
            timer.unref?.();
          }),
        ]).finally(() => clearTimeout(timer));
      }
      runsById.clear();
      recentCancels.clear();
    },

    dispose() {
      disposed = true;
      try { cancelHubUnsub?.(); } catch {}
      cancelHubUnsub = null;
      for (const entry of runsById.values()) {
        try {
          entry.stopPoll?.();
        } catch {}
        const shutdownReason = Object.assign(new Error("Server shutting down"), { name: "AbortError", code: "SERVER_SHUTDOWN" });
        try {
          entry.onCancel?.(shutdownReason);
        } catch {}
      }
      runsById.clear();
      recentCancels.clear();
    },
  };
}
