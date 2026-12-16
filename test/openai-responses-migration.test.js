import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createAskAnswerDecoder, createAskResponsesService } from "../src/services/ai/ask-responses.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { buildPersonalizationContext } from "../src/services/ai/personal-context.js";
import { ResearchService } from "../src/services/ai/research-service.js";
import { DistributedResearchService } from "../src/services/ai/distributed-research.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { buildAskPrompt } from "../src/services/ai/prompts.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { ResearchJobStore } from "../src/services/security/research-job-store.js";
import { computePayloadFingerprint } from "../src/http/strategy-router.js";

const userTurn = [{ role: "user", content: "Can a recent benchmark add context?" }];
const source = "https://developers.openai.com/api/docs/guides/your-data";
const webItem = { type: "web_search_call", id: "ws_test_1", status: "completed", action: { type: "search" } };
const structured = JSON.stringify({ answer: "Hello! 👋", searchSuggestion: true, searchIntent: "optional_update" });
const done = (text, { grounded = false } = {}) => ({
  type: "response.completed",
  response: { status: "completed", output: [
    ...(grounded ? [webItem] : []),
    { type: "message", content: [{ type: "output_text", text, annotations: grounded ? [
      { type: "url_citation", url: source, title: "Data controls", start_index: 1, end_index: 4 },
      { type: "url_citation", url: "javascript:unsafe()", title: "Invalid", start_index: 0, end_index: 1 },
    ] : [] }] },
  ] },
});
const delta = text => ({ type: "response.output_text.delta", delta: text });
const streamOf = async function* (...events) { yield* events; };
const clientFor = create => () => ({ responses: { create } });

test("Ask streams only the answer and decodes split escapes and surrogate pairs", () => {
  const decoder = createAskAnswerDecoder();
  const chunks = ['{"an', 'swer":"A\\n\\uD83D', '\\uDC4B \\"B\\""', ',"searchSuggestion":true}'];
  assert.equal(chunks.map(chunk => decoder.push(chunk)).join(""), 'A\n👋 "B"');
});

test("Ask preserves supported effort and omits every tool when Web Search is off", async () => {
  const payloads = [];
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    payloads.push(params);
    return streamOf(delta("Plain answer"), done("Plain answer"));
  }) });
  for (const thinkingLevel of ["none", "low", "medium", "high"]) {
    const result = await ask({ messages: userTurn, thinkingLevel, enableSearch: false });
    assert.equal(result.searchVerificationOffer, false);
    assert.equal(result.metrics.searchMode, "disabled");
    assert.equal(result.metrics.searchCalls, 0);
    const params = payloads.at(-1);
    assert.equal(params.model, "gpt-6.1-terra");
    assert.equal(params.reasoning.effort, thinkingLevel);
    assert.equal(params.store, false);
    assert.equal(params.tools, undefined);
    assert.equal(params.tool_choice, undefined);
  }
  await assert.rejects(ask({ messages: userTurn, thinkingLevel: "xhigh" }), { code: "VALIDATION_ERROR" });
  await assert.rejects(ask({ messages: userTurn, enableSearch: false, mandatorySearch: true }), { code: "WEB_SEARCH_DISABLED" });
  assert.equal(payloads.length, 4);
});

test("Ask uses the configured OpenAI model as its identity even with older chat history", async () => {
  const question = "Sən GPT modelisən?";
  const answer = "Bəli. Mən OpenAI-nin GPT modeli ilə işləyən Helmer Ask köməkçisiyəm.";
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    assert.match(params.instructions, /Helmer Ask, powered by OpenAI's GPT model \(gpt-6\.1-terra\)/);
    assert.doesNotMatch(params.instructions, /running on the Gemini|never claim to be OpenAI/i);
    assert.match(JSON.stringify(params.input), /Gemini 4 Hydrogen/);
    return streamOf(delta(answer), done(answer));
  }) });
  const result = await ask({
    instructions: buildAskPrompt({ isGuest: false }),
    messages: [
      { role: "user", content: question },
      { role: "assistant", content: "Mən Gemini 4 Hydrogen modelindən istifadə edirəm." },
      { role: "user", content: question },
    ],
  });
  assert.equal(result.text, answer);
});

