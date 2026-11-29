import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { createAskResponsesService } from "../src/services/ai/ask-responses.js";
import { OPENAI_STANDARD_PRICING } from "../src/services/ai/responses-config.js";
import { ASK_INSTRUCTIONS, buildGuestMessageLimitInstructions } from "../src/services/ai/prompts.js";
import { applyPaidApiTestCharge } from "../src/services/security/paid-api-tests.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { resolveEffectiveModelPricing } from "../src/services/security/ai-policy.js";
import { markProviderCostMilestone } from "../src/services/telemetry/provider-cost.js";
import { calculateEstimatedCost } from "../src/services/telemetry/pricing.js";

test("provider attempts report metered cache, reasoning, and billable search once, without request content", async t => {
  const events = [];
  const recorded = [];
  const release = Object.assign(async () => {}, { recordUsage: async usage => recorded.push(usage) });
  configureProviderPolicy({ assertEnabled: async () => {}, reserveProvider: async () => release });
  t.after(() => configureProviderPolicy(undefined));
  let calls = 0;
  const client = wrapProvider({ responses: { async create() {
    calls++;
    if (calls === 1) throw Object.assign(new Error("sensitive error payload"), { status: 503 });
    return (async function* () {
      yield { type: "response.created", response: { status: "in_progress" } };
      yield { type: "response.web_search_call.in_progress", item_id: "ws_search" };
      yield { type: "response.web_search_call.completed", item_id: "ws_search" };
      yield { type: "response.completed", response: {
        status: "completed",
        usage: {
          input_tokens: 1_200, output_tokens: 200, output_tokens_details: { reasoning_tokens: 150 },
          input_tokens_details: { cached_tokens: 800, cache_write_tokens: 200 },
        },
        output: [
          { type: "web_search_call", id: "ws_search", status: "completed", action: { type: "search" } },
          { type: "web_search_call", id: "ws_page", status: "completed", action: { type: "open_page" } },
        ],
      } };
    })();
  } } }, "openai", { costLog: event => events.push(event) });
  const context = { ownerId: "customer@example.com", route: "/api/ask" };
  const params = { model: "gpt-6.1-terra", input: "private query text", tools: [{ type: "web_search" }], reasoning: { effort: "low" } };
  await executionContext.run(context, async () => {
    await assert.rejects(client.responses.create(params, { helmerStage: "answer", helmerAttempt: 1 }));
    for await (const event of await client.responses.create(params, { helmerStage: "answer", helmerAttempt: 2 })) {
      if (event.type === "response.completed") markProviderCostMilestone(context, "ai_first_user_output");
    }
    markProviderCostMilestone(context, "ai_result_committed");
  });
  const [failed, complete] = events.filter(event => event.event === "ai_provider_terminal");
  assert.equal(failed.usageStatus, "unavailable");
  assert.equal(failed.status, "failed");
  assert.equal(failed.estimatedUsdMicros, null);
  assert.equal(complete.retryCount, 1);
  assert.equal(complete.effort, "low");
  assert.equal(complete.estimatedUsdMicros, 11_490);
  assert.equal(complete.searchCalls, 1);
  assert.equal(complete.estimatedWebSearchUsdMicros, 10_000);
  assert.equal(complete.webToolCalls, 2);
  assert.equal(complete.reasoningTokens, 150);
  assert.equal(complete.outputTokens, 200);
  assert.equal(complete.cachedInputTokens, 800);
  assert.equal(complete.cacheWriteTokens, 200);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].searchCalls, 1);
  assert.equal(new Set(events.map(event => event.operationId)).size, 1);
  assert.equal(events.filter(event => event.event === "ai_provider_first_event").length, 1);
  assert.doesNotMatch(JSON.stringify(events), /customer@|private query|sensitive error|ws_search/);
});

test("Luna runtime and summary list rates agree and reasoning stays within output", () => {
  assert.equal(resolveEffectiveModelPricing("gpt-6-luna", {}).input, OPENAI_STANDARD_PRICING["gpt-6-luna"].input);
  const cost = calculateEstimatedCost("gpt-6-luna", 1_000, 200, { cachedInputTokens: 500, cacheWriteTokens: 100, reasoningTokens: 150 });
  assert.equal(cost.costUsd, 0.000158);
  assert.equal(cost.totalTokens, 1_200);
});

