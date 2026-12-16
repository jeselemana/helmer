import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import {
  DEFAULT_MODEL_PRICING,
  AiPolicy,
  resolveEffectiveModelPricing,
} from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { getPricingForModel, calculateEstimatedCost } from "../src/services/telemetry/pricing.js";
import { BUILD_EXECUTION_PROFILES, createBuildDecisionRouter } from "../src/services/ai/build-decision-router.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createStrategyRouter } from "../src/http/strategy-router.js";

async function runExpressRequest(app, method, path, body = {}, headers = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", async () => {
      const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      try {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            ...headers,
          },
          body: method === "GET" ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.status, json, text });
      } catch (err) {
        reject(err);
      } finally {
        server.close();
      }
    });
  });
}

test("Retired rates remain historical only and cannot authorize dispatch", async () => {
  for (const model of ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-3.8-flash-high", "gpt-4o-mini", "gpt-6.2-astra", " GPT-5.6-LUNA ", "gemini-3.8-flash", "gemini-decision-1", "gemini-3.5-flash-lite", "gemini-4-carbon", "gemini-4-hydrogen", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-6-sol", "gpt-6.1-sol", "gpt-4o"]) {
    assert.equal(DEFAULT_MODEL_PRICING[model], undefined);
    assert.equal(resolveEffectiveModelPricing(model, {}), null);
    assert.equal(resolveEffectiveModelPricing(model, { AI_MODEL_PRICING: JSON.stringify({ [model]: { input: 1, output: 1 } }) }), null);
    const policy = new AiPolicy({});
    await assert.rejects(policy.reserveProvider({ ownerId: "user" }, { model }), { code: "MODEL_PRICING_UNAVAILABLE" });
    assert.equal(policy.inMemorySlots, undefined);
    assert.equal(policy.inMemoryBudgets, undefined);
  }
  const overriddenEnv = {
    GEMINI_FLASH_INPUT_USD_PER_1M: "9.99",
    GEMINI_FLASH_OUTPUT_USD_PER_1M: "19.99",
  };
  const previous = { ...process.env };
  try {
    Object.assign(process.env, overriddenEnv);
    assert.deepEqual(getPricingForModel("gemini-decision-1"), {
      model: "gemini-decision-1",
      inputPerMillion: 0.10,
      outputPerMillion: 0.00,
    });
    assert.deepEqual(getPricingForModel("gemini-3.5-flash-lite"), {
      model: "gemini-3.5-flash-lite",
      inputPerMillion: 0.30,
      outputPerMillion: 2.50,
    });
  } finally {
    for (const key of Object.keys(overriddenEnv)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }

  const decisionCost = calculateEstimatedCost("gemini-decision-1", 1_000_000, 0);
  assert.equal(decisionCost.costUsd, 0.10);


});

