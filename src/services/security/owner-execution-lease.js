import { randomUUID } from 'node:crypto';

// Keep the existing owner mutex as a barrier against exclusive work.
export const ASK_BARRIER = 'ask-shared-v2';
export const BUILD_LEASE_PREFIX = 'build-v1:';
export const BUILD_RESEARCH_BARRIER = 'build+research-v1';
export const LEASE_MS = '180000';
const localOwners = new Map();
const redisNow = `local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)`;

function laneKeys(ownerId) {
  const ownerKey = `security:owner-execution:${ownerId}`;
  return [ownerKey, `${ownerKey}:research`, `${ownerKey}:build`, `${ownerKey}:ask-leases`];
}

const LUA_LANE_HELPERS = `
local function laneIndex(name)
  if name == 'research' then return 2 end
  if name == 'build' then return 3 end
  return nil
end

local function otherLaneIndex(name)
  if name == 'research' then return 3 end
  if name == 'build' then return 2 end
  return nil
end
`;

export function acquireLaneOwnerLease(redis, ownerId, lane, token, leaseMs = LEASE_MS) {
  const keys = laneKeys(ownerId);
  return redis.eval(`
    ${redisNow}
    ${LUA_LANE_HELPERS}
    local idx = laneIndex(ARGV[1])
    local otherIdx = otherLaneIndex(ARGV[1])
    if not idx then return 'BUSY' end
    local ms = tonumber(ARGV[3])
    local barrier = ARGV[4]
    local owner = redis.call('get', KEYS[1])
    local otherVal = redis.call('get', KEYS[otherIdx])
    local otherTtl = otherVal and redis.call('pttl', KEYS[otherIdx]) or -1
    if owner == barrier and not otherVal and not redis.call('get', KEYS[idx]) then
      redis.call('del', KEYS[1])
      owner = false
    elseif owner == barrier and otherVal and not redis.call('get', KEYS[idx]) then
      redis.call('set', KEYS[1], otherVal, 'PX', (otherTtl and otherTtl > 1000) and otherTtl or ms)
      owner = otherVal
    end
    if redis.call('get', KEYS[idx]) then return 'SAME_LANE_BUSY' end
    if ARGV[1] == 'research' then
      redis.call('zremrangebyscore', KEYS[4], '-inf', now)
      if redis.call('zcard', KEYS[4]) > 0 then return 'BUSY' end
    end
    if not owner then
      redis.call('set', KEYS[idx], ARGV[2], 'PX', ms)
      redis.call('set', KEYS[1], ARGV[2], 'PX', ms)
      return 'OK'
    end
    if otherVal and (owner == otherVal or owner == barrier) then
      redis.call('set', KEYS[idx], ARGV[2], 'PX', ms)
      local ownerTtl = ms
      if otherTtl and otherTtl > ownerTtl then ownerTtl = otherTtl end
      redis.call('set', KEYS[1], barrier, 'PX', ownerTtl)
      return 'OK'
    end
    return 'BUSY'
  `, { keys, arguments: [lane, token, String(leaseMs), BUILD_RESEARCH_BARRIER] });
}

export async function isLaneOwnerLeaseOwned(redis, ownerId, lane, token) {
  if (!redis?.isReady) return false;
  const keys = laneKeys(ownerId);
  const owned = await redis.eval(`
    ${LUA_LANE_HELPERS}
    local idx = laneIndex(ARGV[1])
    if not idx then return 0 end
    local owner = redis.call('get', KEYS[1])
    local laneVal = redis.call('get', KEYS[idx])
    if laneVal ~= ARGV[2] then return 0 end
    if owner == ARGV[2] or owner == ARGV[3] then return 1 end
    return 0
  `, { keys, arguments: [lane, token, BUILD_RESEARCH_BARRIER] });
  return owned === 1;
}

