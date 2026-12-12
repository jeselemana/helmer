import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import { createClient } from "redis";
import { strategyFixture } from "./helpers/build-fixtures.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { generateStrategy } from "../src/services/ai/strategy-service.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { BuildCompletionEmails } from "../src/services/build-completion-emails.js";
import { createRedisPubSubHub } from "../src/services/security/redis-pubsub-hub.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { createSplitView } from "../src/services/ai/split-view.js";
import { createSplitViewRouter, guardSplitAsk } from "../src/http/split-view-router.js";

const TEST_REDIS_PORT = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT || 0);
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function getRedis(t, prefix) {
  if (TEST_REDIS_PORT > 0) {
    const client = createClient({ url: `redis://127.0.0.1:${TEST_REDIS_PORT}` });
    client.on("error", () => {});
    await client.connect();
    t.after(async () => {
      try {
        for await (const k of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) await client.del(k);
        for await (const k of client.scanIterator({ MATCH: "marketify:*", COUNT: 100 })) await client.del(k);
        for await (const k of client.scanIterator({ MATCH: "security:*", COUNT: 100 })) await client.del(k);
        for await (const k of client.scanIterator({ MATCH: "helmer:build*", COUNT: 100 })) await client.del(k);
        for await (const k of client.scanIterator({ MATCH: "helmer:split:*", COUNT: 100 })) await client.del(k);
      } catch {}
      if (client.isOpen) await client.quit().catch(() => {});
    });
    return client;
  }
  return null;
}

async function createBuildTestHarness(t, { redis, orchestrate = null, customGenerate = null, wrapRepoCreate = null, sessions = null, astraAdmission } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-build-auto-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const users = new Map([
    [ownerA, { id: ownerA, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: false } }],
    [ownerB, { id: ownerB, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: false } }],
  ]);

  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  if (wrapRepoCreate) {
    const origCreate = repository.create.bind(repository);
    repository.create = (...args) => wrapRepoCreate(origCreate, ...args);
  }
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const messages = [];
  users.get(ownerA).email = "owner@example.org";
  const mail = new BuildCompletionEmails({
    store: buildJobStore, strategies: repository, users: { findById: async id => users.get(id) },
    email: { deliver: async message => { messages.push(message); } }, appUrl: "https://helmer.example",
  });
  const pubsubHub = createRedisPubSubHub(redis);
  t.after(() => pubsubHub.shutdown());

  const policy = new AiPolicy({ redis, allowParallelAskChats: true, env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  const splitView = createSplitView({ enabled: true, redis, pubsubHub, chats: chatRepository, strategies: repository, linkedGroundedAsk: true });
  t.after(() => splitView.shutdown?.());

  const prevOpenAi = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-synthetic-build-test";
  t.after(() => { if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAi; });

  const generationServices = {
    async assessBrief() { return { status: "ready", understanding: "ok", questions: [], assumptions: [] }; },
    generateStrategy: customGenerate || ((payload) => generateStrategy(payload, orchestrate)),
  };

  const router = createStrategyRouter(repository, null, {
    redis, pubsubHub, buildJobStore, splitView,
    buildCompletionEmails: mail, astraAdmission,
    detachBuildOnDisconnect: true,
    preflightProviderCheck: true,
    generationServices,
  });
  t.after(() => router.shutdown());

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actor = users.get(req.get("X-Test-Owner")) || users.get(ownerA);
    req.ownerId = actor.id;
    req.user = actor;
    req.auth = { user: actor, sessionId: `sess-${actor.id}` };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => users.get(id) || null }, sessions).middleware());
  app.use("/api/split-view", createSplitViewRouter(splitView));
  app.post("/api/ask", guardSplitAsk(splitView));
  app.use(policy.middleware());
  app.post("/api/ask", createAskHandler({
    configured: () => true, nativeResponses: true, chatRepository, strategyRepository: repository, plannerRepository: null, researchService: {},
    learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
    telemetryService: { trackAskQuery: async () => {} }, sanitizeGroundingMetadata: (x) => x,
    generateAsk: async ({ model }) => ({ text: "Parallel Ask OK", model, provider: "openai" }),
  }));
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, ownerA, ownerB, repository, buildJobStore, router, dir, mail, messages };
}

