import { createHash, randomUUID } from "node:crypto";

export const BACKGROUND_HOURLY_LIMIT = 8;
export const BACKGROUND_WINDOW_MS = 60 * 60 * 1000;
export const BACKGROUND_RESERVATION_LEASE_MS = 180_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

const fail = (code, status = 503, extra = {}) => Object.assign(new Error(code), { code, status, ...extra });
const hashOwner = (ownerId) => createHash("sha256").update(String(ownerId)).digest("hex");

// Single Redis key per user guarantees atomicity across tabs, devices, and Cloud Run regions.
// Empty objects in cjson decode cleanly, while empty lua tables encode as `[]`, so keep `active`
// explicit and normalize array-decoded maps back to tables on every read.
const LUA_TRANSITION = `
local key = KEYS[1]
local action, kind, opId, leaseToken, a5, a6, a7, a8 = unpack(ARGV)
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local raw = redis.call('GET', key)
local state = raw and cjson.decode(raw) or nil
if type(state) ~= 'table' then state = {} end
if type(state.active) ~= 'table' then state.active = {} end
if type(state.entries) ~= 'table' or #state.entries > 0 then
  if type(state.entries) ~= 'table' then state.entries = {} end
end

local windowMs = tonumber(a5) or 3600000

local function normalizeMap(tbl)
  local out = {}
  local count = 0
  if type(tbl) == 'table' then
    for k, v in pairs(tbl) do
      if type(k) == 'string' and type(v) == 'table' then
        out[k] = v
        count = count + 1
      end
    end
  end
  return out, count
end

local entries = normalizeMap(state.entries)
local active = {
  build = type(state.active.build) == 'string' and state.active.build or nil,
  research = type(state.active.research) == 'string' and state.active.research or nil,
}

for _, k in ipairs({'build', 'research'}) do
  local aid = active[k]
  if aid then
    local ae = entries[aid]
    if not ae or ae.kind ~= k or ae.state ~= 'reserved' then
      active[k] = nil
    elseif ae.leaseExpiresAt and tonumber(ae.leaseExpiresAt) <= now then
      active[k] = nil
      if ae.userCancelled then
        ae.state = 'committed'
        ae.outcome = 'user_cancelled'
        ae.leaseToken = nil
        ae.leaseExpiresAt = nil
      else
        entries[aid] = nil
      end
    end
  end
end

for id, entry in pairs(entries) do
  if entry.state == 'reserved' then
    if entry.leaseExpiresAt and tonumber(entry.leaseExpiresAt) <= now then
      if entry.userCancelled then
        entry.state = 'committed'
        entry.outcome = 'user_cancelled'
        entry.leaseToken = nil
        entry.leaseExpiresAt = nil
        if active[entry.kind] == id then active[entry.kind] = nil end
      else
        if active[entry.kind] == id then active[entry.kind] = nil end
        entries[id] = nil
      end
    end
  elseif entry.state == 'committed' then
    if not entry.acceptedAt or tonumber(entry.acceptedAt) <= now - windowMs then
      entries[id] = nil
    end
  else
    entries[id] = nil
  end
end

local function hasEntries()
  for _ in pairs(entries) do return true end
  return false
end

local function persist(ttlMs)
  if not hasEntries() and not active.build and not active.research then
    redis.call('DEL', key)
    return
  end
  local encodedEntries = hasEntries() and entries or nil
  local payload = { active = active, entries = encodedEntries }
  redis.call('SET', key, cjson.encode(payload), 'PX', math.max(1000, ttlMs))
end

local function countWindow()
  local timestamps = {}
  local activeCount = 0
  local committedCount = 0
  for _, entry in pairs(entries) do
    if entry.state == 'reserved' then
      activeCount = activeCount + 1
      table.insert(timestamps, tonumber(entry.acceptedAt) or now)
    elseif entry.state == 'committed' and tonumber(entry.acceptedAt) > now - windowMs then
      committedCount = committedCount + 1
      table.insert(timestamps, tonumber(entry.acceptedAt))
    end
  end
  table.sort(timestamps)
  return #timestamps, activeCount, committedCount, timestamps
end

if action == 'reserve' then
  local leaseMs = tonumber(a6) or 180000
  local hourlyLimit = tonumber(a7) or 8
  local allowReclaim = a8 == '1'
  local existing = entries[opId]
  if existing and existing.kind == kind then
    if existing.state == 'reserved' then
      if existing.leaseToken == leaseToken or allowReclaim then
        existing.leaseToken = leaseToken
        existing.leaseExpiresAt = now + leaseMs
        active[kind] = opId
        persist(windowMs + leaseMs)
        return {'OK', opId, tostring(existing.acceptedAt)}
      end
      return {'DUPLICATE_ACTIVE', opId}
    elseif existing.state == 'committed' then
      return {'ALREADY_COMMITTED', opId, tostring(existing.acceptedAt)}
    end
  end
  if existing and existing.kind ~= kind then
    return {'CONFLICT', existing.kind}
  end
  if active[kind] and active[kind] ~= opId then
    return {'CONCURRENT_LIMIT', kind}
  end
  local total, _, _, timestamps = countWindow()
  if total >= hourlyLimit then
    local blockingIdx = total - hourlyLimit + 1
    local oldestBlocking = timestamps[blockingIdx] or now
    local nextAvailableAt = oldestBlocking + windowMs
    local retryAfterSec = math.max(1, math.ceil((nextAvailableAt - now) / 1000))
    persist(windowMs + leaseMs)
    return {'HOURLY_LIMIT', tostring(total), tostring(hourlyLimit), tostring(nextAvailableAt), tostring(retryAfterSec)}
  end
  entries[opId] = {
    kind = kind,
    state = 'reserved',
    acceptedAt = now,
    leaseToken = leaseToken,
    leaseExpiresAt = now + leaseMs,
    outcome = 'active',
  }
  active[kind] = opId
  persist(windowMs + leaseMs)
  return {'OK', opId, tostring(now)}
end

if action == 'renew' then
  local leaseMs = tonumber(a6) or 180000
  local entry = entries[opId]
  if entry and entry.kind == kind and entry.state == 'reserved' and entry.leaseToken == leaseToken then
    entry.leaseExpiresAt = now + leaseMs
    active[kind] = opId
    persist(windowMs + leaseMs)
    return {'OK'}
  end
  return {'LOST'}
end

if action == 'mark_user_cancelled' then
  local leaseMs = tonumber(a6) or 180000
  local entry = entries[opId]
  if entry and entry.kind == kind and entry.state == 'reserved' then
    entry.userCancelled = true
    persist(windowMs + leaseMs)
    return {'OK'}
  end
  return {'NOOP'}
end

if action == 'commit' then
  local leaseMs = tonumber(a6) or 180000
  local outcome = a7 or 'completed'
  local entry = entries[opId]
  if entry and entry.kind == kind then
    if entry.state == 'committed' then
      if active[kind] == opId then active[kind] = nil end
      persist(windowMs + leaseMs)
      return {'ALREADY_COMMITTED'}
    end
    if leaseToken == '' or entry.leaseToken == leaseToken then
      entry.state = 'committed'
      entry.outcome = outcome
      entry.leaseToken = nil
      entry.leaseExpiresAt = nil
      if active[kind] == opId then active[kind] = nil end
      persist(windowMs + leaseMs)
      return {'COMMITTED'}
    end
  end
  return {'NOOP'}
end

if action == 'release' then
  local leaseMs = tonumber(a6) or 180000
  local entry = entries[opId]
  if not entry or entry.kind ~= kind then return {'NOOP'} end
  if entry.state == 'committed' then return {'ALREADY_COMMITTED'} end
  if leaseToken ~= '' and entry.leaseToken ~= leaseToken then return {'MISMATCH'} end
  if active[kind] == opId then active[kind] = nil end
  if entry.userCancelled then
    entry.state = 'committed'
    entry.outcome = 'user_cancelled'
    entry.leaseToken = nil
    entry.leaseExpiresAt = nil
    persist(windowMs + leaseMs)
    return {'COMMITTED_CANCELLED'}
  end
  entries[opId] = nil
  persist(windowMs + leaseMs)
  return {'RELEASED'}
end

if action == 'inspect' then
  local total, activeCount, committedCount, timestamps = countWindow()
  local nextAvailableAt = nil
  local hourlyLimit = tonumber(a7) or 8
  if total >= hourlyLimit then
    local blockingIdx = total - hourlyLimit + 1
    nextAvailableAt = (timestamps[blockingIdx] or now) + windowMs
  end
  return {
    'INSPECT',
    active.build or '',
    active.research or '',
    tostring(activeCount),
    tostring(committedCount),
    tostring(total),
    nextAvailableAt and tostring(nextAvailableAt) or '',
    tostring(now),
  }
end

return {'UNKNOWN'}
`;

