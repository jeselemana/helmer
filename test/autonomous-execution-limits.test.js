import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import { createClient } from "redis";
import { strategyFixture } from "./helpers/build-fixtures.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { createResearchRouter } from "../src/http/research-router.js";
import { DistributedResearchService } from "../src/services/ai/distributed-research.js";
import { ResearchJobStore } from "../src/services/security/research-job-store.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { createBackgroundExecutionLimiter, createBackgroundLimitStatusHandler } from "../src/services/security/background-execution-limits.js";
import {
  acquireLaneOwnerLease,
  isLaneOwnerLeaseOwned,
  renewLaneOwnerLease,
  releaseLaneOwnerLease,
  BUILD_RESEARCH_BARRIER,
} from "../src/services/security/owner-execution-lease.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createAskExecutionGuard } from "../src/http/ask-execution-guard.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { generateStrategy } from "../src/services/ai/strategy-service.js";
import { TRANSLATIONS } from "../public/i18n.js";

const TEST_REDIS_PORT = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT || 0);
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function getRedis(t, ownerIds = []) {
  if (TEST_REDIS_PORT <= 0) return null;
  const client = createClient({ url: `redis://127.0.0.1:${TEST_REDIS_PORT}/8` });
  client.on("error", () => {});
  await client.connect();
  await client.flushDb().catch(() => {});
  t.after(async () => {
    try {
      for (const id of ownerIds) {
        const digest = createHash("sha256").update(String(id)).digest("hex");
        await client.del(`helmer:bg-limits:v1:${digest}`).catch(() => {});
        await client.del(`security:owner-execution:${id}`).catch(() => {});
        await client.del(`security:owner-execution:${id}:build`).catch(() => {});
        await client.del(`security:owner-execution:${id}:research`).catch(() => {});
        await client.del(`security:owner-execution:${id}:ask-leases`).catch(() => {});
      }
      await client.flushDb().catch(() => {});
    } catch {}
    if (client.isOpen) await client.quit().catch(() => {});
  });
  return client;
}

async function createMultiReplicaHarness(t, {
  redis = null,
  customGenerate = null,
  customResearchModel = null,
  orchestrate = null,
  astraAdmission = null,
  limiter = null,
  replicaCount = 2,
  env = { NODE_ENV: "test" },
  allowAsk = false,
  foregroundAttachGraceMs = 3000,
  foregroundDisconnectGraceMs = 1500,
} = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-bg-limits-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userRepo = new FileUserRepository(path.join(dir, "users.json"), null, { cloud: false });
  const users = new Map([
    [ownerA, { id: ownerA, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: false } }],
    [ownerB, { id: ownerB, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: false } }],
  ]);

  const sharedStrategyRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const sharedChatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const researchJobStore = new ResearchJobStore(path.join(dir, "research-jobs-v1"), { cloud: false });

  const prevOpenAi = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-synthetic-bg-limits";
  t.after(() => { if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAi; });

  const stats = { buildCalls: 0, researchCalls: 0, askCalls: 0 };
  const activeLimiter = limiter || createBackgroundExecutionLimiter({ redis, env });

  const replicas = [];
  for (let i = 0; i < replicaCount; i++) {
    const policy = new AiPolicy({
      redis,
      env,
      allowParallelAskChats: true,
      allowParallelBuildAndResearch: true,
    });
    configureProviderPolicy(policy);
    t.after(() => configureProviderPolicy(undefined));

    const geminiClient = {
      models: {
        generateContent: async (params) => {
          stats.researchCalls += 1;
          if (customResearchModel) return customResearchModel(params);
          if (params.config?.tools) {
            return {
              text: "Verified synthetic market insight.",
              candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/data", title: "Source" } }] } }],
            };
          }
          if (params.config?.maxOutputTokens === 1024) {
            return { text: '[{"query":"q1","label":"Step 1"}]' };
          }
          if (String(params.contents || "").includes("hasGap")) {
            return { text: '{"hasGap":false}' };
          }
          return {
            text: "Synthesized Deep Research Report",
            candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/data", title: "Source" } }] } }],
          };
        },
      },
    };

    const researchService = new DistributedResearchService({
      jobStore: researchJobStore,
      redis,
      chatRepository: sharedChatRepo,
      strategyRepository: sharedStrategyRepo,
      geminiClient,
      backgroundExecutionLimiter: activeLimiter,
      foregroundAttachGraceMs,
      foregroundDisconnectGraceMs,
    });
    t.after(() => researchService.shutdown({ drainMs: 500 }));

    const strategyRouter = createStrategyRouter(sharedStrategyRepo, null, {
      redis,
      buildJobStore,
      backgroundExecutionLimiter: activeLimiter,
      ...(astraAdmission ? { astraAdmission } : {}),
      detachBuildOnDisconnect: true,
      preflightProviderCheck: true,
      hasActiveJobForOwner: (ownerId) => researchService.hasActiveJobForOwner(ownerId),
      generationServices: {
        async assessBrief() { return { status: "ready", understanding: "ok", questions: [], assumptions: [] }; },
        generateStrategy: customGenerate
          ? async (payload) => {
              stats.buildCalls += 1;
              return customGenerate(payload);
            }
          : orchestrate
            ? async (payload) => {
                stats.buildCalls += 1;
                return generateStrategy(payload, orchestrate);
              }
            : async (payload) => {
                stats.buildCalls += 1;
                return { ...strategyFixture(), title: `Build ${payload.idempotencyKey?.slice(0, 8) || "ok"}` };
              },
      },
    });
    t.after(() => strategyRouter.shutdown({ abortGraceMs: 200, commitGraceMs: 200 }));

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const guestId = req.get("X-Test-Guest");
      if (guestId) {
        req.ownerId = guestId;
        req.user = null;
        req.auth = null;
        return next();
      }
      const actor = users.get(req.get("X-Test-Owner")) || users.get(ownerA);
      req.ownerId = actor.id;
      req.user = actor;
      req.auth = { user: actor, sessionId: `sess-${actor.id}` };
      next();
    });
    app.use(new PrivacyPolicy({ findById: async (id) => users.get(id) || null }).middleware());
    app.use(policy.middleware());
    app.use("/api/strategy", strategyRouter);
    app.get("/api/background-limits/status", createBackgroundLimitStatusHandler({ backgroundExecutionLimiter: activeLimiter }));
    app.use("/api/ask/research", createResearchRouter({
      researchService,
      chatRepository: sharedChatRepo,
      strategyRepository: sharedStrategyRepo,
      redis,
    }));
    if (allowAsk) {
      app.use("/api/ask", createAskExecutionGuard({
        redis, allowGuest: true, allowParallelChats: true,
        hasActiveJobForOwner: (ownerId) => researchService.hasActiveJobForOwner(ownerId),
      }));
      app.post("/api/ask", createAskHandler({
        configured: () => true, nativeResponses: true, chatRepository: sharedChatRepo,
        strategyRepository: sharedStrategyRepo, plannerRepository: null, researchService,
        learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
        telemetryService: { trackAskQuery: async () => {} }, sanitizeGroundingMetadata: (x) => x,
        generateAsk: async ({ model }) => {
          stats.askCalls += 1;
          return { text: "Ask unaffected OK", model, provider: "openai" };
        },
      }));
    }
    app.use(strategyErrorHandler);

    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    t.after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
    replicas.push({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      researchService,
      strategyRouter,
      policy,
    });
  }

  return { replicas, ownerA, ownerB, users, stats, limiter: activeLimiter, redis };
}