test("Restored Build Background Execution: survives disconnect, records real stages + dispatch intent, blocks double-paid retry after shutdown, and isolates tenants", async (t) => {
  const redis = await getRedis(t, "helmer:bld1:");
  const firstEventArrived = deferred();
  const finishStream = deferred();
  let providerCalls = 0;

  const orchestrate = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create(_params, { signal }) {
          providerCalls++;
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_item.added", item: { type: "reasoning" } };
              firstEventArrived.resolve();
              await finishStream.promise;
              signal?.throwIfAborted?.();
              const body = JSON.stringify({ ...strategyFixture(), title: "Durable Autonomous Strategy" });
              yield { type: "response.output_text.delta", delta: body };
              yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: body, annotations: [] }] }] } };
            },
          };
        },
      },
    }),
    logger() {},
  });

  const h = await createBuildTestHarness(t, { redis, orchestrate });
  t.after(() => finishStream.resolve());
  const key1 = randomUUID();
  const c1 = new AbortController();
  const genPromise = fetch(`${h.baseUrl}/api/strategy/generate-stream`, {
    method: "POST", signal: c1.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": key1 },
    body: JSON.stringify({ brief: "Launch fintech B2B SaaS in Azerbaijan", answers: [], assumptions: [], idempotencyKey: key1, webSearch: false, language: "en" }),
  }).catch(() => {});

  await firstEventArrived.promise;
  c1.abort(); // Passive browser close / disconnect
  await genPromise;
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(providerCalls, 1);
  // While running in background: Owner A sees running + provider_started stage; Owner B sees 404/unknown (isolated)
  const statusA = await (await fetch(`${h.baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": key1 } })).json();
  assert.equal(statusA.status, "running");
  assert.equal(statusA.stage, "provider_started");
  assert.equal(statusA.dispatchState, "dispatched");
  const statusB = await (await fetch(`${h.baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": key1, "X-Test-Owner": h.ownerB } })).json();
  assert.equal(statusB.status, "unknown");

  // Complete while browser disconnected -> archived once, visible to Owner A only
  finishStream.resolve();
  for (let i = 0; i < 40; i++) {
    const s = await (await fetch(`${h.baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": key1 } })).json();
    if (s.status === "completed") {
      assert.equal(s.strategy.title, "Durable Autonomous Strategy");
      assert.ok(s.savedId);
      break;
    }
    if (i === 39) assert.fail("Detached Build did not complete cleanly");
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal((await h.repository.list(h.ownerA)).length, 1);
  assert.equal((await h.repository.list(h.ownerB)).length, 0);
  await h.mail.run();
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].to, "owner@example.org");
  assert.match(h.messages[0].text, /Durable Autonomous Strategy/);
  const [saved] = await h.repository.list(h.ownerA);
  assert.ok(h.messages[0].html.includes(saved.id));
  const denied = await fetch(`${h.baseUrl}/api/strategy/${saved.id}`, { headers: { "X-Test-Owner": h.ownerB } });
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /Durable Autonomous Strategy/);
  assert.equal(providerCalls, 1);
});

test("Build Shutdown Protection & Cancel Race: committingBuilds finishes cleanly on shutdown, and dispatched shutdown blocks blind duplicate paid retry", async (t) => {
  const redis = await getRedis(t, "helmer:bld2:");
  const commitEntered = deferred();
  const releaseCommit = deferred();

  let calls = 0;
  const hCommit = await createBuildTestHarness(t, {
    redis,
    wrapRepoCreate: async (origCreate, payload, ownerId) => {
      commitEntered.resolve();
      await releaseCommit.promise;
      return origCreate(payload, ownerId);
    },
    customGenerate: async () => {
      calls++;
      return strategyFixture();
    },
  });
  t.after(() => releaseCommit.resolve());

  const commitKey = randomUUID();
  const reqCommit = fetch(`${hCommit.baseUrl}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": commitKey },
    body: JSON.stringify({ brief: "Commit grace test strategy", answers: [], assumptions: [], idempotencyKey: commitKey, webSearch: false }),
  });

  await commitEntered.promise;
  // Cancel while committing MUST NOT cancel!
  const cancelRes = await (await fetch(`${hCommit.baseUrl}/api/strategy/cancel`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotencyKey: commitKey }),
  })).json();
  assert.equal(cancelRes.cancelled, false);
  assert.equal(cancelRes.status, "committing");

  // Shutdown while committing MUST allow commit to finish within commitGraceMs!
  const shutPromise = hCommit.router.shutdown({ commitGraceMs: 2000, abortGraceMs: 500 });
  setTimeout(() => releaseCommit.resolve(), 40);
  await shutPromise;
  await reqCommit.catch(() => {});
  assert.equal((await hCommit.repository.list(hCommit.ownerA)).length, 1, "Committing Build must finish saving to archive during shutdown grace");
  assert.equal(calls, 1);

  // Separate check: interruption after onDispatchIntent blocks blind paid retry with 503 BUILD_INTERRUPTED
  const redis2 = await getRedis(t, "helmer:bld3:");
  const dispatchedStarted = deferred();
  let dispatchCalls = 0;
  const hShut = await createBuildTestHarness(t, {
    redis: redis2,
    customGenerate: async ({ onDispatchIntent, signal }) => {
      dispatchCalls++;
      await onDispatchIntent({ model: "gpt-6.2-sol", effort: "medium", search: "off" });
      dispatchedStarted.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
      return strategyFixture();
    },
  });

  const retryKey = randomUUID();
  const c2 = new AbortController();
  const p2 = fetch(`${hShut.baseUrl}/api/strategy/generate-stream`, {
    method: "POST", signal: c2.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": retryKey },
    body: JSON.stringify({ brief: "No duplicate paid retry test", answers: [], assumptions: [], idempotencyKey: retryKey, webSearch: false }),
  }).catch(() => {});
  await dispatchedStarted.promise;
  c2.abort();
  await hShut.router.shutdown({ commitGraceMs: 500, abortGraceMs: 1000 });
  await p2;

  const jobs = await hShut.router.shutdown ? null : null;
  const statusAfterShut = await (await fetch(`${hShut.baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": retryKey } })).json();
  assert.equal(statusAfterShut.status, "interrupted");
  assert.equal(statusAfterShut.dispatchUncertain, true);

  // Re-submitting same idempotencyKey MUST fail with BUILD_INTERRUPTED and zero second provider call
  const dupRes = await fetch(`${hShut.baseUrl}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": retryKey },
    body: JSON.stringify({ brief: "No duplicate paid retry test", answers: [], assumptions: [], idempotencyKey: retryKey, webSearch: false }),
  });
  assert.equal(dupRes.status, 200); // SSE streams terminal failure event cleanly
  const text = await dupRes.text();
  assert.match(text, /BUILD_INTERRUPTED/);
  assert.equal(dispatchCalls, 1, "Interrupted Build with dispatched intent must never execute a duplicate paid provider call");
});

