import { t as translate } from "../public/i18n.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { JSDOM } from "jsdom";
import {
  buildConfig,
  BUILD_OUTPUT_RESERVATIONS,
  BUILD_NEON_THINKING_RESERVATIONS,
  resolveBuildOutputReservation,
  isValidBuildOutputReservation,
} from "../src/services/ai/build-config.js";
import { resolveBuildVertexClientOptions } from "../src/services/ai/client.js";
import { requiresModelAuthentication, BUILD_NEON_MODEL } from "../src/services/ai/responses-config.js";
import {
  createBuildOrchestrator,
  resolveNeonThinkingLevel,
} from "../src/services/ai/build-orchestrator.js";
import { BuildEstimateRequestSchema, preparationEstimateForRoute } from "../src/services/ai/build-estimate.js";
import {
  AssessRequestSchema,
  GenerateRequestSchema,
  RefineRequestSchema,
  RefineByIdRequestSchema,
  StrategySchema,
  StrategyAssessmentSchema,
} from "../src/domain/strategy.js";
import { buildStrategyPrompt } from "../src/services/ai/prompts.js";
import { generateStrategy, refineStrategy } from "../src/services/ai/strategy-service.js";
import { AiPolicy, resolveEffectiveModelPricing } from "../src/services/security/ai-policy.js";
import { wrapProvider, configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { createStrategyRouter, computePayloadFingerprint, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

test("Neon config, Vertex global endpoint, reservations, and pricing are strictly registered", () => {
  assert.equal(buildConfig.neonModel, "gemini-4-neon");
  assert.equal(buildConfig.neonLocation, "global");
  assert.deepEqual(buildConfig.neonThinkingLevels, ["low", "medium", "high"]);
  assert.ok(buildConfig.buildModes.includes("neon"));
  assert.equal(BUILD_NEON_MODEL, "gemini-4-neon");
  assert.equal(requiresModelAuthentication("gemini-4-neon"), true);
  assert.equal(BUILD_OUTPUT_RESERVATIONS["gemini-4-neon"], 32768);
  assert.deepEqual(BUILD_NEON_THINKING_RESERVATIONS, { LOW: 16384, MEDIUM: 24576, HIGH: 32768 });

  for (const level of ["LOW", "MEDIUM", "HIGH"]) {
    const res = resolveBuildOutputReservation({
      model: "gemini-4-neon",
      config: { thinkingConfig: { thinkingLevel: level } },
    });
    assert.equal(res, BUILD_NEON_THINKING_RESERVATIONS[level]);
    assert.equal(isValidBuildOutputReservation("gemini-4-neon", res), true);
  }
  assert.equal(isValidBuildOutputReservation("gemini-4-neon", 12345), false);

  const globalOptions = resolveBuildVertexClientOptions(
    { GOOGLE_CLOUD_PROJECT: "test-helmer-project", BUILD_VERTEX_LOCATION: "us" },
    () => true,
    buildConfig.neonLocation,
  );
  assert.equal(globalOptions.vertexai, true);
  assert.equal(globalOptions.location, "global");
  assert.equal(globalOptions.httpOptions.baseUrl, "https://aiplatform.googleapis.com");
  assert.equal(globalOptions.httpOptions.apiVersion, "v1beta1");

  const pricing = resolveEffectiveModelPricing("gemini-4-neon");
  assert.equal(pricing.input, 2.00);
  assert.equal(pricing.output, 12.00);
  assert.equal(pricing.cachedInput, 0.20);
  assert.equal(pricing.search, 0.035);
});

test("Neon dynamic 3-tier thinking_level classifier resolves Low, Medium (default), High and rejects xhigh", () => {
  assert.equal(resolveNeonThinkingLevel({ assessment: true, input: "Deep critical architecture audit" }), "LOW");
  assert.equal(resolveNeonThinkingLevel({ input: "Give a quick short checklist for cafe launch" }), "LOW");
  assert.equal(resolveNeonThinkingLevel({ input: "Qısa və sadə xülasə hazırla" }), "LOW");
  assert.equal(resolveNeonThinkingLevel({ refinement: true, action: "shorten", input: "Shorten plan" }), "LOW");
  assert.equal(
    resolveNeonThinkingLevel({ refinement: true, scope: { mode: "fields", fields: [{ field: "summary" }] }, input: "Tighten summary" }),
    "LOW",
  );

  assert.equal(
    resolveNeonThinkingLevel({ input: "Prepare a 90-day B2B SaaS go-to-market strategy for Baku with Instagram and LinkedIn channels." }),
    "MEDIUM",
  );

  assert.equal(resolveNeonThinkingLevel({ refinement: true, action: "think_deeper", input: "Strengthen assumptions" }), "HIGH");
  assert.equal(
    resolveNeonThinkingLevel({
      input: "Design a multi-layer unit economics and international corporate structuring regulatory compliance architecture for cross-border fintech.",
    }),
    "HIGH",
  );
  assert.equal(
    resolveNeonThinkingLevel({
      input: "Critical architecture and zero-trust disaster recovery roadmap for multi-region cloud banking",
    }),
    "HIGH",
  );

  for (const level of ["low", "medium", "high"]) {
    assert.equal(resolveNeonThinkingLevel({ explicitThinkingLevel: level, input: "Any brief" }), level.toUpperCase());
  }
  assert.throws(() => resolveNeonThinkingLevel({ explicitThinkingLevel: "xhigh", input: "Any brief" }), { code: "VALIDATION_ERROR", status: 400 });

  assert.deepEqual(preparationEstimateForRoute({ target_model: "gemini-4-neon", thinking_level: "low", needs_search: true }), {
    minMinutes: 3, maxMinutes: 8, bufferMinutes: 2,
  });
  assert.deepEqual(preparationEstimateForRoute({ target_model: "gemini-4-neon", thinking_level: "medium", needs_search: true }), {
    minMinutes: 5, maxMinutes: 12, bufferMinutes: 3,
  });
  assert.deepEqual(preparationEstimateForRoute({ target_model: "gemini-4-neon", thinking_level: "high", needs_search: true }), {
    minMinutes: 7, maxMinutes: 15, bufferMinutes: 3,
  });
});

test("Strict Zod schemas accept Neon with low/medium/high and reject xhigh or unknown fields", () => {
  const baseStrategy = strategyFixture();
  assert.equal(BuildEstimateRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon" }).success, true);
  assert.equal(BuildEstimateRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon", fasterThinkingLevel: "low" }).success, true);
  assert.equal(BuildEstimateRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon", fasterThinkingLevel: "xhigh" }).success, false);
  assert.equal(BuildEstimateRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "faster", fasterThinkingLevel: "low" }).success, false);
  assert.equal(BuildEstimateRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon", extraField: true }).success, false);

  assert.equal(AssessRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon" }).success, true);
  assert.equal(AssessRequestSchema.safeParse({ brief: "Valid brief text", buildMode: "neon", fasterThinkingLevel: "xhigh" }).success, false);
  assert.equal(GenerateRequestSchema.safeParse({ brief: "Valid brief text", idempotencyKey: "12345678", buildMode: "neon" }).success, true);
  assert.equal(GenerateRequestSchema.safeParse({ brief: "Valid brief text", idempotencyKey: "12345678", buildMode: "neon", fasterThinkingLevel: "xhigh" }).success, false);
  assert.equal(RefineByIdRequestSchema.safeParse({ action: "shorten", buildMode: "neon", fasterThinkingLevel: "low" }).success, true);
  assert.equal(RefineByIdRequestSchema.safeParse({ action: "shorten", buildMode: "neon", fasterThinkingLevel: "xhigh" }).success, false);
  assert.equal(RefineRequestSchema.safeParse({ brief: "Valid brief text", strategy: baseStrategy, action: "shorten", buildMode: "neon" }).success, true);
  assert.equal(RefineRequestSchema.safeParse({ brief: "Valid brief text", strategy: baseStrategy, action: "shorten", buildMode: "neon", fasterThinkingLevel: "xhigh" }).success, false);
  assert.equal(StrategySchema.safeParse({ ...baseStrategy, orchestration: { buildMode: "neon", generatorModel: "gemini-4-neon", thinkingLevel: "MEDIUM" } }).success, true);
});

test("Neon orchestrator uses Vertex global endpoint exclusively, streams SSE, keeps static caching prefix, and attaches mandatory googleSearch", async () => {
  const calls = [];
  const usages = [];
  const chunks = [];
  const stages = [];
  const strategyJson = JSON.stringify({
    ...strategyFixture(),
    summary: "Verified market finding https://vertexaisearch.cloud.google.com/grounding-api-redirect/LEAKED_RELAY included.",
  });

  const geminiFactory = (location) => ({
    models: {
      generateContent: async () => assert.fail("Streaming Neon generation must use generateContentStream"),
      generateContentStream: async (params) => {
        calls.push({ location, params });
        return (async function* () {
          yield {
            text: strategyJson.slice(0, 45),
            candidates: [{
              groundingMetadata: {
                webSearchQueries: ["2026 saas benchmark"],
                groundingChunks: [
                  { web: { uri: "https://reuters.com/saas-2026", title: "Reuters SaaS Report" } },
                  { web: { uri: "javascript:alert(1)", title: "XSS" } },
                  { web: { uri: "https://reddit.com/r/startups", title: "Low quality" } },
                ],
                searchEntryPoint: { renderedContent: '<a href="https://www.google.com/search?q=2026+saas+benchmark">2026 saas benchmark</a>' },
              },
            }],
          };
          yield {
            text: strategyJson.slice(45),
            candidates: [{
              finishReason: "STOP",
              groundingMetadata: {}, // Trailing empty metadata must NOT erase earlier chunks
            }],
            usageMetadata: {
              promptTokenCount: 4000,
              cachedContentTokenCount: 3000,
              candidatesTokenCount: 500,
              thoughtsTokenCount: 200,
            },
          };
        })();
      },
    },
  });

  const build = createBuildOrchestrator({
    gemini: geminiFactory,
    responses: () => assert.fail("Neon must never route to OpenAI Responses"),
    adaptiveRouter: () => assert.fail("Neon must never invoke OpenAI adaptive router"),
    adaptiveRoutingEnabled: () => true,
    onStage: (e) => stages.push(e),
  });

  const instructionsA = buildStrategyPrompt({ brief: "Launch a B2B SaaS product in Baku", buildMode: "neon" });
  const instructionsB = buildStrategyPrompt({ brief: "Launch a B2B SaaS product in London UK", buildMode: "neon" });

  const outA = await build({
    schema: StrategySchema,
    name: "helmer_strategy",
    instructions: instructionsA,
    input: JSON.stringify({ brief: "Launch a B2B SaaS product in Baku" }),
    personalizationContext: "Brand: AlphaBaku",
    ownerId: "user-123",
    buildMode: "neon",
    webSearch: true,
    onChunk: (c) => chunks.push(c),
    onUsage: (u) => usages.push(u),
  });

  const outB = await build({
    schema: StrategySchema,
    name: "helmer_strategy",
    instructions: instructionsB,
    input: JSON.stringify({ brief: "Launch a B2B SaaS product in London UK" }),
    personalizationContext: "Brand: BetaLondon",
    ownerId: "user-123",
    buildMode: "neon",
    webSearch: true,
    onChunk: (c) => chunks.push(c),
    onUsage: (u) => usages.push(u),
  });

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.location, "global");
    assert.equal(call.params.model, "gemini-4-neon");
    assert.equal(call.params.config.thinkingConfig.thinkingLevel, "MEDIUM");
    assert.deepEqual(call.params.config.tools, [{ googleSearch: {} }]);
    assert.equal(call.params.config.maxOutputTokens, undefined);
    assert.doesNotMatch(call.params.config.systemInstruction, /AlphaBaku|BetaLondon/);
  }

  // Verify implicit Vertex AI prompt caching static prefix invariance across different market directives & profiles
  const sysA = calls[0].params.config.systemInstruction;
  const sysB = calls[1].params.config.systemInstruction;
  const splitIdxA = sysA.indexOf("[MARKET CONTEXT DIRECTIVE:");
  const splitIdxB = sysB.indexOf("[MARKET CONTEXT DIRECTIVE:");
  assert.ok(splitIdxA > 2000 && splitIdxA === splitIdxB);
  assert.equal(sysA.slice(0, splitIdxA), sysB.slice(0, splitIdxB));

  assert.equal(outA.orchestration.buildMode, "neon");
  assert.equal(outA.orchestration.generatorModel, "gemini-4-neon");
  assert.equal(outA.orchestration.thinkingLevel, "MEDIUM");
  assert.equal(outA.orchestration.searchGrounded, true);
  assert.deepEqual(outA.orchestration.sources.map((s) => s.url), ["https://reuters.com/saas-2026"]);
  assert.deepEqual(outA.orchestration.searchQueries, ["2026 saas benchmark"]);
  assert.doesNotMatch(outA.summary, /grounding-api-redirect|LEAKED_RELAY/);
  assert.ok(chunks.some((c) => typeof c.chunk === "string" && c.chunk.length > 0));
  assert.equal(chunks.at(-1).finishReason, "STOP");
  assert.equal(usages.find((u) => u.model === "gemini-4-neon").provider, "google");
  assert.ok(usages.find((u) => u.model === "gemini-4-neon").firstChunkMs >= 0);
  assert.equal(outB.orchestration.stageMetrics[0].location, "global");

  // Verify estimatedUsdMicros accounts for cachedContentTokenCount (1000 * 2.00 + 3000 * 0.20 + 700 * 12.00 + 35000 = 46000)
  assert.equal(outA.orchestration.stageMetrics[0].estimatedUsdMicros, 46000);
  assert.ok(stages.some((s) => s.model === "gemini-4-neon" && s.status === "completed"));
});

test("Neon retries stay strictly on global endpoint and handle ungrounded completions cleanly with $0 search charge", async (t) => {
  const reservations = [];
  const aiPolicy = new AiPolicy({ redis: null, env: { NODE_ENV: "test", AI_USER_DAILY_USD: "5" } });
  configureProviderPolicy({
    assertEnabled: () => aiPolicy.assertEnabled(),
    reserveProvider: async (context, params, reservation) => {
      const release = await aiPolicy.reserveProvider(context, params, reservation);
      const origRecord = release.recordUsage;
      release.recordUsage = async (u) => {
        reservations.push({ model: params.model, usage: u });
        return origRecord(u);
      };
      return release;
    },
  });
  t.after(() => configureProviderPolicy(undefined));

  const locations = [];
  let attempt = 0;
  const mockClient = {
    models: {
      generateContent: async () => assert.fail("Expected streaming"),
      generateContentStream: async (params) => {
        attempt++;
        if (attempt === 1) {
          throw Object.assign(new Error("Transient 503"), { status: 503 });
        }
        assert.deepEqual(params.config.tools, [{ googleSearch: {} }]);
        return (async function* () {
          yield {
            text: JSON.stringify(strategyFixture()),
            candidates: [{ finishReason: "STOP" }], // Model autonomously chose NOT to search
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 10 },
          };
        })();
      },
    },
  };
  const wrapped = wrapProvider(mockClient, "gemini", { buildVertex: true });
  const build = createBuildOrchestrator({
    gemini: (loc) => {
      locations.push(loc);
      return wrapped;
    },
    config: { ...buildConfig, retryBaseDelayMs: 1, searchEnabled: true },
  });

  const controller = new AbortController();
  const out = await executionContext.run(
    { ownerId: "member-1", controller, signal: controller.signal, assertAuthorized: async () => {} },
    () => build({
      schema: StrategySchema,
      name: "helmer_strategy",
      instructions: "Build prompt",
      input: "Short quick summary for an internal checklist",
      ownerId: "member-1",
      buildMode: "neon",
      onChunk: () => {},
    }),
  );

  assert.deepEqual(locations, ["global", "global"]);
  assert.equal(attempt, 2);
  assert.equal(out.orchestration.thinkingLevel, "LOW");
  assert.equal(out.orchestration.searchGrounded, false);
  assert.deepEqual(out.orchestration.sources, []);
  assert.equal(out.orchestration.groundingUnavailable, undefined);
  assert.equal(reservations.at(-1).usage.searchCalls, 0);
  assert.equal(reservations.at(-1).usage.searchUsageKnown, true);
});

test("Neon UI buildOrchestrationMetaPanel renders verified sources and search suggestions safely without raw HTML injection", async () => {
  const scriptSrc = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const extractFn = scriptSrc.slice(
    scriptSrc.indexOf("function extractGroundingSearchSuggestions("),
    scriptSrc.indexOf("function shouldShowAskSearchVerifyButton("),
  );
  const metaPanelFn = scriptSrc.slice(
    scriptSrc.indexOf("function buildOrchestrationMetaPanel("),
    scriptSrc.indexOf("function buildFaqView("),
  );

  const dom = new JSDOM("<!doctype html><html><body><div id='out'></div></body></html>");
  const { document } = dom.window;
  const element = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const fn = new Function("document", "element", "t", `${extractFn}\n${metaPanelFn}\nreturn buildOrchestrationMetaPanel;`);
  const buildOrchestrationMetaPanel = fn(document, element, (key, params) => translate(key, params, "en"));

  const panel = buildOrchestrationMetaPanel({
    orchestration: {
      buildMode: "neon",
      generatorModel: "gemini-4-neon",
      sources: [
        { title: "<img src=x onerror=alert(1)> Official Source", domain: "reuters.com", url: "https://reuters.com/market" },
        { title: "Bad Scheme", domain: "evil.com", url: "javascript:alert(1)" },
      ],
      searchQueries: ["<script>alert(1)</script> 2026 pricing"],
    },
  }, true);

  assert.ok(panel);
  assert.equal(panel.querySelectorAll("img, script").length, 0);
  const links = [...panel.querySelectorAll("a.strategy-source-link")];
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "https://reuters.com/market");
  assert.match(links[0].textContent, /Official Source/);
  const chips = [...panel.querySelectorAll("a.ask-search-suggestion-chip")];
  assert.equal(chips.length, 1);
  assert.match(chips[0].href, /^https:\/\/www\.google\.com\/search\?q=/);
});

test("Neon preserves buildMode across refinement, enforces guest auth, and maintains grounded strategy isolation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-neon-http-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = new FileStrategyRepository(join(dir, "strategies.json"), null, { cloud: false });

  const orchestratorCalls = [];
  const fakeOrchestrator = async (opts) => {
    orchestratorCalls.push(opts);
    if (opts.assessment) return { status: "ready", understanding: "Clear", questions: [], assumptions: [] };
    return {
      ...strategyFixture(),
      orchestration: {
        buildMode: "neon",
        generatorModel: "gemini-4-neon",
        strategistModel: "gemini-4-neon",
        thinkingLevel: "MEDIUM",
        searchGrounded: opts.input.includes("GROUNDED_TRIGGER"),
        sources: opts.input.includes("GROUNDED_TRIGGER") ? [{ title: "Reuters", domain: "reuters.com", url: "https://reuters.com/news" }] : [],
      },
    };
  };

  const router = createStrategyRouter(repository, null, { buildOrchestrator: fakeOrchestrator });
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    const isGuest = req.get("x-test-guest") === "1";
    if (!isGuest) {
      const user = {
        id: "user-neon-1",
        status: "active",
        emailVerifiedAt: new Date().toISOString(),
        settings: { language: "en", autoSaveStrategies: true },
      };
      req.user = user;
      req.auth = { user, sessionId: "sess-neon-1" };
      req.ownerId = user.id;
    } else {
      req.ownerId = "guest_abc";
    }
    req.securityContext = { ownerId: req.ownerId, isGuest };
    next();
  });
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/strategy`;

  // Guest blocked from Neon
  const guestKey = randomUUID();
  const guestRes = await fetch(`${baseUrl}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": guestKey, "x-test-guest": "1" },
    body: JSON.stringify({ brief: "Launch a startup in Baku", idempotencyKey: guestKey, buildMode: "neon" }),
  });
  assert.equal(guestRes.status, 401);
  assert.equal((await guestRes.json()).code, "NEON_AUTH_REQUIRED");

  // AiPolicy middleware also blocks guests before execution
  const policy = new AiPolicy({ redis: null, env: { NODE_ENV: "test" } });
  let middlewareStatus = null;
  /** @type {{code: string} | null} */
  let middlewareBody = null;
  await policy.middleware()(
    { method: "POST", path: "/api/strategy/generate-stream", ownerId: "guest_x", body: { buildMode: "neon" }, securityContext: {}, get: () => "" },
    { status(s) { middlewareStatus = s; return this; }, json(b) { middlewareBody = b; return this; } },
    () => assert.fail("Must block guest Neon request"),
  );
  assert.equal(middlewareStatus, 401);
  assert.equal(middlewareBody.code, "NEON_AUTH_REQUIRED");

  // Authenticated ungrounded Neon generation -> saved -> refined preserves buildMode: "neon"
  const idKey = randomUUID();
  const genRes = await fetch(`${baseUrl}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idKey },
    body: JSON.stringify({ brief: "Prepare a standard SaaS rollout plan", idempotencyKey: idKey, buildMode: "neon" }),
  });
  assert.equal(genRes.status, 200);
  const genBody = await genRes.json();
  assert.equal(genBody.strategy.orchestration.buildMode, "neon");
  assert.equal(orchestratorCalls[0].buildMode, "neon");
  assert.equal(orchestratorCalls[0].fasterThinkingLevel, undefined);

  const refineRes = await fetch(`${baseUrl}/${genBody.savedId}/refine`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ action: "shorten" }),
  });
  assert.equal(refineRes.status, 200);
  assert.equal(orchestratorCalls[1].buildMode, "neon");
  assert.equal(orchestratorCalls[1].refinementAction, "shorten");

  // Grounded Neon strategy remains protected against downstream refinement (AGENTS.md Section 6)
  const idKey2 = randomUUID();
  const groundedGen = await fetch(`${baseUrl}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idKey2 },
    body: JSON.stringify({ brief: "GROUNDED_TRIGGER latest 2026 benchmarks", idempotencyKey: idKey2, buildMode: "neon" }),
  });
  assert.equal(groundedGen.status, 200);
  const groundedBody = await groundedGen.json();
  const groundedRefine = await fetch(`${baseUrl}/${groundedBody.savedId}/refine`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ action: "shorten" }),
  });
  assert.equal(groundedRefine.status, 422);
  assert.equal((await groundedRefine.json()).code, "GROUNDED_STRATEGY_RESTRICTED");

  // Fingerprints distinguish auto vs neon
  assert.notEqual(
    computePayloadFingerprint("generate", { brief: "Launch", buildMode: "neon" }),
    computePayloadFingerprint("generate", { brief: "Launch", buildMode: "auto" }),
  );

  // Strategy service passes buildMode: "neon" cleanly
  const svcCalls = [];
  const out = await generateStrategy(
    { brief: "Launch product", buildMode: "neon", ownerId: "u1" },
    async (opts) => { svcCalls.push(opts); return strategyFixture(); },
  );
  assert.equal(svcCalls[0].buildMode, "neon");
  assert.equal(svcCalls[0].fasterThinkingLevel, undefined);
  assert.ok(out.title);
  await refineStrategy(
    { brief: "Launch product", strategy: { ...strategyFixture(), orchestration: { buildMode: "neon" } }, action: "shorten", request: "" },
    "u1",
    undefined,
    "",
    undefined,
    undefined,
    async (opts) => { svcCalls.push(opts); return strategyFixture(); },
  );
  assert.equal(svcCalls[1].buildMode, "neon");
  assert.equal(svcCalls[1].refinementAction, "shorten");
});

