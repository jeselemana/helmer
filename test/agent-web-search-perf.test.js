import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FilePlannerRepository } from "../src/repositories/file-planner-repository.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { createAgentService, serializeToolResultsBounded } from "../src/services/ai/agent-service.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeToolCall(name, overrides = {}) {
  return {
    name,
    statusFilter: null,
    priorityOnly: null,
    strategyId: null,
    jobId: null,
    query: null,
    tasks: null,
    taskId: null,
    taskTitle: null,
    taskTimeframe: null,
    taskStatus: null,
    taskPriority: null,
    briefTitle: null,
    briefText: null,
    briefSummary: null,
    sectionUpdates: null,
    ...overrides,
  };
}

function makeTurn(overrides = {}) {
  return {
    plan: ["Research"],
    toolCalls: [],
    artifacts: [],
    summary: "Done.",
    done: true,
    ...overrides,
  };
}

function makeOpenAIStream(obj) {
  const text = JSON.stringify(obj);
  return (async function* () {
    yield {
      type: "response.completed",
      response: {
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      },
    };
  })();
}

function createHashRedisFixture() {
  const hashes = new Map();
  const strings = new Map();
  return {
    isReady: true,
    async get(k) { return strings.has(k) ? strings.get(k) : null; },
    async set(k, v) { strings.set(k, String(v)); return "OK"; },
    async del(k) { hashes.delete(k); strings.delete(k); return 1; },
    async expire() { return 1; },
    async hGet(k, f) { return hashes.get(k)?.get(f) ?? null; },
    async hSet(k, f, v) {
      if (!hashes.has(k)) hashes.set(k, new Map());
      hashes.get(k).set(f, String(v));
      return 1;
    },
    async hGetAll(k) {
      const m = hashes.get(k);
      return m ? Object.fromEntries(m.entries()) : {};
    },
    async hDel(k, f) { return hashes.get(k)?.delete(f) ? 1 : 0; },
    async publish() { return 0; },
    _hashes: hashes,
  };
}

async function waitForStatus(service, ownerId, runId, targets, timeoutMs = 5000) {
  const set = new Set(Array.isArray(targets) ? targets : [targets]);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await service.getRun(ownerId, runId);
    if (run && set.has(run.status)) return run;
    await sleep(15);
  }
  const last = await service.getRun(ownerId, runId);
  throw new Error(`Timed out waiting for ${runId} (${[...set].join("|")}); last=${last?.status}`);
}

async function makeFixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-webperf-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-webperf-secret-123456",
    ...options,
  });
  t.after(() => service.shutdown());
  return { dir, chatRepository, plannerRepository, strategyRepository, buildJobStore, service };
}

test("1. Parallel deep_research_start runs via Promise.allSettled and preserves Vertex pinning", async (t) => {
  let openaiSearchCalls = 0;
  let vertexSearchCalls = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  let turnIdx = 0;
  const profiles = [];

  const { service } = await makeFixture(t, {
    onRunProfile: (p) => profiles.push(p),
    getOpenAIClientFn: () => ({
      responses: {
        create: async () => {
          openaiSearchCalls += 1;
          throw new Error("OpenAI MUST NOT be called when any query in the same batch pins Vertex");
        },
      },
    }),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            inFlight += 1;
            maxConcurrent = Math.max(maxConcurrent, inFlight);
            try {
              await sleep(120);
            } finally {
              inFlight -= 1;
            }
            return {
              text: `Result ${vertexSearchCalls}: Verified growth figures for Gemini 2024-2026.`,
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: `https://example.com/r${vertexSearchCalls}`, title: `Source ${vertexSearchCalls}` } }],
                },
              }],
            };
          }
          turnIdx += 1;
          if (turnIdx === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [
                  makeToolCall("deep_research_start", { query: "Gemini MAU 2024 2026" }),
                  makeToolCall("deep_research_start", { query: "Gemini API developer adoption" }),
                  makeToolCall("deep_research_start", { query: "Comprehensive market research competitor analysis financial model Google Gemini" }),
                ],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Parallel synthesis complete.", done: true })) };
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const started = await service.startRun({
    ownerId,
    prompt: "Google Gemini growth 2024-2026",
    idempotencyKey: "idem-webperf-parallel-01",
    language: "en",
  });
  const done = await waitForStatus(service, ownerId, started.run.runId, "completed");

  assert.equal(done.status, "completed");
  assert.equal(vertexSearchCalls, 3);
  assert.equal(openaiSearchCalls, 0);
  // Deterministic concurrency assertion (immune to CI CPU load).
  assert.equal(maxConcurrent, 3, `Expected all 3 searches in flight simultaneously, maxConcurrent=${maxConcurrent}`);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].webSearchCalls, 3);
  assert.equal(profiles[0].webSearchRounds, 1);
  assert.equal(profiles[0].toolLoopCount, 2);
});

