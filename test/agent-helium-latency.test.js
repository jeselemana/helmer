import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FilePlannerRepository } from "../src/repositories/file-planner-repository.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import {
  AGENT_HELIUM_MODEL,
  AGENT_SOL_MODEL,
  resolveAgentAutoRoute,
  resolveAgentFallbackRoute,
} from "../src/services/ai/agent-routing.js";
import {
  createAgentService,
  resolveAgentModelTurnTimeoutMs,
  resolveSafeAgentHeliumLocation,
} from "../src/services/ai/agent-service.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTurn(overrides = {}) {
  return {
    plan: [],
    toolCalls: [],
    artifacts: [],
    summary: "Done.",
    done: true,
    ...overrides,
  };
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-helium-lat-"));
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
    approvalSecret: "test-helium-latency-secret-123456",
    ...options,
  });
  t.after(() => service.shutdown());
  return { dir, chatRepository, plannerRepository, strategyRepository, buildJobStore, service };
}

test("1. Very long (3,500+ chars) simple summary prompt NEVER escalates to HIGH or Sol", () => {
  const longText = "Bu sadə mətn nümunəsidir və layihə görüşünün adi qeydlərini ehtiva edir. ".repeat(60);
  assert.ok(longText.length > 3500);
  const prompt = `Aşağıdakı mətni qısa xülasə et:\n\n${longText}`;

  for (const stage of ["plan", "synthesize"]) {
    const route = resolveAgentAutoRoute({
      prompt,
      contextChars: 24_000,
      historyCount: 25,
      stage,
    });
    assert.equal(route.model, AGENT_HELIUM_MODEL);
    assert.ok(["MINIMAL", "LOW"].includes(route.vertexThinkingLevel), `Expected MINIMAL/LOW for stage=${stage}, got ${route.vertexThinkingLevel}`);
    assert.ok(route.routeReason);
  }
});

test("2. Short multi-variable strategic trade-off & root-cause prompts: LOW in plan, HIGH in synthesize", () => {
  const prompts = [
    "Rəqib, qiymət və bazar mövqelənməsi üzrə strateji trade-off analizi et",
    "Analyze the root cause of the intermittent deadlock in our architecture design",
    "Rakip, fiyat ve pazar konumlandırması için stratejik ödünleşim analizi yap",
  ];

  for (const prompt of prompts) {
    const planRoute = resolveAgentAutoRoute({ prompt, stage: "plan" });
    assert.equal(planRoute.model, AGENT_HELIUM_MODEL);
    assert.equal(planRoute.vertexThinkingLevel, "LOW");
    assert.equal(planRoute.routeReason, "stage=plan:capped_low");

    const synthRoute = resolveAgentAutoRoute({ prompt, stage: "synthesize" });
    assert.equal(synthRoute.model, AGENT_HELIUM_MODEL);
    assert.equal(synthRoute.vertexThinkingLevel, "HIGH");
    assert.equal(synthRoute.routeReason, "synth:deep_tradeoff_or_root_cause");
  }
});

test("3. GitHub index.js read/explain with huge context and discovery stays LOW", () => {
  const r1 = resolveAgentAutoRoute({
    prompt: "GitHub repodakı index.js faylını oxu və izah et",
    contextChars: 15_000,
    historyCount: 10,
    toolCount: 2,
    isConnectorDiscoveryTurn: true,
  });
  assert.equal(r1.model, AGENT_HELIUM_MODEL);
  assert.equal(r1.vertexThinkingLevel, "LOW");
  assert.equal(r1.routeReason, "stage=discovery:capped_low");

  const r2 = resolveAgentAutoRoute({
    prompt: "GitHub repodakı index.js faylını oxu və izah et",
    contextChars: 15_000,
    toolCount: 1,
    isConnectorReadTurn: true,
  });
  assert.equal(r2.model, AGENT_HELIUM_MODEL);
  assert.equal(r2.vertexThinkingLevel, "LOW");
  assert.equal(r2.routeReason, "connector_read:single_source_low");

  const r3 = resolveAgentAutoRoute({
    prompt: "GitHub repodakı index.js faylını oxu və izah et",
    contextChars: 15_000,
    toolCount: 1,
    stage: "synthesize",
  });
  assert.equal(r3.model, AGENT_HELIUM_MODEL);
  assert.equal(r3.vertexThinkingLevel, "LOW");
});

