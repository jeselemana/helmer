import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FilePlannerRepository } from "../src/repositories/file-planner-repository.js";
import { syncCoreStores } from "../src/services/infra/startup-sync.js";

function createMockRedis() {
  const store = new Map();
  return {
    isReady: true,
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value) {
      store.set(key, value);
      return "OK";
    },
    async del(key) {
      return store.delete(key) ? 1 : 0;
    },
  };
}

async function makeTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeChat(ownerId, id = randomUUID(), title = "Chat") {
  const now = new Date().toISOString();
  return {
    id,
    ownerId,
    scope: "ask",
    title,
    messages: [{ id: randomUUID(), role: "user", content: "hi", createdAt: now }],
    createdAt: now,
    updatedAt: now,
  };
}

function makeStrategy(ownerId, id = randomUUID(), title = "Strategy") {
  const now = new Date().toISOString();
  return {
    id,
    ownerId,
    title,
    brief: "Brief",
    status: "saved",
    createdAt: now,
    updatedAt: now,
  };
}

function makeTask(ownerId, id = randomUUID(), text = "Task") {
  const now = new Date().toISOString();
  return {
    id,
    ownerId,
    text,
    title: text,
    status: "todo",
    completed: false,
    createdAt: now,
    updatedAt: now,
  };
}

test("FileChatRepository skips redundant cloud/index writes when legacy chats already exist and skips re-scanning on cold starts", async (t) => {
  const dir1 = await makeTempDir(t, "helmer-cold-chat-1-");
  const dir2 = await makeTempDir(t, "helmer-cold-chat-2-");
  const dir3 = await makeTempDir(t, "helmer-cold-chat-3-");

  const ownerA = `usr_${randomUUID()}`;
  const ownerB = `usr_${randomUUID()}`;
  const chatsA = Array.from({ length: 15 }, (_, i) => makeChat(ownerA, randomUUID(), `A-${i}`));
  const chatsB = Array.from({ length: 10 }, (_, i) => makeChat(ownerB, randomUUID(), `B-${i}`));
  const legacyChats = [...chatsA, ...chatsB];

  const redis = createMockRedis();
  const cloudShards = new Map();
  const cloudMarkers = new Map();
  const legacyArchive = [...legacyChats];

  let readLegacyCalls = 0;
  let readShardCalls = 0;
  let writeShardCalls = 0;
  let writeIndexCalls = 0;
  let writeMarkerCalls = 0;

  const makeRepo = (dir, redisClient) => {
    const repo = new FileChatRepository(path.join(dir, "chats.json"), redisClient, {
      cloud: true,
      async readCloud(tenantKey) {
        readShardCalls++;
        const entry = cloudShards.get(tenantKey);
        if (!entry) return { record: null, etag: null, notFound: true, tombstone: false };
        return { record: structuredClone(entry.record), etag: entry.etag, notFound: false, tombstone: false };
      },
      async writeCloud(tenantKey, data, expectedEtag) {
        writeShardCalls++;
        const current = cloudShards.get(tenantKey);
        if (expectedEtag && current && current.etag !== expectedEtag) return false;
        cloudShards.set(tenantKey, { record: structuredClone(data), etag: `etag-${writeShardCalls}` });
        return true;
      },
      async readChatOwnerIndex() {
        return { record: null, etag: null, notFound: true };
      },
      async writeChatOwnerIndex() {
        writeIndexCalls++;
        return true;
      },
      async readLegacyCloud() {
        readLegacyCalls++;
        return { record: structuredClone(legacyArchive), etag: "legacy-1", notFound: false };
      },
      async readMigrationMarkerCloud() {
        const marker = cloudMarkers.get("chats");
        return marker
          ? { record: structuredClone(marker), etag: "marker-1", notFound: false }
          : { record: null, etag: null, notFound: true };
      },
      async writeMigrationMarkerCloud(marker) {
        writeMarkerCalls++;
        cloudMarkers.set("chats", structuredClone(marker));
        return true;
      },
    });
    return repo;
  };

  // Seed authoritative cloud shards matching all 25 legacy chats
  const keyA = makeRepo(dir1, redis).tenantKey(ownerA);
  const keyB = makeRepo(dir1, redis).tenantKey(ownerB);
  cloudShards.set(keyA, { record: structuredClone(chatsA), etag: "seed-a" });
  cloudShards.set(keyB, { record: structuredClone(chatsB), etag: "seed-b" });

  // Boot 1: empty ephemeral disk, legacy R2 chats.json still present
  const repo1 = makeRepo(dir1, redis);
  await repo1.ensure();

  assert.equal(readLegacyCalls, 1, "Boot 1 should read legacy R2 chats.json once");
  assert.equal(writeShardCalls, 0, "Zero-diff migration must not rewrite existing cloud shards");
  assert.equal(writeIndexCalls, 0, "Zero-diff migration must not overwrite chat-owner indexes for untouched chats");
  assert.equal(writeMarkerCalls, 1, "Durable cloud migration marker must be written");
  assert.ok(redis.store.has(repo1.migrationMarkerRedisKey), "Redis migration marker must be written");
  assert.equal(legacyArchive.length, 25, "Legacy R2 chats.json must never be deleted");

  // Boot 2: fresh instance on empty ephemeral disk with warm Redis marker
  readLegacyCalls = 0;
  readShardCalls = 0;
  const repo2 = makeRepo(dir2, redis);
  const boot2Result = await repo2.ensureMigrated();
  assert.equal(boot2Result.skipped, true);
  assert.equal(readLegacyCalls, 0, "Boot 2 must skip legacy R2 download");
  assert.equal(readShardCalls, 0, "Boot 2 must skip tenant shard reads");

  // Boot 2b: cold Redis + empty ephemeral disk, durable R2 marker present
  const coldRedis = createMockRedis();
  readLegacyCalls = 0;
  readShardCalls = 0;
  const repo3 = makeRepo(dir3, coldRedis);
  const boot3Result = await repo3.ensureMigrated();
  assert.equal(boot3Result.skipped, true);
  assert.equal(readLegacyCalls, 0, "Cold-Redis boot must skip legacy R2 download via R2 marker");
  assert.equal(readShardCalls, 0, "Cold-Redis boot must skip tenant shard reads via R2 marker");
  assert.ok(coldRedis.store.has(repo3.migrationMarkerRedisKey), "R2 marker should backfill Redis");

  // On-demand readTenant/list still reads fresh cloud data without startup readAll()
  const onDemandList = await repo3.list(ownerA);
  assert.equal(onDemandList.length, 15);
  assert.equal(readShardCalls, 1, "On-demand list() must fetch only the requested tenant shard");
});