test("Neon respects assessment/webSearch/searchEnabled gates, emits searchAttempted and progress callbacks, and preserves 401 NEON_AUTH_REQUIRED", async () => {
  const calls = [];
  const geminiFactory = () => ({
    models: {
      generateContent: async (params) => {
        calls.push({ streaming: false, params });
        if (params.contents?.includes("FAIL_NON_STREAM")) {
          throw Object.assign(new Error("Upstream failure"), { status: 503 });
        }
        const isAssessment = Boolean(params.config?.responseSchema?.properties?.status);
        return {
          text: JSON.stringify(
            isAssessment
              ? { status: "ready", understanding: "Clear brief", questions: [], assumptions: [] }
              : strategyFixture(),
          ),
          candidates: [{ finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, thoughtsTokenCount: 5 },
        };
      },
      generateContentStream: async (params) => {
        calls.push({ streaming: true, params });
        return (async function* () {
          yield {
            text: JSON.stringify(strategyFixture()),
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, thoughtsTokenCount: 5 },
          };
        })();
      },
    },
  });

  // 1. assessment: true omits googleSearch even with searchEnabled: true & webSearch: true
  const buildEnabled = createBuildOrchestrator({
    gemini: geminiFactory,
    config: { ...buildConfig, searchEnabled: true, retryBaseDelayMs: 1, retryAttempts: 1 },
  });
  await buildEnabled({
    schema: StrategyAssessmentSchema,
    name: "helmer_assessment",
    instructions: "Assess brief",
    input: JSON.stringify({ brief: "Market size in 2026" }),
    ownerId: "member-1",
    assessment: true,
    buildMode: "neon",
    webSearch: true,
  });
  assert.equal(calls.at(-1).params.config.tools, undefined);

  // 2. webSearch: false omits googleSearch and automatic search system instruction
  const dispatchIntents = [];
  const progressEvents = [];
  await buildEnabled({
    schema: StrategySchema,
    name: "helmer_strategy",
    instructions: "Build brief",
    input: JSON.stringify({ brief: "Launch a product in 2026" }),
    ownerId: "member-1",
    buildMode: "neon",
    webSearch: false,
    onChunk: () => {},
    onDispatchIntent: (info) => dispatchIntents.push(info),
    onProgress: (stage, info) => progressEvents.push({ stage, info }),
  });
  assert.equal(calls.at(-1).params.config.tools, undefined);
  assert.doesNotMatch(calls.at(-1).params.config.systemInstruction, /Automatic native Google Search grounding is active/);
  assert.equal(dispatchIntents.length, 1);
  assert.equal(dispatchIntents[0].search, "off");
  assert.deepEqual(progressEvents.map((e) => e.stage), ["provider_started"]);

  // 3. config.searchEnabled: false omits googleSearch even when webSearch: true
  const buildDisabled = createBuildOrchestrator({
    gemini: geminiFactory,
    config: { ...buildConfig, searchEnabled: false, retryBaseDelayMs: 1, retryAttempts: 1 },
  });
  await buildDisabled({
    schema: StrategySchema,
    name: "helmer_strategy",
    instructions: "Build brief",
    input: JSON.stringify({ brief: "Launch a product in 2026" }),
    ownerId: "member-1",
    buildMode: "neon",
    webSearch: true,
    onChunk: () => {},
  });
  assert.equal(calls.at(-1).params.config.tools, undefined);
  assert.doesNotMatch(calls.at(-1).params.config.systemInstruction, /Automatic native Google Search grounding is active/);

  // 4. Failed non-streaming Neon call with search enabled emits searchAttempted: true & invokes progress callbacks
  const usages = [];
  const failedIntents = [];
  const failedProgress = [];
  await assert.rejects(
    () => buildEnabled({
      schema: StrategySchema,
      name: "helmer_strategy",
      instructions: "Build brief",
      input: JSON.stringify({ brief: "FAIL_NON_STREAM benchmark" }),
      ownerId: "member-1",
      buildMode: "neon",
      webSearch: true,
      onUsage: (u) => usages.push(u),
      onDispatchIntent: (info) => failedIntents.push(info),
      onProgress: (stage, info) => failedProgress.push({ stage, info }),
    }),
  );
  assert.equal(usages.some((u) => u.searchAttempted === true), true);
  assert.equal(failedIntents.at(-1).search, "auto");
  assert.deepEqual(failedProgress.map((e) => e.stage), ["provider_started"]);

  // 5. strategyErrorHandler preserves 401 and NEON_AUTH_REQUIRED (L-8)
  const res = {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  strategyErrorHandler(
    Object.assign(new Error("Neon requires login"), { code: "NEON_AUTH_REQUIRED", status: 401 }),
    {},
    res,
    () => {},
  );
  assert.equal(res.statusCode, 401);
  assert.equal(res.body?.code, "NEON_AUTH_REQUIRED");
});
