import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { BUILD_ASTRA_MODEL } from "../ai/responses-config.js";

export const ASTRA_ACTIVE_MESSAGE = "Hazırda seçdiyin model gözlənilməz yük altındadır. Auto ilə davam edə bilərsən.";
export const astraDispatchContext = new AsyncLocalStorage();

// One Redis key per owner keeps every transition atomic, including on Redis Cluster.
// An ambiguous dispatch stays fenced through its 30-minute safety window, then recovers
// while keeping chargedAt so rolling quota cannot be bypassed or duplicated.
const transition = `
local key = KEYS[1]
local action, operation, binding, token, phase, success = unpack(ARGV)
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local raw = redis.call('GET', key)
local state = raw and cjson.decode(raw) or { operations = {} }
local operations = state.operations
local active = state.active and operations[state.active]
if active then
  local nonPendingExpired = (not active.pending) and active.untilAt and active.untilAt <= now
  local pendingExpired = active.pending and (
    (active.pendingUntilAt and active.pendingUntilAt <= now) or
    ((not active.pendingUntilAt) and (active.updatedAt or 0) <= now - 1800000)
  )
  if nonPendingExpired or pendingExpired then
    active.pending = nil
    active.pendingUntilAt = nil
    active.token = nil
    state.active = nil
  end
end
local count = 0
for id, value in pairs(operations) do
  if id ~= state.active and value.updatedAt <= now - 3600000 then
    operations[id] = nil
  elseif value.chargedAt and value.chargedAt > now - 1800000 then
    count = count + 1
  end
end

local function persist()
  redis.call('SET', key, cjson.encode(state), 'PX', 3600000)
end

local op = operations[operation]
if action == 'admit' then
  if op and op.binding ~= binding then return 'conflict' end
  if op and (op.completed or (op.assessed and op.assessed[phase])) then return 'complete' end
  if op and op.auto then return 'auto' end
  if state.active and state.active ~= operation then return 'active' end
  if state.active == operation and op.pending then return 'active' end
  if state.active == operation and op.token then return 'busy' end
  op = op or { binding = binding }
  op.updatedAt = now
  operations[operation] = op
  if not op.chargedAt and count >= 3 then
    op.auto = true
    if state.active == operation then state.active = nil end
    persist()
    return 'auto'
  end
  state.active = operation
  op.token = token
  op.untilAt = now + 900000
  persist()
  return 'astra'
end

if state.active ~= operation or not op or op.token ~= token then return 'lost' end
if action == 'dispatch' then
  if op.pending or op.untilAt <= now then return 'lost' end
  if not op.chargedAt then
    op.chargedAt = now
    op.newCharge = true
  end
  op.pending = true
  op.pendingUntilAt = now + 1800000
elseif action == 'settle' or action == 'undispatched' then
  if action == 'undispatched' and op.newCharge then op.chargedAt = nil end
  op.newCharge = nil
  -- Persist provider terminal evidence before the request can release admission.
  op.pending = nil
  op.pendingUntilAt = nil
elseif action == 'finish' then
  if op.pending then return 'pending' end
  op.token = nil
  if string.sub(phase, 1, 7) == 'assess:' and success == '1' then
    op.assessed = op.assessed or {}
    op.assessed[phase] = true
    if op.chargedAt then
      op.untilAt = now + 1800000
    else
      state.active = nil
    end
  else
    state.active = nil
    if success == '1' then op.completed = true end
  end
end
op.updatedAt = now
persist()
return 'ok'
`;

const hash = value => createHash("sha256").update(value).digest("hex");
const fail = (code, status) => Object.assign(new Error(code), { code, status });

export function createAstraBuildAdmission(redis) {
  return async ({ userId, operationId, brief, phase }) => {
    if (!userId) throw fail("ASTRA_AUTH_REQUIRED", 401);
    const key = `helmer:astra-build:v1:${hash(userId)}`;
    const operation = hash(`${phase === "refine" ? "refine" : "build"}:${operationId}`);
    const token = randomUUID();
    const binding = hash(brief);
    async function update(action, success = false) {
      if (!redis?.isReady || typeof redis.eval !== "function") throw fail("ASTRA_ADMISSION_UNAVAILABLE", 503);
      try {
        return await redis.eval(transition, {
          keys: [key], arguments: [action, operation, binding, token, phase, success ? "1" : "0"],
        });
      } catch {
        throw fail("ASTRA_ADMISSION_UNAVAILABLE", 503);
      }
    }
    switch (await update("admit")) {
      case "auto": return { mode: "auto" };
      case "astra": return {
        mode: "astra", userId,
        async beforeDispatch() {
          if (await update("dispatch") !== "ok") throw fail("ASTRA_BUILD_ACTIVE", 409);
        },
        async cancelUndispatched() { await update("undispatched"); },
        async settleDispatch() {
          if (await update("settle") !== "ok") throw fail("ASTRA_ADMISSION_UNAVAILABLE", 503);
        },
        async finish(success) { await update("finish", success); },
      };
      case "active": throw fail("ASTRA_BUILD_ACTIVE", 409);
      case "busy": throw fail("REQUEST_ALREADY_SUBMITTED", 409);
      case "conflict": throw fail("IDEMPOTENCY_CONFLICT", 409);
      case "complete": throw fail("ASTRA_OPERATION_COMPLETE", 409);
      default: throw fail("ASTRA_ADMISSION_UNAVAILABLE", 503);
    }
  };
}

export function getAstraDispatchPermit(model, context) {
  if (model !== BUILD_ASTRA_MODEL || !/^\/api\/strategy\//i.test(context.route || "")) return null;
  const permit = astraDispatchContext.getStore();
  if (permit?.mode !== "astra" || permit.userId !== context.ownerId) throw fail("ASTRA_ADMISSION_UNAVAILABLE", 503);
  return permit;
}
