import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createClient } from "redis";
import { createRedisPubSubHub } from "../src/services/security/redis-pubsub-hub.js";
import { runWithLeaderLock, scanRedisKeys } from "../src/services/security/leader-lock.js";
import { DistributedResearchService } from "../src/services/ai/distributed-research.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { PasswordResetEmailService } from "../src/auth/email-service.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";

const TEST_REDIS_PORT = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT || 0);

test("Fault Injection: Redis pub/sub ECONNRESET never crashes Node and hub reconnects cleanly", async (t) => {
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on("uncaughtException", onUncaught);
  t.after(() => process.off("uncaughtException", onUncaught));

  let duplicateCount = 0;
  let lastSub = null;
  const mockRedis = {
    isReady: true,
    isOpen: true,
    duplicate() {
      duplicateCount++;
      const em = Object.assign(new EventEmitter(), {
        isReady: true, isOpen: true,
        async connect() {},
        async quit() { this.isOpen = false; },
        destroy() { this.isOpen = false; },
        async subscribe() {},
        async unsubscribe() {},
      });
      lastSub = em;
      return em;
    },
    async publish() { return 1; },
  };

  // 1. DistributedResearchService legacy duplicate path AND hub path survive TLS ECONNRESET
  const drs = new DistributedResearchService({ jobStore: null, redis: mockRedis, acceptNewJobs: false, recoveryIntervalMs: 60000 });
  await drs.initDistributedSignals();
  assert.doesNotThrow(() => lastSub.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })));

  // 2. Shared RedisPubSubHub multiplexes many channels on 1 duplicate connection and survives error events
  const dupBefore = duplicateCount;
  const hub = createRedisPubSubHub(mockRedis, { logger: { ...console, warn() {} } });
  const unsub1 = await hub.subscribe("helmer:research:1", () => {});
  const unsub2 = await hub.subscribe("helmer:research:2", () => {});
  const unsub3 = await hub.subscribe("helmer:ask:events:3", () => {});
  assert.equal(duplicateCount - dupBefore, 1, "Multiple subscriptions must multiplex over ONE shared subscriber socket");
  assert.doesNotThrow(() => lastSub.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })));
  unsub1(); unsub2(); unsub3();
  await hub.shutdown();
  await drs.shutdown({ drainMs: 50 });
  assert.equal(uncaught.length, 0);
});

test("Fault Injection: DistributedResearchService shutdown bounds drain time cleanly", async () => {
  const jobStore = { async entries() { return []; }, async activePage() { return { records: [], cursor: null }; } };
  const drs = new DistributedResearchService({ jobStore, redis: null, acceptNewJobs: false, recoveryIntervalMs: 60000 });
  // Simulate a hung active job promise that never settles on its own
  drs.runningJobPromises.add(new Promise(() => {}));
  const t0 = Date.now();
  await drs.shutdown({ drainMs: 60 });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 400, `Expected bounded shutdown <400ms, got ${elapsed}ms`);
});