test("FileChatRepository migrates only genuinely new legacy chats and indexes only newly added chat IDs", async (t) => {
  const dir = await makeTempDir(t, "helmer-cold-chat-new-");
  const owner = `usr_${randomUUID()}`;
  const existingChat = makeChat(owner, randomUUID(), "Existing");
  const newChat = makeChat(owner, randomUUID(), "New Legacy");

  const redis = createMockRedis();
  const cloudShards = new Map();
  const indexedChatIds = [];
  let writeShardCalls = 0;
  const cloudMarkers = new Map();

  const repo = new FileChatRepository(path.join(dir, "chats.json"), redis, {
    cloud: true,
    async readCloud(tenantKey) {
      const entry = cloudShards.get(tenantKey);
      if (!entry) return { record: null, etag: null, notFound: true, tombstone: false };
      return { record: structuredClone(entry.record), etag: entry.etag, notFound: false, tombstone: false };
    },
    async writeCloud(tenantKey, data, expectedEtag) {
      writeShardCalls++;
      const current = cloudShards.get(tenantKey);
      if (expectedEtag && current && current.etag !== expectedEtag) return false;
      cloudShards.set(tenantKey, { record: structuredClone(data), etag: `etag-${writeShardCalls}` });
      return true;
    },
    async readChatOwnerIndex() {
      return { record: null, etag: null, notFound: true };
    },
    async writeChatOwnerIndex(chatId) {
      indexedChatIds.push(chatId);
      return true;
    },
    async readLegacyCloud() {
      return { record: structuredClone([existingChat, newChat]), etag: "legacy-1", notFound: false };
    },
    async readMigrationMarkerCloud() {
      const marker = cloudMarkers.get("chats");
      return marker ? { record: marker, etag: "m1", notFound: false } : { record: null, etag: null, notFound: true };
    },
    async writeMigrationMarkerCloud(marker) {
      cloudMarkers.set("chats", marker);
      return true;
    },
  });

  cloudShards.set(repo.tenantKey(owner), { record: [existingChat], etag: "seed" });
  const result = await repo.ensureMigrated();
  assert.equal(result.migratedCount, 1);
  assert.equal(writeShardCalls, 1);
  assert.deepEqual(indexedChatIds, [newChat.id], "Only newly migrated chat ID should be indexed");

  const stored = cloudShards.get(repo.tenantKey(owner)).record;
  assert.deepEqual(stored.map((c) => c.id).sort(), [existingChat.id, newChat.id].sort());
});