test("1-3 & 16 & 20: Concurrent Build max 1, concurrent Research max 1, 1 Build + 1 Research allowed in parallel, slot release on terminal state, and tenant isolation", async (t) => {
  const buildGate = deferred();
  const researchGate = deferred();
  t.after(() => { buildGate.resolve(); researchGate.resolve(); });

  const buildStarted = deferred();
  const researchStarted = deferred();

  let buildIdx = 0;
  const h = await createMultiReplicaHarness(t, {
    redis: null,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      buildIdx += 1;
      if (buildIdx === 1) {
        buildStarted.resolve();
        await buildGate.promise;
      }
      return { ...strategyFixture(), title: `Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      if (params.config?.maxOutputTokens === 1024) {
        researchStarted.resolve();
        await researchGate.promise;
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const base = h.replicas[0].baseUrl;

  // Start Build #1 and hold it active
  const build1Key = randomUUID();
  const build1Req = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": build1Key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Enterprise Build #1 strategic launch plan", idempotencyKey: build1Key, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;

  // Scenario 1: Second Build for same owner MUST be blocked before provider call
  const callsBeforeBuild2 = h.stats.buildCalls;
  const build2Key = randomUUID();
  const build2Res = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": build2Key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Second concurrent Build", idempotencyKey: build2Key, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(build2Res.status, 429);
  const build2Body = await build2Res.json();
  assert.equal(build2Body.code, "BUILD_ALREADY_RUNNING");
  assert.equal(build2Body.limitReason, "BUILD_ALREADY_RUNNING");
  assert.equal(h.stats.buildCalls, callsBeforeBuild2);

  // Scenario 3: Deep Research #1 CAN start in parallel while Build #1 is active!
  const res1Key = randomUUID();
  const res1Create = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": res1Key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Parallel Deep Research while Build runs" }),
  });
  assert.equal(res1Create.status, 202);
  const res1Data = await res1Create.json();
  await researchStarted.promise;

  // Scenario 2: Second Deep Research for same owner MUST be blocked!
  const callsBeforeRes2 = h.stats.researchCalls;
  const res2Key = randomUUID();
  const res2Create = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": res2Key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Second concurrent Research" }),
  });
  assert.equal(res2Create.status, 429);
  const res2Body = await res2Create.json();
  assert.equal(res2Body.code, "EXECUTION_BUSY");
  assert.equal(res2Body.limitReason, "RESEARCH_ALREADY_RUNNING");
  assert.equal(h.stats.researchCalls, callsBeforeRes2);

  // Scenario 20 (Tenant isolation): ownerB is completely unaffected while ownerA runs 1 Build + 1 Research
  const ownerBBuildKey = randomUUID();
  const ownerBBuildRes = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": ownerBBuildKey, "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ brief: "Tenant B isolated Build task", idempotencyKey: ownerBBuildKey, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(ownerBBuildRes.status, 200);

  // Complete both ownerA jobs and wait for settlement
  buildGate.resolve();
  researchGate.resolve();
  const b1 = await build1Req;
  assert.equal(b1.status, 200);
  await h.replicas[0].researchService.waitForAllJobs();
  assert.equal((await h.replicas[0].researchService.getJob(res1Data.jobId, h.ownerA))?.status, "completed");

  // Scenario 16: After terminal completion, both slots are released for new Build and Research
  const buildAfterKey = randomUUID();
  const buildAfterRes = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildAfterKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Sequential Build after slot release", idempotencyKey: buildAfterKey, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(buildAfterRes.status, 200);

  const resAfterKey = randomUUID();
  const resAfterRes = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": resAfterKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Sequential Research after slot release" }),
  });
  assert.equal(resAfterRes.status, 202);
  await h.replicas[0].researchService.waitForAllJobs();
});

test("4-6 & 12: Shared 8/hour limit applies ONLY to background execution; at 8/8 brief prep & foreground succeed while promotion blocks without stopping foreground; rolling 60m expiry & idempotency", async (t) => {
  let fakeNow = Date.UTC(2026, 11, 11, 12, 0, 0);
  const limiter = createBackgroundExecutionLimiter({ nowFn: () => fakeNow });
  let buildGate = null;
  let buildStarted = null;
  let resGate = null;
  let resStarted = null;
  const h = await createMultiReplicaHarness(t, {
    limiter,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      if (buildGate) {
        buildStarted.resolve();
        await buildGate.promise;
      }
      return { ...strategyFixture(), title: `Quota build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      if (resGate && params.config?.maxOutputTokens === 1024) {
        resStarted.resolve();
        await resGate.promise;
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Synthesized Deep Research Report", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  t.after(() => { buildGate?.resolve(); resGate?.resolve(); });
  const base = h.replicas[0].baseUrl;

  // Foreground-only completed Build + Research consume 0 background quota
  const fgOnlyKey = randomUUID();
  const fgOnlyRes = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": fgOnlyKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Foreground-only build 0 quota", idempotencyKey: fgOnlyKey, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(fgOnlyRes.status, 200);
  const fgResCreate = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Foreground-only research 0 quota" }),
  });
  assert.equal(fgResCreate.status, 202);
  const { jobId: fgOnlyJobId } = await fgResCreate.json();
  const fgSse = await fetch(`${base}/api/ask/research/jobs/${fgOnlyJobId}/stream`, { headers: { "X-Test-Owner": h.ownerA } });
  assert.match(await fgSse.text(), /"type":"done"/);
  assert.equal((await limiter.inspect(h.ownerA)).committedCount, 0);

  // Execute & promote 4 Builds + 4 Deep Research = 8 shared background tasks
  const firstBuildKey = randomUUID();
  for (let i = 0; i < 4; i++) {
    buildStarted = deferred();
    buildGate = deferred();
    const key = i === 0 ? firstBuildKey : randomUUID();
    const req = fetch(`${base}/api/strategy/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ brief: `Quota build #${i + 1}`, idempotencyKey: key, answers: [], assumptions: [], language: "en" }),
    });
    await buildStarted.promise;
    const promo = await fetch(`${base}/api/strategy/background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ idempotencyKey: key }),
    });
    assert.equal(promo.status, 200);
    // Repeat promotion on same Build is idempotent & does NOT double-charge
    const promoRepeat = await fetch(`${base}/api/strategy/background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ idempotencyKey: key }),
    });
    assert.equal(promoRepeat.status, 200);
    buildGate.resolve();
    assert.equal((await req).status, 200);
    buildGate = null;
    fakeNow += 60_000;
  }
  for (let i = 0; i < 4; i++) {
    resStarted = deferred();
    resGate = deferred();
    const createRes = await fetch(`${base}/api/ask/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ prompt: `Quota research #${i + 1}` }),
    });
    assert.equal(createRes.status, 202);
    const { jobId } = await createRes.json();
    await resStarted.promise;
    const promo = await fetch(`${base}/api/ask/research/jobs/${jobId}/background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
      body: "{}",
    });
    assert.equal(promo.status, 200);
    assert.equal((await promo.json()).background, true);
    resGate.resolve();
    resGate = null;
    await h.replicas[0].researchService.waitForAllJobs();
    fakeNow += 60_000;
  }

  assert.equal((await limiter.inspect(h.ownerA)).committedCount, 8);

  // Scenario 12: Idempotent replay of an earlier Build key does NOT consume a new slot
  const callsBeforeReplay = h.stats.buildCalls;
  const replayRes = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": firstBuildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Quota build #1", idempotencyKey: firstBuildKey, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(replayRes.status, 200);
  assert.equal(h.stats.buildCalls, callsBeforeReplay);

  // At 8/8 quota: Build brief preparation (/assess) succeeds normally!
  const assessRes = await fetch(`${base}/api/strategy/assess`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Brief preparation at 8/8 limit must still work normally" }),
  });
  assert.equal(assessRes.status, 200);

  // At 8/8 quota: 9th Build runs & completes in foreground, while promoting to background fails 429 WITHOUT stopping foreground Build!
  buildStarted = deferred();
  buildGate = deferred();
  const ninthBuildKey = randomUUID();
  const ninthBuildReq = fetch(`${base}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": ninthBuildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Foreground 9th build at 8/8 limit", idempotencyKey: ninthBuildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  const ninthBuildPromo = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: ninthBuildKey }),
  });
  assert.equal(ninthBuildPromo.status, 429);
  assert.ok(Number(ninthBuildPromo.headers.get("Retry-After")) > 0);
  const ninthBuildData = await ninthBuildPromo.json();
  assert.equal(ninthBuildData.code, "BACKGROUND_TASK_LIMIT_REACHED");
  assert.equal(ninthBuildData.limitReason, "HOURLY_LIMIT");
  assert.equal(ninthBuildData.limit, 8);
  assert.equal(ninthBuildData.windowMinutes, 60);
  assert.equal(ninthBuildData.nextAvailableAt, Date.UTC(2026, 11, 11, 12, 0, 0) + 60 * 60 * 1000);
  // Foreground Build #9 MUST finish cleanly despite promotion rejection!
  buildGate.resolve();
  buildGate = null;
  const ninthBuildResp = await ninthBuildReq;
  assert.equal(ninthBuildResp.status, 200);
  assert.match(await ninthBuildResp.text(), /"done":true/);

  // At 8/8 quota: 9th Deep Research runs & completes in foreground with SSE open, while promoting returns 429 WITHOUT cancelling foreground!
  resStarted = deferred();
  resGate = deferred();
  const ninthResCreate = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Foreground 9th research at 8/8 limit" }),
  });
  assert.equal(ninthResCreate.status, 202);
  const { jobId: ninthJobId } = await ninthResCreate.json();
  const ninthResSseReq = fetch(`${base}/api/ask/research/jobs/${ninthJobId}/stream`, { headers: { "X-Test-Owner": h.ownerA } });
  await resStarted.promise;
  const ninthResPromo = await fetch(`${base}/api/ask/research/jobs/${ninthJobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(ninthResPromo.status, 429);
  const ninthResPromoData = await ninthResPromo.json();
  assert.equal(ninthResPromoData.code, "BACKGROUND_TASK_LIMIT_REACHED");
  assert.equal(ninthResPromoData.limitReason, "HOURLY_LIMIT");
  resGate.resolve();
  resGate = null;
  const ninthResSse = await ninthResSseReq;
  assert.match(await ninthResSse.text(), /"type":"done"/);
  assert.equal((await limiter.inspect(h.ownerA)).committedCount, 8);

  // Scenario 6: Advancing clock past 60m from first promoted task frees 1 rolling background slot; 2nd promotion is blocked again at 8/8
  fakeNow = Date.UTC(2026, 11, 11, 12, 0, 0) + 60 * 60 * 1000 + 1;
  buildStarted = deferred();
  buildGate = deferred();
  const tenthKey = randomUUID();
  const tenthReq = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": tenthKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Allowed promotion after rolling expiry", idempotencyKey: tenthKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  const tenthPromo = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: tenthKey }),
  });
  assert.equal(tenthPromo.status, 200);
  buildGate.resolve();
  buildGate = null;
  assert.equal((await tenthReq).status, 200);

  resStarted = deferred();
  resGate = deferred();
  const blockedAgainCreate = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Still at 8 in window for promotion" }),
  });
  assert.equal(blockedAgainCreate.status, 202);
  const { jobId: blockedJobId } = await blockedAgainCreate.json();
  const blockedSse = fetch(`${base}/api/ask/research/jobs/${blockedJobId}/stream`, { headers: { "X-Test-Owner": h.ownerA } });
  await resStarted.promise;
  const blockedAgainPromo = await fetch(`${base}/api/ask/research/jobs/${blockedJobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(blockedAgainPromo.status, 429);
  assert.equal((await blockedAgainPromo.json()).code, "BACKGROUND_TASK_LIMIT_REACHED");
  resGate.resolve();
  resGate = null;
  await (await blockedSse).text();
  await h.replicas[0].researchService.waitForAllJobs();
});

