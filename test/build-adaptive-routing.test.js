import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { z } from "zod";
import { buildRoutingEvaluation } from "../scripts/build-routing-evaluation.js";
import { buildRoutingHoldout } from "../scripts/build-routing-holdout.js";
import { buildRoutingFinalHoldout } from "../scripts/build-routing-final-holdout.js";
import { BUILD_EXECUTION_PROFILES, buildDecisionRequest, createBuildDecisionRouter } from "../src/services/ai/build-decision-router.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { computePayloadFingerprint, createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { GenerateRequestSchema, RefineByIdRequestSchema } from "../src/domain/strategy.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

const input = JSON.stringify({ request: "Change the title Plan to Roadmap." });
const context = { input, stage: "refinement", searchAllowed: true, explicitSearch: false, fallbackSearch: "auto" };
const decision = (profile = "TERRA_NONE", search = "SEARCH_NOT_REQUIRED", confidence = 0.9) => ({
  answers: [
    { type: "choice", name: "execution_profile", choice: profile, confidence,
      probabilities: Object.keys(BUILD_EXECUTION_PROFILES).map((value, index) => ({ value, probability: [0.36, 0.10, 0.09, 0, 0.45, 0, 0, 0][index] })) },
    { type: "choice", name: "web_search", choice: search, confidence: 0.95, probabilities: [] },
  ],
});

test("Luna receives eight valid profiles and a separate search choice in one tool-free call", async () => {
  const route = createBuildDecisionRouter({
    decide: async (request, options) => {
      assert.deepEqual(request, buildDecisionRequest(context));
      assert.deepEqual(Object.keys(request), ["model", "input", "questions"]);
      assert.equal(request.model, "gpt-6-luna");
      assert.deepEqual(request.input.map(message => message.role), ["developer", "user"]);
      assert.equal(request.input[1].content, input);
      assert.deepEqual(request.questions.map(question => [question.name, question.choices.length]), [["execution_profile", 8], ["web_search", 2]]);
      assert.equal(options.maxRetries, 0);
      return decision("SOL_MAX");
    },
    internal: () => assert.fail("Valid Luna decisions must not invoke the internal router"),
  });
  const { model, effort, routerSource } = await route(context);
  assert.deepEqual({ model, effort, routerSource }, { model: "gpt-6.2-sol", effort: "max", routerSource: "luna" });
});

test("soft latency is observational, while a calibrated confidence override preserves Luna provenance", async () => {
  let now = 100;
  const events = [];
  const route = createBuildDecisionRouter({
    now: () => now, softMs: 2, hardMs: 100,
    confidencePolicy: { terraConfidence: 0.4, terraLead: 0.2 },
    decide: async () => { now += 3; return decision("TERRA_NONE", "SEARCH_REQUIRED", 0.25); },
  });
  const result = await route({ ...context, searchAllowed: false }, { report: event => events.push(event) });
  assert.equal(result.routerSource, "luna");
  assert.equal(result.profile, "SOL_MEDIUM");
  assert.equal(result.search, "off");
  assert.deepEqual(result.overrides, ["uncertain_terra", "search_denied"]);
  assert.equal(events[0].softThresholdExceeded, true);
  assert.equal(events[0].hardDeadlineExceeded, false);
  assert.equal(events[0].webSearchConfidence, 0.95);
});

test("hard deadline commits fallback before a late API response or cancellation acknowledgement", async () => {
  /** @type {(value?: unknown) => void} */
  let release;
  /** @type {AbortSignal} */
  let providerSignal;
  const events = [];
  const route = createBuildDecisionRouter({
    hardMs: 25, softMs: 10,
    decide: async (_, { signal }) => { providerSignal = signal; return new Promise(resolve => { release = resolve; }); },
  });
  const result = await route(context, { report: event => events.push(event) });
  assert.equal(providerSignal.aborted, true);
  assert.equal(result.routerSource, "internal");
  assert.equal(result.profile, "SOL_MEDIUM");
  assert.equal(events[0].fallbackReason, "hard_deadline");
  release(decision("SOL_MAX"));
  await delay(0);
  assert.equal(events.filter(event => event.routerSource).length, 1);
  assert.equal(events.some(event => event.lateResponseDiscarded), true);
});