test("FileChatRepository does not write completion marker when legacy R2 read fails transiently", async (t) => {
  const dir = await makeTempDir(t, "helmer-cold-chat-err-");
  const owner = `usr_${randomUUID()}`;
  const legacyChat = makeChat(owner, randomUUID(), "Retry Me");
  const redis = createMockRedis();
  const cloudShards = new Map();
  const cloudMarkers = new Map();
  let failLegacyRead = true;
  let writeMarkerCalls = 0;

  const makeRepo = () =>
    new FileChatRepository(path.join(dir, "chats.json"), redis, {
      cloud: true,
      async readCloud(tenantKey) {
        const entry = cloudShards.get(tenantKey);
        if (!entry) return { record: null, etag: null, notFound: true, tombstone: false };
        return { record: structuredClone(entry.record), etag: entry.etag, notFound: false, tombstone: false };
      },
      async writeCloud(tenantKey, data) {
        cloudShards.set(tenantKey, { record: structuredClone(data), etag: "e1" });
        return true;
      },
      async readChatOwnerIndex() {
        return { record: null, etag: null, notFound: true };
      },
      async writeChatOwnerIndex() {
        return true;
      },
      async readLegacyCloud() {
        if (failLegacyRead) throw new Error("R2 transient 503");
        return { record: [legacyChat], etag: "l1", notFound: false };
      },
      async readMigrationMarkerCloud() {
        const marker = cloudMarkers.get("chats");
        return marker ? { record: marker, etag: "m1", notFound: false } : { record: null, etag: null, notFound: true };
      },
      async writeMigrationMarkerCloud(marker) {
        writeMarkerCalls++;
        cloudMarkers.set("chats", marker);
        return true;
      },
    });

  const repo1 = makeRepo();
  await repo1.ensure();
  assert.equal(writeMarkerCalls, 0, "Transient R2 read failure must not persist completion marker");
  assert.equal(redis.store.has(repo1.migrationMarkerRedisKey), false);

  failLegacyRead = false;
  const repo2 = makeRepo();
  const res = await repo2.ensureMigrated();
  assert.equal(res.migratedCount, 1);
  assert.equal(writeMarkerCalls, 1);
});