test("7-10: Failed Build & Deep Research (provider errors, 429/5xx, timeout, interrupted, retries) NEVER consume quota and release reservations once", async (t) => {
  let mode = "ok";
  let retryAttempts = 0;
  let buildStarted = null;
  let resStarted = null;
  let failGate = null;
  const limiter = createBackgroundExecutionLimiter({ heartbeatMs: 0 });
  const h = await createMultiReplicaHarness(t, {
    limiter,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      if (buildStarted) buildStarted.resolve();
      if (failGate) await failGate.promise;
      if (mode === "provider_503") throw Object.assign(new Error("Upstream 503"), { code: "AI_PROVIDER_UNAVAILABLE", status: 503 });
      if (mode === "provider_429") throw Object.assign(new Error("Upstream 429"), { code: "AI_RATE_LIMITED", status: 429 });
      if (mode === "timeout") throw Object.assign(new Error("Timeout"), { code: "AI_TIMEOUT", status: 504 });
      if (mode === "invalid") throw Object.assign(new Error("Bad JSON"), { code: "AI_INVALID_OUTPUT", status: 502 });
      if (mode === "retry_then_succeed") {
        retryAttempts += 1;
        return { ...strategyFixture(), title: `Retry Recovered ${retryAttempts}` };
      }
      return { ...strategyFixture(), title: `Build ${idempotencyKey}` };
    },
    customResearchModel: async () => {
      if (resStarted) resStarted.resolve();
      if (failGate) await failGate.promise;
      if (mode === "research_fail") {
        const err = new Error("502 Bad Gateway");
        err.status = 502;
        err.code = "PROVIDER_ERROR";
        throw err;
      }
      return {
        text: "Recovered research",
        candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/r", title: "R" } }] } }],
      };
    },
  });
  t.after(() => failGate?.resolve());
  const base = h.replicas[0].baseUrl;

  for (const errMode of ["provider_503", "provider_429", "timeout", "invalid"]) {
    mode = errMode;
    buildStarted = deferred();
    failGate = deferred();
    const key = randomUUID();
    const req = fetch(`${base}/api/strategy/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ brief: `Fail ${errMode}`, idempotencyKey: key, answers: [], assumptions: [], language: "en" }),
    });
    await buildStarted.promise;
    const promo = await fetch(`${base}/api/strategy/background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ idempotencyKey: key }),
    });
    assert.equal(promo.status, 200);
    failGate.resolve();
    const res = await req;
    assert.ok(res.status >= 400);
  }
  buildStarted = null;
  failGate = null;

  mode = "research_fail";
  resStarted = deferred();
  failGate = deferred();
  const rFailRes = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Research fails in provider stage" }),
  });
  assert.equal(rFailRes.status, 202);
  const { jobId: failJobId } = await rFailRes.json();
  await resStarted.promise;
  const rFailPromo = await fetch(`${base}/api/ask/research/jobs/${failJobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(rFailPromo.status, 200);
  failGate.resolve();
  failGate = null;
  resStarted = null;
  await h.replicas[0].researchService.waitForAllJobs();

  // After all promoted failures above, committedCount & activeCount MUST both be 0!
  const snapshotAfterFailures = await limiter.inspect(h.ownerA);
  assert.equal(snapshotAfterFailures.totalCount, 0);
  assert.equal(snapshotAfterFailures.committedCount, 0);
  assert.equal(snapshotAfterFailures.activeCount, 0);

  // Scenario 10: Transient provider failure triggering automatic retry inside one promoted execution consumes strictly 1 hourly slot
  let orchAttempts = 0;
  let retryGate = deferred();
  let retryStarted = deferred();
  t.after(() => retryGate.resolve());
  const retryLimiter = createBackgroundExecutionLimiter({ heartbeatMs: 0 });
  const retryHarness = await createMultiReplicaHarness(t, {
    limiter: retryLimiter,
    replicaCount: 1,
    orchestrate: createBuildOrchestrator({
      config: { maxInputChars: 512000, maxOutputChars: 512000, location: "us", fallbackLocations: ["global"], finalTimeoutMs: { MEDIUM: 5000 }, retryBaseDelayMs: 1 },
      responses: () => ({
        responses: {
          async create() {
            orchAttempts += 1;
            if (orchAttempts === 1) {
              retryStarted.resolve();
              await retryGate.promise;
              throw Object.assign(new Error("Transient 503"), { status: 503 });
            }
            const json = JSON.stringify({ ...strategyFixture(), title: "Recovered After Auto Retry" });
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: json }] }] } };
              },
            };
          },
        },
      }),
      logger() {},
    }),
  });
  const orchKey = randomUUID();
  const orchReq = fetch(`${retryHarness.replicas[0].baseUrl}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": orchKey, "X-Test-Owner": retryHarness.ownerA },
    body: JSON.stringify({ brief: "Test automatic retry single quota", idempotencyKey: orchKey, answers: [], assumptions: [], language: "en" }),
  });
  await retryStarted.promise;
  const orchPromo = await fetch(`${retryHarness.replicas[0].baseUrl}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": retryHarness.ownerA },
    body: JSON.stringify({ idempotencyKey: orchKey }),
  });
  assert.equal(orchPromo.status, 200);
  retryGate.resolve();
  const orchRes = await orchReq;
  assert.equal(orchRes.status, 200);
  assert.equal(orchAttempts, 2, "Provider called twice due to internal retry");
  assert.equal((await retryLimiter.inspect(retryHarness.ownerA)).committedCount, 1, "Internal retry must consume only 1 hourly slot");

  // Double-release safety check on manual reservation
  const manualRes = await limiter.reserve({ ownerId: h.ownerA, kind: "build", operationId: "double-rel-op" });
  assert.equal(await manualRes.release(), "RELEASED");
  assert.equal(await manualRes.release(), "ALREADY_SETTLED");

  // Scenario 9 (Interrupted / server crash expiry): expired reservation is freed cleanly without consuming hourly limit
  let clock = Date.UTC(2026, 11, 11, 15, 0, 0);
  const crashLimiter = createBackgroundExecutionLimiter({ nowFn: () => clock, leaseMs: 1000, heartbeatMs: 0 });
  await crashLimiter.reserve({ ownerId: h.ownerA, kind: "research", operationId: "crashed-job" });
  assert.equal((await crashLimiter.inspect(h.ownerA)).activeCount, 1);
  clock += 1500;
  assert.equal((await crashLimiter.inspect(h.ownerA)).totalCount, 0);
  assert.equal((await crashLimiter.inspect(h.ownerA)).active.research, null);
});

test("11: User-initiated Stop on promoted Build & Deep Research IS counted, while Stop on foreground-only or unaccepted keys consumes 0 quota", async (t) => {
  const buildGate = deferred();
  const researchGate = deferred();
  let buildStarted = deferred();
  let researchStarted = deferred();
  t.after(() => { buildGate.resolve(); researchGate.resolve(); });

  const h = await createMultiReplicaHarness(t, {
    replicaCount: 1,
    customGenerate: async ({ signal }) => {
      buildStarted.resolve();
      await new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason || new Error("aborted")), { once: true });
        buildGate.promise.then(resolve);
      });
    },
    customResearchModel: async (params) => {
      const abortSignal = params?.config?.abortSignal || params?.abortSignal;
      researchStarted.resolve();
      await new Promise((resolve, reject) => {
        if (abortSignal?.aborted) return reject(abortSignal.reason || new Error("aborted"));
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason || new Error("aborted")), { once: true });
        researchGate.promise.then(resolve);
      });
    },
  });
  const base = h.replicas[0].baseUrl;

  // Cancel unaccepted key -> must NOT count toward quota
  await h.limiter.markUserCancelled({ ownerId: h.ownerA, kind: "build", operationId: "never-started-key" });
  assert.equal((await h.limiter.inspect(h.ownerA)).totalCount, 0);

  // Foreground-only Build & Research user Stop -> 0 background quota consumed!
  const fgBuildKey = randomUUID();
  const fgBuildPromise = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": fgBuildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Foreground cancelled build", idempotencyKey: fgBuildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  await fetch(`${base}/api/strategy/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: fgBuildKey }),
  });
  await fgBuildPromise.catch(() => {});

  buildStarted = deferred();
  // Promoted Build user Stop -> IS committed in the 8/hour quota!
  const buildKey = randomUUID();
  const buildPromise = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Promoted user cancelled build", idempotencyKey: buildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  assert.equal((await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  })).status, 200);
  const cancelBuildRes = await fetch(`${base}/api/strategy/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  });
  assert.equal(cancelBuildRes.status, 200);
  assert.equal((await cancelBuildRes.json()).cancelled, true);
  await buildPromise.catch(() => {});

  // Start Deep Research, promote it, then user clicks Stop (/api/ask/research/jobs/:jobId/cancel) -> IS committed!
  const resKey = randomUUID();
  const resCreate = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": resKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Promoted user cancelled research" }),
  });
  assert.equal(resCreate.status, 202);
  const { jobId } = await resCreate.json();
  await researchStarted.promise;
  assert.equal((await fetch(`${base}/api/ask/research/jobs/${jobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  })).status, 200);
  const cancelRes = await fetch(`${base}/api/ask/research/jobs/${jobId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(cancelRes.status, 200);
  await h.replicas[0].researchService.waitForAllJobs();

  // Both user-cancelled promoted jobs MUST be committed in the hourly quota, and active slots freed!
  const inspect = await h.limiter.inspect(h.ownerA);
  assert.equal(inspect.activeCount, 0);
  assert.equal(inspect.committedCount, 2);
  assert.equal(inspect.totalCount, 2);
});

test("13 & 14: Multi-replica / parallel race condition & cross-replica promotion with real Redis enforces exact concurrent=1 and hourly=8", async (t) => {
  const redis = await getRedis(t, ["race-owner"]);
  const parallelBuildGate = deferred();
  const parallelResearchGate = deferred();
  const parallelBuildStarted = deferred();
  const parallelResearchStarted = deferred();
  t.after(() => { parallelBuildGate.resolve(); parallelResearchGate.resolve(); });

  let holdFirstBuild = false;
  let holdFirstResearch = false;
  let crossPromoGate = null;
  let crossPromoStarted = null;
  t.after(() => crossPromoGate?.resolve());
  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 2,
    customGenerate: async ({ idempotencyKey }) => {
      if (holdFirstBuild) {
        holdFirstBuild = false;
        parallelBuildStarted.resolve();
        await parallelBuildGate.promise;
      } else if (crossPromoGate) {
        crossPromoStarted.resolve();
        await crossPromoGate.promise;
      }
      return { ...strategyFixture(), title: `Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      if (holdFirstResearch && params.config?.maxOutputTokens === 1024) {
        holdFirstResearch = false;
        parallelResearchStarted.resolve();
        await parallelResearchGate.promise;
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const r0 = h.replicas[0].baseUrl;
  const r1 = h.replicas[1].baseUrl;

  // Cross-replica concurrent overlap: Build on Replica 1 + Research on Replica 2 run simultaneously,
  // while 2nd Build on Replica 2 and 2nd Research on Replica 1 are blocked!
  holdFirstBuild = true;
  holdFirstResearch = true;
  const b1Key = randomUUID();
  const b1Promise = fetch(`${r0}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": b1Key, "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ brief: "Replica 1 Build", idempotencyKey: b1Key, answers: [], assumptions: [], language: "en" }),
  });
  await parallelBuildStarted.promise;

  // Cross-replica promotion: Build running on Replica 0 promoted via Replica 1!
  const crossPromoRes = await fetch(`${r1}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ idempotencyKey: b1Key }),
  });
  assert.equal(crossPromoRes.status, 200);

  const r1Res = await fetch(`${r1}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ prompt: "Replica 2 Research alongside Replica 1 Build" }),
  });
  assert.equal(r1Res.status, 202);
  await parallelResearchStarted.promise;

  const b2BlockedKey = randomUUID();
  const b2BlockedOnR1 = await fetch(`${r1}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": b2BlockedKey, "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ brief: "Replica 2 Build blocked", idempotencyKey: b2BlockedKey, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(b2BlockedOnR1.status, 429);
  assert.equal((await b2BlockedOnR1.json()).code, "BUILD_ALREADY_RUNNING");

  const r2BlockedOnR0 = await fetch(`${r0}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ prompt: "Replica 1 Research blocked" }),
  });
  assert.equal(r2BlockedOnR0.status, 429);
  assert.equal((await r2BlockedOnR0.json()).code, "EXECUTION_BUSY");

  parallelBuildGate.resolve();
  parallelResearchGate.resolve();
  assert.equal((await b1Promise).status, 200);
  await Promise.all([
    h.replicas[0].researchService.waitForAllJobs(),
    h.replicas[1].researchService.waitForAllJobs(),
  ]);

  // Atomic 10-way concurrent race condition check across 2 limiter instances sharing Redis (or shared local limiter without Redis)
  const owner = redis ? "race-owner" : h.ownerA;
  const l1 = redis ? createBackgroundExecutionLimiter({ redis, env: { NODE_ENV: "test" }, heartbeatMs: 0 }) : h.limiter;
  const l2 = redis ? createBackgroundExecutionLimiter({ redis, env: { NODE_ENV: "test" }, heartbeatMs: 0 }) : h.limiter;

  // Fire 10 simultaneous Build reserves for the same user -> strictly 1 succeeds, 9 fail!
  const simultaneous = await Promise.allSettled(
    Array.from({ length: 10 }, (_, idx) => (idx % 2 === 0 ? l1 : l2).reserve({
      ownerId: owner,
      kind: "build",
      operationId: `race-build-${idx}`,
    })),
  );
  const winners = simultaneous.filter((r) => r.status === "fulfilled");
  const losers = simultaneous.filter((r) => r.status === "rejected");
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 9);
  for (const l of losers) assert.equal(l.reason.code, "BUILD_ALREADY_RUNNING");
  await winners[0].value.commit("completed");

  // Promote 7 more Build jobs across both replicas (with 1 manual reserve if in-memory -> 8 total)
  const promotedNeeded = redis ? 8 : 7;
  for (let i = 0; i < promotedNeeded; i++) {
    const startReplica = i % 2 === 0 ? r0 : r1;
    const promoReplica = i % 2 === 0 ? r1 : r0;
    crossPromoStarted = deferred();
    crossPromoGate = deferred();
    const key = randomUUID();
    const req = fetch(`${startReplica}/api/strategy/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ brief: `Cross-replica #${i}`, idempotencyKey: key, answers: [], assumptions: [], language: "en" }),
    });
    await crossPromoStarted.promise;
    const promo = await fetch(`${promoReplica}/api/strategy/background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ idempotencyKey: key }),
    });
    assert.equal(promo.status, 200);
    crossPromoGate.resolve();
    crossPromoGate = null;
    assert.equal((await req).status, 200);
  }

  // At 8/8 quota across replicas: foreground SSE Build succeeds, while cross-replica promotion returns 429 without stopping foreground!
  crossPromoStarted = deferred();
  crossPromoGate = deferred();
  const ninthStreamKey = randomUUID();
  const ninthStreamReq = fetch(`${r0}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": ninthStreamKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "9th foreground SSE at 8/8", idempotencyKey: ninthStreamKey, answers: [], assumptions: [], language: "en" }),
  });
  await crossPromoStarted.promise;
  const ninthPromoBlocked = await fetch(`${r1}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: ninthStreamKey }),
  });
  assert.equal(ninthPromoBlocked.status, 429);
  assert.ok(Number(ninthPromoBlocked.headers.get("Retry-After")) > 0);
  assert.equal((await ninthPromoBlocked.json()).code, "BACKGROUND_TASK_LIMIT_REACHED");
  crossPromoGate.resolve();
  crossPromoGate = null;
  const ninthStream = await ninthStreamReq;
  assert.equal(ninthStream.status, 200);
  assert.match(await ninthStream.text(), /"done":true/);
});

test("15: Redis connection error MUST fail closed (503 EXECUTION_UNAVAILABLE) and never fall back to permissive local limits", async () => {
  const brokenRedis = {
    isReady: false,
    eval: async () => { throw new Error("ECONNRESET"); },
  };
  const limiterA = createBackgroundExecutionLimiter({ redis: brokenRedis, env: { NODE_ENV: "production" } });
  await assert.rejects(
    limiterA.reserve({ ownerId: "u1", kind: "build", operationId: "op1" }),
    { code: "EXECUTION_UNAVAILABLE", status: 503 },
  );

  const throwingRedis = {
    isReady: true,
    eval: async () => { throw new Error("READONLY"); },
  };
  const limiterB = createBackgroundExecutionLimiter({ redis: throwingRedis, env: { NODE_ENV: "test" } });
  await assert.rejects(
    limiterB.reserve({ ownerId: "u1", kind: "research", operationId: "op2" }),
    { code: "EXECUTION_UNAVAILABLE", status: 503 },
  );
});

test("17-19: Ask mode unaffected, Astra admission & existing limits preserved, foreground guest Build unchanged", async (t) => {
  const limiter = createBackgroundExecutionLimiter({ heartbeatMs: 0 });
  const h = await createMultiReplicaHarness(t, { limiter, replicaCount: 1, allowAsk: true });
  const base = h.replicas[0].baseUrl;

  // Fill user's shared background quota to 8
  for (let i = 0; i < 8; i++) {
    const r = await limiter.reserve({ ownerId: h.ownerA, kind: i % 2 === 0 ? "build" : "research", operationId: `pre-${i}` });
    await r.commit("completed");
  }

  // Scenario 17: Ordinary Ask STILL works seamlessly when Build/Research quota is exhausted!
  const askRes = await fetch(`${base}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ messages: [{ role: "user", content: "What is CAC?" }], googleSearchEnabled: false }),
  });
  assert.equal(askRes.status, 200);
  assert.equal((await askRes.json()).reply, "Ask unaffected OK");
  assert.equal(h.stats.askCalls, 1);

  // Scenario 18: Astra Build admission preserves its own active/auto limits AND releases background quota if Astra rejects before generation
  const astraLimiter = createBackgroundExecutionLimiter({ heartbeatMs: 0 });
  const astraHarness = await createMultiReplicaHarness(t, {
    limiter: astraLimiter,
    replicaCount: 1,
    astraAdmission: async () => {
      throw Object.assign(new Error("ASTRA_BUILD_ACTIVE"), { code: "ASTRA_BUILD_ACTIVE", status: 409 });
    },
  });
  const blockedAstraKey = randomUUID();
  const blockedAstraRes = await fetch(`${astraHarness.replicas[0].baseUrl}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": blockedAstraKey, "X-Test-Owner": astraHarness.ownerA },
    body: JSON.stringify({ brief: "Astra blocked should release bg limit", idempotencyKey: blockedAstraKey, answers: [], assumptions: [], buildMode: "astra", language: "en" }),
  });
  assert.equal(blockedAstraRes.status, 409);
  assert.equal((await blockedAstraRes.json()).code, "ASTRA_BUILD_ACTIVE");
  assert.equal((await astraLimiter.inspect(astraHarness.ownerA)).totalCount, 0);

  // Scenario 19: Foreground guest Build does NOT consume or get blocked by authenticated background quota
  for (let i = 0; i < 2; i++) {
    const gKey = randomUUID();
    const gRes = await fetch(`${base}/api/strategy/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": gKey, "X-Test-Guest": `guest_${randomUUID()}` },
      body: JSON.stringify({ brief: `Guest foreground build #${i}`, idempotencyKey: gKey, answers: [], assumptions: [], language: "en" }),
    });
    assert.equal(gRes.status, 200);
  }
});