export function renewLaneOwnerLease(redis, ownerId, lane, token, leaseMs = LEASE_MS) {
  const keys = laneKeys(ownerId);
  return redis.eval(`
    ${LUA_LANE_HELPERS}
    local idx = laneIndex(ARGV[1])
    local otherIdx = otherLaneIndex(ARGV[1])
    if not idx then return 0 end
    local owner = redis.call('get', KEYS[1])
    if redis.call('get', KEYS[idx]) ~= ARGV[2] then return 0 end
    if owner ~= ARGV[2] and owner ~= ARGV[4] then return 0 end
    local ms = tonumber(ARGV[3])
    redis.call('pexpire', KEYS[idx], ms)
    local otherVal = redis.call('get', KEYS[otherIdx])
    if otherVal then
      local otherTtl = redis.call('pttl', KEYS[otherIdx])
      local ownerTtl = ms
      if otherTtl and otherTtl > ownerTtl then ownerTtl = otherTtl end
      redis.call('set', KEYS[1], ARGV[4], 'PX', ownerTtl)
    else
      redis.call('set', KEYS[1], ARGV[2], 'PX', ms)
    end
    return 1
  `, { keys, arguments: [lane, token, String(leaseMs), BUILD_RESEARCH_BARRIER] });
}

export function releaseLaneOwnerLease(redis, ownerId, lane, token) {
  const keys = laneKeys(ownerId);
  return redis.eval(`
    ${redisNow}
    ${LUA_LANE_HELPERS}
    local idx = laneIndex(ARGV[1])
    local otherIdx = otherLaneIndex(ARGV[1])
    if not idx then return 0 end
    if redis.call('get', KEYS[idx]) ~= ARGV[2] then return 0 end
    redis.call('del', KEYS[idx])
    local owner = redis.call('get', KEYS[1])
    local otherVal = redis.call('get', KEYS[otherIdx])
    if otherVal then
      if owner == ARGV[2] or owner == ARGV[5] then
        local ttl = redis.call('pttl', KEYS[otherIdx])
        redis.call('set', KEYS[1], otherVal, 'PX', (ttl and ttl > 1000) and ttl or tonumber(ARGV[4]))
      end
      return 1
    end
    if owner == ARGV[2] or owner == ARGV[5] then
      if ARGV[1] == 'build' then
        redis.call('zremrangebyscore', KEYS[4], '-inf', now)
        if redis.call('zcard', KEYS[4]) > 0 then
          redis.call('set', KEYS[1], ARGV[3], 'PX', tonumber(ARGV[4]))
          return 1
        end
      end
      redis.call('del', KEYS[1])
    end
    return 1
  `, { keys, arguments: [lane, token, ASK_BARRIER, LEASE_MS, BUILD_RESEARCH_BARRIER] });
}