test("provider failures and invalid decisions fall back without a second external call", async t => {
  for (const [reason, provider] of /** @type {const} */ ([
    ["invalid_decision", async () => ({ answers: [] })],
    ["invalid_decision", async () => decision("TERRA_HIGH")],
    ["rate_limited", async () => { throw Object.assign(new Error(), { status: 429 }); }],
    ["network_error", async () => { throw Object.assign(new Error(), { name: "APIConnectionError" }); }],
    ["provider_unavailable", async () => { throw Object.assign(new Error(), { status: 503 }); }],
  ])) {
    await t.test(reason, async () => {
      let calls = 0;
      const events = [];
      const route = createBuildDecisionRouter({ decide: async () => { calls++; return provider(); } });
      const result = await route(context, { report: event => events.push(event) });
      assert.equal(calls, 1);
      assert.equal(result.profile, "SOL_MEDIUM");
      assert.equal(events[0].fallbackReason, reason);
    });
  }
});

test("circuit opens after repeated failures, allows one recovery probe and resumes Luna", async () => {
  let now = 100;
  let calls = 0;
  /** @type {(value?: unknown) => void} */
  let releaseProbe;
  const route = createBuildDecisionRouter({
    now: () => now, failureThreshold: 2, cooldownMs: 25,
    decide: async () => {
      if (++calls <= 2) throw Object.assign(new Error(), { status: 503 });
      if (calls === 3) return new Promise(resolve => { releaseProbe = resolve; });
      return decision("TERRA_LOW");
    },
  });
  assert.equal((await route(context)).routerSource, "internal");
  assert.equal((await route(context)).routerSource, "internal");
  assert.equal((await route(context)).routerSource, "internal");
  now += 26;
  const probe = route(context);
  assert.equal((await route(context)).routerSource, "internal");
  assert.equal(calls, 3);
  releaseProbe(decision());
  assert.equal((await probe).routerSource, "luna");
  assert.equal((await route(context)).profile, "TERRA_LOW");
});