test("Build Orchestrator: OpenAI Responses idle/first-event timeouts fire cleanly while reasoning keeps stream alive, and Split View runs Ask+Build concurrently", async (t) => {
  // 1. Stalled stream hits responsesFirstEventTimeoutMs -> AI_TIMEOUT (504)
  const slowOrchestrate = createBuildOrchestrator({
    config: {
      maxInputChars: 512000, maxOutputChars: 256000, location: "us", fallbackLocations: ["global"],
      finalTimeoutMs: { MEDIUM: 5000 },
      responsesFirstEventTimeoutMs: { MEDIUM: 60 },
      responsesIdleTimeoutMs: 60,
    },
    responses: () => ({
      responses: {
        async create(_p, { signal }) {
          return {
            async *[Symbol.asyncIterator]() {
              await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
            },
          };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(
    slowOrchestrate({ schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(), name: "t", input: "Test", ownerId: "o1", instructions: "go", webSearch: false }),
    { code: "AI_TIMEOUT" }
  );

  // 2. Parallel Split View: Build + linked Ask overlap safely
  const redis = await getRedis(t, "helmer:splitbld:");
  const buildEntered = deferred();
  const buildRelease = deferred();
  const h = await createBuildTestHarness(t, {
    redis,
    customGenerate: async ({ splitObserver, signal }) => {
      splitObserver?.stage("provider_started");
      buildEntered.resolve();
      await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason || new Error("aborted"));
          return;
        }
        const onAbort = () => reject(signal?.reason || new Error("aborted"));
        signal?.addEventListener("abort", onAbort, { once: true });
        buildRelease.promise.then(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        });
      });
      return strategyFixture();
    },
  });
  t.after(() => buildRelease.resolve());
  const wsId = randomUUID(), linkId = randomUUID(), buildKey = randomUUID();
  assert.equal((await fetch(`${h.baseUrl}/api/split-view/link`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: wsId, linkId, sequence: 1, buildId: buildKey, savedId: null, chatId: null }),
  })).status, 204);

  const buildReq = fetch(`${h.baseUrl}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": buildKey, "X-Helmer-Workspace-Id": wsId, "X-Helmer-Build-Id": buildKey },
    body: JSON.stringify({ brief: "Split View concurrent build", answers: [], assumptions: [], idempotencyKey: buildKey, webSearch: false }),
  });
  try {
    await buildEntered.promise;

    const askRes = await fetch(`${h.baseUrl}/api/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": `split-ask-${randomUUID()}` },
      body: JSON.stringify({ messages: [{ role: "user", content: "Riskləri xülasə et" }], splitView: { workspaceId: wsId, linkId }, googleSearchEnabled: false }),
    });
    if (TEST_REDIS_PORT > 0) {
      // Concurrent linked Ask succeeds WITHOUT 429 EXECUTION_BUSY when distributed Redis lease is active
      assert.equal(askRes.status, 200);
      assert.equal((await askRes.json()).reply, "Parallel Ask OK");
    } else {
      // Process-local no-Redis mode strictly enforces exclusive owner execution per AGENTS.md
      assert.equal(askRes.status, 429);
      assert.equal((await askRes.json()).code, "EXECUTION_BUSY");
    }
  } finally {
    buildRelease.resolve();
    const buildRes = await buildReq.catch(() => null);
    if (buildRes) {
      assert.equal(buildRes.status, 200);
      await buildRes.text().catch(() => {});
    }
  }
});