export function createSharedAskLeaseHandle(redis, ownerId, token, { allowBuildOverlap = false } = {}) {
  const ownerKey = `security:owner-execution:${ownerId}`;
  const keys = [ownerKey, `${ownerKey}:ask-leases`];
  const args = allowBuildOverlap ? [ASK_BARRIER, token, LEASE_MS, BUILD_LEASE_PREFIX] : [ASK_BARRIER, token, LEASE_MS];
  const ownerCheck = allowBuildOverlap
    ? `local owner = redis.call('get', KEYS[1])
    local isBuild = owner and string.sub(owner, 1, #ARGV[4]) == ARGV[4]
    if (owner ~= ARGV[1] and not isBuild) or not expires or tonumber(expires) <= now then return 0 end`
    : `if redis.call('get', KEYS[1]) ~= ARGV[1] or not expires or tonumber(expires) <= now then return 0 end`;
  const verify = `
    ${redisNow}
    local expires = redis.call('zscore', KEYS[2], ARGV[2])
    ${ownerCheck}
  `;
  return {
    async isOwned() {
      return redis.isReady && await redis.eval(verify + 'return 1', { keys, arguments: args }) === 1;
    },
    renew: () => redis.eval(verify + `
      redis.call('zadd', KEYS[2], now + tonumber(ARGV[3]), ARGV[2])
      redis.call('pexpire', KEYS[2], ARGV[3])
      if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[3]) end
      return 1
    `, { keys, arguments: args }),
    release: () => redis.eval(`
      ${redisNow}
      local owner = redis.call('get', KEYS[1])
      ${allowBuildOverlap ? `local isBuild = owner and string.sub(owner, 1, #ARGV[4]) == ARGV[4]
      if owner ~= ARGV[1] and not isBuild then return 0 end` : `if owner ~= ARGV[1] then return 0 end`}
      redis.call('zrem', KEYS[2], ARGV[2])
      redis.call('zremrangebyscore', KEYS[2], '-inf', now)
      if redis.call('zcard', KEYS[2]) == 0 and owner == ARGV[1] then redis.call('del', KEYS[1]) end
      return 1
    `, { keys, arguments: args }),
  };
}

export async function acquireSharedAskLease(redis, ownerId, token, { allowBuildOverlap = false } = {}) {
  const ownerKey = `security:owner-execution:${ownerId}`;
  const keys = [ownerKey, `${ownerKey}:ask-leases`];
  const args = allowBuildOverlap ? [ASK_BARRIER, token, LEASE_MS, BUILD_LEASE_PREFIX] : [ASK_BARRIER, token, LEASE_MS];
  const admitted = await redis.eval(`
    ${redisNow}
    local owner = redis.call('get', KEYS[1])
    ${allowBuildOverlap ? `local isBuild = owner and string.sub(owner, 1, #ARGV[4]) == ARGV[4]
    if owner and owner ~= ARGV[1] and not isBuild then return 0 end` : `if owner and owner ~= ARGV[1] then return 0 end`}
    redis.call('zremrangebyscore', KEYS[2], '-inf', now)
    redis.call('zadd', KEYS[2], now + tonumber(ARGV[3]), ARGV[2])
    redis.call('pexpire', KEYS[2], ARGV[3])
    ${allowBuildOverlap ? `if not isBuild then redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[3]) end` : `redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[3])`}
    return 1
  `, { keys, arguments: args });
  if (!admitted) return null;
  return createSharedAskLeaseHandle(redis, ownerId, token, { allowBuildOverlap });
}

// Uses the same tenant key as HTTP admission; recovery cannot bypass active requests.
const VALID_LANES = new Set(['build', 'research']);

export function acquireLocalOwnerExecutionLease(ownerId, shareKey = null, { lane = null } = {}) {
  const existing = localOwners.get(ownerId);
  if (VALID_LANES.has(lane)) {
    if (existing?.exclusive) {
      throw Object.assign(new Error('Execution busy'), { code: 'EXECUTION_BUSY', status: 429 });
    }
    const currentSlot = existing?.lanes?.[lane] || null;
    if (currentSlot && (!shareKey || currentSlot.shareKey !== shareKey || !currentSlot.acceptingSubscribers)) {
      const limitReason = lane === 'build' ? 'BUILD_ALREADY_RUNNING' : 'RESEARCH_ALREADY_RUNNING';
      throw Object.assign(new Error('Execution busy'), {
        code: lane === 'build' ? 'BUILD_ALREADY_RUNNING' : 'EXECUTION_BUSY',
        limitReason,
        status: 429,
      });
    }
    const container = existing || { lanes: { build: null, research: null }, exclusive: null };
    const slotRecord = currentSlot || { shareKey, acceptingSubscribers: false };
    container.lanes[lane] = slotRecord;
    localOwners.set(ownerId, container);
    let released = false;
    return {
      assertOwned: async () => {
        if (released || localOwners.get(ownerId)?.lanes?.[lane] !== slotRecord) {
          throw Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' });
        }
      },
      allowSubscribers: () => {
        if (!currentSlot && shareKey && !released) slotRecord.acceptingSubscribers = true;
      },
      release: async () => {
        if (released) return;
        released = true;
        if (!currentSlot && container.lanes[lane] === slotRecord) {
          container.lanes[lane] = null;
          if (!container.exclusive && !container.lanes.build && !container.lanes.research) localOwners.delete(ownerId);
        }
      },
    };
  }

  if (existing && (existing.lanes?.build || existing.lanes?.research || !shareKey || existing.shareKey !== shareKey || !existing.acceptingSubscribers)) {
    throw Object.assign(new Error('Execution busy'), { code: 'EXECUTION_BUSY', status: 429 });
  }
  const record = existing || { shareKey, acceptingSubscribers: false, exclusive: true };
  if (!existing) localOwners.set(ownerId, record);
  let released = false;
  return {
    assertOwned: async () => {
      if (released || localOwners.get(ownerId) !== record) {
        throw Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' });
      }
    },
    allowSubscribers: () => {
      if (!existing && shareKey && !released) record.acceptingSubscribers = true;
    },
    release: async () => {
      if (released) return;
      released = true;
      if (!existing) localOwners.delete(ownerId);
    },
  };
}