function createLocalStateEngine({ nowFn = () => Date.now() } = {}) {
  const owners = new Map();

  function reconcile(state, now, windowMs) {
    if (!state.active) state.active = { build: null, research: null };
    if (!state.entries) state.entries = Object.create(null);

    for (const kind of ["build", "research"]) {
      const aid = state.active[kind];
      if (!aid) continue;
      const ae = state.entries[aid];
      if (!ae || ae.kind !== kind || ae.state !== "reserved") {
        state.active[kind] = null;
      } else if (ae.leaseExpiresAt && ae.leaseExpiresAt <= now) {
        state.active[kind] = null;
        if (ae.userCancelled) {
          ae.state = "committed";
          ae.outcome = "user_cancelled";
          ae.leaseToken = null;
          ae.leaseExpiresAt = null;
        } else {
          delete state.entries[aid];
        }
      }
    }

    for (const [id, entry] of Object.entries(state.entries)) {
      if (entry.state === "reserved") {
        if (entry.leaseExpiresAt && entry.leaseExpiresAt <= now) {
          if (entry.userCancelled) {
            entry.state = "committed";
            entry.outcome = "user_cancelled";
            entry.leaseToken = null;
            entry.leaseExpiresAt = null;
            if (state.active[entry.kind] === id) state.active[entry.kind] = null;
          } else {
            if (state.active[entry.kind] === id) state.active[entry.kind] = null;
            delete state.entries[id];
          }
        }
      } else if (entry.state === "committed") {
        if (!entry.acceptedAt || entry.acceptedAt <= now - windowMs) {
          delete state.entries[id];
        }
      } else {
        delete state.entries[id];
      }
    }
  }

  function countWindow(state, now, windowMs) {
    const timestamps = [];
    let activeCount = 0;
    let committedCount = 0;
    for (const entry of Object.values(state.entries)) {
      if (entry.state === "reserved") {
        activeCount += 1;
        timestamps.push(entry.acceptedAt ?? now);
      } else if (entry.state === "committed" && entry.acceptedAt > now - windowMs) {
        committedCount += 1;
        timestamps.push(entry.acceptedAt);
      }
    }
    timestamps.sort((a, b) => a - b);
    return { total: timestamps.length, activeCount, committedCount, timestamps };
  }

  return (key, [action, kind, opId, leaseToken, a5, a6, a7, a8]) => {
    const now = nowFn();
    const windowMs = Number(a5) || BACKGROUND_WINDOW_MS;
    const leaseMs = Number(a6) || BACKGROUND_RESERVATION_LEASE_MS;
    const hourlyLimit = Number(a7) || BACKGROUND_HOURLY_LIMIT;
    let state = owners.get(key);
    if (!state) {
      state = { active: { build: null, research: null }, entries: Object.create(null) };
      owners.set(key, state);
    }
    reconcile(state, now, windowMs);
    const cleanupIfEmpty = () => {
      if (Object.keys(state.entries).length === 0 && !state.active.build && !state.active.research) {
        owners.delete(key);
      }
    };

    if (action === "reserve") {
      const allowReclaim = a8 === "1";
      const existing = state.entries[opId];
      if (existing && existing.kind === kind) {
        if (existing.state === "reserved") {
          if (existing.leaseToken === leaseToken || allowReclaim) {
            existing.leaseToken = leaseToken;
            existing.leaseExpiresAt = now + leaseMs;
            state.active[kind] = opId;
            return ["OK", opId, String(existing.acceptedAt)];
          }
          return ["DUPLICATE_ACTIVE", opId];
        }
        if (existing.state === "committed") {
          return ["ALREADY_COMMITTED", opId, String(existing.acceptedAt)];
        }
      }
      if (existing && existing.kind !== kind) {
        return ["CONFLICT", existing.kind];
      }
      if (state.active[kind] && state.active[kind] !== opId) {
        return ["CONCURRENT_LIMIT", kind];
      }
      const { total, timestamps } = countWindow(state, now, windowMs);
      if (total >= hourlyLimit) {
        const blockingIdx = total - hourlyLimit;
        const oldestBlocking = timestamps[blockingIdx] ?? now;
        const nextAvailableAt = oldestBlocking + windowMs;
        const retryAfterSec = Math.max(1, Math.ceil((nextAvailableAt - now) / 1000));
        return ["HOURLY_LIMIT", String(total), String(hourlyLimit), String(nextAvailableAt), String(retryAfterSec)];
      }
      state.entries[opId] = {
        kind,
        state: "reserved",
        acceptedAt: now,
        leaseToken,
        leaseExpiresAt: now + leaseMs,
        outcome: "active",
      };
      state.active[kind] = opId;
      return ["OK", opId, String(now)];
    }

    if (action === "renew") {
      const entry = state.entries[opId];
      if (entry && entry.kind === kind && entry.state === "reserved" && entry.leaseToken === leaseToken) {
        entry.leaseExpiresAt = now + leaseMs;
        state.active[kind] = opId;
        return ["OK"];
      }
      return ["LOST"];
    }

    if (action === "mark_user_cancelled") {
      const entry = state.entries[opId];
      if (entry && entry.kind === kind && entry.state === "reserved") {
        entry.userCancelled = true;
        return ["OK"];
      }
      return ["NOOP"];
    }

    if (action === "commit") {
      const outcome = a7 || "completed";
      const entry = state.entries[opId];
      if (entry && entry.kind === kind) {
        if (entry.state === "committed") {
          if (state.active[kind] === opId) state.active[kind] = null;
          return ["ALREADY_COMMITTED"];
        }
        if (leaseToken === "" || entry.leaseToken === leaseToken) {
          entry.state = "committed";
          entry.outcome = outcome;
          entry.leaseToken = null;
          entry.leaseExpiresAt = null;
          if (state.active[kind] === opId) state.active[kind] = null;
          return ["COMMITTED"];
        }
      }
      return ["NOOP"];
    }

    if (action === "release") {
      const entry = state.entries[opId];
      if (!entry || entry.kind !== kind) return ["NOOP"];
      if (entry.state === "committed") return ["ALREADY_COMMITTED"];
      if (leaseToken !== "" && entry.leaseToken !== leaseToken) return ["MISMATCH"];
      if (state.active[kind] === opId) state.active[kind] = null;
      if (entry.userCancelled) {
        entry.state = "committed";
        entry.outcome = "user_cancelled";
        entry.leaseToken = null;
        entry.leaseExpiresAt = null;
        return ["COMMITTED_CANCELLED"];
      }
      delete state.entries[opId];
      cleanupIfEmpty();
      return ["RELEASED"];
    }

    if (action === "inspect") {
      const { total, activeCount, committedCount, timestamps } = countWindow(state, now, windowMs);
      let nextAvailableAt = "";
      if (total >= hourlyLimit) {
        const blockingIdx = total - hourlyLimit;
        nextAvailableAt = String((timestamps[blockingIdx] ?? now) + windowMs);
      }
      return [
        "INSPECT",
        state.active.build || "",
        state.active.research || "",
        String(activeCount),
        String(committedCount),
        String(total),
        nextAvailableAt,
        String(now),
      ];
    }

    return ["UNKNOWN"];
  };
}