test("4. Generic single-word keywords (plan, analiz, təhlil, brief, review, task) never blindly escalate to HIGH", () => {
  const keywords = ["plan", "analiz", "təhlil", "brief", "review", "task", "summary", "xülasə", "özet"];
  for (const word of keywords) {
    for (const stage of ["plan", "synthesize"]) {
      const route = resolveAgentAutoRoute({ prompt: word, stage });
      assert.equal(route.model, AGENT_HELIUM_MODEL);
      assert.notEqual(route.vertexThinkingLevel, "HIGH", `Word "${word}" in stage=${stage} must not escalate to HIGH`);
      assert.equal(route.vertexThinkingLevel, "LOW");
    }
  }
});

test("5. Multilingual parity (AZ / EN / TR) for multi-source compare (MEDIUM) and deep synthesis (HIGH)", () => {
  const comparePrompts = [
    "Bir neçə mənbədən gələn ziddiyyətli faktları uzlaşdır və büdcə məhdudiyyəti ilə prioritetləşdir",
    "Reconcile conflicting facts from multiple sources and prioritize under budget constraints",
    "Birden fazla kaynaktan gelen çelişkili verileri uzlaştır ve bütçe kısıtıyla önceliklendir",
  ];
  for (const prompt of comparePrompts) {
    const r = resolveAgentAutoRoute({ prompt, stage: "synthesize", toolCount: 2 });
    assert.equal(r.model, AGENT_HELIUM_MODEL);
    assert.equal(r.vertexThinkingLevel, "MEDIUM");
    assert.equal(r.routeReason, "synth:multi_source_tradeoff");
  }

  const deepPrompts = [
    "Kök səbəb analizi ilə çoxmənbəli dərin səbəb-nəticə sintezi apar",
    "Perform root-cause analysis and deep causal synthesis across variables",
    "Kök neden analizi ile çok kaynaklı derin nedensellik sentezi yap",
  ];
  for (const prompt of deepPrompts) {
    const r = resolveAgentAutoRoute({ prompt, stage: "synthesize" });
    assert.equal(r.model, AGENT_HELIUM_MODEL);
    assert.equal(r.vertexThinkingLevel, "HIGH");
    assert.equal(r.routeReason, "synth:deep_tradeoff_or_root_cause");
  }
});

test("6. lockedProvider fallback from Sol to Helium caps plan/discovery/connector_read below HIGH", () => {
  const solHigh = {
    mode: "auto",
    tier: "complex",
    model: AGENT_SOL_MODEL,
    provider: "openai",
    effort: "max",
    vertexThinkingLevel: null,
    complexityScore: 9,
    stage: "research",
    deepSynthesis: true,
    multiSource: true,
  };

  for (const opts of [
    { stage: "plan" },
    { stage: "route" },
    { isConnectorDiscoveryTurn: true },
    { stage: "research" },
  ]) {
    const fb = resolveAgentFallbackRoute(solHigh, opts);
    assert.equal(fb.model, AGENT_HELIUM_MODEL);
    assert.equal(fb.vertexThinkingLevel, "LOW");
    assert.ok(fb.routeReason.includes("capped_low"));
  }

  const fbRead = resolveAgentFallbackRoute(solHigh, { isConnectorReadTurn: true });
  assert.equal(fbRead.model, AGENT_HELIUM_MODEL);
  assert.notEqual(fbRead.vertexThinkingLevel, "HIGH");
  assert.equal(fbRead.vertexThinkingLevel, "MEDIUM");

  const fbSynthDeep = resolveAgentFallbackRoute(solHigh, { stage: "synthesize" });
  assert.equal(fbSynthDeep.model, AGENT_HELIUM_MODEL);
  assert.equal(fbSynthDeep.vertexThinkingLevel, "HIGH");

  const fbSynthNonDeep = resolveAgentFallbackRoute({ ...solHigh, deepSynthesis: false }, { stage: "synthesize" });
  assert.equal(fbSynthNonDeep.model, AGENT_HELIUM_MODEL);
  assert.equal(fbSynthNonDeep.vertexThinkingLevel, "MEDIUM");
});