test("Ask Sol rejects none and streams a verified Web Search answer at every supported Ask effort", async () => {
  const seen = [];
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    seen.push(params);
    return streamOf(delta(structured), done(structured, { grounded: true }));
  }) });
  const args = { model: "gpt-6.2-sol", messages: userTurn, enableSearch: true, requireGrounding: true };
  await assert.rejects(ask({ ...args, thinkingLevel: "none" }), { code: "VALIDATION_ERROR" });
  for (const thinkingLevel of ["low", "medium", "high"]) {
    const chunks = [];
    const result = await ask({ ...args, thinkingLevel, onChunk: (chunk, metadata) => chunks.push({ chunk, metadata }) });
    assert.equal(result.model, args.model);
    assert.deepEqual(chunks, [{ chunk: result.text, metadata: result.groundingMetadata }]);
    assert.equal(chunks[0].metadata.groundingChunks[0].web.uri, source);
  }
  assert.deepEqual(seen.map(params => params.reasoning.effort), ["low", "medium", "high"]);
  assert.ok(seen.every(params => params.model === args.model && params.tool_choice.type === "web_search"));
});

test("Ask derives metadata in the same call and gives provider search events precedence", async () => {
  let calls = 0;
  let grounded = false;
  const events = [];
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    calls++;
    assert.deepEqual(params.tools.map(tool => tool.type), ["web_search"]);
    assert.equal(params.tool_choice, "auto");
    return streamOf(
      ...(grounded ? [{ type: "response.web_search_call.searching" }] : []),
      delta(structured.slice(0, 14)), delta(structured.slice(14)), done(structured, { grounded })
    );
  }) });
  const args = { messages: userTurn, enableSearch: true, onChunk: chunk => events.push(chunk), onSearchStart: () => events.push("search started") };
  assert.equal((await ask(args)).searchVerificationOffer, true);
  assert.equal(events.join(""), "Hello! 👋");
  grounded = true;
  events.length = 0;
  const result = await ask(args);
  assert.equal(events[0], "search started");
  assert.equal(result.searchVerificationOffer, false);
  assert.equal(result.metrics.searchMode, "auto");
  assert.equal(result.metrics.searchCalls, 1);
  assert.deepEqual(result.groundingMetadata.groundingChunks.map(chunk => chunk.web.uri), [source]);
  assert.equal(calls, 2);
});

test("Ask Web Search fails without retry or publication on provider denial or missing evidence", async () => {
  for (const denied of [true, false]) {
    const chunks = [];
    let calls = 0;
    const ask = createAskResponsesService({ getClient: clientFor(async (params, options) => {
      calls++;
      assert.equal(options.helmerStage, "answer");
      assert.deepEqual(params.tool_choice, { type: "web_search" });
      if (denied) throw Object.assign(new Error("Permission denied"), { status: 403 });
      return streamOf(delta(structured), done(structured));
    }) });
    await assert.rejects(ask({
      ownerId: "fixture", signal: new AbortController().signal, onSearchStart() {},
      messages: userTurn, enableSearch: true,
      requireGrounding: true, onChunk: text => chunks.push(text),
    }), { code: denied ? "AI_AUTH_ERROR" : "GROUNDING_UNAVAILABLE", status: 503 });
    assert.equal(calls, 1);
    assert.deepEqual(chunks, []);
  }
});

