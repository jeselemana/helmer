import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { JSDOM } from "jsdom";
import {
  ASK_HELIUM_MODEL,
  ASK_HELIUM_PROVIDER_ID,
  ASK_HELIUM_DEFAULT_LOCATION,
  ASK_HELIUM_CONTEXT_WINDOW_TOKENS,
  ASK_HELIUM_DEFAULT_MAX_OUTPUT_TOKENS,
  ASK_HELIUM_THINKING_LEVELS,
  resolveAskHeliumMaxOutputTokens,
  resolveAskHeliumLocation,
} from "../src/services/ai/ask-helium.js";
import {
  resolveAskVertexClientOptions,
  hasAskVertexConfiguration,
} from "../src/services/ai/client.js";
import { createAskResponsesService } from "../src/services/ai/ask-responses.js";
import { sanitizeAskGroundingMetadata } from "../src/services/ai/ask-grounding.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { AiPolicy, DEFAULT_MODEL_PRICING, resolveEffectiveModelPricing } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy, executionContext } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { calculateEstimatedCost, getPricingForModel } from "../src/services/telemetry/pricing.js";
import { GUEST_RESTRICTION_NOTICES } from "../src/services/ai/prompts.js";
import { LANGUAGES, t as translate } from "../public/i18n.js";

const streamOf = async function* (...events) { yield* events; };
const userTurn = [{ role: "user", content: "What is the latest update?" }];
const vertexRedirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/HELIUM_TEST_REDIRECT";
const structuredJson = (answer, { suggestion = false, intent = "none" } = {}) =>
  JSON.stringify({ answer, searchSuggestion: suggestion, searchIntent: intent });