export async function acquireOwnerExecutionLease(redis, ownerId, controller, { lane = null } = {}) {
  if (!redis?.isReady) {
    if (process.env.NODE_ENV === 'production' || redis) throw Object.assign(new Error('Execution unavailable'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
    return acquireLocalOwnerExecutionLease(ownerId, null, { lane });
  }
  const supportsAtomicLua = Boolean(
    typeof redis.eval === 'function' &&
    (typeof redis.sendCommand === 'function' || redis.supportsAtomicLua === true)
  );
  const token = randomUUID();
  if (lane && supportsAtomicLua) {
    const acquired = await acquireLaneOwnerLease(redis, ownerId, lane, token);
    if (acquired !== 'OK') {
      const limitReason = acquired === 'SAME_LANE_BUSY'
        ? (lane === 'build' ? 'BUILD_ALREADY_RUNNING' : 'RESEARCH_ALREADY_RUNNING')
        : undefined;
      throw Object.assign(new Error('Execution busy'), {
        code: limitReason === 'BUILD_ALREADY_RUNNING' ? 'BUILD_ALREADY_RUNNING' : 'EXECUTION_BUSY',
        ...(limitReason ? { limitReason } : {}),
        status: 429,
      });
    }
    let released = false, renewing = false;
    const heartbeat = setInterval(async () => {
      if (renewing || released) return;
      renewing = true;
      try {
        if (!await renewLaneOwnerLease(redis, ownerId, lane, token)) throw new Error('Lease lost');
      } catch { controller.abort(Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' })); }
      finally { renewing = false; }
    }, 30000);
    heartbeat.unref();
    return {
      assertOwned: async () => {
        if (released || !await isLaneOwnerLeaseOwned(redis, ownerId, lane, token)) {
          throw Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' });
        }
      },
      release: async () => {
        if (released) return;
        released = true; clearInterval(heartbeat);
        await releaseLaneOwnerLease(redis, ownerId, lane, token).catch(() => {});
      },
    };
  }
  const key = `security:owner-execution:${ownerId}`;
  if (!await redis.set(key, token, { NX: true, PX: 180000 })) throw Object.assign(new Error('Execution busy'), { code: 'EXECUTION_BUSY', status: 429 });
  let released = false, renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing || released) return;
    renewing = true;
    try {
      if (!await redis.eval("if redis.call('get',KEYS[1]) ~= ARGV[1] then return 0 end; return redis.call('pexpire',KEYS[1],180000)", { keys: [key], arguments: [token] })) throw new Error('Lease lost');
    } catch { controller.abort(Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' })); }
    finally { renewing = false; }
  }, 30000);
  heartbeat.unref();
  return { assertOwned: async () => {
    if (released || !redis.isReady || await redis.get(key) !== token) throw Object.assign(new Error('Execution lease lost'), { code: 'EXECUTION_LOCK_LOST' });
  }, release: async () => {
    if (released) return;
    released = true; clearInterval(heartbeat);
    await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end; return 0", { keys: [key], arguments: [token] }).catch(() => {});
  } };
}
