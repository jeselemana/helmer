import { t as translate } from "../public/i18n.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import express from "express";
import { JSDOM } from "jsdom";
import { z } from "zod";
import { strategyFixture } from "./helpers/build-fixtures.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { assertResponsesComplete, responsesErrorFailure } from "../src/services/ai/responses-output.js";
import { UserSettingsSchema } from "../src/auth/validation.js";
import { createStrategyPdfRequest } from "../public/exporters.js";

const serverSrc = await readFile(new URL("../server.js", import.meta.url), "utf8");
const scriptSrc = await readFile(new URL("../public/script.js", import.meta.url), "utf8");

async function* streamOf(...events) {
  for (const event of events) yield event;
}

function responsesClientFor(create) {
  return () => ({ responses: { create } });
}

async function createHttpFixture(t, routerOptions = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "helmer51-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: true },
  };
  const policy = new AiPolicy({ redis: routerOptions.redis || null, env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: ownerId };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(policy.middleware());
  const router = createStrategyRouter(repository, null, routerOptions);
  app.use("/api/strategy", router);
  t.after(() => router.shutdown());
  app.use(strategyErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/strategy`;
  const post = (route, body, extra = {}) => fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": body?.idempotencyKey || randomUUID(),
      ...(extra.headers || {}),
    },
    body: JSON.stringify(body),
    signal: extra.signal,
  });
  const get = (route, extra = {}) => fetch(`${baseUrl}${route}`, extra);
  return { baseUrl, ownerId, user, repository, post, get };
}

test("Helmer 5.1 Background Execution: server.js restores durable Build background execution", () => {
  assert.match(serverSrc, /const BUILD_BACKGROUND_EXECUTION_ENABLED = true;/);
  assert.match(serverSrc, /detachBuildOnDisconnect:\s*BUILD_BACKGROUND_EXECUTION_ENABLED/);
  assert.match(serverSrc, /preflightProviderCheck:\s*true/);
  assert.match(serverSrc, /buildBackgroundExecutionEnabled:\s*BUILD_BACKGROUND_EXECUTION_ENABLED/);
});

test("Helmer 5.1 Background Execution: backend aborts Build immediately on disconnect when detached mode is disabled", async (t) => {
  let entered, aborted = false;
  const providerEntered = new Promise((resolve) => { entered = resolve; });
  const f = await createHttpFixture(t, {
    detachBuildOnDisconnect: false,
    generationServices: {
      async generateStrategy({ signal }) {
        entered();
        await new Promise((resolve, reject) => {
          const onAbort = () => {
            aborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          };
          if (signal?.aborted) return onAbort();
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        return strategyFixture();
      },
    },
  });

  const controller = new AbortController();
  const key = randomUUID();
  const reqPromise = f.post("/generate-stream", {
    brief: "Foreground-only B2B SaaS growth strategy in Azerbaijan",
    answers: [],
    assumptions: [],
    idempotencyKey: key,
    webSearch: false,
  }, { signal: controller.signal });

  await providerEntered;
  controller.abort();
  await assert.rejects(reqPromise.then((r) => r.text()));

  for (let i = 0; i < 40 && !aborted; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(aborted, true, "Provider must abort immediately when client disconnects");
  assert.deepEqual(await f.repository.list(f.ownerId), [], "Disconnected foreground Build must not archive orphaned strategy");
});

test("Helmer 5.1 Background Execution: direct API payloads and legacy settings cannot enable background execution", async (t) => {
  const f = await createHttpFixture(t, {
    detachBuildOnDisconnect: false,
    generationServices: {
      async assessBrief() { return { status: "ready", understanding: "ok", questions: [], assumptions: [] }; },
      async generateStrategy() { return strategyFixture(); },
    },
  });

  for (const field of ["background", "runInBackground", "backgroundExecution", "detached"]) {
    const resGen = await f.post("/generate-stream", {
      brief: "Test strategy brief with unauthorized background flag",
      answers: [],
      assumptions: [],
      idempotencyKey: randomUUID(),
      [field]: true,
    });
    assert.equal(resGen.status, 400, `Expected 400 for /generate-stream with ${field}`);
    assert.equal((await resGen.json()).code, "VALIDATION_ERROR");

    const resAssess = await f.post("/assess", {
      brief: "Test strategy brief with unauthorized background flag",
      answers: [],
      round: 0,
      [field]: true,
    });
    assert.equal(resAssess.status, 400, `Expected 400 for /assess with ${field}`);
    assert.equal((await resAssess.json()).code, "VALIDATION_ERROR");

    const parsedSettings = UserSettingsSchema.safeParse({ [field]: true });
    assert.equal(parsedSettings.success, false, `UserSettingsSchema must reject legacy/direct ${field}`);
  }
});

test("Helmer 5.1 Background Execution: frontend flag is enabled and false toggle still cleanly disables background controls", () => {
  assert.match(scriptSrc, /const BUILD_BACKGROUND_EXECUTION_ENABLED = true;/);

  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  try {
    const w = dom.window;
    const toasts = [];
    const ctrl = new AbortController();
    const state = {
      status: "generating",
      view: "home",
      mode: "build",
      brief: "Active foreground strategy brief",
      answers: [],
      assumptions: [],
      clientSaveId: "gen-key-1",
      currentUser: { id: "user-1" },
      buildGenerationRequest: { idempotencyKey: "gen-key-1" },
    };
    const keepStart = scriptSrc.indexOf("function keepCurrentBuildInBackground()");
    const keepEnd = scriptSrc.indexOf("async function autoSaveBackgroundJob(");
    const resetStart = scriptSrc.indexOf("function resetStrategy()");
    const resetEnd = scriptSrc.indexOf("const DUAL_VIEW_ENABLED = false;");

    const context = {
      BUILD_BACKGROUND_EXECUTION_ENABLED: false,
      state,
      backgroundJobs: [],
      activeBuildGenerations: new Map([["gen-key-1", ctrl]]),
      detachedBuildAbortControllers: new Set(),
      currentAbortController: ctrl,
      progressTimer: null,
      splitArchiveOpenSequence: 0,
      document: w.document,
      localStorage: w.localStorage,
      crypto,
      clearInterval() {},
      render() {},
      closeSidebar() {},
      currentOwnerId: () => "user-1",
      t: (key, params) => translate(key, params, "en"), getLanguage: () => "en",
      showToast: (msg, tone) => toasts.push({ msg, tone }),
    };
    vm.createContext(context);
    vm.runInContext(
      [
        scriptSrc.slice(keepStart, keepEnd),
        scriptSrc.slice(resetStart, resetEnd),
      ].join("\n;\n"),
      context,
    );

    context.keepCurrentBuildInBackground();
    assert.equal(context.backgroundJobs.length, 0, "keepCurrentBuildInBackground must be a no-op");
    assert.equal(context.detachedBuildAbortControllers.size, 0);

    context.minimizeToBackground();
    assert.equal(context.backgroundJobs.length, 0, "minimizeToBackground must be a no-op");
    assert.equal(state.status, "generating", "minimizeToBackground must not reset generating view");

    assert.doesNotMatch(scriptSrc, /archive-bg-cta|renderArchiveBackgroundCta/, "Archive background CTA must remain absent");

    context.resetStrategy();
    assert.equal(state.status, "generating", "resetStrategy must not background an active generating Build");
    assert.equal(context.backgroundJobs.length, 0);
    assert.ok(toasts.some((item) => /Stop it first/i.test(item.msg)));
  } finally {
    dom.window.close();
  }
});

test("Helmer 5.1 Pre-flight: missing OpenAI config and unavailable Astra Redis fail fast with JSON 503", async (t) => {
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevLocalRuntime = process.env.HELMER_LOCAL_RUNTIME;
  delete process.env.OPENAI_API_KEY;
  delete process.env.HELMER_LOCAL_RUNTIME;
  t.after(() => {
    if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevLocalRuntime !== undefined) process.env.HELMER_LOCAL_RUNTIME = prevLocalRuntime;
  });

  const f = await createHttpFixture(t, { preflightProviderCheck: true });
  const res = await f.post("/generate-stream", {
    brief: "Launch B2B analytics product in Baku with clear KPIs",
    answers: [],
    assumptions: [],
    idempotencyKey: randomUUID(),
    webSearch: false,
  });
  assert.equal(res.status, 503);
  assert.match(res.headers.get("content-type") || "", /application\/json/);
  const body = await res.json();
  assert.equal(body.code, "AI_NOT_CONFIGURED");

  // With OpenAI configured but Redis not ready, Astra admission fails fast with JSON 503
  process.env.OPENAI_API_KEY = "sk-synthetic-preflight-test";
  const astraRes = await f.post("/generate-stream", {
    brief: "Launch B2B analytics product in Baku with clear KPIs",
    answers: [],
    assumptions: [],
    idempotencyKey: randomUUID(),
    buildMode: "astra",
    fasterThinkingLevel: "medium",
    webSearch: false,
  });
  assert.equal(astraRes.status, 503);
  assert.match(astraRes.headers.get("content-type") || "", /application\/json/);
  assert.equal((await astraRes.json()).code, "ASTRA_ADMISSION_UNAVAILABLE");
});

test("Helmer 5.1 Provider errors: OpenAI SSE error events and response.failed classify accurately without misreporting AI_INVALID_OUTPUT", async () => {
  assert.equal(responsesErrorFailure({ code: "rate_limit_exceeded" }).code, "AI_RATE_LIMITED");
  assert.equal(responsesErrorFailure({ code: "insufficient_quota" }).code, "AI_QUOTA_EXHAUSTED");
  assert.equal(responsesErrorFailure({ code: "server_error" }).code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(responsesErrorFailure({ code: "model_not_found" }).code, "AI_MODEL_UNAVAILABLE");
  assert.throws(
    () => assertResponsesComplete({ status: "failed", error: { code: "rate_limit_exceeded" }, output: [] }),
    { code: "AI_RATE_LIMITED", status: 429 },
  );

  const schema = z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict();
  const baseArgs = {
    schema,
    name: "test_build",
    input: "Synthetic launch strategy",
    ownerId: "owner-1",
    instructions: "Create plan",
    webSearch: false,
  };

  // 1. Stream error event: insufficient_quota -> AI_QUOTA_EXHAUSTED with 1 call (zero retries)
  let quotaCalls = 0;
  const quotaBuild = createBuildOrchestrator({
    responses: responsesClientFor(async () => {
      quotaCalls++;
      return streamOf({ type: "error", error: { code: "insufficient_quota", message: "quota reached" } });
    }),
    logger() {},
  });
  await assert.rejects(quotaBuild(baseArgs), { code: "AI_QUOTA_EXHAUSTED" });
  assert.equal(quotaCalls, 1);

  // 2. response.failed with server_error -> AI_PROVIDER_UNAVAILABLE (retried once when no chunks/work observed? No: terminal observed marks emittedChunks so 1 call, no duplicate!)
  let failedCalls = 0;
  const failedBuild = createBuildOrchestrator({
    responses: responsesClientFor(async () => {
      failedCalls++;
      return streamOf({ type: "response.failed", response: { status: "failed", error: { code: "server_error" }, output: [] } });
    }),
    logger() {},
  });
  await assert.rejects(failedBuild(baseArgs), { code: "AI_PROVIDER_UNAVAILABLE" });
  assert.equal(failedCalls, 1);

  // 3. Unconfigured responses() fails before adaptiveRouter is invoked
  let routerCalls = 0;
  const unconfiguredBuild = createBuildOrchestrator({
    responses: () => { throw Object.assign(new Error("OpenAI is not configured."), { code: "AI_NOT_CONFIGURED" }); },
    adaptiveRoutingEnabled: () => true,
    adaptiveRouter: async () => { routerCalls++; return null; },
    logger() {},
  });
  await assert.rejects(unconfiguredBuild(baseArgs), { code: "AI_NOT_CONFIGURED" });
  assert.equal(routerCalls, 0);
});

test("Helmer 5.1 Frontend stability: no stuck loading spinner on 503 outage, and retry after terminal failure rotates idempotencyKey", async () => {
  const recovery = scriptSrc.slice(scriptSrc.indexOf("function buildObserverLockName("), scriptSrc.indexOf("let backgroundJobsResume ="));
  const generation = scriptSrc.slice(scriptSrc.indexOf("async function startGeneration("), scriptSrc.indexOf("function calcReadingTime("));

  // Case A: Non-JSON 503 HTML proxy error fails immediately without polling /generation-status
  let statusPolls = 0;
  const errorsA = [];
  /** @type {(() => Promise<unknown>) | null} */
  let retryFnA = null;
  const stateA = { identityEpoch: 1, currentUser: { id: "u1" }, clientSaveId: "key-initial-1", brief: "Launch", answers: [], assumptions: [], questions: [] };
  const ctxA = {
    BUILD_ASTRA_MODE: "astra",
    BUILD_BACKGROUND_EXECUTION_ENABLED: false,
    state: stateA,
    AbortController, AbortSignal, TextDecoder, crypto,
    currentAbortController: null,
    backgroundJobs: [],
    activeBuildGenerations: new Map(),
    buildRecoveryControllers: new Map(),
    clearError() {}, render() {}, showToast() {}, trackEvent() {},
    setStatus(s) { stateA.status = s; },
    setError(err, retry) { errorsA.push(err); retryFnA = retry; stateA.status = "draft"; },
    isIdentityStale: (e, id) => e !== stateA.identityEpoch || id !== stateA.currentUser?.id,
    isAutoSaveStrategiesEnabled: () => false,
    isModelImprovementActive: () => false,
    t: (key, params) => translate(key, params, "en"), getLanguage: () => "en",
    setTimeout: (cb) => cb(),
    clearTimeout() {},
    /** @returns {Promise<{ok: boolean, status?: number, headers: Headers, body?: object, json?: () => Promise<unknown>}>} */
    fetch: async (_url, _opts) => ({
      ok: false,
      status: 503,
      headers: new Headers({ "content-type": "text/html" }),
      json: async () => { throw new SyntaxError("Unexpected token <"); },
    }),
    api: async () => { statusPolls++; return { status: "unknown" }; },
  };
  vm.createContext(ctxA);
  vm.runInContext(`${recovery}\n${generation}`, ctxA);
  await ctxA.startGeneration();
  assert.equal(errorsA.length, 1);
  assert.equal(errorsA[0].code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(statusPolls, 0, "Non-JSON 503 must fail fast without entering status poll loop");
  assert.equal(typeof retryFnA, "function");

  // Retry after terminal failure rotates clientSaveId and succeeds without stale key collision
  const sentKeys = [];
  ctxA.fetch = async (_url, opts) => {
    sentKeys.push(opts.headers["Idempotency-Key"]);
    return {
      ok: true,
      headers: new Headers({ "content-type": "text/event-stream" }),
      body: {
        getReader: () => {
          let done = false;
          return {
            async read() {
              if (done) return { done: true };
              done = true;
              return { value: Buffer.from('data: {"done":true,"strategy":{"title":"Recovered Fresh"}}\n\n'), done: false };
            },
          };
        },
      },
    };
  };
  await retryFnA();
  assert.equal(sentKeys.length, 1);
  assert.notEqual(sentKeys[0], "key-initial-1", "Terminal failure retry must rotate idempotency key");
  assert.equal(stateA.strategy.title, "Recovered Fresh");
  assert.equal(stateA.status, "ready");

  // Case B: pollBuildGeneration bounds consecutive 503 errors instead of hanging for 10 minutes
  let pollAttempts = 0;
  ctxA.api = async () => {
    pollAttempts++;
    throw Object.assign(new Error("Unavailable"), { status: 503, code: "EXECUTION_UNAVAILABLE" });
  };
  const pollOut = await ctxA.pollBuildGeneration("k-poll", new AbortController().signal, 1, "u1", Date.now() + 600_000);
  assert.equal(pollOut.status, "unavailable");
  assert.equal(pollAttempts, 3, "Unobserved build must exit promptly after 3 consecutive 503 poll errors");
});

test("Helmer 5.1 E2E Build matrix: simple, medium (clarification + refine), complex (Astra + web_search + PDF export + archive)", async (t) => {
  const calls = [];
  const f = await createHttpFixture(t, {
    detachBuildOnDisconnect: false,
    astraAdmission: async () => ({
      mode: "astra",
      userId: "ignored-in-stub",
      async beforeDispatch() {},
      async cancelUndispatched() {},
      async settleDispatch() {},
      async finish() {},
    }),
    generationServices: {
      async assessBrief(payload) {
        calls.push({ op: "assess", round: payload.round, buildMode: payload.buildMode });
        if (payload.round === 0 && payload.brief.includes("MEDIUM_BRIEF")) {
          return {
            status: "needs_clarification",
            understanding: "Need budget and channel constraints",
            questions: [{ id: "q1", question: "What is the monthly budget?", reason: "Sizing channels", inputType: "text", options: [] }],
            assumptions: [],
          };
        }
        return { status: "ready", understanding: "Brief is sufficient", questions: [], assumptions: ["Standard local timeline"] };
      },
      async generateStrategy(payload) {
        calls.push({ op: "generate", buildMode: payload.buildMode, webSearch: payload.webSearch });
        const base = strategyFixture();
        payload.onChunk?.({ chunk: JSON.stringify(base).slice(0, 40) });
        payload.onChunk?.({ finishReason: "STOP" });
        return {
          ...base,
          title: payload.brief.includes("COMPLEX_BRIEF")
            ? "Complex Multi-Market Strategy"
            : payload.brief.includes("MEDIUM_BRIEF")
              ? "Medium Retail Strategy"
              : "Simple Coffee Shop Strategy",
          orchestration: {
            models: [payload.buildMode === "astra" ? "gpt-6.3-astra" : "gpt-6.2-sol"],
            buildMode: payload.buildMode || "auto",
            generatorModel: payload.buildMode === "astra" ? "gpt-6.3-astra" : "gpt-6.2-sol",
            searchGrounded: payload.brief.includes("COMPLEX_BRIEF"),
            sources: payload.brief.includes("COMPLEX_BRIEF")
              ? [{ title: "Market Benchmark 2026", domain: "example.com", url: "https://example.com/benchmark-2026" }]
              : [],
          },
        };
      },
      async refineStrategy(payload) {
        calls.push({ op: "refine", action: payload.action });
        return { ...payload.strategy, title: `${payload.strategy.title} (Refined)` };
      },
    },
  });

  // 1. Simple Build (Auto) + Archive + PDF artifact export
  const simpleRes = await f.post("/generate-stream", {
    brief: "SIMPLE_BRIEF: Launch a neighborhood specialty coffee shop in Baku with 5000 AZN monthly marketing budget.",
    answers: [],
    assumptions: [],
    idempotencyKey: randomUUID(),
    webSearch: false,
    language: "en",
  });
  assert.equal(simpleRes.status, 200);
  const simpleDone = (await simpleRes.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).find((e) => e.done);
  assert.equal(simpleDone.strategy.title, "Simple Coffee Shop Strategy");
  assert.ok(simpleDone.savedId);

  const pdfRes = await f.post("/export/pdf", createStrategyPdfRequest(simpleDone.strategy, "en"));
  assert.equal(pdfRes.status, 200);
  assert.match(pdfRes.headers.get("content-type") || "", /application\/pdf/);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 5).toString("utf8"), "%PDF-");

  // 2. Medium Build (Clarification -> Ready -> Generate -> Refine v2)
  const assess0 = await (await f.post("/assess", {
    brief: "MEDIUM_BRIEF: Grow an online fashion store in Baku",
    answers: [],
    round: 0,
    language: "en",
  })).json();
  assert.equal(assess0.assessment.status, "needs_clarification");
  const assess1 = await (await f.post("/assess", {
    brief: "MEDIUM_BRIEF: Grow an online fashion store in Baku",
    answers: [{ questionId: "q1", question: "What is the monthly budget?", answer: "8000 AZN" }],
    round: 1,
    language: "en",
  })).json();
  assert.equal(assess1.assessment.status, "ready");
  const medRes = await f.post("/generate-stream", {
    brief: "MEDIUM_BRIEF: Grow an online fashion store in Baku",
    answers: [{ questionId: "q1", question: "What is the monthly budget?", answer: "8000 AZN" }],
    assumptions: assess1.assessment.assumptions,
    idempotencyKey: randomUUID(),
    webSearch: false,
    language: "en",
  });
  const medDone = (await medRes.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).find((e) => e.done);
  assert.equal(medDone.strategy.title, "Medium Retail Strategy");
  const refined = await (await f.post(`/${medDone.savedId}/refine`, {
    action: "shorten",
    language: "en",
    webSearch: false,
  })).json();
  assert.equal(refined.strategy.strategy.title, "Medium Retail Strategy (Refined)");
  assert.equal(refined.strategy.versions.length, 2);

  // 3. Complex Build (Astra + webSearch) + Archive persistence check
  const complexRes = await f.post("/generate-stream", {
    brief: "COMPLEX_BRIEF: Multi-market B2B fintech expansion across Azerbaijan, Georgia, and Kazakhstan with compliance and unit economics.",
    answers: [],
    assumptions: [],
    idempotencyKey: randomUUID(),
    buildMode: "astra",
    fasterThinkingLevel: "high",
    webSearch: true,
    language: "en",
  });
  assert.equal(complexRes.status, 200);
  const complexDone = (await complexRes.text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).find((e) => e.done);
  assert.equal(complexDone.strategy.title, "Complex Multi-Market Strategy");
  assert.equal(complexDone.strategy.orchestration.searchGrounded, true);
  assert.equal(complexDone.strategy.orchestration.sources.length, 1);

  const archived = await (await f.get("/")).json();
  assert.equal(archived.strategies.length, 3);
});

test("Helmer 5.1 GPT-6.3 Astra timeout: Astra uses dedicated astraTimeoutMs ceiling instead of 240s default", async () => {
  const { buildConfig } = await import("../src/services/ai/build-config.js");
  const { generateStrategy } = await import("../src/services/ai/strategy-service.js");
  assert.equal(buildConfig.astraTimeoutMs.MEDIUM, 480000);
  assert.equal(buildConfig.astraTimeoutMs.HIGH, 540000);
  assert.ok(buildConfig.clientTimeoutMs >= buildConfig.astraTimeoutMs.HIGH);

  const seenTimeouts = [];
  const orchestrator = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create(params, opts) {
          seenTimeouts.push({ model: params.model, effort: params.reasoning?.effort, timeout: opts?.timeout });
          const json = JSON.stringify({ ...strategyFixture(), title: "Astra Timeout Verified" });
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.web_search_call.in_progress", item_id: "ws_1" };
              yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: json }] }] } };
            },
          };
        },
      },
    }),
    logger() {},
  });

  const out = await generateStrategy({
    brief: "Expand SaaS fintech to San Francisco with $2M seed funding and enterprise GTM plan.",
    answers: [],
    assumptions: [],
    ownerId: "user-astra-timeout",
    buildMode: "astra",
    fasterThinkingLevel: "medium",
    language: "en",
  }, orchestrator);
  assert.equal(out.title, "Astra Timeout Verified");
  assert.equal(seenTimeouts.length, 1);
  assert.equal(seenTimeouts[0].model, "gpt-6.3-astra");
  assert.equal(seenTimeouts[0].effort, "medium");
  assert.equal(seenTimeouts[0].timeout, 480000);
});

test("Helmer 5.1 unified timeout policy: Astra delayed reasoning (>120s first text, >90s post-reasoning & inter-chunk silence) completes without premature timeout", async (t) => {
  const { buildConfig, resolveBuildResponsesTimeouts } = await import("../src/services/ai/build-config.js");
  const { aiRequestTimeoutMs } = await import("../src/services/security/ai-policy.js");
  const { generateStrategy } = await import("../src/services/ai/strategy-service.js");

  // Verify unified hierarchy across models & outer execution timeout
  const astraMed = resolveBuildResponsesTimeouts({ model: "gpt-6.3-astra", effort: "medium" });
  const astraHigh = resolveBuildResponsesTimeouts({ model: "gpt-6.3-astra", effort: "high" });
  const solXhigh = resolveBuildResponsesTimeouts({ model: "gpt-6.2-sol", effort: "xhigh" });
  const outerExecMs = aiRequestTimeoutMs({ method: "POST", path: "/api/strategy/generate-stream" });

  assert.equal(astraMed.stageTimeoutMs, 480000);
  assert.equal(astraMed.firstEventTimeoutMs, 300000);
  assert.equal(astraMed.reasoningIdleTimeoutMs, 300000);
  assert.equal(astraMed.streamIdleTimeoutMs, 180000);
  assert.ok(astraMed.firstEventTimeoutMs <= astraMed.stageTimeoutMs);
  assert.ok(astraMed.streamIdleTimeoutMs <= astraMed.stageTimeoutMs);
  assert.ok(astraHigh.stageTimeoutMs <= buildConfig.clientTimeoutMs);
  assert.ok(buildConfig.clientTimeoutMs < outerExecMs);
  assert.equal(outerExecMs, buildConfig.executionTimeoutMs);
  assert.equal(solXhigh.firstEventTimeoutMs, 240000);
  assert.equal(solXhigh.streamIdleTimeoutMs, 150000);

  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.after(() => t.mock.timers.reset());
  const flushMicrotasks = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  const waitMs = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new DOMException("Aborted", "AbortError"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  const fullJson = JSON.stringify({ ...strategyFixture(), title: "Astra Delayed Reasoning Verified" });
  const splitAt = Math.floor(fullJson.length / 2);
  const orchestrator = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create(_params, { signal }) {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.created", response: { id: "resp_delay_1", status: "in_progress" } };
              await waitMs(5_000, signal);
              yield { type: "response.output_item.added", item: { id: "rs_1", type: "reasoning" } };
              // 180s silent reasoning (>120s old firstEventTimeoutMs, >90s old idleTimeoutMs)
              await waitMs(180_000, signal);
              yield { type: "response.output_item.done", item: { id: "rs_1", type: "reasoning" } };
              // 120s silence after reasoning output_item.done (>90s old else-branch collapse)
              await waitMs(120_000, signal);
              yield { type: "response.web_search_call.in_progress", item_id: "ws_1" };
              await waitMs(10_000, signal);
              yield { type: "response.web_search_call.completed", item_id: "ws_1" };
              await waitMs(5_000, signal);
              // First text chunk arrives at t=320s (>120s)
              yield { type: "response.output_text.delta", delta: fullJson.slice(0, splitAt) };
              // 110s silence between text chunks (>90s old flat idleTimeoutMs, within Astra 180s streamIdleTimeoutMs)
              await waitMs(110_000, signal);
              yield { type: "response.output_text.delta", delta: fullJson.slice(splitAt) };
              yield {
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [{ type: "message", content: [{ type: "output_text", text: fullJson }] }],
                },
              };
            },
          };
        },
      },
    }),
    logger() {},
  });

  const pending = generateStrategy({
    brief: "Expand SaaS fintech to San Francisco with $2M seed funding and enterprise GTM plan.",
    answers: [],
    assumptions: [],
    ownerId: "user-astra-delayed",
    buildMode: "astra",
    fasterThinkingLevel: "medium",
    language: "en",
  }, orchestrator);

  // Advance virtual time in steps matching the delayed stream (total 430s < 480s stage ceiling)
  for (const stepMs of [5_000, 180_000, 120_000, 10_000, 5_000, 110_000, 1_000]) {
    await flushMicrotasks();
    t.mock.timers.tick(stepMs);
    await flushMicrotasks();
  }

  const out = await pending;
  assert.equal(out.title, "Astra Delayed Reasoning Verified");
});

test("Helmer 5.1 unified timeout policy: genuine reasoning stall aborts with AI_TIMEOUT, failureReason, and diagnostics", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.after(() => t.mock.timers.reset());
  const flushMicrotasks = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  const logs = [];
  const orchestrator = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create(_params, { signal }) {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_item.added", item: { id: "rs_hang", type: "reasoning" } };
              await new Promise((_, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason || new DOMException("Aborted", "AbortError")), { once: true });
              });
            },
          };
        },
      },
    }),
    logger(entry) { logs.push(entry); },
  });

  const { generateStrategy } = await import("../src/services/ai/strategy-service.js");
  const pending = generateStrategy({
    brief: "Expand SaaS fintech to San Francisco with $2M seed funding and enterprise GTM plan.",
    answers: [],
    assumptions: [],
    ownerId: "user-astra-stall",
    buildMode: "astra",
    fasterThinkingLevel: "medium",
    language: "en",
  }, orchestrator);

  // Tick past Astra medium reasoningIdleTimeoutMs (300s) while still below 480s stageTimeoutMs
  for (let i = 0; i < 4; i++) {
    await flushMicrotasks();
    t.mock.timers.tick(80_000);
    await flushMicrotasks();
  }

  await assert.rejects(pending, (/** @type {{code: string, status: number, failureReason: string, diagnostics: object}} */ err) => {
    assert.equal(err.code, "AI_TIMEOUT");
    assert.equal(err.status, 504);
    assert.equal(err.failureReason, "stream_reasoning_idle_timeout");
    assert.ok(err.diagnostics && typeof err.diagnostics === "object");
    return true;
  });
  const failureLog = logs.find((entry) => entry.code === "AI_TIMEOUT");
  assert.ok(failureLog);
  assert.equal(failureLog.failureReason, "stream_reasoning_idle_timeout");
  assert.ok(failureLog.diagnostics);
});

test("Helmer 5.1 SSE keepalive: flushes initial stream-open and periodic keepalive bytes during long reasoning silence", async (t) => {
  const f = await createHttpFixture(t, {
    sseKeepaliveIntervalMs: 60,
    generationServices: {
      async generateStrategy() {
        await new Promise((resolve) => setTimeout(resolve, 210));
        return strategyFixture();
      },
    },
  });
  const idempotencyKey = randomUUID();
  const res = await f.post("/generate-stream", {
    brief: "Expand SaaS fintech to San Francisco with $2M seed funding and enterprise GTM plan.",
    answers: [],
    assumptions: [],
    idempotencyKey,
    autoSave: false,
  });
  assert.equal(res.status, 200);
  const rawBody = await res.text();
  assert.ok(rawBody.startsWith(": stream-open\n\n"), "SSE stream must flush initial comment bytes immediately");
  const keepaliveMatches = rawBody.match(/: keepalive\n\n/g) || [];
  assert.ok(keepaliveMatches.length >= 2, `Expected >= 2 keepalive frames during silence, got ${keepaliveMatches.length}`);
  assert.match(rawBody, /"done":true/);
});