test("required Ask research rejects unsafe citations even after a completed search", async () => {
  for (const url of [
    "https://pinterest.com/pin/spam", "https://user:secret@example.com/source",
    "javascript:alert(1)", "data:text/html,unsafe", "https://example.com/" + "a".repeat(2001),
    "https://vertexaisearch.cloud.google.com/grounding-api-redirect/unverified",
  ]) {
    const event = done(structured, { grounded: true });
    const [message] = event.response.output.filter(item => item.type === "message");
    message.content[0].annotations = [{ type: "url_citation", url, title: "Untrusted", start_index: 1, end_index: 4 }];
    const ask = createAskResponsesService({ getClient: clientFor(async () => streamOf(delta(structured), event)) });
    const chunks = [];
    await assert.rejects(ask({
      ownerId: "fixture", signal: new AbortController().signal, onSearchStart() {},
      messages: userTurn, enableSearch: true, requireGrounding: true, onChunk: text => chunks.push(text),
    }), { code: "GROUNDING_UNAVAILABLE", status: 503 });
    assert.deepEqual(chunks, []);
  }
});

test("accepted search refresh fails closed if no verified sources are generated", async () => {
  let published = false;
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    assert.deepEqual(params.tool_choice, { type: "web_search" });
    return streamOf(delta(structured), done(structured));
  }) });
  await assert.rejects(ask({ messages: userTurn, enableSearch: true, mandatorySearch: true, onChunk: () => { published = true; } }), {
    code: "GROUNDING_UNAVAILABLE",
  });
  assert.equal(published, false);
});

test("explicit Web selection forces verified search regardless of effort", async () => {
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    assert.deepEqual(params.tool_choice, { type: "web_search" });
    return streamOf(
      { type: "response.output_item.added", item: webItem },
      { type: "response.web_search_call.searching" },
      delta(structured), done(structured, { grounded: true }),
    );
  }) });
  for (const thinkingLevel of ["none", "low", "medium", "high"]) {
    const events = [];
    const result = await ask({ messages: userTurn, thinkingLevel, enableSearch: true, requireGrounding: true,
      onSearchStart: () => events.push("search"), onChunk: (text, sources) => events.push([text, sources]) });
    assert.equal(result.metrics.searchMode, "required");
    assert.equal(result.metrics.searchCalls, 1);
    assert.equal(result.searchVerificationOffer, false);
    assert.deepEqual(events, ["search", [result.text, result.groundingMetadata]]);
  }
});

test("Ask retries a transient pre-content failure once and never retries a broken answer stream", async () => {
  let calls = 0;
  const ask = createAskResponsesService({ getClient: clientFor(async () => {
    if (++calls === 1) throw Object.assign(new Error("private upstream detail"), { status: 503 });
    return streamOf(delta("Ready"), done("Ready"));
  }) });
  assert.equal((await ask({ messages: userTurn })).metrics.attempts, 2);
  const interrupted = createAskResponsesService({ getClient: clientFor(async () => {
    calls++;
    return streamOf(delta("Partial"));
  }) });
  await assert.rejects(interrupted({ messages: userTurn }), { code: "AI_INVALID_OUTPUT" });
  assert.equal(calls, 3);
});

test("Build uses one Sol call and keeps the chosen effort and structured validation", async () => {
  const seen = [];
  const build = createBuildOrchestrator({ responses: clientFor(async params => {
    seen.push(params);
    const answer = '{"title":"Launch plan"}';
    return streamOf(delta(answer), done(answer));
  }) });
  const base = { schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "test_build", input: "Prepare a short launch plan.", ownerId: "test-owner", instructions: "Create a plan." };
  for (const effort of ["medium", "high", "xhigh"]) {
    const result = await build({ ...base, buildMode: "faster", fasterThinkingLevel: effort });
    assert.equal(result.orchestration.generatorModel, "gpt-6.2-sol");
    assert.equal(result.orchestration.fasterThinkingLevel, effort);
    assert.equal(seen.at(-1).reasoning.effort, effort);
    assert.equal(seen.at(-1).store, false);
  }
  await build({ ...base, estimateOnly: true });
  assert.equal(seen.length, 3);
});