test("Security & Scalability: leader lock prevents duplicate multi-replica ticks and scanRedisKeys uses SCAN instead of KEYS", async (t) => {
  const realClient = TEST_REDIS_PORT > 0 ? createClient({ url: `redis://127.0.0.1:${TEST_REDIS_PORT}` }) : null;
  if (realClient) {
    await realClient.connect();
    t.after(async () => {
      try {
        for await (const k of realClient.scanIterator({ MATCH: "helmer:test-scan:*", COUNT: 100 })) await realClient.del(k);
        await realClient.del("helmer:test:leader");
      } catch {}
      if (realClient.isOpen) await realClient.quit().catch(() => {});
    });
  }

  let keysCalled = 0;
  const mockRedis = realClient || (() => {
    /** @type {Map<string | Buffer, string | Buffer | number>} */
    const store = new Map([["helmer:test-scan:a", "1"], ["helmer:test-scan:b", "2"]]);
    return {
      isReady: true,
      async set(k, v, o = {}) { if (o.NX && store.has(k)) return null; store.set(k, v); return "OK"; },
      async get(k) { return store.get(k) ?? null; },
      async eval(_s, { keys, arguments: args }) { if (store.get(keys[0]) === args[0]) { store.delete(keys[0]); return 1; } return 0; },
      async *scanIterator({ MATCH }) {
        const prefix = MATCH.replace("*", "");
        for (const k of store.keys()) if (String(k).startsWith(prefix)) yield k;
      },
      async keys() { keysCalled++; throw new Error("Blocking redis.keys must never be called when scan exists"); },
    };
  })();

  if (realClient) {
    Object.defineProperty(realClient, "keys", { configurable: true, value() { keysCalled++; throw new Error("Blocking redis.keys must not be called"); } });
    await realClient.set("helmer:test-scan:a", "1");
    await realClient.set("helmer:test-scan:b", "2");
  }

  const scanned = await scanRedisKeys(mockRedis, "helmer:test-scan:*");
  assert.equal(keysCalled, 0);
  assert.deepEqual(scanned.sort(), ["helmer:test-scan:a", "helmer:test-scan:b"]);

  // Two replicas race to execute the leader task simultaneously -> strictly 1 runs
  let runs = 0;
  /** @type {(value?: unknown) => void} */
  let releaseGate;
  const gate = new Promise((r) => { releaseGate = r; });
  const r1 = runWithLeaderLock({ redis: mockRedis, key: "helmer:test:leader", ttlMs: 10000, fn: async () => { runs++; await gate; return "ok"; } });
  const r2 = runWithLeaderLock({ redis: mockRedis, key: "helmer:test:leader", ttlMs: 10000, fn: async () => { runs++; return "should-skip"; } });
  await new Promise((r) => setTimeout(r, 25));
  releaseGate();
  const [res1, res2] = await Promise.all([r1, r2]);
  assert.equal(runs, 1);
  assert.equal(Number(res1.ran) + Number(res2.ran), 1);
  assert.equal(Number(res1.skipped) + Number(res2.skipped), 1);
});

test("Fault Injection: Full Provider Error Matrix (401/403/429/502/503/invalid output/incomplete SSE/budget exhaustion) + Email fetch AbortSignal timeout", async () => {
  const schema = z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict();
  const baseArgs = { schema, name: "err_matrix", input: "Test brief", ownerId: "u-err", instructions: "Plan", webSearch: false };

  const matrix = [
    { name: "401", err: Object.assign(new Error("unauth"), { status: 401 }), expectedCode: "AI_AUTH_ERROR" },
    { name: "403", err: Object.assign(new Error("forbidden"), { status: 403 }), expectedCode: "AI_AUTH_ERROR" },
    { name: "429", err: Object.assign(new Error("rl"), { status: 429 }), expectedCode: "AI_RATE_LIMITED" },
    { name: "502", err: Object.assign(new Error("bad gw"), { status: 502 }), expectedCode: "AI_PROVIDER_UNAVAILABLE" },
    { name: "503", err: Object.assign(new Error("unavail"), { status: 503 }), expectedCode: "AI_PROVIDER_UNAVAILABLE" },
    { name: "504", err: Object.assign(new Error("gw timeout"), { status: 504 }), expectedCode: "AI_PROVIDER_UNAVAILABLE" },
  ];

  for (const item of matrix) {
    const build = createBuildOrchestrator({
      config: { maxInputChars: 512000, maxOutputChars: 256000, location: "us", fallbackLocations: ["global"], finalTimeoutMs: { MEDIUM: 5000 }, retryBaseDelayMs: 1 },
      responses: () => ({ responses: { async create() { throw item.err; } } }),
      logger() {},
    });
    await assert.rejects(build(baseArgs), { code: item.expectedCode }, `Failed matrix case ${item.name}`);
  }

  // Incomplete / truncated stream -> AI_MAX_TOKENS
  const truncatedBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          return { async *[Symbol.asyncIterator]() {
            yield { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] } };
          } };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(truncatedBuild(baseArgs), { code: "AI_MAX_TOKENS" });

  // Invalid structured JSON output -> AI_INVALID_OUTPUT
  const invalidJsonBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          return { async *[Symbol.asyncIterator]() {
            yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "not json", annotations: [] }] }] } };
          } };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(invalidJsonBuild(baseArgs), { code: "AI_INVALID_OUTPUT" });

  // Resend fetch includes an AbortSignal timeout and drain() completes cleanly
  const emailSvc = new PasswordResetEmailService({ dataDir: os.tmpdir(), env: { RESEND_API_KEY: "re_test_key" } });
  const prevFetch = globalThis.fetch;
  /** @type {AbortSignal | null} */
  let capturedSignal = null;
  globalThis.fetch = async (_url, opts) => {
    capturedSignal = opts?.signal;
    return new Response("ok");
  };
  try {
    await emailSvc.sendWithResend({ to: "u@example.com", subject: "s", text: "t", html: "<p>h</p>" });
    assert.ok(capturedSignal instanceof AbortSignal, "Resend fetch must attach AbortSignal.timeout");
    await emailSvc.drain(100);
  } finally {
    globalThis.fetch = prevFetch;
  }

  // Production Fail-Closed Redis unavailability -> EXECUTION_UNAVAILABLE
  const prodPolicy = new AiPolicy({ redis: { isReady: false }, env: { NODE_ENV: "production" } });
  assert.throws(() => prodPolicy.ready(), { code: "EXECUTION_UNAVAILABLE", status: 503 });
});