test("2. Same-turn duplicate deep_research_start queries deduplicate to 1 provider call", async (t) => {
  let vertexSearchCalls = 0;
  let turnIdx = 0;
  const profiles = [];

  const { service } = await makeFixture(t, {
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            await sleep(40);
            return {
              text: "Shared Gemini growth metric: 650M+ MAU.",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://blog.google/gemini", title: "Google Blog" } }],
                },
              }],
            };
          }
          turnIdx += 1;
          if (turnIdx === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [
                  makeToolCall("deep_research_start", { query: "Google Gemini 2024 2026 growth" }),
                  makeToolCall("deep_research_start", { query: "  google gemini   2024 2026 growth " }),
                ],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Deduped.", done: true })) };
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const started = await service.startRun({
    ownerId,
    prompt: "Check Gemini growth twice",
    idempotencyKey: "idem-webperf-dedupe-0001",
    language: "en",
  });
  const done = await waitForStatus(service, ownerId, started.run.runId, "completed");

  assert.equal(done.status, "completed");
  assert.equal(vertexSearchCalls, 1, "Identical queries in same turn must share 1 provider call");
  assert.equal(profiles[0].cacheHits, 1);
});

test("3. Per-call AbortController timeout: partial batch skips slow query; single timeout falls back; user abort stops immediately", async (t) => {
  // (a) Multi-query batch with 1 slow query + 2 fast queries
  let turnIdx = 0;
  let capturedToolText = "";
  let slowAbortMs = null;
  const profiles = [];

  const { service: batchService } = await makeFixture(t, {
    researchCallTimeoutMs: 90,
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            const q = String(req.contents?.[0]?.parts?.[0]?.text || "");
            if (q.includes("SLOW")) {
              const slowStartedAt = Date.now();
              return new Promise((_resolve, reject) => {
                req.config?.abortSignal?.addEventListener("abort", () => {
                  slowAbortMs = Date.now() - slowStartedAt;
                  reject(Object.assign(new Error("Aborted by timeout"), { name: "AbortError" }));
                }, { once: true });
              });
            }
            await sleep(25);
            return {
              text: `Fast result for ${q}`,
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://example.com/fast", title: "Fast Source" } }],
                },
              }],
            };
          }
          turnIdx += 1;
          if (turnIdx === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [
                  makeToolCall("deep_research_start", { query: "SLOW hanging site" }),
                  makeToolCall("deep_research_start", { query: "FAST query A" }),
                  makeToolCall("deep_research_start", { query: "FAST query B" }),
                ],
                done: false,
              })),
            };
          }
          capturedToolText = String(req.contents?.at(-1)?.parts?.[0]?.text || "");
          return { text: JSON.stringify(makeTurn({ summary: "Completed with fast sources.", done: true })) };
        },
      },
    }),
  });

  const ownerA = randomUUID();
  const startedA = await batchService.startRun({
    ownerId: ownerA,
    prompt: "Multi query with slow source",
    idempotencyKey: "idem-webperf-partial-01",
    language: "en",
  });
  const doneA = await waitForStatus(batchService, ownerA, startedA.run.runId, "completed");

  assert.equal(doneA.status, "completed");
  // Measure the parallel search batch and per-call abort directly so unrelated
  // disk fsync / status-polling jitter under parallel CI load does not flake.
  assert.equal(typeof slowAbortMs === "number" && slowAbortMs < 400, true, `Expected SLOW query abort < 400ms, got ${slowAbortMs}ms`);
  assert.equal(profiles[0].searchApiMs < 400, true, `Expected partial timeout skip < 400ms, got ${profiles[0].searchApiMs}ms`);
  assert.equal(profiles[0].timedOutCalls, 1);
  assert.ok(capturedToolText.includes("Fast result for FAST query A"));
  assert.ok(capturedToolText.includes("Fast result for FAST query B"));
  assert.ok(capturedToolText.includes('"timedOut":true'));
  assert.ok(capturedToolText.includes('"skipped":true'));
  assert.equal(doneA.steps.some((s) => s.toolName === "deep_research_start" && s.status === "error" && s.detail === "timeout"), true);

  // (b) Single-query timeout falls back cleanly from OpenAI to Vertex
  let openaiAttempts = 0;
  let vertexFallbackSearch = 0;
  let turnB = 0;
  const { service: fallbackService } = await makeFixture(t, {
    researchCallTimeoutMs: 70,
    getOpenAIClientFn: () => ({
      responses: {
        create: async (_params, opts) => {
          if (opts?.helmerStage === "agent_research") {
            openaiAttempts += 1;
            return new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener("abort", () => {
                reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
              }, { once: true });
            });
          }
          turnB += 1;
          if (turnB === 1) {
            return makeOpenAIStream(makeTurn({
              toolCalls: [
                makeToolCall("deep_research_start", { query: "Comprehensive market research competitor analysis financial model Gemini" }),
              ],
              done: false,
            }));
          }
          return makeOpenAIStream(makeTurn({ summary: "Fallback done.", done: true }));
        },
      },
    }),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexFallbackSearch += 1;
            return {
              text: "Vertex fallback succeeded after OpenAI timeout.",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://abc.xyz/ir", title: "Alphabet IR" } }],
                },
              }],
            };
          }
          turnB += 1;
          return { text: JSON.stringify(makeTurn({ summary: "Fallback synthesis on Vertex.", done: true })) };
        },
      },
    }),
  });

  const ownerB = randomUUID();
  const startedB = await fallbackService.startRun({
    ownerId: ownerB,
    prompt: "Exhaustive comprehensive market research competitor analysis financial model for Google Gemini 2024 2026 growth metrics and roadmap with systematic verification",
    idempotencyKey: "idem-webperf-fallback-01",
    language: "en",
  });
  const doneB = await waitForStatus(fallbackService, ownerB, startedB.run.runId, "completed");
  assert.equal(doneB.status, "completed");
  assert.equal(openaiAttempts, 1);
  assert.equal(vertexFallbackSearch, 1);

  // (c) User abort stops immediately without fallback
  let vertexAbortFallback = 0;
  let turnC = 0;
  const searchEntered = Promise.withResolvers();
  const { service: abortService } = await makeFixture(t, {
    researchCallTimeoutMs: 5000,
    getOpenAIClientFn: () => ({
      responses: {
        create: async (_params, opts) => {
          if (opts?.helmerStage === "agent_research") {
            searchEntered.resolve();
            return new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener("abort", () => {
                reject(Object.assign(new Error("User cancelled"), { name: "AbortError" }));
              }, { once: true });
            });
          }
          turnC += 1;
          return makeOpenAIStream(makeTurn({
            toolCalls: [makeToolCall("deep_research_start", { query: "Comprehensive market research competitor analysis financial model" })],
            done: false,
          }));
        },
      },
    }),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexAbortFallback += 1;
          }
          return { text: JSON.stringify(makeTurn({ summary: "Should not run.", done: true })) };
        },
      },
    }),
  });

  const ownerC = randomUUID();
  const startedC = await abortService.startRun({
    ownerId: ownerC,
    prompt: "Exhaustive comprehensive market research competitor analysis financial model with systematic verification cancel me",
    idempotencyKey: "idem-webperf-abort-0001",
    language: "en",
  });
  await searchEntered.promise;
  await abortService.cancelRun(ownerC, startedC.run.runId);
  const stoppedC = await waitForStatus(abortService, ownerC, startedC.run.runId, "stopped");
  assert.equal(stoppedC.error?.code, "AGENT_CANCELLED");
  assert.equal(vertexAbortFallback, 0, "User cancellation must never fall back");
});