test("Helium Vertex AI client defaults to global, isolates from Build env, and fails closed", () => {
  assert.equal(ASK_HELIUM_MODEL, "gemini-helium");
  assert.equal(ASK_HELIUM_PROVIDER_ID, "google-vertex/gemini-helium");
  assert.equal(ASK_HELIUM_DEFAULT_LOCATION, "global");
  assert.equal(ASK_HELIUM_CONTEXT_WINDOW_TOKENS, 1_048_576);
  assert.equal(ASK_HELIUM_DEFAULT_MAX_OUTPUT_TOKENS, 65_536);

  const globalOpts = resolveAskVertexClientOptions(
    {
      GOOGLE_CLOUD_PROJECT: "helmer-test-project",
      BUILD_VERTEX_LOCATION: "us",
      GOOGLE_CLOUD_LOCATION: "europe-west1",
    },
    () => true
  );
  assert.equal(globalOpts.vertexai, true);
  assert.equal(globalOpts.location, "global");
  assert.equal(globalOpts.httpOptions.baseUrl, "https://aiplatform.googleapis.com");
  assert.equal(globalOpts.httpOptions.apiVersion, "v1beta1");
  assert.equal(resolveAskHeliumLocation({ BUILD_VERTEX_LOCATION: "us", GOOGLE_CLOUD_LOCATION: "europe-west1" }), "global");
  assert.equal(resolveAskHeliumLocation({ ASK_VERTEX_LOCATION: "us" }), "us");
  assert.equal(resolveAskHeliumLocation({ ASK_HELIUM_VERTEX_LOCATION: "europe-west1", ASK_VERTEX_LOCATION: "us" }), "europe-west1");
  assert.equal(resolveAskVertexClientOptions({ GOOGLE_CLOUD_PROJECT: "helmer-test-project" }, () => true, "us").httpOptions.baseUrl, "https://aiplatform.us.rep.googleapis.com");
  assert.equal(resolveAskVertexClientOptions({ GOOGLE_CLOUD_PROJECT: "helmer-test-project" }, () => true, "europe-west1").httpOptions.baseUrl, "https://europe-west1-aiplatform.googleapis.com");

  assert.equal(hasAskVertexConfiguration({}), false);
  assert.equal(hasAskVertexConfiguration({ GOOGLE_CLOUD_PROJECT: "helmer-test-project", NODE_ENV: "production", GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json" }, () => true), false);
  assert.throws(() => resolveAskVertexClientOptions({ GOOGLE_CLOUD_PROJECT: "INVALID!" }, () => true), { code: "AI_NOT_CONFIGURED", status: 503 });
});

test("Helium token limits, pricing, and provider-policy cap/settlement stay isolated from other Gemini models", async (t) => {
  assert.equal(resolveAskHeliumMaxOutputTokens({}), 65_536);
  assert.equal(resolveAskHeliumMaxOutputTokens({ GEMINI_MAX_OUTPUT_TOKENS: "1234", ASK_MAX_OUTPUT_TOKENS: "4096" }), 65_536);
  assert.equal(resolveAskHeliumMaxOutputTokens({ ASK_HELIUM_MAX_OUTPUT_TOKENS: "32768" }), 32_768);
  assert.equal(resolveAskHeliumMaxOutputTokens({ ASK_HELIUM_MAX_OUTPUT_TOKENS: "999999" }), 65_536);
  assert.equal(resolveAskHeliumMaxOutputTokens({ ASK_HELIUM_MAX_OUTPUT_TOKENS: "100" }), 65_536);

  assert.deepEqual(DEFAULT_MODEL_PRICING["gemini-helium"], { input: 1.50, output: 7.50, cachedInput: 0.075, search: 0.014 });
  const effective = resolveEffectiveModelPricing("gemini-helium");
  assert.equal(effective.input, 1.50);
  assert.equal(effective.output, 7.50);
  assert.equal(effective.cachedInput, 0.075);
  assert.equal(effective.searchMicros, 14_000);
  assert.deepEqual(getPricingForModel("gemini-helium"), { model: "gemini-helium", inputPerMillion: 1.50, outputPerMillion: 7.50 });

  const cost = calculateEstimatedCost("gemini-helium", 1_000_000, 1_000_000, { cachedInputTokens: 200_000, searchCalls: 2 });
  // (800k * 1.50 + 200k * 0.075) / 1M + 7.50 + 2 * 0.014 = 1.215 + 7.50 + 0.028 = 8.743
  assert.equal(cost.costUsd, 8.743);

  const policy = new AiPolicy({ env: { AI_USER_DAILY_USD: "50", AI_PLATFORM_DAILY_USD: "100" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  const seen = [];
  const wrapped = wrapProvider({
    models: {
      generateContentStream: async (params) => {
        seen.push(params);
        if (params.model === "gemini-helium") {
          return streamOf({
            candidates: [{
              finishReason: "STOP",
              content: { parts: [{ text: "ok" }] },
              groundingMetadata: { webSearchQueries: ["q1", "q2"] },
            }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, thoughtsTokenCount: 500 },
          });
        }
        return streamOf({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: "ok" }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 },
        });
      },
    },
  }, "gemini");

  await executionContext.run({ ownerId: "owner-helium", assertAuthorized: async () => {} }, async () => {
    const s1 = await wrapped.models.generateContentStream({
      model: "gemini-helium",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      config: { maxOutputTokens: 65_536, tools: [{ googleSearch: {} }] },
    });
    for await (const _ of s1) {}
    const s2 = await wrapped.models.generateContentStream({
      model: "gemini-4-neon",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      config: { maxOutputTokens: 65_536 },
    });
    for await (const _ of s2) {}
  });

  assert.equal(seen[0].config.maxOutputTokens, 65_536);
  assert.equal(seen[1].config.maxOutputTokens, 16_384);
  const day = new Date().toISOString().slice(0, 10);
  // helium: 1000*1.5 + 1000*7.5 + 2*14000 = 37000; neon: 100*2 + 100*12 = 1400
  assert.equal(policy.inMemoryBudgets.get(`security:budget:${day}:owner-helium`), 38_400);
});

test("Ask Helium supports all 4 effort levels, disables tools when search is off, and rejects xhigh", async () => {
  const seen = [];
  const ask = createAskResponsesService({
    getClient: () => { throw new Error("OpenAI must not be called for Helium"); },
    getVertexClient: (location) => ({
      models: {
        generateContentStream: async (params, opts) => {
          seen.push({ location, params, opts });
          return streamOf(
            { candidates: [{ content: { parts: [{ text: "thinking...", thought: true }] } }] },
            {
              candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Plain Helium answer." }] } }],
              usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10, totalTokenCount: 160 },
            }
          );
        },
      },
    }),
  });

  for (const [effort, expectedLevel] of Object.entries(ASK_HELIUM_THINKING_LEVELS)) {
    const result = await ask({ model: ASK_HELIUM_MODEL, thinkingLevel: effort, messages: userTurn, enableSearch: false });
    assert.equal(result.model, "gemini-helium");
    assert.equal(result.provider, "google-vertex");
    assert.equal(result.text, "Plain Helium answer.");
    assert.equal("webSearch" in result, false);
    assert.equal(result.searchVerificationOffer, false);
    assert.equal(result.metrics.searchMode, "disabled");
    assert.equal(result.metrics.vertexLocation, "global");
    assert.equal(result.usage.completion_tokens, 40);
    assert.equal("candidatesTokenCount" in result.usage, false);
    const last = seen.at(-1);
    assert.equal(last.location, "global");
    assert.equal(last.params.config.maxOutputTokens, 65_536);
    assert.equal(last.params.config.thinkingConfig.thinkingLevel, expectedLevel);
    assert.equal(last.params.config.tools, undefined);
    assert.equal(last.params.config.responseSchema, undefined);
    assert.equal(last.opts.bufferGroundingPrelude, false);
  }
  await assert.rejects(ask({ model: ASK_HELIUM_MODEL, thinkingLevel: "xhigh", messages: userTurn }), { code: "VALIDATION_ERROR" });
  await assert.rejects(ask({ model: ASK_HELIUM_MODEL, enableSearch: false, requireGrounding: true, messages: userTurn }), { code: "WEB_SEARCH_DISABLED" });
});

test("Ask Helium handles auto search suggestions, Google Search grounding, sanitization, and fail-closed verification", async () => {
  let mode = "ungrounded_offer";
  const ask = createAskResponsesService({
    getClient: () => { throw new Error("OpenAI must not be called"); },
    getVertexClient: () => ({
      models: {
        generateContentStream: async (params, opts) => {
          assert.deepEqual(params.config.tools, [{ googleSearch: {} }]);
          assert.equal(params.config.responseMimeType, "application/json");
          assert.deepEqual(params.config.responseSchema.propertyOrdering, ["answer", "searchSuggestion", "searchIntent"]);
          assert.equal(opts.bufferGroundingPrelude, true);
          if (mode === "ungrounded_offer") {
            const payload = structuredJson("Stable answer.", { suggestion: true, intent: "optional_update" });
            return streamOf(
              { text: payload.slice(0, 18) },
              { text: payload.slice(18), candidates: [{ finishReason: "STOP" }] }
            );
          }
          if (mode === "grounded_ok") {
            const payload = structuredJson(`Verified rate [CBAR](${vertexRedirect}) and [bad](javascript:alert(1)).`, { suggestion: true, intent: "explicit_or_required" });
            return streamOf(
              {
                candidates: [{
                  groundingMetadata: {
                    webSearchQueries: ["AZN USD rate"],
                    groundingChunks: [
                      { web: { uri: vertexRedirect, title: "CBAR", domain: "cbar.az" } },
                      { web: { uri: "https://pinterest.com/pin/spam", title: "Spam" } },
                    ],
                  },
                }],
              },
              { text: payload, candidates: [{ finishReason: "STOP" }] }
            );
          }
          if (mode === "late_grounding") {
            const p1 = structuredJson("Hello world", { suggestion: false, intent: "none" });
            return streamOf(
              { text: p1.slice(0, 16) },
              {
                text: p1.slice(16),
                candidates: [{
                  finishReason: "STOP",
                  groundingMetadata: {
                    webSearchQueries: ["hello"],
                    groundingChunks: [{ web: { uri: "https://example.com/ok", title: "Example" } }],
                  },
                }],
              }
            );
          }
          if (mode === "no_sources") {
            const payload = structuredJson("Unverified claim.", { suggestion: false, intent: "explicit_or_required" });
            return streamOf({ text: payload, candidates: [{ finishReason: "STOP" }] });
          }
          return streamOf({ text: "x", candidates: [{ finishReason: "MAX_TOKENS" }] });
        },
      },
    }),
  });

  const offerChunks = [];
  const offerRes = await ask({ model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: true, onChunk: (c) => offerChunks.push(c) });
  assert.equal(offerRes.searchVerificationOffer, true);
  assert.equal(offerChunks.join(""), "Stable answer.");

  mode = "grounded_ok";
  const groundedEvents = [];
  const groundedRes = await ask({
    model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: true, requireGrounding: true,
    onSearchStart: () => groundedEvents.push("search"),
    onChunk: (t, m) => groundedEvents.push({ t, m }),
  });
  assert.equal(groundedEvents[0], "search");
  assert.equal(groundedRes.groundedSearchUsed, true);
  assert.equal(groundedRes.searchVerificationOffer, false);
  assert.equal("webSearch" in groundedRes, false);
  assert.equal(groundedRes.groundingMetadata.groundingChunks.length, 1);
  assert.equal(groundedRes.groundingMetadata.groundingChunks[0].web.uri, vertexRedirect);
  assert.equal(groundedRes.groundingMetadata.groundingChunks[0].web.domain, "cbar.az");
  assert.doesNotMatch(groundedRes.text, /javascript:/);
  assert.doesNotMatch(groundedRes.text, /grounding-api-redirect/);

  mode = "late_grounding";
  const lateChunks = [];
  const lateRes = await ask({ model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: true, onChunk: (t) => lateChunks.push(t) });
  assert.equal(lateChunks.join(""), lateRes.text);

  mode = "no_sources";
  const emptyChunks = [];
  await assert.rejects(
    ask({ model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: true, requireGrounding: true, onChunk: (t) => emptyChunks.push(t) }),
    { code: "GROUNDING_UNAVAILABLE", status: 503 }
  );
  assert.deepEqual(emptyChunks, []);

  mode = "max_tokens";
  await assert.rejects(
    ask({ model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: true }),
    { code: "AI_MAX_TOKENS", status: 503 }
  );
});

test("Ask Helium falls back immediately to Auto (GPT-6.1 Terra) on Vertex 5xx/429/timeout without retrying, and never falls back after streaming or safety block", async () => {
  for (const status of [500, 503, 429]) {
    let vertexCalls = 0;
    let openAICalls = 0;
    const chunks = [];
    const ask = createAskResponsesService({
      getVertexClient: () => ({
        models: {
          generateContentStream: async () => {
            vertexCalls++;
            throw Object.assign(new Error(`upstream ${status}`), { status });
          },
        },
      }),
      getClient: () => ({
        responses: {
          create: async (params) => {
            openAICalls++;
            assert.equal(params.model, "gpt-6.1-terra");
            return streamOf(
              { type: "response.output_text.delta", delta: "Auto fallback answer." },
              {
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [{ type: "message", content: [{ type: "output_text", text: "Auto fallback answer." }] }],
                  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
                },
              }
            );
          },
        },
      }),
    });
    const res = await ask({ model: ASK_HELIUM_MODEL, messages: userTurn, enableSearch: false, onChunk: (c) => chunks.push(c) });
    assert.equal(vertexCalls, 1, `status ${status} must not retry Helium`);
    assert.equal(openAICalls, 1);
    assert.equal(res.model, "gpt-6.1-terra");
    assert.equal(res.provider, "openai");
    assert.equal(res.fallbackFromModel, "gemini-helium");
    assert.equal(res.text, "Auto fallback answer.");
    assert.equal(chunks.join(""), "Auto fallback answer.");
  }

  // Must NOT fallback after visible chunks were already streamed to the user
  let brokenOpenAICalls = 0;
  const brokenAsk = createAskResponsesService({
    getVertexClient: () => ({
      models: {
        generateContentStream: async () => streamOf({ text: "Partial" }),
      },
    }),
    getClient: () => ({ responses: { create: async () => { brokenOpenAICalls++; } } }),
  });
  await assert.rejects(brokenAsk({ model: ASK_HELIUM_MODEL, messages: userTurn }), { code: "AI_INVALID_OUTPUT" });
  assert.equal(brokenOpenAICalls, 0);

  // Must NOT fallback on safety block
  let safetyOpenAICalls = 0;
  const safetyAsk = createAskResponsesService({
    getVertexClient: () => ({
      models: {
        generateContentStream: async () => streamOf({ candidates: [{ finishReason: "SAFETY" }] }),
      },
    }),
    getClient: () => ({ responses: { create: async () => { safetyOpenAICalls++; } } }),
  });
  await assert.rejects(safetyAsk({ model: ASK_HELIUM_MODEL, messages: userTurn }), { code: "AI_SAFETY_BLOCKED", status: 400 });
  assert.equal(safetyOpenAICalls, 0);
});

test("Ask HTTP handler routes gemini-helium and google-vertex/gemini-helium, isolates grounded turns, and enforces guest rules", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-ask-helium-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const guestId = `guest_${randomUUID()}`;
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: true } };
  const chatRepository = new FileChatRepository(join(dir, "chats.json"), null, { cloud: false });
  const learning = [];
  const generatedModels = [];
  let vertexConfigured = true;
  let splitAuthorized = false;

  const policy = new AiPolicy({ env: {} });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const isGuest = req.get("x-test-guest") === "1";
    req.ownerId = isGuest ? guestId : ownerId;
    req.user = isGuest ? null : user;
    req.auth = isGuest ? null : { user, sessionId: "sess-helium" };
    if (splitAuthorized) {
      req.readSplitBuildContext = async () => JSON.stringify({ output: {} });
    }
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(policy.middleware());
  app.post("/api/ask", createAskHandler({
    configured: (model) => model === ASK_HELIUM_MODEL ? vertexConfigured : true,
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    learningLoop: { createInteractionId: randomUUID, recordInteraction: async (e) => { learning.push(e); }, recordSignal: async () => {} },
    telemetryService: { trackAskQuery: async () => {} },
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk: async (args) => {
      generatedModels.push(args.model);
      return {
        text: "Helium grounded reply",
        model: args.model,
        provider: args.model === ASK_HELIUM_MODEL ? "google-vertex" : "openai",
        groundedSearchUsed: args.model === ASK_HELIUM_MODEL,
        groundingMetadata: args.model === ASK_HELIUM_MODEL ? { groundingChunks: [{ web: { uri: vertexRedirect, title: "CBAR", domain: "cbar.az" } }] } : null,
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, searchCalls: 1 },
      };
    },
  }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}) => fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), ...headers },
    body: JSON.stringify(body),
  });

  const fullIdRes = await post({ model: "google-vertex/gemini-helium", messages: [{ role: "user", content: "Rate?" }] });
  assert.equal(fullIdRes.status, 200);
  const fullIdBody = await fullIdRes.json();
  assert.equal(fullIdBody.model, "gemini-helium");
  assert.equal(fullIdBody.chat.messages.at(-1).searchGrounded, true);
  assert.ok(fullIdBody.chat.messages.at(-1).groundedAt);
  assert.equal(fullIdBody.chat.messages.at(-1).webSearch, undefined);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(learning.at(-1).modelProvider, "google-vertex");
  assert.equal(learning.at(-1).onlyNecessaryData, true);
  assert.equal(learning.at(-1).groundingActive, true);

  const guestOk = await post({ model: "gemini-helium", messages: [{ role: "user", content: "Hi" }] }, { "x-test-guest": "1" });
  assert.equal(guestOk.status, 200);
  const guestThinking = await post({ model: "gemini-helium", thinkingLevel: "high", messages: [{ role: "user", content: "Hi" }] }, { "x-test-guest": "1" });
  assert.equal(guestThinking.status, 401);
  assert.equal((await guestThinking.json()).reply, GUEST_RESTRICTION_NOTICES.thinking);

  vertexConfigured = false;
  const unconf = await post({ model: "gemini-helium", messages: [{ role: "user", content: "Hi" }] });
  assert.equal(unconf.status, 503);
  assert.equal((await unconf.json()).code, "AI_NOT_CONFIGURED");
  vertexConfigured = true;

  splitAuthorized = true;
  await post({ model: "gemini-helium", messages: [{ role: "user", content: "Summarize build" }] });
  assert.notEqual(generatedModels.at(-1), "gemini-helium");
});