test("FileStrategyRepository skips legacy R2 re-scan across cold starts while preserving local legacy migration", async (t) => {
  const dir1 = await makeTempDir(t, "helmer-cold-strat-1-");
  const dir2 = await makeTempDir(t, "helmer-cold-strat-2-");
  const dir3 = await makeTempDir(t, "helmer-cold-strat-3-");

  const owner = `usr_${randomUUID()}`;
  const seeded = makeStrategy(owner, randomUUID(), "Seeded");
  const localLegacy = makeStrategy(owner, randomUUID(), "Local Legacy");
  const redis = createMockRedis();
  const cloudShards = new Map();
  const cloudMarkers = new Map();
  let readLegacyCalls = 0;
  let readShardCalls = 0;

  const makeRepo = (dir) =>
    new FileStrategyRepository(path.join(dir, "strategies.json"), redis, {
      cloud: true,
      async readCloud(tenantKey) {
        readShardCalls++;
        const entry = cloudShards.get(tenantKey);
        if (!entry) return { record: null, etag: null, notFound: true, tombstone: false };
        return { record: structuredClone(entry.record), etag: entry.etag, notFound: false, tombstone: false };
      },
      async writeCloud(tenantKey, data, expectedEtag) {
        const current = cloudShards.get(tenantKey);
        if (expectedEtag && current && current.etag !== expectedEtag) return false;
        cloudShards.set(tenantKey, { record: structuredClone(data), etag: `etag-${Math.random()}` });
        return true;
      },
      async readLegacyCloud() {
        readLegacyCalls++;
        return { record: [seeded], etag: "legacy-s1", notFound: false };
      },
      async readMigrationMarkerCloud() {
        const marker = cloudMarkers.get("strategies");
        return marker ? { record: marker, etag: "m1", notFound: false } : { record: null, etag: null, notFound: true };
      },
      async writeMigrationMarkerCloud(marker) {
        cloudMarkers.set("strategies", marker);
        return true;
      },
    });

  const repo1 = makeRepo(dir1);
  cloudShards.set(repo1.tenantKey(owner), { record: [seeded], etag: "s1" });
  await repo1.ensure();
  assert.equal(readLegacyCalls, 1);
  assert.ok(cloudMarkers.has("strategies"));

  // Boot 2: empty disk -> skips both legacy and shard reads
  readLegacyCalls = 0;
  readShardCalls = 0;
  const repo2 = makeRepo(dir2);
  const res2 = await repo2.ensureMigrated();
  assert.equal(res2.skipped, true);
  assert.equal(readLegacyCalls, 0);
  assert.equal(readShardCalls, 0);

  // On-demand list still reads R2 shard cleanly
  const list2 = await repo2.list(owner);
  assert.equal(list2.length, 1);
  assert.equal(list2[0].id, seeded.id);

  // Local legacy strategies.json still migrates even when durable marker exists
  await fs.writeFile(path.join(dir3, "strategies.json"), JSON.stringify([localLegacy]), "utf8");
  const repo3 = makeRepo(dir3);
  const res3 = await repo3.ensureMigrated();
  assert.equal(res3.migratedCount, 1);
  assert.equal(cloudShards.get(repo3.tenantKey(owner)).record.length, 2);
});

test("FilePlannerRepository writes durable cloud/Redis marker and skips legacy R2 re-scan on cold start", async (t) => {
  const dir1 = await makeTempDir(t, "helmer-cold-plan-1-");
  const dir2 = await makeTempDir(t, "helmer-cold-plan-2-");
  const owner = `usr_${randomUUID()}`;
  const task = makeTask(owner, randomUUID(), "Cold-start task");
  const redis = createMockRedis();
  const cloudShards = new Map();
  const cloudMarkers = new Map();
  let readLegacyCalls = 0;
  let readShardCalls = 0;

  const makeRepo = (dir, redisClient) =>
    new FilePlannerRepository(path.join(dir, "planner.json"), redisClient, {
      cloud: true,
      async readCloud(tenantKey) {
        readShardCalls++;
        const entry = cloudShards.get(tenantKey);
        if (!entry) return { record: null, etag: null, notFound: true, tombstone: false };
        return { record: structuredClone(entry.record), etag: entry.etag, notFound: false, tombstone: false };
      },
      async writeCloud(tenantKey, data, expectedEtag) {
        const current = cloudShards.get(tenantKey);
        if (expectedEtag && current && current.etag !== expectedEtag) return false;
        cloudShards.set(tenantKey, { record: structuredClone(data), etag: `p-${Math.random()}` });
        return true;
      },
      async readLegacyCloud() {
        readLegacyCalls++;
        return { record: [task], etag: "legacy-p1", notFound: false };
      },
      async readMigrationMarkerCloud() {
        const marker = cloudMarkers.get("planner");
        return marker ? { record: marker, etag: "m1", notFound: false } : { record: null, etag: null, notFound: true };
      },
      async writeMigrationMarkerCloud(marker) {
        cloudMarkers.set("planner", marker);
        return true;
      },
    });

  const repo1 = makeRepo(dir1, redis);
  await repo1.ensure();
  assert.equal(readLegacyCalls, 1);
  assert.ok(cloudMarkers.has("planner"));
  assert.ok(redis.store.has(repo1.migrationMarkerRedisKey));

  const localMarkerExists = await fs.access(path.join(dir1, "planner", ".migration_done")).then(() => true, () => false);
  assert.equal(localMarkerExists, true);

  // Boot 2: empty disk & cold Redis -> uses R2 marker, skips legacy & shard reads
  readLegacyCalls = 0;
  readShardCalls = 0;
  const repo2 = makeRepo(dir2, createMockRedis());
  const res2 = await repo2.ensureMigrated();
  assert.equal(res2.skipped, true);
  assert.equal(readLegacyCalls, 0);
  assert.equal(readShardCalls, 0);

  // On-demand list still returns migrated task
  const tasks = await repo2.list(owner);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, task.id);
});