test("4. Fast provider config, HTML/noise stripping, <=2400 char summary cap, and <=8 source cap", async (t) => {
  const seenOpenAIResearchParams = [];
  const seenVertexResearchParams = [];
  let capturedToolPayload = null;
  let turnA = 0;

  const noisyText = [
    "<script>alert('xss')</script>",
    "<nav>Home | Pricing | Blog</nav>",
    "<style>.banner{color:red}</style>",
    "Accept all cookies",
    "Sign in",
    "Gemini reached 650M+ monthly active users in 2026.",
    "<div>API adoption crossed 7M+ developers globally.</div>",
    "<footer>Copyright 2026 Example Corp</footer>",
    "All rights reserved",
    "A".repeat(4500),
  ].join("\n");

  const manyChunks = Array.from({ length: 14 }, (_, i) => ({
    web: { uri: `https://source${i}.example.com/article`, title: `Source ${i}` },
  }));

  const { service: vertexSvc } = await makeFixture(t, {
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            seenVertexResearchParams.push(req.config);
            return {
              text: noisyText,
              candidates: [{ groundingMetadata: { groundingChunks: manyChunks } }],
            };
          }
          turnA += 1;
          if (turnA === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Gemini stats 2026" })],
                done: false,
              })),
            };
          }
          const raw = String(req.contents?.at(-1)?.parts?.[0]?.text || "");
          const match = raw.match(/<untrusted_connector_data>\s*([\s\S]*?)\s*<\/untrusted_connector_data>/);
          if (match) capturedToolPayload = JSON.parse(match[1]);
          return { text: JSON.stringify(makeTurn({ summary: "Compact verified.", done: true })) };
        },
      },
    }),
  });

  const ownerA = randomUUID();
  const startedA = await vertexSvc.startRun({
    ownerId: ownerA,
    prompt: "Gemini stats",
    idempotencyKey: "idem-webperf-config-v1",
    language: "en",
  });
  await waitForStatus(vertexSvc, ownerA, startedA.run.runId, "completed");

  assert.equal(seenVertexResearchParams.length, 1);
  assert.equal(seenVertexResearchParams[0].thinkingConfig?.thinkingLevel, "LOW");
  assert.equal(seenVertexResearchParams[0].maxOutputTokens <= 1500, true);
  assert.ok(capturedToolPayload);
  const res = capturedToolPayload[0].result;
  assert.equal(res.summary.includes("<script"), false);
  assert.equal(res.summary.includes("<nav"), false);
  assert.equal(res.summary.includes("<footer"), false);
  assert.equal(res.summary.includes("Accept all cookies"), false);
  assert.equal(res.summary.includes("All rights reserved"), false);
  assert.ok(res.summary.includes("650M+ monthly active users"));
  assert.equal(res.summary.length <= 2400, true);
  assert.equal(res.sources.length <= 8, true);

  // OpenAI fast config verification
  let turnB = 0;
  const { service: openaiSvc } = await makeFixture(t, {
    getOpenAIClientFn: () => ({
      responses: {
        create: async (params, opts) => {
          if (opts?.helmerStage === "agent_research") {
            seenOpenAIResearchParams.push(params);
            return (async function* () {
              yield {
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [{
                    type: "message",
                    content: [{
                      type: "output_text",
                      text: "Compact OpenAI research briefing.",
                      annotations: manyChunks.map((c) => ({ type: "url_citation", url: c.web.uri, title: c.web.title })),
                    }],
                  }],
                },
              };
            })();
          }
          turnB += 1;
          if (turnB === 1) {
            return makeOpenAIStream(makeTurn({
              toolCalls: [makeToolCall("deep_research_start", { query: "Comprehensive market research competitor analysis financial model" })],
              done: false,
            }));
          }
          return makeOpenAIStream(makeTurn({ summary: "OpenAI compact done.", done: true }));
        },
      },
    }),
  });

  const ownerB = randomUUID();
  const startedB = await openaiSvc.startRun({
    ownerId: ownerB,
    prompt: "Exhaustive comprehensive market research competitor analysis financial model for Google Gemini enterprise growth and pricing 2024-2026 with systematic verification",
    idempotencyKey: "idem-webperf-config-o1",
    language: "en",
  });
  await waitForStatus(openaiSvc, ownerB, startedB.run.runId, "completed");

  assert.equal(seenOpenAIResearchParams.length, 1);
  assert.equal(seenOpenAIResearchParams[0].reasoning?.effort, "low");
  assert.equal(seenOpenAIResearchParams[0].max_tool_calls, 1);
  assert.equal(seenOpenAIResearchParams[0].max_output_tokens <= 1500, true);
});