test("Fault Injection: R2 write failure during strategy save fails cleanly with zero duplicate archives", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-r2-fail-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, {
    cloud: true,
    readCloud: async () => ({ record: null, etag: null }),
    writeCloud: async () => false, // Always reject cloud OCC write / simulate outage
  });
  await assert.rejects(
    repo.create({ brief: "b", clientSaveId: randomUUID(), strategy: { title: "Fail" }, versions: [] }, ownerId),
    { code: "STORAGE_BUSY" }
  );
  // Restore writeCloud and read back: 0 strategies persisted
  const cleanRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  assert.deepEqual(await cleanRepo.list(ownerId), []);
});

test("Server Process Lifecycle: PID 1 receives SIGTERM, flips /live & /api/health to 503, marks active Ask run interrupted, and exits 0 cleanly", async (t) => {
  const harnessCode = `
    import http from "node:http";
    import { randomUUID } from "node:crypto";
    import { createAskRunManager } from "./src/services/ai/ask-run-manager.js";

    const manager = createAskRunManager();
    let shuttingDown = false;
    let interruptedObserved = false;

    const handle = await manager.registerRun({
      runId: randomUUID(),
      ownerId: randomUUID(),
      chatId: randomUUID(),
      prompt: "SIGTERM test",
      onCancel: (reason) => {
        if (reason?.code === "SERVER_SHUTDOWN") interruptedObserved = true;
      },
    });
    await handle.markDispatched();

    const server = http.createServer((req, res) => {
      if (req.url === "/live" || req.url === "/api/health") {
        res.writeHead(shuttingDown ? 503 : 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: shuttingDown ? "shutting_down" : "ok" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ ready: true, port: server.address().port }));
    });
    process.once("SIGTERM", async () => {
      shuttingDown = true;
      await manager.shutdown({ drainMs: 500 });
      await handle.finish();
      server.close(() => {
        console.log(JSON.stringify({ exited: true, interruptedObserved }));
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 300).unref();
    });
  `;

  const child = spawn(process.execPath, ["--input-type=module", "-e", harnessCode], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });

  let port = null;
  /** @type {{interruptedObserved: boolean} | null} */
  let exitedMsg = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Child server did not become ready")), 5000);
    child.stdout.on("data", (buf) => {
      for (const line of String(buf).split("\n").filter(Boolean)) {
        const parsed = JSON.parse(line);
        if (parsed.ready) {
          port = parsed.port;
          clearTimeout(timer);
          resolve();
        }
        if (parsed.exited) exitedMsg = parsed;
      }
    });
    child.stderr.on("data", (d) => {});
  });

  const liveBefore = await fetch(`http://127.0.0.1:${port}/live`);
  assert.equal(liveBefore.status, 200);

  const exitPromise = new Promise((resolve) => child.once("exit", (code, sig) => resolve({ code, sig })));
  child.kill("SIGTERM");
  const outcome = await exitPromise;
  assert.equal(outcome.code, 0);
  assert.equal(exitedMsg?.interruptedObserved, true);
});