test("cancellation, provider safety and revoked budgets never fall through to execution", async () => {
  const controller = new AbortController();
  /** @type {(value?: unknown) => void} */
  let release;
  const route = createBuildDecisionRouter({
    decide: () => new Promise(resolve => { release = resolve; }), internal: () => assert.fail(),
  });
  const pending = route(context, { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  release(decision());
  for (const code of ["DAILY_BUDGET_EXCEEDED", "EXECUTION_REVOKED", "content_policy_violation"]) {
    const blocked = createBuildDecisionRouter({ decide: async () => { throw Object.assign(new Error(), { code }); } });
    await assert.rejects(blocked(context), { code });
  }
});

test("internal router failure uses prevalidated Sol Medium and honors the request search denial", async () => {
  const route = createBuildDecisionRouter({
    decide: async () => null, internal: () => { throw new Error("internal"); },
  });
  assert.equal((await route({ ...context, searchAllowed: false, explicitSearch: true })).search, "off");
});

function fixture({ profile = "TERRA_NONE", search = "SEARCH_NOT_REQUIRED", brokenSearch = false, flag = true, providerError = undefined, hardMs = undefined, retryOnce = false } = {}) {
  const seen = { decisions: [], execution: [], chunks: [], events: [] };
  const adaptiveRouter = createBuildDecisionRouter({
    ...(hardMs === undefined ? {} : { hardMs }),
    decide: async (request, options) => {
      seen.decisions.push(request);
      if (providerError) return providerError(options);
      return decision(profile, search);
    },
  });
  const responses = () => ({ responses: { create: async params => {
    seen.execution.push(params);
    if (retryOnce && seen.execution.length === 1) throw Object.assign(new Error(), { status: 429 });
    return (async function* () {
      const webSearch = params.tool_choice?.type === "web_search" && !brokenSearch;
      const text = JSON.stringify({ title: "Roadmap" });
      yield { type: "response.output_text.delta", delta: text };
      yield {
        type: "response.completed", response: { status: "completed", output: [
          ...(webSearch ? [{ type: "web_search_call", id: "ws_test", status: "completed" }] : []),
          { type: "message", content: [{ type: "output_text", text, annotations: webSearch ? [
            { type: "url_citation", url: "https://www.iana.org/help/example-domains", title: "Example domains" },
            { type: "url_citation", url: "javascript:unsafe()", title: "Rejected" },
          ] : [] }] },
        ] },
      };
    })();
  } } });
  const build = createBuildOrchestrator({
    responses, adaptiveRouter, adaptiveRoutingEnabled: () => flag,
    onStage: event => seen.events.push(event), logger: () => {},
  });
  const params = {
    schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "build_adaptive_test", input, ownerId: "synthetic-owner", instructions: "Update the plan.",
    onChunk: event => seen.chunks.push(event),
  };
  return { seen, run: overrides => build({ ...params, ...overrides }) };
}

test("Auto uses the selected profile, ignores client effort, and does not search merely because permission is on", async () => {
  const { run, seen } = fixture();
  const result = await run({ refinement: true, fasterThinkingLevel: "xhigh" });
  assert.equal(seen.decisions.length, 1);
  assert.equal(seen.execution.length, 1);
  assert.equal(seen.execution[0].model, "gpt-6.1-terra");
  assert.equal(seen.execution[0].reasoning.effort, "none");
  assert.equal(seen.execution[0].tools, undefined);
  assert.equal(result.orchestration.strategistModel, "gpt-6.1-terra");
});

test("guest Build stays on Terra when Auto selects Sol or uses its default", async () => {
  const ownerId = "guest_build_routing";
  const adaptive = fixture({ profile: "SOL_MAX", search: "SEARCH_REQUIRED" });
  const strategy = await adaptive.run({ ownerId });
  assert.equal(adaptive.seen.decisions.length, 1);
  assert.equal(adaptive.seen.execution[0].model, "gpt-6.1-terra");
  assert.equal(adaptive.seen.execution[0].reasoning.effort, "medium");
  assert.deepEqual(adaptive.seen.execution[0].tool_choice, { type: "web_search" });
  assert.equal(strategy.orchestration.generatorModel, "gpt-6.1-terra");

  const fallback = fixture({ flag: false });
  await fallback.run({ ownerId, assessment: true, estimateOnly: true });
  await fallback.run({ ownerId, assessment: true });
  await fallback.run({ ownerId });
  assert.deepEqual(fallback.seen.execution.map(call => call.model), ["gpt-6.1-terra", "gpt-6.1-terra"]);
  await assert.rejects(fallback.run({ ownerId, buildMode: "astra" }), { code: "ASTRA_AUTH_REQUIRED" });
  assert.equal(fallback.seen.execution.length, 2);
});

test("search is forced only on the execution model, verified and sanitized", async () => {
  const { run, seen } = fixture({ profile: "TERRA_LOW" });
  const result = await run({ searchIntentInput: "Search the web for the official IANA example domains policy." });
  assert.equal(seen.decisions.length, 1);
  assert.equal(seen.execution[0].model, "gpt-6.1-terra");
  assert.equal(seen.execution[0].max_tool_calls, 2);
  assert.deepEqual(seen.execution[0].tool_choice, { type: "web_search" });
  assert.deepEqual(result.orchestration.sources.map(source => source.url), ["https://www.iana.org/help/example-domains"]);
  assert.equal(seen.events.find(event => event.event === "execution_usage").completedSearches, 1);
  const broken = fixture({ search: "SEARCH_REQUIRED", brokenSearch: true });
  await assert.rejects(broken.run(), { code: "AI_INVALID_OUTPUT" });
  assert.equal(broken.seen.chunks.some(event => event.chunk), false);
  assert.equal(broken.seen.execution.length, 1);
});

test("search permission and prohibitions override Luna, and assessment, estimates and rollback make no routing call", async () => {
  const adaptive = fixture({ search: "SEARCH_REQUIRED" });
  await adaptive.run({ webSearch: false });
  await adaptive.run({ searchIntentInput: "Do not search the web. Use the supplied data." });
  await adaptive.run({ assessment: true });
  await adaptive.run({ estimateOnly: true, assessment: true });
  assert.equal(adaptive.seen.decisions.length, 2);
  assert.equal(adaptive.seen.execution.length, 3);
  assert.ok(adaptive.seen.execution.every(call => !call.tools));
  assert.equal(adaptive.seen.execution.at(-1).reasoning.effort, "medium");
  const rollback = fixture({ flag: false });
  await rollback.run({ fasterThinkingLevel: "xhigh" });
  assert.equal(rollback.seen.decisions.length, 0);
  assert.equal(rollback.seen.execution[0].model, "gpt-6.2-sol");
  assert.equal(rollback.seen.execution[0].reasoning.effort, "medium");
});

test("timeout starts only one Build execution even if Luna returns late; execution retry keeps the decision", async () => {
  /** @type {(value?: unknown) => void} */
  let completeDecision;
  const timed = fixture({ hardMs: 20, providerError: () => new Promise(resolve => { completeDecision = resolve; }) });
  await timed.run();
  completeDecision(decision("SOL_MAX"));
  await delay(0);
  assert.equal(timed.seen.execution.length, 1);
  assert.equal(timed.seen.execution[0].tool_choice, "auto");
  assert.equal(timed.seen.execution[0].reasoning.effort, "medium");
  assert.equal(timed.seen.chunks.filter(event => event.finishReason).length, 1);
  const retry = fixture({ profile: "SOL_XHIGH", retryOnce: true });
  await retry.run();
  assert.equal(retry.seen.decisions.length, 1);
  assert.deepEqual(retry.seen.execution.map(call => [call.model, call.reasoning.effort]), [
    ["gpt-6.2-sol", "xhigh"], ["gpt-6.2-sol", "xhigh"],
  ]);
});

test("validated permission is fingerprinted and the evaluation covers 120 cases without overlapping splits", () => {
  const request = { brief: "Prepare a launch strategy", idempotencyKey: "test-key-1234" };
  assert.equal(GenerateRequestSchema.safeParse({ ...request, webSearch: "false" }).success, false);
  assert.equal(GenerateRequestSchema.safeParse({ ...request, model: "gpt-6-luna" }).success, false);
  assert.equal(RefineByIdRequestSchema.safeParse({ action: "shorten", webSearch: false }).success, true);
  assert.notEqual(computePayloadFingerprint("generate", request), computePayloadFingerprint("generate", { ...request, webSearch: false }));
  assert.equal(buildRoutingEvaluation.length, 120);
  assert.equal(buildRoutingHoldout.length, 200);
  assert.equal(new Set(buildRoutingHoldout.map(row => row.id)).size, 200);
  const earlierInputs = new Set(buildRoutingEvaluation.map(row => row.input));
  assert.ok(buildRoutingHoldout.every(row => !earlierInputs.has(row.input)));
  assert.equal(buildRoutingFinalHoldout.length, 200);
  assert.equal(new Set(buildRoutingFinalHoldout.map(row => row.id)).size, 200);
  const observedInputs = new Set([...buildRoutingEvaluation, ...buildRoutingHoldout].map(row => row.input));
  assert.ok(buildRoutingFinalHoldout.every(row => !observedInputs.has(row.input)));
  const families = Map.groupBy(buildRoutingEvaluation, row => row.family);
  assert.ok([...families.values()].every(rows => new Set(rows.map(row => row.split)).size === 1));
});

test("Build SSE and JSON replay share one protected routing call, execution, and archive entry", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "helmer-adaptive-build-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const user = { id: randomUUID(), status: "active", authVersion: 1, privacyEpoch: 0, emailVerifiedAt: "now", settings: { modelImprovement: false } };
  const policy = new AiPolicy({ env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));
  const reserve = t.mock.method(policy, "reserveProvider");
  const decisions = wrapProvider({ decide: async () => ({
    ...decision("SOL_MEDIUM", "SEARCH_REQUIRED"),
    usage: { input_tokens: 100, output_tokens: 0, input_tokens_details: { cached_tokens: 20, cache_write_tokens: 30 } },
  }) }, "openai-decisions");
  const executions = [];
  const openai = wrapProvider({ responses: { create: async params => {
    executions.push(params);
    const text = JSON.stringify(strategyFixture());
    return (async function* () {
      yield { type: "response.output_text.delta", delta: text };
      yield {
        type: "response.completed", response: { status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text }] }],
          usage: { input_tokens: 100, output_tokens: 80 },
        },
      };
    })();
  } } }, "openai");
  const buildOrchestrator = createBuildOrchestrator({
    responses: () => openai, adaptiveRouter: createBuildDecisionRouter({ decide: decisions.decide }),
    adaptiveRoutingEnabled: () => true,
  });
  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.ownerId = user.id;
    req.user = user;
    req.auth = { user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async () => user }).middleware(), policy.middleware());
  app.use("/api/strategy", createStrategyRouter(repository, null, { buildOrchestrator }));
  app.use(strategyErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const request = { brief: "Prepare a synthetic strategy for the software launch", idempotencyKey: randomUUID(), webSearch: false };
  const post = (endpoint, body) => fetch(`http://127.0.0.1:${server.address().port}/api/strategy/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": request.idempotencyKey },
    body: JSON.stringify(body),
  });
  const stream = await post("generate-stream", request);
  assert.equal(stream.status, 200);
  const events = (await stream.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  const terminal = events.filter(event => event.done);
  assert.equal(terminal.length, 1);
  assert.ok(terminal[0].savedId);
  const replay = await post("generate", request);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).savedId, terminal[0].savedId);
  const changed = await post("generate", { ...request, webSearch: true });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, "IDEMPOTENCY_CONFLICT");
  assert.equal(executions.length, 1);
  assert.equal(executions[0].tools, undefined);
  assert.equal((await repository.list(user.id)).length, 1);
  assert.deepEqual(reserve.mock.calls.map(call => [
    call.arguments[1].model, call.arguments[2]?.openAIDecisions ?? false,
  ]), [["gpt-6-luna", true], ["gpt-6.2-sol", false]]);
});