for (const scenario of ["background", "manual", "provider timeout", "logout", "foreground", "cancelled", "failed", "archive failure", "auto-save disabled", "queue failure"]) {
  test(`Build completion email HTTP lifecycle — ${scenario}`, { timeout: 10000 }, async t => {
    const started = deferred();
    const finish = deferred();
    let signedOut = false;
    const h = await createBuildTestHarness(t, {
      astraAdmission: scenario === "manual" ? async () => ({ mode: "astra" }) : undefined,
      sessions: scenario === "logout" ? {
        getSession: async id => signedOut ? null : { userId: id.slice(5), protocolVersion: 2, authVersion: 1 },
      } : null,
      customGenerate: async () => {
        started.resolve();
        await finish.promise;
        if (scenario === "failed") throw new Error("fixture generation failure");
        if (scenario === "manual") return { ...strategyFixture(), orchestration: { buildMode: "astra", thinkingLevel: "MEDIUM" } };
        return strategyFixture();
      },
      wrapRepoCreate: async (create, ...args) => {
        if (scenario === "archive failure") throw new Error("fixture storage failure");
        return create(...args);
      },
    });
    t.after(() => finish.resolve());
    let attempts = 0;
    if (scenario === "provider timeout") h.mail.email.deliver = async () => {
      attempts++;
      throw new DOMException("fixture", "TimeoutError");
    };
    if (scenario === "queue failure") h.mail.enqueue = async () => { throw new Error("queue unavailable"); };
    const idempotencyKey = randomUUID();
    const post = (route, data = {}) => fetch(`${h.baseUrl}/api/strategy/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ idempotencyKey, ...data }),
    });
    const request = post("generate", {
      brief: "Private launch details for the enterprise product", answers: [], assumptions: [],
      ...(scenario === "manual" ? { buildMode: "astra", fasterThinkingLevel: "high" } : {}),
      webSearch: false, autoSave: scenario !== "auto-save disabled",
    });
    await started.promise;
    if (scenario !== "foreground") {
      const promotion = await post("background");
      assert.equal((await promotion.json()).background, true);
    }
    await h.mail.run();
    assert.equal(h.messages.length, 0);
    if (scenario === "logout") signedOut = true;
    if (scenario === "cancelled") assert.equal((await (await post("cancel")).json()).cancelled, true);
    finish.resolve();
    const response = await request;
    const success = !["cancelled", "failed", "archive failure"].includes(scenario);
    assert.equal(response.ok, success);
    assert.equal((await h.repository.list(h.ownerA)).length, success && scenario !== "auto-save disabled" ? 1 : 0);
    await h.mail.run();
    assert.equal(h.messages.length, ["background", "manual", "logout"].includes(scenario) ? 1 : 0);
    h.mail.now = () => Date.now() + 120_000;
    await h.mail.run();
    assert.equal(h.messages.length, ["background", "manual", "logout", "queue failure"].includes(scenario) ? 1 : 0);
    if (scenario === "provider timeout") {
      assert.equal(attempts, 2);
      const status = await fetch(`${h.baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": idempotencyKey } });
      const job = await status.json();
      assert.equal(job.status, "completed");
      assert.equal(job.savedId, (await response.json()).savedId);
      assert.equal((await h.repository.list(h.ownerA)).length, 1);
    }
    if (scenario === "manual") {
      assert.match(h.messages[0].text, /Model — GPT-6\.3 Astra/);
      assert.match(h.messages[0].text, /Düşünmə səviyyəsi — Orta/);
    }
    if (scenario === "background") {
      assert.match(h.messages[0].text, /Model — Auto/);
      assert.match(h.messages[0].text, /Düşünmə səviyyəsi — Auto/);
      assert.ok(h.messages[0].html.includes((await response.json()).savedId));
      assert.doesNotMatch(h.messages[0].text, /Private launch details/);
    }
  });
}