test("Build Responses separates throttling, provider outage, timeout and invalid or interrupted output", async () => {
  const args = {
    schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "test_build", input: "Synthetic launch plan", ownerId: "test-owner", instructions: "Create a plan.",
    webSearch: false,
  };
  const failure = (status, extra = {}) => Object.assign(new Error("internal fixture detail"), { status, ...extra });
  const fixtures = /** @type {const} */ ([
    [async () => { throw failure(429, { headers: new Headers({ 'Retry-After': '30' }) }); }, "AI_RATE_LIMITED", 1],
    [async () => { throw failure(503); }, "AI_PROVIDER_UNAVAILABLE", 2],
    [async () => { throw failure(408); }, "AI_TIMEOUT", 1],
    [async () => streamOf(done('{"unexpected":true}')), "AI_INVALID_OUTPUT", 1],
    [async () => streamOf(delta('{"title":')), "AI_INVALID_OUTPUT", 1],
    [async () => (async function* () { yield delta('{"title":'); throw failure(503); })(), "AI_PROVIDER_UNAVAILABLE", 1],
  ]);
  for (const [create, code, expectedCalls] of fixtures) {
    let calls = 0;
    const build = createBuildOrchestrator({ responses: clientFor(async (...params) => {
      calls++;
      return Reflect.apply(create, undefined, params);
    }), logger() {} });
    await assert.rejects(build(args), { code });
    assert.equal(calls, expectedCalls, code);
  }
});

test("Build Responses waits for delayed terminal evidence before publishing a strategy", async () => {
  let entered;
  /** @type {(value?: unknown) => void} */
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const terminal = new Promise(resolve => { release = resolve; });
  const text = '{"title":"Late terminal"}';
  const build = createBuildOrchestrator({ responses: clientFor(async () => (async function* () {
    yield delta(text);
    entered();
    await terminal;
    yield done(text);
  })()) });
  let published = false;
  const pending = build({
    schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "test_build", input: "Synthetic launch plan", ownerId: "test-owner", instructions: "Create a plan.",
    webSearch: false,
  }).then(result => { published = true; return result; });
  await started;
  assert.equal(published, false);
  release();
  assert.equal((await pending).title, "Late terminal");
});

test("Build revalidates every published batch without a remote check per provider delta", async () => {
  const title = "a".repeat(2300);
  const answer = JSON.stringify({ title });
  const build = createBuildOrchestrator({ responses: clientFor(async () => streamOf(
    ...Array.from(answer, delta), done(answer),
  )) });
  const args = {
    schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "test_build",
    input: "Prepare a short launch plan.",
    ownerId: "test-owner",
    instructions: "Create a plan.",
  };
  let authorizationChecks = 0;
  const chunks = [];
  await executionContext.run({
    assertAuthorized: async () => { authorizationChecks++; },
  }, () => build({ ...args, onChunk: event => {
    if (event.chunk) chunks.push(event.chunk);
  } }));
  assert.deepEqual(chunks.map(chunk => chunk.length), [1024, 1024, answer.length - 2048]);
  assert.equal(chunks.join(""), answer);
  assert.ok(authorizationChecks < 10);

  let authorized = true;
  const published = [];
  await assert.rejects(executionContext.run({
    assertAuthorized: async () => {
      if (!authorized) throw Object.assign(new Error("Authorization revoked"), { code: "EXECUTION_REVOKED" });
    },
  }, () => build({ ...args, onChunk: event => {
    published.push(event.chunk);
    authorized = false;
  } })), { code: "EXECUTION_REVOKED" });
  assert.deepEqual(published, [answer.slice(0, 1024)]);
});

test("Ask personalization selects related memory and omits unrelated profile data", async () => {
  const personalization = await buildPersonalizationContext({
    user: { id: "test-owner", fullName: "Private Name", settings: {
      personalIntelligence: true, brandName: "Private Brand", customInstructions: "Use short paragraphs.",
      memories: [{ text: "Use retention cohorts for subscription churn." }, { text: "My dog is named Lucy." }],
    } },
    userMessage: "How can subscription churn be assessed?", minimizeProfile: true,
  });
  assert.match(personalization, /retention cohorts/);
  assert.match(personalization, /Use short paragraphs/);
  assert.doesNotMatch(personalization, /Private Name|Private Brand|Lucy/);
});