test("UI/UX copy & i18n verification: exact EN/AZ localized strings match Section 5 specification without touching Ask", () => {
  assert.equal(TRANSLATIONS.en.backgroundLimits.buildRunningTitle, "A Build task is already running");
  assert.equal(TRANSLATIONS.en.backgroundLimits.buildRunningBody, "You can run one Build task in the background at a time.");
  assert.equal(TRANSLATIONS.en.backgroundLimits.researchRunningTitle, "A research task is already running");
  assert.equal(TRANSLATIONS.en.backgroundLimits.researchRunningBody, "You can run one Deep Research task in the background at a time.");
  assert.equal(TRANSLATIONS.en.backgroundLimits.hourlyLimitTitle, "Background task limit reached");
  assert.equal(TRANSLATIONS.en.backgroundLimits.hourlyLimitBody, "You can run up to 8 Build and Deep Research background tasks per hour. Please try again later.");
  assert.ok(TRANSLATIONS.az.backgroundLimits.buildRunningTitle.length > 0);
  assert.ok(TRANSLATIONS.az.backgroundLimits.researchRunningTitle.length > 0);
  assert.ok(TRANSLATIONS.az.backgroundLimits.hourlyLimitBody.includes("8"));
});

test("Isolation 1: Active Background Build + rejected Deep Research (400/404/429/503) never disturbs Build lease, reservation, or completion", async (t) => {
  const redis = await getRedis(t);
  const buildGate = deferred();
  const buildStarted = deferred();
  t.after(() => buildGate.resolve());

  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 2,
    customGenerate: async ({ idempotencyKey }) => {
      buildStarted.resolve();
      await buildGate.promise;
      return { ...strategyFixture(), title: `Isolated Build ${idempotencyKey}` };
    },
  });
  const r0 = h.replicas[0].baseUrl;
  const r1 = h.replicas[1].baseUrl;

  const buildKey = randomUUID();
  const buildReq = fetch(`${r0}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Long running Build while Research fails/rejected", idempotencyKey: buildKey, answers: [], assumptions: [], language: "en" }),
  });

  await buildStarted.promise;

  // Promote Build #1 to background so it owns both background limit active slot and owner execution lane
  const promoteBuildRes = await fetch(`${r0}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  });
  assert.equal(promoteBuildRes.status, 200);

  let stateBefore = await h.limiter.inspect(h.ownerA);
  assert.equal(stateBefore.active.build, buildKey);
  assert.equal(stateBefore.activeCount, 1);

  // 1) Rejected Deep Research: 400 validation error
  const badRes = await fetch(`${r1}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "x" }),
  });
  assert.equal(badRes.status, 400);

  // 2) Rejected Deep Research: 404 missing chatId
  const missingChatRes = await fetch(`${r1}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Valid prompt missing chat", chatId: randomUUID() }),
  });
  assert.equal(missingChatRes.status, 404);

  // 3) Rejected Deep Research: 503 acceptNewJobs=false on replica 2
  h.replicas[1].researchService.acceptNewJobs = false;
  const disabledRes = await fetch(`${r1}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Disabled research check" }),
  });
  assert.equal(disabledRes.status, 503);
  h.replicas[1].researchService.acceptNewJobs = true;

  // Build must STILL hold active.build, hourly count == 1 (only Build), and active lease!
  let stateAfterRejections = await h.limiter.inspect(h.ownerA);
  assert.equal(stateAfterRejections.active.build, buildKey);
  assert.equal(stateAfterRejections.totalCount, 1);
  if (redis?.isReady) {
    assert.ok(await redis.get(`security:owner-execution:${h.ownerA}:build`));
  }

  // 4) Start a legitimate concurrent Deep Research while Build is STILL running -> 202 ACCEPTED,
  // then send a second concurrent Deep Research -> 429 RESEARCH_ALREADY_RUNNING!
  const researchGate = deferred();
  t.after(() => researchGate.resolve());
  const originalResearchModel = h.replicas[0].researchService.geminiClient.models.generateContent;
  h.replicas[0].researchService.geminiClient.models.generateContent = async (params) => {
    await researchGate.promise;
    return originalResearchModel(params);
  };

  const res1 = await fetch(`${r0}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Valid concurrent research during active Build" }),
  });
  assert.equal(res1.status, 202);
  const res1Body = await res1.json();
  const promoteRes1 = await fetch(`${r0}/api/ask/research/jobs/${res1Body.jobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(promoteRes1.status, 200);

  const res2 = await fetch(`${r0}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Second concurrent research should be rejected" }),
  });
  assert.equal(res2.status, 429);
  assert.equal((await res2.json()).limitReason, "RESEARCH_ALREADY_RUNNING");

  // Complete Build and verify it succeeds with 200 SSE done event!
  buildGate.resolve();
  const buildResp = await buildReq;
  assert.equal(buildResp.status, 200);
  const sseText = await buildResp.text();
  assert.match(sseText, /"done":true/);

  researchGate.resolve();
  // Wait for research job to reach terminal state and reservation settlement
  let finalLimits = null;
  for (let i = 0; i < 200; i++) {
    const job = await h.replicas[0].researchService.getJob(res1Body.jobId, h.ownerA);
    finalLimits = await h.limiter.inspect(h.ownerA);
    if (job?.status === "completed" && !finalLimits.active.build && !finalLimits.active.research) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const doneJob = await h.replicas[0].researchService.getJob(res1Body.jobId, h.ownerA);
  assert.equal(doneJob?.status, "completed");

  assert.equal(finalLimits.active.build, null);
  assert.equal(finalLimits.active.research, null);
  assert.equal(finalLimits.committedCount, 2);
});