test("HTTP integration: createAskHandler and createStrategyRouter preserve policy and injected routing", async () => {
  /** @type {{enableSearch: boolean, requireGrounding: boolean} | null} */
  let capturedGenerateAskArgs = null;
  const app = express();
  app.use(express.json());
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const testUser = {
    id: ownerId,
    status: "active",
    email: "founder@helmer.ai",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { modelImprovement: true },
  };
  const aiPolicy = new AiPolicy({ env: { AI_USER_DAILY_USD: "5", AI_PLATFORM_DAILY_USD: "50" } });
  const privacyPolicy = new PrivacyPolicy({ findById: async (id) => (id === ownerId ? testUser : null) });
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = testUser;
    req.auth = { user: testUser };
    next();
  });
  app.use(privacyPolicy.middleware());
  app.use(aiPolicy.middleware());

  const decisionRouter = { routeBuild: async () => ({
    briefDepth: 0, routeTier: "standard", targetModel: "gpt-6.1-terra", thinkingLevel: "LOW", needsMarketSearch: true,
  }) };

  app.post(
    "/api/ask",
    createAskHandler({
      configured: () => true,
      chatRepository: {
        getById: async (id) => (id === "22222222-2222-4222-8222-222222222222" ? {
          id,
          ownerId,
          revision: 1,
          messages: [
            { role: "user", content: "OpenAI GPT qiyməti?" },
            { role: "assistant", content: "Qiymət məlumatı.", searchGrounded: true },
          ],
        } : null),
        saveChat: async ({ messages }) => ({ id: "22222222-2222-4222-8222-222222222222", revision: 1, messages }),
      },
      strategyRepository: { getById: async () => null },
      plannerRepository: { listByOwner: async () => [] },
      researchService: { hasActiveJobForOwner: () => false },
      learningLoop: { createInteractionId: () => "33333333-3333-4333-8333-333333333333", recordInteraction: async () => {} },
      telemetryService: { trackAskQuery: async () => {} },
      sanitizeGroundingMetadata: (m) => m,
      generateAsk: async (args) => {
        capturedGenerateAskArgs = args;
        return {
          text: "Verified response.",
          model: "gpt-6.1-terra",
          provider: "openai",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      },
    })
  );

  const askRes = await runExpressRequest(
    app,
    "POST",
    "/api/ask",
    {
      chatId: "22222222-2222-4222-8222-222222222222",
      chatRevision: 1,
      messages: [
        { role: "user", content: "Dəqiq?" },
      ],
    },
    { "Idempotency-Key": "ask_decision_test_123456" }
  );
  assert.equal(askRes.status, 200);
  assert.equal(capturedGenerateAskArgs.enableSearch, true);

  /** @type {{buildMode: string, buildDecision: {briefDepth: number, routeTier: string, targetModel: string, thinkingLevel: string, needsMarketSearch: boolean}} | null} */
  let capturedStrategyArgs = null;
  /** @type {{onlyNecessaryData: boolean} | null} */
  let capturedLearningRecord = null;
  const strategyRouter = createStrategyRouter(
    {
      readAll: async () => [],
      create: async (record) => ({ ...record, id: "55555555-5555-4555-8555-555555555555" }),
      rememberProvenance: async () => {},
    },
    {
      createInteractionId: () => "44444444-4444-4444-8444-444444444444",
      recordInteraction: async (rec) => {
        capturedLearningRecord = rec;
      },
    },
    {
      decisionRouter,
      telemetryService: {
        trackStrategyEvent: async () => {},
        trackBuildGeneration: async () => {},
        trackBuildStrategy: async () => {},
      },
      generationServices: {
        assessBrief: async () => ({ status: "ready", understanding: "ok", questions: [], assumptions: [] }),
        generateStrategy: async (args) => {
          capturedStrategyArgs = args;
          return {
            title: "Quick MVP Strategy",
            summary: "Summary",
            context: { business: "SaaS", objective: "Launch", market: "Global", targetAudience: "SMBs" },
            sections: [],
            kpis: [],
            assumptions: [],
            nextSteps: [],
          };
        },
        refineStrategy: async () => ({}),
      },
    }
  );
  app.use("/api/strategy", strategyRouter);

  const genRes = await runExpressRequest(
    app,
    "POST",
    "/api/strategy/generate",
    {
      brief: "Launch an AI analytics SaaS in Azerbaijan with live market pricing benchmarks",
      idempotencyKey: "build_decision_test_123456",
    },
    { "Idempotency-Key": "build_decision_test_123456" }
  );
  assert.equal(genRes.status, 200);
  assert.equal(capturedStrategyArgs.buildMode, "auto");
  assert.equal(capturedStrategyArgs.buildDecision.briefDepth, 0);
  assert.equal(capturedStrategyArgs.buildDecision.routeTier, "standard");
  assert.equal(capturedStrategyArgs.buildDecision.targetModel, "gpt-6.1-terra");
  assert.equal(capturedStrategyArgs.buildDecision.thinkingLevel, "LOW");
  assert.equal(capturedStrategyArgs.buildDecision.needsMarketSearch, true);
  assert.equal(capturedLearningRecord.onlyNecessaryData, true);
});

const context = { input: "Classify this user task", stage: "generation", searchAllowed: false, explicitSearch: false };
for (const [profile, expected] of Object.entries(BUILD_EXECUTION_PROFILES)) {
  test(`Luna profile ${profile} keeps model and effort and cannot override a search denial`, async () => {
    const route = createBuildDecisionRouter({ decide: async (request, options) => {
      assert.equal(request.model, "gpt-6-luna");
      assert.equal(options.maxRetries, 0);
      return { answers: [
        { type: "choice", name: "execution_profile", choice: profile, confidence: 1, probabilities: [] },
        { type: "choice", name: "web_search", choice: "SEARCH_REQUIRED", confidence: 1, probabilities: [] },
      ] };
    } });
    const result = await route(context);
    assert.equal(result.routerSource, "luna");
    assert.equal(result.model, expected.model);
    assert.equal(result.effort, expected.effort);
    assert.equal(result.search, "off");
  });
}

for (const code of ["EXECUTION_REVOKED", "DAILY_BUDGET_EXCEEDED", "AUTH_REQUIRED", "MODEL_PRICING_UNAVAILABLE"]) {
  test(`Luna cannot fall back after ${code}`, async () => {
    const route = createBuildDecisionRouter({
      decide: async () => { throw Object.assign(new Error(), { code }); },
      internal: () => assert.fail("Execution must stop"),
    });
    await assert.rejects(route(context), { code });
  });
}