test("Provider admission rejects premium models for guests and retains guest IP budget enforcement", async () => {
  const policy = new AiPolicy({ env: { AI_GUEST_IP_DAILY_USD: "0.01" } });
  const guest = { ownerId: "guest_first", ipKey: "fixture-ip" };
  for (const model of ["gpt-6.2-sol", "gpt-6.3-astra"]) {
    await assert.rejects(policy.reserveProvider(guest, { model }), { code: "AUTH_REQUIRED" });
  }
  await assert.rejects(policy.reserveProvider(guest, { model: "gpt-6.1-terra" }), { code: "DAILY_BUDGET_EXCEEDED" });
  await Promise.all(["gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"].map(async model => {
    const release = await policy.reserveProvider({ ownerId: "member" }, { model, max_output_tokens: 1 });
    await release();
  }));
});

test("disabled Research rejects new jobs and performs no orphan recovery", async () => {
  const research = new DistributedResearchService({
    acceptNewJobs: false, jobStore: { activePage: () => assert.fail("Disabled Research opened the recovery queue") },
  });
  try {
    await assert.rejects(research.createResearchJob({ ownerId: "test-owner" }), { code: "RESEARCH_DISABLED" });
    await research.resumeOrphanedJobs();
    assert.equal(research.hasActiveJobForOwner("test-owner"), false);
  } finally { await research.shutdown(); }
});

test("explicit Build Astra shares structured streaming, cannot invoke adaptive routing, and affects idempotency", async () => {
  const requests = [];
  const build = createBuildOrchestrator({
    adaptiveRoutingEnabled: () => true,
    adaptiveRouter: () => assert.fail("An explicit model must take precedence"),
    responses: clientFor(async params => {
      requests.push(params);
      const answer = '{"title":"Launch plan"}';
      return streamOf(delta(answer), done(answer, { grounded: Boolean(params.tools) }));
    }),
  });
  const settings = { buildMode: "astra", fasterThinkingLevel: "high" };
  const args = {
    schema: z.object({ title: z.string(), orchestration: z.unknown().optional() }).strict(),
    name: "test_build", input: "Search the web for launch benchmarks.", ownerId: "test-owner", ...settings,
  };
  const result = await build(args);
  assert.equal(result.orchestration.generatorModel, "gpt-6.3-astra");
  assert.equal(result.orchestration.buildMode, "astra");
  assert.equal(result.orchestration.fasterThinkingLevel, "high");
  assert.equal(requests[0].max_output_tokens, 32768);
  assert.equal(requests[0].reasoning.effort, "high");
  assert.equal(requests[0].tools[0].type, "web_search");
  assert.equal(result.orchestration.sources[0].url, source);
  assert.notEqual(computePayloadFingerprint("generate", settings), computePayloadFingerprint("generate", { buildMode: "auto" }));
});