test("Isolation 2: Active Deep Research + rejected Build (400/409/429) never disturbs Research lease, reservation, or completion", async (t) => {
  const redis = await getRedis(t);
  const researchGate = deferred();
  const researchStarted = deferred();
  t.after(() => researchGate.resolve());

  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 2,
    customResearchModel: async (params) => {
      if (params.config?.maxOutputTokens === 1024) {
        researchStarted.resolve();
        await researchGate.promise;
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Research Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const r0 = h.replicas[0].baseUrl;
  const r1 = h.replicas[1].baseUrl;

  const researchOpKey = randomUUID();
  const resInit = await fetch(`${r0}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": researchOpKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Long running Deep Research while Build gets rejected" }),
  });
  assert.equal(resInit.status, 202);
  const { jobId } = await resInit.json();
  await researchStarted.promise;
  assert.equal((await fetch(`${r0}/api/ask/research/jobs/${jobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  })).status, 200);

  // 1) Rejected Build: 400 validation error
  const badBuild = await fetch(`${r1}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "" }),
  });
  assert.equal(badBuild.status, 400);

  // 2) Rejected Build: 409 idempotency mismatch (header vs body)
  const conflictBuild = await fetch(`${r1}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Valid brief text here", idempotencyKey: randomUUID(), answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(conflictBuild.status, 409);

  // Verify Research is STILL running with its reservation intact and Build slot NOT leaked
  const midLimits = await h.limiter.inspect(h.ownerA);
  assert.equal(midLimits.active.research, researchOpKey);
  assert.equal(midLimits.active.build, null);
  assert.equal(midLimits.totalCount, 1);

  // Finish Research cleanly
  researchGate.resolve();
  let finalLimits = null;
  for (let i = 0; i < 200; i++) {
    const job = await h.replicas[0].researchService.getJob(jobId, h.ownerA);
    finalLimits = await h.limiter.inspect(h.ownerA);
    if (job?.status === "completed" && !finalLimits.active.research) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const doneJob = await h.replicas[0].researchService.getJob(jobId, h.ownerA);
  assert.equal(doneJob?.status, "completed");

  assert.equal(finalLimits.active.research, null);
  assert.equal(finalLimits.committedCount, 1);
});

test("Isolation 3: Stopping or failing one active task (Build or Research) leaves the other active task unaffected", async (t) => {
  const redis = await getRedis(t);
  const buildGate = deferred();
  const buildStarted = deferred();
  const researchGate = deferred();
  const researchStarted = deferred();
  t.after(() => { buildGate.resolve(); researchGate.resolve(); });

  let failResearchNext = false;
  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      buildStarted.resolve();
      await buildGate.promise;
      return { ...strategyFixture(), title: `Surviving Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      if (params.config?.maxOutputTokens === 1024) {
        researchStarted.resolve();
        await researchGate.promise;
        if (failResearchNext) throw Object.assign(new Error("Synthetic upstream error"), { status: 502, code: "AI_PROVIDER_UNAVAILABLE" });
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Research Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const base = h.replicas[0].baseUrl;

  // Start Build + Research in parallel, then STOP Research via /cancel
  const buildKey = randomUUID();
  const buildReq = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Build survives cancelled Research", idempotencyKey: buildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  assert.equal((await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  })).status, 200);

  const r1Res = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Research to be stopped by user" }),
  });
  assert.equal(r1Res.status, 202);
  const { jobId: stopJobId } = await r1Res.json();
  await researchStarted.promise;
  assert.equal((await fetch(`${base}/api/ask/research/jobs/${stopJobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  })).status, 200);

  const cancelRes = await fetch(`${base}/api/ask/research/jobs/${stopJobId}/cancel`, { method: "POST" });
  assert.equal(cancelRes.status, 200);
  researchGate.resolve();
  for (let i = 0; i < 200; i++) {
    const job = await h.replicas[0].researchService.getJob(stopJobId, h.ownerA);
    const lim = await h.limiter.inspect(h.ownerA);
    if (job?.status === "cancelled" && !lim.active.research) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // Surviving Build MUST STILL finish with 200 and still own active.build until done!
  assert.equal((await h.limiter.inspect(h.ownerA)).active.build, buildKey);
  buildGate.resolve();
  const buildDone = await buildReq;
  assert.equal(buildDone.status, 200);

  // Stop + Completed Build = 2 committed quota units
  let afterStopLimits = null;
  for (let i = 0; i < 200; i++) {
    afterStopLimits = await h.limiter.inspect(h.ownerA);
    if (!afterStopLimits.active.build && afterStopLimits.committedCount === 2) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(afterStopLimits.committedCount, 2);

  // Now test Failing Research while another Build runs on ownerB: failed Research releases (0 quota), Build completes (+1)
  const buildBGate = deferred();
  const buildBStarted = deferred();
  t.after(() => buildBGate.resolve());
  const h2 = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      buildBStarted.resolve();
      await buildBGate.promise;
      return { ...strategyFixture(), title: `Surviving BuildB ${idempotencyKey}` };
    },
    customResearchModel: async () => {
      throw Object.assign(new Error("Synthetic upstream error"), { status: 502, code: "AI_PROVIDER_UNAVAILABLE" });
    },
  });
  const base2 = h2.replicas[0].baseUrl;
  const bKey = randomUUID();
  const bReq = fetch(`${base2}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": bKey, "X-Test-Owner": h2.ownerB },
    body: JSON.stringify({ brief: "Build survives failed Research", idempotencyKey: bKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildBStarted.promise;
  assert.equal((await fetch(`${base2}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h2.ownerB },
    body: JSON.stringify({ idempotencyKey: bKey }),
  })).status, 200);

  const failRes = await fetch(`${base2}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h2.ownerB },
    body: JSON.stringify({ prompt: "Research fails upstream" }),
  });
  assert.equal(failRes.status, 202);
  const { jobId: failJobId } = await failRes.json();
  await fetch(`${base2}/api/ask/research/jobs/${failJobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h2.ownerB },
    body: "{}",
  });
  for (let i = 0; i < 200; i++) {
    const job = await h2.replicas[0].researchService.getJob(failJobId, h2.ownerB);
    const lim = await h2.limiter.inspect(h2.ownerB);
    if (["failed", "cancelled"].includes(job?.status) && !lim.active.research) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  buildBGate.resolve();
  assert.equal((await bReq).status, 200);
  let finalH2Limits = null;
  for (let i = 0; i < 200; i++) {
    finalH2Limits = await h2.limiter.inspect(h2.ownerB);
    if (!finalH2Limits.active.build && !finalH2Limits.active.research) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(finalH2Limits.committedCount, 1, "Failed Research must release while Build commits");
});