export function createBackgroundExecutionLimiter({
  redis = null,
  env = process.env,
  hourlyLimit = BACKGROUND_HOURLY_LIMIT,
  windowMs = BACKGROUND_WINDOW_MS,
  leaseMs = BACKGROUND_RESERVATION_LEASE_MS,
  heartbeatMs = HEARTBEAT_INTERVAL_MS,
  nowFn = () => Date.now(),
} = {}) {
  const requireRedis = Boolean(redis) || env.NODE_ENV === "production" || env.REQUIRE_REDIS === "true";
  const localEngine = !requireRedis ? createLocalStateEngine({ nowFn }) : null;

  async function execAction(ownerId, args) {
    if (!ownerId) throw fail("AUTH_REQUIRED", 401);
    const key = `helmer:bg-limits:v1:${hashOwner(ownerId)}`;
    if (requireRedis) {
      if (!redis?.isReady || typeof redis.eval !== "function") {
        throw fail("EXECUTION_UNAVAILABLE", 503);
      }
      try {
        return await redis.eval(LUA_TRANSITION, { keys: [key], arguments: args.map((v) => String(v ?? "")) });
      } catch {
        throw fail("EXECUTION_UNAVAILABLE", 503);
      }
    }
    return localEngine(key, args.map((v) => String(v ?? "")));
  }

  function formatLimitError(kind, outcome) {
    const tag = outcome?.[0];
    if (tag === "CONCURRENT_LIMIT") {
      if (kind === "build") {
        return Object.assign(new Error("Eyni anda arxa planda yalnız bir Build tapşırığı icra edə bilərsiniz."), {
          code: "BUILD_ALREADY_RUNNING",
          limitReason: "BUILD_ALREADY_RUNNING",
          status: 429,
        });
      }
      return Object.assign(new Error("Eyni anda arxa planda yalnız bir Deep Research tapşırığı icra edə bilərsiniz."), {
        code: "EXECUTION_BUSY",
        limitReason: "RESEARCH_ALREADY_RUNNING",
        status: 429,
      });
    }
    if (tag === "HOURLY_LIMIT") {
      const nextAvailableAt = Number(outcome[3]) || null;
      const retryAfterSeconds = Math.max(1, Number(outcome[4]) || 1);
      return Object.assign(
        new Error("Saatda maksimum 8 Build və Deep Research arxa fon tapşırığı icra edə bilərsiniz. Zəhmət olmasa daha sonra yenidən cəhd edin."),
        {
          code: "BACKGROUND_TASK_LIMIT_REACHED",
          limitReason: "HOURLY_LIMIT",
          status: 429,
          limit: Number(outcome[2]) || hourlyLimit,
          windowMinutes: Math.round(windowMs / 60_000),
          retryAfterSeconds,
          nextAvailableAt,
        },
      );
    }
    if (tag === "DUPLICATE_ACTIVE" || tag === "CONFLICT") {
      return fail("REQUEST_ALREADY_SUBMITTED", 409);
    }
    return fail("EXECUTION_UNAVAILABLE", 503);
  }

  return {
    async reserve({ ownerId, kind, operationId, allowReclaim = false } = {}) {
      if (kind !== "build" && kind !== "research") throw fail("VALIDATION_ERROR", 400);
      const opId = String(operationId || "").trim() || randomUUID();
      const leaseToken = randomUUID();
      const outcome = await execAction(ownerId, [
        "reserve",
        kind,
        opId,
        leaseToken,
        windowMs,
        leaseMs,
        hourlyLimit,
        allowReclaim ? "1" : "0",
      ]);
      const tag = outcome?.[0];
      if (tag !== "OK" && tag !== "ALREADY_COMMITTED") {
        throw formatLimitError(kind, outcome);
      }

      if (tag === "ALREADY_COMMITTED") {
        // Idempotent replay / already-committed operation must not hold or alter an active slot.
        return {
          ownerId,
          kind,
          operationId: opId,
          leaseToken: null,
          alreadyCommitted: true,
          stopHeartbeat() {},
          async markUserCancelled() {},
          async commit() { return "ALREADY_COMMITTED"; },
          async release() { return "ALREADY_COMMITTED"; },
        };
      }

      let settled = false;
      let timer = null;
      const stopHeartbeat = () => {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      };

      if (heartbeatMs > 0) {
        timer = setInterval(async () => {
          if (settled) {
            stopHeartbeat();
            return;
          }
          try {
            const res = await execAction(ownerId, ["renew", kind, opId, leaseToken, windowMs, leaseMs]);
            if (res?.[0] !== "OK") stopHeartbeat();
          } catch {
            // Keep trying until settled or lease expires naturally in Redis.
          }
        }, heartbeatMs);
        timer.unref?.();
      }

      return {
        ownerId,
        kind,
        operationId: opId,
        leaseToken,
        alreadyCommitted: false,
        stopHeartbeat,
        async markUserCancelled() {
          if (settled) return;
          await execAction(ownerId, ["mark_user_cancelled", kind, opId, leaseToken, windowMs, leaseMs]);
        },
        async commit(outcomeStatus = "completed") {
          if (settled) return "ALREADY_SETTLED";
          settled = true;
          stopHeartbeat();
          const res = await execAction(ownerId, ["commit", kind, opId, leaseToken, windowMs, leaseMs, outcomeStatus]);
          return res?.[0] || "NOOP";
        },
        async release() {
          if (settled) return "ALREADY_SETTLED";
          settled = true;
          stopHeartbeat();
          const res = await execAction(ownerId, ["release", kind, opId, leaseToken, windowMs, leaseMs]);
          return res?.[0] || "NOOP";
        },
      };
    },

    async markUserCancelled({ ownerId, kind, operationId } = {}) {
      if (!ownerId || !operationId || (kind !== "build" && kind !== "research")) return "NOOP";
      const res = await execAction(ownerId, ["mark_user_cancelled", kind, operationId, "", windowMs, leaseMs]);
      return res?.[0] || "NOOP";
    },

    async commitExisting({ ownerId, kind, operationId, outcome = "completed" } = {}) {
      if (!ownerId || !operationId || (kind !== "build" && kind !== "research")) return "NOOP";
      const res = await execAction(ownerId, ["commit", kind, operationId, "", windowMs, leaseMs, outcome]);
      return res?.[0] || "NOOP";
    },

    async releaseUnowned({ ownerId, kind, operationId } = {}) {
      if (!ownerId || !operationId || (kind !== "build" && kind !== "research")) return "NOOP";
      const res = await execAction(ownerId, ["release", kind, operationId, "", windowMs, leaseMs]);
      return res?.[0] || "NOOP";
    },

    async inspect(ownerId) {
      if (!ownerId) return null;
      const res = await execAction(ownerId, ["inspect", "build", "", "", windowMs, leaseMs, hourlyLimit]);
      if (res?.[0] !== "INSPECT") return null;
      const now = res[7] ? Number(res[7]) : nowFn();
      const nextAvailableAt = res[6] ? Number(res[6]) : null;
      return {
        limit: hourlyLimit,
        windowMinutes: Math.round(windowMs / 60_000),
        active: {
          build: res[1] || null,
          research: res[2] || null,
        },
        activeCount: Number(res[3]) || 0,
        committedCount: Number(res[4]) || 0,
        totalCount: Number(res[5]) || 0,
        nextAvailableAt,
        retryAfterSeconds: nextAvailableAt ? Math.max(1, Math.ceil((nextAvailableAt - now) / 1000)) : null,
        now,
      };
    },
  };
}