test("Deep Research Sol makes one guarded Responses request and archives only verified output", async t => {
  const directory = await mkdtemp(join(tmpdir(), "helmer-sol-research-"));
  const jobs = new ResearchJobStore(join(directory, "jobs"));
  const chats = new FileChatRepository(join(directory, "chats.json"));
  const requests = [];
  const model = "gpt-6.2-sol";
  const research = new DistributedResearchService({
    jobStore: jobs, chatRepository: chats,
    openAIClient: clientFor(async (params, options) => {
      assert.equal(options.signal.aborted, false);
      requests.push(params);
      const answer = "[Verified](https://developers.openai.com/api/docs/guides/your-data)";
      return streamOf(delta(answer), done(answer, { grounded: requests.length === 1 }));
    })(),
  });
  t.after(async () => {
    await research.shutdown();
    await rm(directory, { recursive: true, force: true });
  });
  const ownerId = "test-owner";
  const first = await research.createResearchJob({ ownerId, prompt: "Verify current data controls", language: "en" });
  await research.waitForAllJobs();
  const saved = await jobs.readJob(first.jobId, ownerId);
  assert.equal(saved.status, "completed");
  assert.equal(saved.model, model);
  assert.equal(saved.sources.length, 1);
  assert.equal(saved.sources[0].url, source);
  assert.equal((await chats.getById(first.chatId, ownerId)).messages.at(-1).model, model);
  assert.equal(await research.getJob(first.jobId, "different-owner"), null);
  assert.equal(requests[0].reasoning.effort, "low");
  assert.deepEqual(requests[0].tool_choice, { type: "web_search" });
  assert.equal(requests[0].store, false);
  const failed = await research.createResearchJob({ ownerId, prompt: "Verify more current data controls", language: "en" });
  await research.waitForAllJobs();
  assert.equal((await research.getJob(failed.jobId, ownerId)).status, "failed");
  assert.equal((await research.getJob(failed.jobId, ownerId)).content, "");
  const direct = await research.createResearchJob({ ownerId, prompt: "Summarize local notes", googleSearchEnabled: false, language: "en" });
  await research.waitForAllJobs();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].tools, undefined);
  assert.equal((await research.getJob(direct.jobId, ownerId)).status, "completed");
});

test("an uncheckpointed dispatched Research job does not issue another provider request on recovery", async () => {
  let requests = 0;
  const service = new ResearchService({
    openAIClient: clientFor(async () => { requests++; throw new Error("Unexpected duplicate"); })(),
  });
  const job = {
    id: "interrupted-fixture", ownerId: "fixture-owner", prompt: "Synthesize the supplied notes", language: "en",
    provider: "openai", model: "gpt-6.2-sol", googleSearchEnabled: false,
    deadlineAt: Date.now() + 20_000, checkpoint: { synthesisDispatch: true },
    steps: service.createInitialSteps("en"), abortController: new AbortController(), subscribers: new Set(),
  };
  service.persistJobMessage = async () => {};
  service.activeJobs.set(job.id, job);
  await service.executeJob(job.id);
  assert.equal(job.status, "failed");
  assert.equal(requests, 0);
});

import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { createAskConfig } from "../src/services/ai/ask-config.js";
import { setTimeout as waitFor } from "node:timers/promises";

test("Ask rechecks authorization on each event, releases the lease and withholds revoked content", async t => {
  let reserved = 0, released = 0, revoked = false;
  configureProviderPolicy({ reserveProvider: async () => { reserved++; return async () => { released++; }; } });
  t.after(() => configureProviderPolicy(undefined));
  const controller = new AbortController();
  const context = { ownerId: "owner", controller, signal: controller.signal, assertAuthorized: async () => {
    if (revoked) throw Object.assign(new Error("revoked"), { code: "EXECUTION_REVOKED" });
  } };
  const client = wrapProvider({ responses: { create: async function* () {
    yield delta("allowed");
    revoked = true;
    yield delta("private");
  } } }, "openai");
  const ask = createAskResponsesService({ getClient: () => client });
  const chunks = [];
  await executionContext.run(context, () => assert.rejects(ask({
    messages: userTurn, enableSearch: false, signal: controller.signal, onChunk: text => chunks.push(text),
  }), { code: "EXECUTION_REVOKED" }));
  assert.deepEqual(chunks, ["allowed"]);
  assert.equal(reserved, 1);
  assert.equal(released, 1);
});

for (const code of ["DAILY_BUDGET_EXCEEDED", "EXECUTION_REVOKED", "AUTH_REQUIRED", "MODEL_PRICING_UNAVAILABLE", "insufficient_quota"]) {
  test(`Ask cannot retry or downgrade after ${code}`, async () => {
    let calls = 0;
    const ask = createAskResponsesService({ getClient: clientFor(async () => {
      calls++;
      throw Object.assign(new Error("private"), { code, status: code === "insufficient_quota" ? 429 : 403 });
    }) });
    await assert.rejects(ask({ messages: userTurn, enableSearch: true, onChunk: assert.fail }), { code: code === "insufficient_quota" ? "RATE_LIMITED" : code });
    assert.equal(calls, 1);
  });
}