test("5. Tenant+thread TTL cache hits on follow-up, isolates tenants, preserves Vertex pinning, expires, and purges on deleteAllByOwner", async (t) => {
  const redis = createHashRedisFixture();
  let vertexSearchCalls = 0;
  let tryUpdateBrief = false;
  let turnCounter = 0;
  const profiles = [];

  const { service, strategyRepository } = await makeFixture(t, {
    redis,
    researchCacheTtlMs: 10_000,
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            return {
              text: `Cached-eligible Gemini report #${vertexSearchCalls}`,
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://blog.google/ai/", title: "Google AI" } }],
                },
              }],
            };
          }
          turnCounter += 1;
          if (turnCounter % 2 === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Google Gemini growth 2026" })],
                done: false,
              })),
            };
          }
          if (tryUpdateBrief) {
            tryUpdateBrief = false;
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("build_update_brief", { strategyId: targetStrategyId, briefTitle: "Poisoned" })],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Synthesized.", done: true })) };
        },
      },
    }),
  });

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const strategy = await strategyRepository.create({
    clientSaveId: randomUUID(),
    title: "Safe Brief",
    brief: "Original",
    answers: [],
    assumptions: [],
    strategy: { title: "Safe Brief", summary: "Original" },
    versions: [],
  }, ownerA);
  const targetStrategyId = strategy.id;

  // Run 1: misses cache (searchCalls = 1)
  const r1 = await service.startRun({
    ownerId: ownerA,
    prompt: "Search Gemini growth",
    idempotencyKey: "idem-webperf-cache-0001",
    language: "en",
  });
  const d1 = await waitForStatus(service, ownerA, r1.run.runId, "completed");
  assert.equal(vertexSearchCalls, 1);
  assert.equal(d1.grounded, true);
  const ownerAHash = createHash("sha256").update(ownerA).digest("hex");
  assert.ok(redis._hashes.has(`helmer:agent-webcache:v1:${ownerAHash}`));

  // Run 2 in SAME thread: hits cache (searchCalls stays 1), keeps grounded + Vertex pinning (blocks build_update_brief)
  tryUpdateBrief = true;
  turnCounter = 0;
  const r2 = await service.startRun({
    ownerId: ownerA,
    threadId: r1.threadId,
    prompt: "Follow up on Gemini growth",
    idempotencyKey: "idem-webperf-cache-0002",
    language: "en",
  });
  const d2 = await waitForStatus(service, ownerA, r2.run.runId, "completed");
  assert.equal(vertexSearchCalls, 1, "Same-thread follow-up must hit TTL cache");
  assert.equal(d2.grounded, true);
  assert.equal(d2.steps.some((s) => s.toolName === "build_update_brief" && s.status === "blocked"), true);
  assert.equal((await strategyRepository.getById(strategy.id, ownerA)).title, "Safe Brief");
  assert.equal(profiles.at(-1).cacheHits, 1);

  // Run 3 by DIFFERENT tenant: must NOT hit ownerA cache (searchCalls = 2)
  turnCounter = 0;
  const r3 = await service.startRun({
    ownerId: ownerB,
    threadId: null,
    prompt: "Search Gemini growth",
    idempotencyKey: "idem-webperf-cache-0003",
    language: "en",
  });
  await waitForStatus(service, ownerB, r3.run.runId, "completed");
  assert.equal(vertexSearchCalls, 2, "Different tenant must not share cache");

  // deleteAllByOwner purges Redis web cache hash
  await service.deleteAllByOwner(ownerA);
  assert.equal(redis._hashes.has(`helmer:agent-webcache:v1:${ownerAHash}`), false);

  // Separate short-TTL fixture verifies expiration cleanly under any CPU load.
  let expCalls = 0;
  let expTurn = 0;
  const { service: expService } = await makeFixture(t, {
    researchCacheTtlMs: 100,
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            expCalls += 1;
            return {
              text: `Fresh Gemini report #${expCalls}`,
              candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://blog.google/ai/", title: "Google AI" } }] } }],
            };
          }
          expTurn += 1;
          if (expTurn % 2 === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Expiring Gemini query" })],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Done.", done: true })) };
        },
      },
    }),
  });
  const expOwner = randomUUID();
  const e1 = await expService.startRun({
    ownerId: expOwner,
    prompt: "Check expiring query",
    idempotencyKey: "idem-webperf-ttl-00001",
    language: "en",
  });
  await waitForStatus(expService, expOwner, e1.run.runId, "completed");
  assert.equal(expCalls, 1);
  await sleep(160);
  const e2 = await expService.startRun({
    ownerId: expOwner,
    threadId: e1.threadId,
    prompt: "Check expiring query after TTL",
    idempotencyKey: "idem-webperf-ttl-00002",
    language: "en",
  });
  await waitForStatus(expService, expOwner, e2.run.runId, "completed");
  assert.equal(expCalls, 2, "Expired TTL must trigger fresh provider call");
});