test("7. resolveAgentModelTurnTimeoutMs validates invalid values and clamps bounds strictly", () => {
  assert.equal(resolveAgentModelTurnTimeoutMs({}), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "" }), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "abc" }), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "NaN" }), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "-500" }), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "0" }), 50_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "1000" }), 5_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "999999" }), 120_000);
  assert.equal(resolveAgentModelTurnTimeoutMs({ AGENT_MODEL_TURN_TIMEOUT_MS: "45000.9" }), 45_000);
});

test("8. resolveSafeAgentHeliumLocation aligns with Ask env vars and rejects invalid locations", () => {
  assert.equal(resolveSafeAgentHeliumLocation({}), "global");
  assert.equal(resolveSafeAgentHeliumLocation({ ASK_VERTEX_LOCATION: "europe-west3" }), "europe-west3");
  assert.equal(
    resolveSafeAgentHeliumLocation({ ASK_HELIUM_VERTEX_LOCATION: "us-central1", ASK_VERTEX_LOCATION: "europe-west3" }),
    "us-central1"
  );
  assert.equal(resolveSafeAgentHeliumLocation({ ASK_HELIUM_VERTEX_LOCATION: "invalid/../location" }), "global");
  assert.equal(resolveSafeAgentHeliumLocation({ ASK_HELIUM_VERTEX_LOCATION: "   " }), "global");
});

test("9. Agent passes resolved Ask Helium location and retryOptions.attempts=1 on BOTH model turn and web research", async (t) => {
  const prevLoc = process.env.ASK_HELIUM_VERTEX_LOCATION;
  process.env.ASK_HELIUM_VERTEX_LOCATION = "europe-west3";
  t.after(() => {
    if (prevLoc === undefined) delete process.env.ASK_HELIUM_VERTEX_LOCATION;
    else process.env.ASK_HELIUM_VERTEX_LOCATION = prevLoc;
  });

  const seenLocations = [];
  const seenHttpOptions = [];
  const profiles = [];
  let turnCount = 0;

  const { service } = await makeFixture(t, {
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: (location) => {
      seenLocations.push(location);
      return {
        models: {
          generateContent: async (req) => {
            seenHttpOptions.push(req?.config?.httpOptions || null);
            if (req?.config?.tools?.[0]?.googleSearch) {
              return {
                text: "Verified 2026 growth summary.",
                candidates: [{
                  groundingMetadata: {
                    groundingChunks: [{ web: { uri: "https://example.com/a", title: "Example" } }],
                  },
                }],
              };
            }
            turnCount += 1;
            if (turnCount === 1) {
              return {
                text: JSON.stringify(makeTurn({
                  toolCalls: [makeToolCall("deep_research_start", { query: "test search 2026" })],
                  done: false,
                })),
              };
            }
            return { text: JSON.stringify(makeTurn({ summary: "Secret answer text", done: true })) };
          },
        },
      };
    },
  });

  const ownerId = randomUUID();
  const started = await service.startRun({
    ownerId,
    prompt: "SUPER_SECRET_USER_PROMPT_TOKEN search 2026",
    idempotencyKey: "idem-helium-loc-test-0001",
    language: "en",
  });
  await waitForStatus(service, ownerId, started.run.runId, "completed");

  assert.ok(seenLocations.length >= 3, `Expected >=3 vertex calls, got ${seenLocations.length}`);
  assert.ok(seenLocations.every((loc) => loc === "europe-west3"), `Expected all calls to use europe-west3, got ${JSON.stringify(seenLocations)}`);
  assert.ok(seenHttpOptions.every((opt) => opt?.retryOptions?.attempts === 1), `Expected attempts=1 on all calls, got ${JSON.stringify(seenHttpOptions)}`);

  assert.equal(profiles.length, 1);
  const profile = profiles[0];
  assert.equal(profile.effectiveLocation, "europe-west3");
  assert.equal(profile.timeoutTriggered, false);
  assert.equal(profile.route?.model, AGENT_HELIUM_MODEL);
  assert.ok(typeof profile.routeReason === "string" && profile.routeReason.length > 0);
  const serializedProfile = JSON.stringify(profile);
  assert.equal(serializedProfile.includes("SUPER_SECRET_USER_PROMPT_TOKEN"), false);
  assert.equal(serializedProfile.includes("Secret answer text"), false);
});