export function formatBackgroundBlockPayload(kind, status) {
  if (!status) return null;
  if (kind === "build" && status.active?.build) {
    return {
      code: "BUILD_ALREADY_RUNNING",
      limitReason: "BUILD_ALREADY_RUNNING",
      activeOperationId: status.active.build,
    };
  }
  if (kind === "research" && status.active?.research) {
    return {
      code: "EXECUTION_BUSY",
      limitReason: "RESEARCH_ALREADY_RUNNING",
      activeOperationId: status.active.research,
    };
  }
  if ((status.totalCount || 0) >= (status.limit || BACKGROUND_HOURLY_LIMIT)) {
    return {
      code: "BACKGROUND_TASK_LIMIT_REACHED",
      limitReason: "HOURLY_LIMIT",
      limit: status.limit || BACKGROUND_HOURLY_LIMIT,
      windowMinutes: status.windowMinutes || 60,
      ...(Number.isFinite(status.nextAvailableAt) ? { nextAvailableAt: status.nextAvailableAt } : {}),
      ...(Number.isSafeInteger(status.retryAfterSeconds) ? { retryAfterSeconds: status.retryAfterSeconds } : {}),
    };
  }
  return null;
}

export function createBackgroundLimitStatusHandler({ backgroundExecutionLimiter } = {}) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!backgroundExecutionLimiter) {
      return res.status(503).json({ code: "EXECUTION_UNAVAILABLE", error: "İcra xidməti əlçatan deyil." });
    }
    try {
      const status = await backgroundExecutionLimiter.inspect(req.ownerId);
      if (!status) {
        return res.status(503).json({ code: "EXECUTION_UNAVAILABLE", error: "İcra xidməti əlçatan deyil." });
      }
      const buildBlock = formatBackgroundBlockPayload("build", status);
      const researchBlock = formatBackgroundBlockPayload("research", status);
      return res.json({
        limit: status.limit,
        windowMinutes: status.windowMinutes,
        used: status.totalCount,
        activeCount: status.activeCount,
        committedCount: status.committedCount,
        active: status.active,
        canBackgroundBuild: !buildBlock,
        canBackgroundResearch: !researchBlock,
        buildBlock,
        researchBlock,
      });
    } catch {
      return res.status(503).json({ code: "EXECUTION_UNAVAILABLE", error: "İcra xidməti əlçatan deyil." });
    }
  };
}