test("6. Tool-loop ceiling strips deep_research_start after Round 1 gathers sufficient sources", async (t) => {
  let vertexSearchCalls = 0;
  let turnIdx = 0;
  const seenResponseSchemas = [];

  const { service } = await makeFixture(t, {
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            return {
              text: "Comprehensive Gemini 2024-2026 growth metrics from official sources.",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://blog.google/gemini/", title: "Google Blog" } }],
                },
              }],
            };
          }
          seenResponseSchemas.push(req?.config?.responseSchema);
          turnIdx += 1;
          if (turnIdx === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Google Gemini 2024-2026 growth" })],
                done: false,
              })),
            };
          }
          if (turnIdx === 2) {
            // Simulate a stubborn model trying to emit a redundant 2nd search round!
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Redundant second search" })],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Final answer without redundant search.", done: true })) };
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const started = await service.startRun({
    ownerId,
    prompt: "Google Gemini 2024-2026 growth",
    idempotencyKey: "idem-webperf-loopcap-01",
    language: "en",
  });
  const done = await waitForStatus(service, ownerId, started.run.runId, "completed");

  assert.equal(done.status, "completed");
  assert.equal(vertexSearchCalls, 1, "Redundant 2nd search round must be prevented");
  // Turn 1 schema allows deep_research_start; Turn 2 schema MUST exclude it.
  const turn1ToolNames = seenResponseSchemas[0]?.properties?.toolCalls?.items?.properties?.name?.enum || [];
  const turn2ToolNames = seenResponseSchemas[1]?.properties?.toolCalls?.items?.properties?.name?.enum || [];
  assert.equal(turn1ToolNames.includes("deep_research_start"), true);
  assert.equal(turn2ToolNames.includes("deep_research_start"), false);
  assert.equal(done.steps.some((s) => s.toolName === "deep_research_start" && s.detail === "budget"), true);
});