test("Isolation 4: Orphaned BUILD_RESEARCH_BARRIER recovers cleanly without breaking surviving lane", async (t) => {
  const redis = await getRedis(t);
  if (!redis) return;
  const ownerId = `orphan-${randomUUID()}`;
  t.after(async () => {
    await redis.del(
      `security:owner-execution:${ownerId}`,
      `security:owner-execution:${ownerId}:build`,
      `security:owner-execution:${ownerId}:research`,
    ).catch(() => {});
  });

  const buildTok = `build-v1:${randomUUID()}`;
  const researchTok1 = randomUUID();
  const researchTok2 = randomUUID();

  assert.equal(await acquireLaneOwnerLease(redis, ownerId, "build", buildTok), "OK");
  assert.equal(await acquireLaneOwnerLease(redis, ownerId, "research", researchTok1), "OK");
  assert.equal(await redis.get(`security:owner-execution:${ownerId}`), BUILD_RESEARCH_BARRIER);

  // Simulate research lane dying abruptly without release (key expired/deleted while barrier remains)
  await redis.del(`security:owner-execution:${ownerId}:research`);

  // New research request MUST normalize the orphaned barrier and succeed while Build stays alive!
  assert.equal(await acquireLaneOwnerLease(redis, ownerId, "research", researchTok2), "OK");
  assert.equal(await isLaneOwnerLeaseOwned(redis, ownerId, "build", buildTok), true);
  assert.equal(await renewLaneOwnerLease(redis, ownerId, "build", buildTok), 1);
  assert.equal(await isLaneOwnerLeaseOwned(redis, ownerId, "research", researchTok2), true);

  await releaseLaneOwnerLease(redis, ownerId, "research", researchTok2);
  await releaseLaneOwnerLease(redis, ownerId, "build", buildTok);
});