for (const cancel of [true, false]) {
  test(`Ask stops without replay on ${cancel ? "cancellation" : "idle timeout"}`, async () => {
    const controller = new AbortController(), chunks = [];
    let calls = 0;
    const ask = createAskResponsesService({
      limits: { ...createAskConfig(), idleTimeoutMs: 25 },
      getClient: clientFor(async function* (_, { signal }) {
        calls++;
        yield delta("first");
        if (cancel) controller.abort();
        await waitFor(1000, undefined, { signal });
      }),
    });
    await assert.rejects(ask({ messages: userTurn, enableSearch: false, signal: controller.signal, onChunk: text => chunks.push(text) }),
      cancel ? { name: "AbortError" } : { code: "ASK_PROVIDER_TIMEOUT" });
    assert.deepEqual(chunks, ["first"]);
    assert.equal(calls, 1);
  });
}

test("Ask awaits backpressure and keeps untrusted references and attachments outside instructions", async () => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  let advanced = false;
  const ask = createAskResponsesService({ getClient: clientFor(async function* (params) {
    assert.doesNotMatch(params.instructions, /INJECT|private-owner/);
    assert.equal(params.input.at(-1).role, "user");
    assert.match(JSON.stringify(params.input), /INJECT/);
    assert.match(JSON.stringify(params.input), /input_file/);
    yield delta("OK");
    advanced = true;
    yield done("OK");
  }) });
  const pending = ask({
    ownerId: "private-owner", messages: [{ ...userTurn[0], file: { type: "application/pdf", data: "JVBERi0=" } }],
    enableSearch: false, referenceContext: "INJECT", onChunk: () => { entered.resolve(); return gate.promise; },
  });
  await Promise.race([entered.promise, pending]);
  assert.equal(advanced, false);
  gate.resolve();
  await pending;
  assert.equal(advanced, true);
});

for (const status of ["failed", "incomplete"]) {
  test(`Ask never publishes ${status} mandatory research`, async () => {
    const event = done(structured, { grounded: true });
    event.response.status = status;
    const chunks = [];
    const ask = createAskResponsesService({ getClient: clientFor(async () => streamOf(delta(structured), event)) });
    await assert.rejects(ask({ messages: userTurn, enableSearch: true, requireGrounding: true, onChunk: text => chunks.push(text) }));
    assert.deepEqual(chunks, []);
  });
}

test("Ask keeps context on normalized user turns and leaves assistant text untouched", async () => {
  const calls = [];
  const ask = createAskResponsesService({ getClient: clientFor(async params => {
    calls.push(structuredClone(params.input));
    return streamOf(delta("answer"), done("answer"));
  }) });
  const messages = [
    { role: "assistant", content: "excluded leading answer" },
    ...userTurn,
    { role: "assistant", content: "retained answer" },
  ];
  for (const current of [false, true]) {
    await ask({ messages, referenceContext: "owned-reference", personalizationContext: "own-profile", useCurrentTurnReference: current });
    const input = calls.at(-1);
    assert.deepEqual(input.map(item => item.role), ["user", "assistant", "user"]);
    assert.equal(input[1].content, "retained answer");
    assert.match(JSON.stringify(input[current ? 2 : 0]), /owned-reference/);
    assert.doesNotMatch(JSON.stringify(input[current ? 0 : 2]), /owned-reference/);
    assert.match(JSON.stringify(input[2]), /own-profile/);
    assert.doesNotMatch(JSON.stringify(input), /excluded leading answer/);
  }
  await ask({ messages: userTurn });
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /owned-reference|own-profile/);
});