test("10. Per-call timeout aborts hung primary Vertex turn, sets timeoutTriggered, and immediately falls back", async (t) => {
  const profiles = [];
  let vertexCalls = 0;
  let openaiCalls = 0;
  let sawAbortOnVertex = false;

  const { service } = await makeFixture(t, {
    modelTurnTimeoutMs: 60,
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          vertexCalls += 1;
          const sig = req?.config?.abortSignal;
          return new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error("Should have aborted before 2s")), 2000);
            if (sig) {
              sig.addEventListener("abort", () => {
                clearTimeout(timer);
                sawAbortOnVertex = true;
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              }, { once: true });
            }
          });
        },
      },
    }),
    getOpenAIClientFn: () => ({
      responses: {
        create: async () => {
          openaiCalls += 1;
          return makeOpenAIStream(makeTurn({ summary: "Recovered via fallback.", done: true }));
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const startedAt = Date.now();
  const started = await service.startRun({
    ownerId,
    prompt: "Quick status check",
    idempotencyKey: "idem-helium-timeout-0001",
    language: "en",
  });
  const done = await waitForStatus(service, ownerId, started.run.runId, "completed", 3000);
  const elapsed = Date.now() - startedAt;

  assert.equal(done.summary, "Recovered via fallback.");
  assert.equal(vertexCalls, 1);
  assert.equal(openaiCalls, 1);
  assert.equal(sawAbortOnVertex, true);
  assert.ok(elapsed < 1500, `Expected fast timeout fallback, took ${elapsed}ms`);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].timeoutTriggered, true);
  assert.equal(profiles[0].route?.model, AGENT_SOL_MODEL);
  assert.equal(profiles[0].routeReason, "fallback_from_helium");
});

test("11. lockedProvider=google-vertex timeout retries Gemini Helium at LOW thinking and cleans up timer", async (t) => {
  const seenThinkingLevels = [];
  const profiles = [];
  let modelTurnCount = 0;

  const { service } = await makeFixture(t, {
    modelTurnTimeoutMs: 60,
    onRunProfile: (p) => profiles.push(p),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.[0]?.googleSearch) {
            return {
              text: "Grounded source text.",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://example.com/s", title: "S" } }],
                },
              }],
            };
          }
          modelTurnCount += 1;
          seenThinkingLevels.push(req?.config?.thinkingConfig?.thinkingLevel);
          if (modelTurnCount === 1) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("deep_research_start", { query: "grounded topic" })],
                done: false,
              })),
            };
          }
          if (modelTurnCount === 2) {
            // Hang on first synthesize attempt (HIGH) -> must time out and retry at LOW
            const sig = req?.config?.abortSignal;
            return new Promise((_, reject) => {
              const timer = setTimeout(() => reject(new Error("Should have aborted")), 2000);
              sig?.addEventListener("abort", () => {
                clearTimeout(timer);
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              }, { once: true });
            });
          }
          return { text: JSON.stringify(makeTurn({ summary: "Retried at LOW.", done: true })) };
        },
      },
    }),
  });

  const ownerId = randomUUID();
  const started = await service.startRun({
    ownerId,
    prompt: "Evaluate strategic trade-offs across competitor pricing and market positioning",
    idempotencyKey: "idem-helium-locked-retry-1",
    language: "en",
  });
  const done = await waitForStatus(service, ownerId, started.run.runId, "completed", 3000);

  assert.equal(done.summary, "Retried at LOW.");
  assert.deepEqual(seenThinkingLevels, ["LOW", "HIGH", "LOW"]);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].timeoutTriggered, true);
  assert.equal(profiles[0].route?.vertexThinkingLevel, "LOW");
  assert.equal(profiles[0].routeReason, "vertex_low_thinking_retry");
});