test("Isolation 5: Early-exit getOrCreateGeneration (saved replay / IDEMPOTENCY_CONFLICT) never leaks background reservation", async (t) => {
  const redis = await getRedis(t);
  const limiter = createBackgroundExecutionLimiter({ redis, heartbeatMs: 0 });
  let startGate = deferred();
  let started = deferred();
  t.after(() => startGate.resolve());
  const h = await createMultiReplicaHarness(t, {
    redis,
    limiter,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      started.resolve();
      await startGate.promise;
      return { ...strategyFixture(), title: `Build ${idempotencyKey}` };
    },
  });
  const base = h.replicas[0].baseUrl;

  const key = randomUUID();
  const firstReq = fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "First brief to save strategy", idempotencyKey: key, answers: [], assumptions: [], language: "en" }),
  });
  await started.promise;
  assert.equal((await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: key }),
  })).status, 200);
  startGate.resolve();
  assert.equal((await firstReq).status, 200);

  // Same key + mismatched brief hits IDEMPOTENCY_CONFLICT inside getOrCreateGeneration -> must NOT leak reservation!
  const conflict = await fetch(`${base}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Different brief causing conflict", idempotencyKey: key, answers: [], assumptions: [], language: "en" }),
  });
  assert.equal(conflict.status, 409);

  const limits = await limiter.inspect(h.ownerA);
  assert.equal(limits.active.build, null);
  assert.equal(limits.committedCount, 1);
  assert.equal(limits.totalCount, 1);
});

test("Anti-bypass: Passive disconnect / browser close & unattached POST cannot bypass 8/hour limit, while valid passive disconnect promotes cleanly", async (t) => {
  const redis = await getRedis(t);
  let buildStarted = null;
  let buildGate = null;
  let resStarted = null;
  let resGate = null;
  t.after(() => { buildGate?.resolve(); resGate?.resolve(); });
  const limiter = createBackgroundExecutionLimiter({ redis, heartbeatMs: 0 });
  const h = await createMultiReplicaHarness(t, {
    redis,
    limiter,
    replicaCount: 1,
    foregroundAttachGraceMs: 45,
    foregroundDisconnectGraceMs: 45,
    customGenerate: async ({ idempotencyKey, signal }) => {
      if (buildStarted) buildStarted.resolve();
      if (buildGate) {
        await new Promise((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason || new Error("aborted")), { once: true });
          buildGate.promise.then(resolve);
        });
      }
      return { ...strategyFixture(), title: `Disconnect Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      const abortSignal = params?.config?.abortSignal || params?.abortSignal;
      if (resStarted && params.config?.maxOutputTokens === 1024) resStarted.resolve();
      if (resGate && params.config?.maxOutputTokens === 1024) {
        await new Promise((resolve, reject) => {
          if (abortSignal?.aborted) return reject(abortSignal.reason || new Error("aborted"));
          abortSignal?.addEventListener("abort", () => reject(abortSignal.reason || new Error("aborted")), { once: true });
          resGate.promise.then(resolve);
        });
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const base = h.replicas[0].baseUrl;

  // 1) Under 8/8 quota: passive disconnect on Build promotes cleanly & charges 1 slot
  buildStarted = deferred();
  buildGate = deferred();
  const abortCtrl1 = new AbortController();
  const buildDisconnectKey = randomUUID();
  const disconnectedBuildStream = await fetch(`${base}/api/strategy/generate-stream`, {
    method: "POST",
    signal: abortCtrl1.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildDisconnectKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Passive disconnect promotes when quota available", idempotencyKey: buildDisconnectKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  abortCtrl1.abort();
  await assert.rejects(disconnectedBuildStream.text());
  await new Promise((r) => setTimeout(r, 40));
  buildGate.resolve();
  for (let i = 0; i < 60; i++) {
    const st = await (await fetch(`${base}/api/strategy/generation-status`, {
      headers: { "Idempotency-Key": buildDisconnectKey, "X-Test-Owner": h.ownerA },
    })).json();
    if (st.status === "completed") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const afterPromoDisconnect = await limiter.inspect(h.ownerA);
  assert.equal(afterPromoDisconnect.committedCount, 1);

  // Fill remaining 7 slots to reach 8/8 for ownerA
  buildGate = null;
  buildStarted = null;
  for (let i = 0; i < 7; i++) {
    const r = await limiter.reserve({ ownerId: h.ownerA, kind: "build", operationId: `fill-8-${i}` });
    await r.commit("completed");
  }
  assert.equal((await limiter.inspect(h.ownerA)).committedCount, 8);

  // 2) At 8/8 quota: passive disconnect on foreground Build MUST abort (BUILD_DISCONNECTED), NEVER finish free in background!
  buildStarted = deferred();
  buildGate = deferred();
  const abortCtrl2 = new AbortController();
  const bypassBuildKey = randomUUID();
  const bypassBuildStream = await fetch(`${base}/api/strategy/generate-stream`, {
    method: "POST",
    signal: abortCtrl2.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": bypassBuildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Must not bypass 8/8 via passive disconnect", idempotencyKey: bypassBuildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  abortCtrl2.abort();
  await assert.rejects(bypassBuildStream.text());
  await new Promise((r) => setTimeout(r, 60));
  buildGate.resolve();
  let blockedDisconnectStatus = null;
  for (let i = 0; i < 60; i++) {
    blockedDisconnectStatus = await (await fetch(`${base}/api/strategy/generation-status`, {
      headers: { "Idempotency-Key": bypassBuildKey, "X-Test-Owner": h.ownerA },
    })).json();
    if (blockedDisconnectStatus.status !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.notEqual(blockedDisconnectStatus?.status, "completed");

  // 3) At 8/8 quota: unattached Research POST (no SSE stream connected within grace) is cancelled, NEVER bypassed free in background!
  resStarted = deferred();
  resGate = deferred();
  const unattachedRes = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Unattached research at 8/8 must cancel" }),
  });
  assert.equal(unattachedRes.status, 202);
  const { jobId: unattachedJobId } = await unattachedRes.json();
  await resStarted.promise;
  await new Promise((r) => setTimeout(r, 120));
  resGate.resolve();
  await h.replicas[0].researchService.waitForAllJobs();
  const unattachedJob = await h.replicas[0].researchService.getJob(unattachedJobId, h.ownerA);
  assert.equal(unattachedJob?.status, "cancelled");

  // 4) At 8/8 quota: attached Research SSE aborted mid-flight cancels after disconnect grace (0 bypass)!
  resStarted = deferred();
  resGate = deferred();
  const attachedAbortRes = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Aborted SSE research at 8/8 must cancel" }),
  });
  assert.equal(attachedAbortRes.status, 202);
  const { jobId: sseAbortJobId } = await attachedAbortRes.json();
  const sseAbortCtrl = new AbortController();
  const sseStream = await fetch(`${base}/api/ask/research/jobs/${sseAbortJobId}/stream`, {
    signal: sseAbortCtrl.signal,
    headers: { "X-Test-Owner": h.ownerA },
  });
  await resStarted.promise;
  sseAbortCtrl.abort();
  await sseStream.text().catch(() => {});
  await new Promise((r) => setTimeout(r, 120));
  resGate.resolve();
  await h.replicas[0].researchService.waitForAllJobs();
  const abortedJob = await h.replicas[0].researchService.getJob(sseAbortJobId, h.ownerA);
  assert.equal(abortedJob?.status, "cancelled");
  assert.equal((await limiter.inspect(h.ownerA)).committedCount, 8);
});

test("Background status endpoint (/api/background-limits/status): accurate flags/blocks & fail-closed 503 on Redis outage", async (t) => {
  const redis = await getRedis(t);
  const h = await createMultiReplicaHarness(t, { redis, replicaCount: 1 });
  const base = h.replicas[0].baseUrl;

  // Initial status: empty
  const s0 = await (await fetch(`${base}/api/background-limits/status`, { headers: { "X-Test-Owner": h.ownerA } })).json();
  assert.equal(s0.limit, 8);
  assert.equal(s0.used, 0);
  assert.equal(s0.canBackgroundBuild, true);
  assert.equal(s0.canBackgroundResearch, true);
  assert.equal(s0.buildBlock, null);
  assert.equal(s0.researchBlock, null);

  // Fill 8/8 -> both buildBlock and researchBlock report HOURLY_LIMIT
  for (let i = 0; i < 8; i++) {
    const r = await h.limiter.reserve({ ownerId: h.ownerA, kind: i % 2 === 0 ? "build" : "research", operationId: `status-fill-${i}` });
    await r.commit("completed");
  }
  const s8 = await (await fetch(`${base}/api/background-limits/status`, { headers: { "X-Test-Owner": h.ownerA } })).json();
  assert.equal(s8.used, 8);
  assert.equal(s8.canBackgroundBuild, false);
  assert.equal(s8.canBackgroundResearch, false);
  assert.equal(s8.buildBlock?.code, "BACKGROUND_TASK_LIMIT_REACHED");
  assert.equal(s8.researchBlock?.code, "BACKGROUND_TASK_LIMIT_REACHED");

  // Fail-closed 503 when Redis is configured but unavailable
  const downApp = express();
  downApp.use((req, _res, next) => { req.ownerId = "u1"; next(); });
  downApp.get("/status", createBackgroundLimitStatusHandler({
    backgroundExecutionLimiter: createBackgroundExecutionLimiter({ redis: { isReady: false }, env: { NODE_ENV: "production" } }),
  }));
  const srv = downApp.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  t.after(() => srv.close());
  const downRes = await fetch(`http://127.0.0.1:${srv.address().port}/status`);
  assert.equal(downRes.status, 503);
  assert.equal((await downRes.json()).code, "EXECUTION_UNAVAILABLE");
});

test("Security Audit 1: Cross-tenant IDOR, guest auth, strict schema & ID manipulation on background/cancel/status endpoints", async (t) => {
  const redis = await getRedis(t);
  const buildGate = deferred();
  const buildStarted = deferred();
  const resGate = deferred();
  const resStarted = deferred();
  t.after(() => { buildGate.resolve(); resGate.resolve(); });

  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 1,
    customGenerate: async ({ idempotencyKey }) => {
      buildStarted.resolve();
      await buildGate.promise;
      return { ...strategyFixture(), title: `OwnerA Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      if (params.config?.maxOutputTokens === 1024) {
        resStarted.resolve();
        await resGate.promise;
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "OwnerA Research Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const base = h.replicas[0].baseUrl;

  // Start OwnerA Build + OwnerA Research in foreground
  const buildKey = randomUUID();
  const buildReq = fetch(`${base}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Tenant A confidential strategy", idempotencyKey: buildKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;

  const resCreate = await fetch(`${base}/api/ask/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ prompt: "Tenant A confidential research" }),
  });
  assert.equal(resCreate.status, 202);
  const { jobId } = await resCreate.json();
  const ownerASse = await fetch(`${base}/api/ask/research/jobs/${jobId}/stream`, { headers: { "X-Test-Owner": h.ownerA } });
  await resStarted.promise;

  // 1) Cross-tenant IDOR: OwnerB CANNOT promote or cancel OwnerA's Build or Research
  const bPromoBuild = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerB },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  });
  assert.equal(bPromoBuild.status, 404);

  const bPromoRes = await fetch(`${base}/api/ask/research/jobs/${jobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerB },
    body: "{}",
  });
  assert.equal(bPromoRes.status, 404);

  const bCancelRes = await fetch(`${base}/api/ask/research/jobs/${jobId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerB },
    body: "{}",
  });
  assert.equal(bCancelRes.status, 200);
  assert.equal((await bCancelRes.json()).ok, false);

  const bStreamRes = await fetch(`${base}/api/ask/research/jobs/${jobId}/stream`, {
    headers: { "X-Test-Owner": h.ownerB },
  });
  assert.equal(bStreamRes.status, 404);

  // 2) Guest CANNOT call /api/strategy/background
  const guestPromo = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Guest": `guest_${randomUUID()}` },
    body: JSON.stringify({ idempotencyKey: buildKey }),
  });
  assert.equal(guestPromo.status, 401);

  // 3) Strict Zod validation & ID format rejection (mass assignment / path traversal)
  const extraBuildField = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: buildKey, bypassLimit: true }),
  });
  assert.equal(extraBuildField.status, 400);

  const badBuildKey = await fetch(`${base}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ idempotencyKey: "../etc/passwd" }),
  });
  assert.equal(badBuildKey.status, 400);

  const extraResField = await fetch(`${base}/api/ask/research/jobs/${jobId}/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ force: true }),
  });
  assert.equal(extraResField.status, 400);

  const badResId = await fetch(`${base}/api/ask/research/jobs/not-a-valid-uuid/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
    body: "{}",
  });
  assert.equal(badResId.status, 400);

  // OwnerA's Build and Research must BOTH finish completely undisturbed with 0 background quota charged!
  buildGate.resolve();
  resGate.resolve();
  assert.match(await (await buildReq).text(), /"done":true/);
  assert.match(await ownerASse.text(), /"type":"done"/);
  assert.equal((await h.limiter.inspect(h.ownerA)).committedCount, 0);
  assert.equal((await h.limiter.inspect(h.ownerB)).committedCount, 0);
});