test("syncCoreStores avoids full-bucket R2 scans and reuses preloaded users.json in production", async () => {
  const calls = [];
  const fakeUserStore = { users: [{ id: "u1", email: "admin@example.com" }] };
  let receivedPreloaded = null;

  await syncCoreStores({
    r2Configured: true,
    isProduction: true,
    userRepository: {
      async syncFromR2() {
        calls.push("user.syncFromR2");
        return fakeUserStore;
      },
      async readStore() {
        calls.push("user.readStore");
        return fakeUserStore;
      },
    },
    authStore: {
      async read() {
        calls.push("auth.read");
        return {};
      },
    },
    strategyRepository: {
      async ensure() { calls.push("strategy.ensure"); },
      async readAll() { calls.push("strategy.readAll"); throw new Error("Must not call readAll"); },
    },
    chatRepository: {
      async ensure() { calls.push("chat.ensure"); },
      async readAll() { calls.push("chat.readAll"); throw new Error("Must not call readAll"); },
    },
    plannerRepository: {
      async ensure() { calls.push("planner.ensure"); },
      async readAll() { calls.push("planner.readAll"); throw new Error("Must not call readAll"); },
    },
    aiLearningRepository: {
      async readStore() { calls.push("learning.readStore"); throw new Error("Must not call readStore"); },
      async ensure() { calls.push("learning.ensure"); },
    },
    telemetryRepository: {
      async readStore() { calls.push("telemetry.readStore"); throw new Error("Must not call readStore"); },
      async ensure() { calls.push("telemetry.ensure"); },
    },
    async refreshAdminIdentities(preloaded) {
      calls.push("refreshAdminIdentities");
      receivedPreloaded = preloaded;
    },
    logger: { log() {}, warn() {} },
  });

  assert.deepEqual(receivedPreloaded, fakeUserStore);
  assert.ok(calls.includes("user.syncFromR2"));
  assert.ok(calls.includes("strategy.ensure"));
  assert.ok(calls.includes("chat.ensure"));
  assert.ok(calls.includes("planner.ensure"));
  assert.ok(!calls.includes("strategy.readAll"));
  assert.ok(!calls.includes("chat.readAll"));
  assert.ok(!calls.includes("planner.readAll"));
  assert.ok(!calls.includes("learning.readStore"));
  assert.ok(!calls.includes("telemetry.readStore"));
  assert.ok(!calls.includes("learning.ensure"));
  assert.ok(!calls.includes("telemetry.ensure"));

  // Fail-closed in production when required store sync fails
  await assert.rejects(
    syncCoreStores({
      r2Configured: true,
      isProduction: true,
      userRepository: { async syncFromR2() { throw new Error("R2 down"); } },
      authStore: { async read() { return {}; } },
      strategyRepository: { async ensure() {} },
      chatRepository: { async ensure() {} },
      plannerRepository: { async ensure() {} },
      refreshAdminIdentities: async () => {},
      logger: { log() {}, warn() {} },
    }),
    /Required storage initialization failed/,
  );

  // Local mode ensures all local stores without throwing
  const localCalls = [];
  await syncCoreStores({
    r2Configured: false,
    isProduction: false,
    userRepository: { async readStore() { localCalls.push("user.readStore"); return { users: [] }; } },
    authStore: { async read() { localCalls.push("auth.read"); return {}; } },
    strategyRepository: { async ensure() { localCalls.push("strategy.ensure"); } },
    chatRepository: { async ensure() { localCalls.push("chat.ensure"); } },
    plannerRepository: { async ensure() { localCalls.push("planner.ensure"); } },
    aiLearningRepository: { async ensure() { localCalls.push("learning.ensure"); } },
    telemetryRepository: { async ensure() { localCalls.push("telemetry.ensure"); } },
    refreshAdminIdentities: async () => { localCalls.push("refreshAdminIdentities"); },
    logger: { log() {}, warn() {} },
  });
  assert.ok(localCalls.includes("learning.ensure"));
  assert.ok(localCalls.includes("telemetry.ensure"));
});