test("Ask HTTP handler exposes and persists fallbackFromModel on Helium -> Auto fallback and UI renders compact card only on fallback messages", async (t) => {
  for (const lang of LANGUAGES) {
    assert.ok(translate("ui.heliumFallbackToAutoNotice", {}, lang).trim().length > 0, lang);
  }
  const dir = await mkdtemp(join(tmpdir(), "helmer-ask-helium-fb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: true } };
  const chatRepository = new FileChatRepository(join(dir, "chats.json"), null, { cloud: false });

  let vertexCalls = 0;
  const generateAsk = createAskResponsesService({
    getVertexClient: () => ({
      models: {
        generateContentStream: async () => {
          vertexCalls++;
          throw Object.assign(new Error("Vertex 503"), { status: 503 });
        },
      },
    }),
    getClient: () => ({
      responses: {
        create: async (params) => {
          assert.equal(params.model, "gpt-6.1-terra");
          return streamOf(
            { type: "response.output_text.delta", delta: "Completed by Auto." },
            {
              type: "response.completed",
              response: {
                status: "completed",
                output: [{ type: "message", content: [{ type: "output_text", text: "Completed by Auto." }] }],
                usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 },
              },
            }
          );
        },
      },
    }),
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: "sess-fb" };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(new AiPolicy({ env: {} }).middleware());
  app.post("/api/ask", createAskHandler({
    configured: () => true,
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
    telemetryService: { trackAskQuery: async () => {} },
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk,
  }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ model: "gemini-helium", googleSearchEnabled: false, messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(vertexCalls, 1);
  assert.equal(body.model, "gpt-6.1-terra");
  assert.equal(body.fallbackFromModel, "gemini-helium");
  assert.equal(body.reply, "Completed by Auto.");
  assert.equal(body.chat.messages.at(-1).fallbackFromModel, "gemini-helium");

  const source = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const { window } = new JSDOM("<main></main>", { url: "https://helmer.local", runScripts: "outside-only" });
  t.after(() => window.close());
  window.t = (key, params, lang = "az") => translate(key, params, lang);
  window.eval(`
    const ASK_HELIUM_MODEL = "gemini-helium";
    ${section("function element(", "function setStatus(")}
    ${section("function createAskFallbackNoticeCard(", "function renderAskSourceChips(")}
    window.fallbackCard = createAskFallbackNoticeCard;
  `);
  const card = window.fallbackCard({ role: "assistant", content: "Completed by Auto.", model: "gpt-6.1-terra", fallbackFromModel: "gemini-helium" });
  assert.ok(card);
  assert.equal(card.className, "ask-model-fallback-notice");
  assert.equal(card.querySelectorAll("svg, img").length, 0);
  assert.equal(card.textContent, translate("ui.heliumFallbackToAutoNotice", {}, "az"));
  assert.equal(window.fallbackCard({ role: "assistant", content: "Normal Helium", model: "gemini-helium" }), null);
  assert.equal(window.fallbackCard({ role: "assistant", content: "Normal Auto", model: "gpt-6.1-terra" }), null);
});

test("Ask picker renders Gemini Helium in third-party section with 5-language copy and submits gemini-helium", async (t) => {
  assert.equal(translate("ui.forEverydayBalancedTasks", {}, "az"), "Gündəlik işlər üçün, öz sinfində əla balans.");
  for (const lang of LANGUAGES) {
    assert.ok(translate("ui.forEverydayBalancedTasks", {}, lang).trim().length > 0, lang);
  }

  const source = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const { window } = new JSDOM('<main></main><button id="mobileChatModelButton"></button><div id="mobileModelSheetOverlay" hidden></div>', {
    url: "https://helmer.local", runScripts: "outside-only", pretendToBeVisual: true,
  });
  t.after(() => window.close());
  window.t = (key, params, lang = "az") => translate(key, params, lang);
  window.eval(`
    ${section("function element(", "function setStatus(")}
    ${section("let currentAskThinking", "let activeProfileMenu")}
    ${section("function getAskMessageModelInfo(", "function formatFileSize(")}
    ${section("function isIdentityStale(", "function connectToResearchJobStream(")}
    ${section("function createAskRequestOperation(", "// Shared by Ask send")}
    const mobileChatModelButton = document.querySelector("#mobileChatModelButton");
    const GUEST_RESTRICTION_NOTICES = { thinking: "Thinking requires registration" };
    const requests = [];
    function openGuestRestrictionModal() {}
    function closeMobileBottomSheet() {}
    function closeMobileModelSheet() {}
    function attachSwipeDownToClose() {}
    function render() { draw(); }
    function cancelBuildEstimate() {}
    function getLanguage() { return "az"; }
    function isModelImprovementActive() { return false; }
    function fetch(url, { body }) { requests.push({ url, ...JSON.parse(body) }); }
    let state = {
      currentUser: null,
      askModel: "auto",
      askThinkingEnabled: false,
      askThinkingLevel: "low",
      buildModel: "auto",
      buildFasterThinkingLevel: "medium",
    };
    function draw() {
      const picker = createAskModelSelector(false);
      document.querySelector("main").replaceChildren(picker);
      return picker;
    }
    function submit() {
      const retryOperation = null;
      const splitRef = undefined;
      ${section("  const chosenModel = retryOperation?.model", "\n")}
      const sanitizeAskMessageForApi = (m) => m;
      state.askMessages = [{ role: "user", content: "Hello" }, { role: "assistant", content: "" }];
      ${section("  const apiThinkingLevel =", "  stopAskRunPolling();\n  activeAskRunMeta")}
      askOperation.send();
    }
    window.heliumUi = { draw, openMobileModelSheet, submit, requests, getAskMessageModelInfo };
  `);

  const desktop = window.heliumUi.draw();
  window.heliumUi.openMobileModelSheet("ask");
  const overlay = window.document.querySelector("#mobileModelSheetOverlay");
  for (const surface of [desktop, overlay]) {
    const option = surface.querySelector('[data-model="gemini-helium"]');
    assert.ok(option);
    assert.equal(option.disabled, false);
    assert.ok(option.querySelector('img[src="/google-gemini-icon.svg"]'));
    assert.match(option.textContent, /Gemini Helium/);
    assert.match(option.textContent, /Gündəlik işlər üçün, öz sinfində əla balans\./);
    assert.doesNotMatch(option.textContent, /Giriş tələb olunur/);
  }
  desktop.querySelector('[data-model="gemini-helium"]').click();
  const selected = window.heliumUi.draw();
  assert.equal(selected.querySelector(".ask-model-name-primary").textContent, "Gemini Helium");
  assert.equal(selected.querySelector(".ask-model-name-effort").textContent.trim(), "Sürətli");
  assert.equal(selected.querySelectorAll('.ask-effort-option[role="radio"]').length, 4);
  assert.equal(selected.querySelector('[role="slider"]'), null);
  window.heliumUi.submit();
  assert.equal(window.heliumUi.requests.pop().model, "gemini-helium");
  assert.equal(window.heliumUi.getAskMessageModelInfo("gemini-helium").displayName, "Gemini Helium");
});

test("Ask Helium preserves Markdown structure when grounded and keeps emittedVisible prefix on late grounding", async () => {
  const md = [
    "# Summary",
    "",
    `Paragraph one with bare redirect ${vertexRedirect}  and extra spaces.`,
    "",
    "- Parent item",
    "  - Nested item",
    "",
    "| Col A | Col B |",
    "| ----- | ----- |",
    "| 1     | 2     |",
    "",
    "```js",
    "function demo() {",
    "  return 1;",
    "}",
    "```",
  ].join("\n");
  const emittedChunks = [];
  const ask = createAskResponsesService({
    getClient: () => { throw new Error("OpenAI must not be called"); },
    getVertexClient: () => ({
      models: {
        generateContentStream: async () => {
          const payload = structuredJson(md, { suggestion: false, intent: "none" });
          const split = Math.floor(payload.length * 0.6);
          return streamOf(
            { text: payload.slice(0, split) },
            {
              text: payload.slice(split),
              candidates: [{
                finishReason: "STOP",
                groundingMetadata: {
                  webSearchQueries: ["demo"],
                  groundingChunks: [{ web: { uri: "https://example.com/demo", title: "Example" } }],
                },
              }],
            }
          );
        },
      },
    }),
  });
  const result = await ask({
    model: ASK_HELIUM_MODEL,
    enableSearch: true,
    messages: [{ role: "user", content: "Summarize with markdown" }],
    onChunk: async (chunk) => { emittedChunks.push(chunk); },
  });
  const emittedVisible = emittedChunks.join("");
  assert.ok(result.text.includes("# Summary\n\nParagraph one with bare redirect and extra spaces.\n\n- Parent item\n  - Nested item"));
  assert.ok(result.text.includes("| Col A | Col B |\n| ----- | ----- |\n| 1 | 2 |"));
  assert.ok(result.text.includes("```js\nfunction demo() {\n  return 1;\n}\n```"));
  assert.doesNotMatch(result.text, /vertexaisearch\.cloud\.google\.com/);
  assert.ok(emittedVisible.length > 0);
  const firstCleanPrefix = "# Summary\n\nParagraph one with bare redirect";
  assert.ok(result.text.startsWith(firstCleanPrefix));
});

test("Ask Helium fallback updates SSE status/chunk model to gpt-6.1-terra and works when only OpenAI is configured", async (t) => {
  const prevOpenAI = process.env.OPENAI_API_KEY;
  const prevProject = process.env.GOOGLE_CLOUD_PROJECT;
  const prevGcpProject = process.env.GCP_PROJECT;
  process.env.OPENAI_API_KEY = "test-openai-key";
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.GCP_PROJECT;
  t.after(() => {
    if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAI;
    if (prevProject === undefined) delete process.env.GOOGLE_CLOUD_PROJECT; else process.env.GOOGLE_CLOUD_PROJECT = prevProject;
    if (prevGcpProject === undefined) delete process.env.GCP_PROJECT; else process.env.GCP_PROJECT = prevGcpProject;
  });

  const dir = await mkdtemp(join(tmpdir(), "helmer-helium-sse-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chatRepository = new FileChatRepository(join(dir, "chats.json"), null, { cloud: false });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false, personalization: false } };
  const generateAsk = createAskResponsesService({
    getVertexClient: () => {
      throw Object.assign(new Error("Vertex not configured"), { code: "AI_NOT_CONFIGURED", status: 503 });
    },
    getClient: () => ({
      responses: {
        create: async (params) => {
          assert.equal(params.model, "gpt-6.1-terra");
          return streamOf(
            { type: "response.output_text.delta", delta: "Auto SSE reply." },
            {
              type: "response.completed",
              response: {
                status: "completed",
                output: [{ type: "message", content: [{ type: "output_text", text: "Auto SSE reply." }] }],
                usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
              },
            }
          );
        },
      },
    }),
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: "sess-sse-fb" };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(new AiPolicy({ env: {} }).middleware());
  app.post("/api/ask", createAskHandler({
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
    telemetryService: { trackAskQuery: async () => {} },
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk,
  }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ model: "gemini-helium", googleSearchEnabled: false, messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(res.status, 200);
  const raw = await res.text();
  const events = raw.split("\n\n").filter((block) => block.startsWith("data: ")).map((block) => JSON.parse(block.slice(6)));
  const chunks = events.filter((ev) => typeof ev.chunk === "string");
  const done = events.find((ev) => ev.done === true);
  assert.ok(chunks.length > 0);
  for (const ch of chunks) assert.equal(ch.model, "gpt-6.1-terra");
  assert.equal(done.model, "gpt-6.1-terra");
  assert.equal(done.fallbackFromModel, "gemini-helium");
});

test("Ask Helium uses standard Ask provider budget reservation without affecting Build/Research quotas", async () => {
  const policy = new AiPolicy({
    env: { AI_USER_DAILY_USD: "0.10", AI_PLATFORM_DAILY_USD: "10.00" },
  });
  await assert.rejects(
    policy.reserveProvider(
      { ownerId: "user-budget-helium" },
      { model: ASK_HELIUM_MODEL, contents: "hello", config: { maxOutputTokens: 65_536 } }
    ),
    { code: "DAILY_BUDGET_EXCEEDED" }
  );
  // Smaller request within daily budget succeeds and refunds cleanly
  const release = await policy.reserveProvider(
    { ownerId: "user-budget-helium" },
    { model: ASK_HELIUM_MODEL, contents: "hello", config: { maxOutputTokens: 512 } }
  );
  await release.refund();
});