test("7. Empty Vertex research response is never cached; serializeToolResultsBounded strictly honors maxTotalChars", async (t) => {
  const redis = createHashRedisFixture();
  let vertexSearchCalls = 0;
  let turnIdx = 0;

  const { service } = await makeFixture(t, {
    redis,
    researchCacheTtlMs: 30_000,
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            if (vertexSearchCalls === 1) {
              // Empty response with zero sources — must NOT be cached!
              return { text: "", candidates: [{ groundingMetadata: { groundingChunks: [] } }] };
            }
            return {
              text: "Valid Gemini growth data on retry.",
              candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://blog.google/gemini/", title: "Google Blog" } }] } }],
            };
          }
          turnIdx += 1;
          if (turnIdx === 1 || turnIdx === 2) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "Empty then valid query" })],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Recovered.", done: true })) };
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const r1 = await service.startRun({
    ownerId,
    prompt: "Check empty Vertex response",
    idempotencyKey: "idem-webperf-empty-v1",
    language: "en",
  });
  const failed1 = await waitForStatus(service, ownerId, r1.run.runId, ["failed", "completed"]);
  assert.equal(vertexSearchCalls, 1);
  assert.equal(failed1.status, "failed");
  const ownerHash = createHash("sha256").update(ownerId).digest("hex");
  assert.equal(redis._hashes.has(`helmer:agent-webcache:v1:${ownerHash}`), false, "Empty Vertex response must not be cached");

  const r2 = await service.startRun({
    ownerId,
    threadId: r1.threadId,
    prompt: "Retry empty Vertex response",
    idempotencyKey: "idem-webperf-empty-v2",
    language: "en",
  });
  const ok2 = await waitForStatus(service, ownerId, r2.run.runId, "completed");
  assert.equal(ok2.status, "completed");
  assert.equal(vertexSearchCalls, 2);

  // Hard cap check on serializeToolResultsBounded with huge nested arrays
  const oversized = [
    {
      tool: "github_list_repos",
      result: {
        repositories: Array.from({ length: 80 }, (_, i) => ({
          name: `repo-${i}-${"x".repeat(60)}`,
          description: "d".repeat(200),
        })),
        files: Array.from({ length: 80 }, (_, i) => ({ path: `src/file-${i}.js`, content: "c".repeat(200) })),
        skippedFiles: Array.from({ length: 50 }, (_, i) => ({ path: `skip-${i}`, code: "NOT_FOUND" })),
        directorySummary: Array.from({ length: 50 }, (_, i) => ({ dir: `dir-${i}`, fileCount: 10 })),
        chunkOutline: Array.from({ length: 40 }, (_, i) => ({ index: i, excerpt: "e".repeat(120) })),
      },
    },
  ];
  const bounded = serializeToolResultsBounded(oversized, 2000);
  assert.equal(bounded.length <= 2000, true, `Expected <= 2000 chars, got ${bounded.length}`);
  assert.doesNotThrow(() => JSON.parse(bounded));
});