test("Security Audit 2: Parallel promotion race at 7/8 quota & cross-replica Research foreground SSE attach/detach", async (t) => {
  const redis = await getRedis(t);
  let buildStarted = deferred();
  let buildGate = deferred();
  let resStarted = null;
  let resGate = null;
  t.after(() => { buildGate.resolve(); resGate?.resolve(); });

  const h = await createMultiReplicaHarness(t, {
    redis,
    replicaCount: 2,
    foregroundAttachGraceMs: 80,
    foregroundDisconnectGraceMs: 80,
    customGenerate: async ({ idempotencyKey }) => {
      buildStarted.resolve();
      await buildGate.promise;
      return { ...strategyFixture(), title: `Race Promo Build ${idempotencyKey}` };
    },
    customResearchModel: async (params) => {
      const abortSignal = params?.config?.abortSignal || params?.abortSignal;
      if (resStarted && params.config?.maxOutputTokens === 1024) resStarted.resolve();
      if (resGate && params.config?.maxOutputTokens === 1024) {
        await new Promise((resolve, reject) => {
          if (abortSignal?.aborted) return reject(abortSignal.reason || new Error("aborted"));
          abortSignal?.addEventListener("abort", () => reject(abortSignal.reason || new Error("aborted")), { once: true });
          resGate.promise.then(resolve);
        });
        return { text: '[{"query":"q1","label":"Step 1"}]' };
      }
      if (params.config?.tools) {
        return { text: "Evidence.", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
      }
      if (String(params.contents || "").includes("hasGap")) return { text: '{"hasGap":false}' };
      return { text: "Cross-Replica FG Research Done", candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }] } }] };
    },
  });
  const r0 = h.replicas[0].baseUrl;
  const r1 = h.replicas[1].baseUrl;

  // Pre-fill 7/8 quota for ownerA
  for (let i = 0; i < 7; i++) {
    const r = await h.limiter.reserve({ ownerId: h.ownerA, kind: i % 2 === 0 ? "build" : "research", operationId: `race7-${i}` });
    await r.commit("completed");
  }

  // Fire 6 simultaneous /api/strategy/background requests for the SAME active Build at 7/8 quota
  const raceKey = randomUUID();
  const buildReq = fetch(`${r0}/api/strategy/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": raceKey, "X-Test-Owner": h.ownerA },
    body: JSON.stringify({ brief: "Simultaneous promote race test", idempotencyKey: raceKey, answers: [], assumptions: [], language: "en" }),
  });
  await buildStarted.promise;
  const promos = await Promise.all(
    Array.from({ length: 6 }, () =>
      fetch(`${r0}/api/strategy/background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Test-Owner": h.ownerA },
        body: JSON.stringify({ idempotencyKey: raceKey }),
      }),
    ),
  );
  for (const p of promos) assert.equal(p.status, 200);
  buildGate.resolve();
  assert.equal((await buildReq).status, 200);
  // Quota must be strictly 8 (never double-charged)
  assert.equal((await h.limiter.inspect(h.ownerA)).committedCount, 8);

  if (redis?.isReady) {
    // Cross-replica Research foreground SSE at 8/8: POST on Replica 0, SSE on Replica 1 -> survives past attach grace & finishes!
    resStarted = deferred();
    resGate = deferred();
    const createRes = await fetch(`${r0}/api/ask/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ prompt: "Cross-replica foreground SSE at 8/8" }),
    });
    assert.equal(createRes.status, 202);
    const { jobId: fgJobId } = await createRes.json();
    const crossSse = await fetch(`${r1}/api/ask/research/jobs/${fgJobId}/stream`, { headers: { "X-Test-Owner": h.ownerA } });
    await resStarted.promise;
    // Wait longer than foregroundAttachGraceMs (80ms) to prove Replica 1 attach kept Replica 0 alive!
    await new Promise((r) => setTimeout(r, 150));
    resGate.resolve();
    assert.match(await crossSse.text(), /"type":"done"/);
    assert.equal((await h.limiter.inspect(h.ownerA)).committedCount, 8);

    // Cross-replica Research disconnect anti-bypass at 8/8: POST on Replica 0, SSE on Replica 1 aborted -> Replica 0 cancels!
    resStarted = deferred();
    resGate = deferred();
    const createRes2 = await fetch(`${r0}/api/ask/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Test-Owner": h.ownerA },
      body: JSON.stringify({ prompt: "Cross-replica aborted SSE at 8/8" }),
    });
    assert.equal(createRes2.status, 202);
    const { jobId: abortJobId } = await createRes2.json();
    const sseAbort = new AbortController();
    const crossSse2 = await fetch(`${r1}/api/ask/research/jobs/${abortJobId}/stream`, {
      signal: sseAbort.signal,
      headers: { "X-Test-Owner": h.ownerA },
    });
    await resStarted.promise;
    sseAbort.abort();
    await crossSse2.text().catch(() => {});
    await new Promise((r) => setTimeout(r, 180));
    resGate.resolve();
    await h.replicas[0].researchService.waitForAllJobs();
    const aborted = await h.replicas[0].researchService.getJob(abortJobId, h.ownerA);
    assert.equal(aborted?.status, "cancelled");
    assert.equal((await h.limiter.inspect(h.ownerA)).committedCount, 8);
  }
});