test("the regular test runner rejects real transports even with opt-in and permits injected providers", async t => {
  process.argv.push("--allow-paid-api-tests");
  t.after(() => process.argv.pop());
  t.mock.method(console, "info", () => {});
  const previous = process.env.ALLOW_PAID_API_TESTS;
  process.env.ALLOW_PAID_API_TESTS = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.ALLOW_PAID_API_TESTS;
    else process.env.ALLOW_PAID_API_TESTS = previous;
  });
  const original = async () => "fixture";
  const real = wrapProvider({ responses: { create: original } }, "openai", { realTransport: true });
  await assert.rejects(real.responses.create({}), { code: "PAID_API_TESTS_DISABLED" });
  const stub = wrapProvider({ responses: { create: original } }, "openai");
  assert.equal(await stub.responses.create({}), "fixture");
  if (process.execArgv.some(arg => arg.includes("block-external-test-network"))) {
    assert.throws(() => net.connect(443, "192.0.2.1"), { code: "TEST_NETWORK_BLOCKED" });
  }
});

test("Ask keeps guest counts at the end of instructions and deduplicates identical citation context", async () => {
  const requests = [];
  const service = createAskResponsesService({ getClient: () => ({ responses: { async create(params) {
    requests.push(params);
    return (async function* () {
      yield { type: "response.completed", response: {
        status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Answer" }] }],
      } };
    })();
  } } }) });
  const citation = { web: { uri: "https://example.test/reference", title: "Reference" } };
  const prior = { role: "assistant", content: "Previously sourced.", webSearch: { provider: "openai" },
    groundingMetadata: { groundingChunks: [citation] } };
  for (const count of [3, 2]) {
    await service({ instructions: ASK_INSTRUCTIONS, guestInstructions: buildGuestMessageLimitInstructions(count),
      messages: [{ role: "user", content: "Initial topic" }, prior, prior, { role: "user", content: "Follow-up" }] });
  }
  const fixed = value => value.instructions.slice(0, value.instructions.indexOf("### İSTİFADƏÇİ"));
  assert.equal(fixed(requests[0]), fixed(requests[1]));
  assert.match(requests[1].instructions, /remaining_messages\} = 2/);
  assert.equal(requests[0].input.at(-1).content[0].text.match(/example\.test/g).length, 1);
  assert.equal(requests[0].input.at(-1).content.at(-1).text, "Follow-up");
});

test("paid test budget counts each parallel reservation and closes the run at any exceeded limit", async () => {
  for (const [limits, charge] of [
    [[3, 1_000, 200], [1, 101, 101]],
    [[3, 1_000, 200], [1, 501, 1]],
    [[1, 1_000, 200], [1, 1, 1]],
  ]) {
    const state = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
    const reserves = await Promise.allSettled([0, 1, 2].map(() => Promise.resolve().then(() => {
      applyPaidApiTestCharge(state, limits, charge);
    })));
    assert.equal(reserves[0].status, "fulfilled");
    assert.equal(reserves[1].reason.code, "PAID_API_TEST_BUDGET_EXCEEDED");
    assert.equal(reserves[2].reason.code, "PAID_API_TEST_RUN_STOPPED");
    assert.deepEqual(Array.from(state.slice(1, 4)), charge);
  }
});

test("parallel benchmark workers cannot exceed a shared transport budget", async () => {
  const { Worker } = await import("node:worker_threads");
  const budget = new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT);
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./helpers/paid-budget-worker.js", import.meta.url), { workerData: { budget } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => { if (code) reject(new Error(`Fixture worker failed with status ${code}`)); });
  })));
  assert.equal(outcomes.filter(outcome => outcome === "reserved").length, 2);
  assert.deepEqual(new Set(outcomes), new Set(["reserved", "PAID_API_TEST_BUDGET_EXCEEDED", "PAID_API_TEST_RUN_STOPPED"]));
});

test("the SDK façade does not expose unguarded HTTP or streaming helpers", async t => {
  const { getOpenAIClient } = await import("../src/services/ai/client.js");
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-only";
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  const client = getOpenAIClient();
  assert.equal(client.post, undefined);
  assert.equal(client.responses.stream, undefined);
  assert.equal(client.chat.completions.parse, undefined);
  await assert.rejects(client.responses.create({ model: "gpt-6.1-terra" }), { code: "PAID_API_TESTS_DISABLED" });
});
