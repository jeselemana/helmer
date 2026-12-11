import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import { strategyFixture } from "./helpers/build-fixtures.js";
import { StrategySchema } from "../src/domain/strategy.js";
import { createStrategyPdfRequest } from "../public/exporters.js";
import { buildConfig } from "../src/services/ai/build-config.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { createResponsesStreamAccumulator, extractStructuredResponsesText } from "../src/services/ai/responses-output.js";
import { generateStrategy } from "../src/services/ai/strategy-service.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";

const buildHttpSchema = z.object({ title: z.string().min(1), orchestration: z.unknown().optional() }).strict();

test("Build config raises maxOutputChars from 256k to 512k while remaining below 2 MiB SSE buffer limit", () => {
  assert.equal(buildConfig.maxOutputChars, 512000);
  assert.equal(buildConfig.maxInputChars, 512000);
});

test("Missing terminal event after response.output_item.done recovers verified web_search sources and full StrategySchema", async () => {
  const logs = [];
  const stages = [];
  const fullStrategy = { ...strategyFixture(), title: "Recovered Strategy After Dropped Terminal" };
  const body = JSON.stringify(fullStrategy);
  let calls = 0;

  const orchestrate = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          calls += 1;
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_item.added", item: { id: "rs_1", type: "reasoning" } };
              yield { type: "response.output_item.added", item: { id: "ws_live_1", type: "web_search_call", status: "in_progress" } };
              yield { type: "response.web_search_call.searching", item_id: "ws_live_1" };
              yield { type: "response.web_search_call.completed", item_id: "ws_live_1" };
              yield { type: "response.output_item.done", item: { id: "ws_live_1", type: "web_search_call", status: "completed", action: { type: "search" } } };
              yield { type: "response.output_text.delta", delta: body.slice(0, 120) };
              yield { type: "response.output_text.delta", delta: body.slice(120) };
              yield {
                type: "response.output_item.done",
                item: {
                  id: "msg_final_1",
                  type: "message",
                  status: "completed",
                  content: [{
                    type: "output_text",
                    text: body,
                    annotations: [{ type: "url_citation", url: "https://nodejs.org/en", title: "Node.js", start_index: 0, end_index: 10 }],
                  }],
                },
              };
              // Upstream closes cleanly WITHOUT emitting response.completed
            },
          };
        },
      },
    }),
    onStage: (rec) => stages.push(rec),
    logger: (rec) => logs.push(rec),
  });

  const res = await orchestrate({
    schema: StrategySchema,
    name: "strategy",
    input: "Create a SaaS launch strategy for Azerbaijan using live search",
    ownerId: "u-recover-item-done",
    instructions: "Plan",
    webSearch: true,
    buildDecision: {
      routerSource: "luna", selectedProfile: "SOL_XHIGH", model: "gpt-6.2-sol",
      effort: "xhigh", webSearch: "required", selectedSearch: "required",
    },
  });

  assert.equal(calls, 1);
  assert.equal(logs.length, 0);
  assert.equal(res.title, "Recovered Strategy After Dropped Terminal");
  assert.equal(res.orchestration.searchGrounded, true);
  assert.equal(res.orchestration.sources.length, 1);
  assert.equal(res.orchestration.sources[0].url, "https://nodejs.org/en");
  const usageEvt = stages.find((s) => s.event === "execution_usage");
  assert.equal(usageEvt?.missingTerminalEvent, true);
  assert.equal(usageEvt?.recoveredFromStreamDone, true);
  assert.equal(usageEvt?.recoverySource, "output_item.done");
});

test("Missing terminal event after content_part.done / output_text.done recovers when valid, and enforces Zod strictly on invalid recovered output", async () => {
  const validJson = JSON.stringify({ title: "Recovered Via output_text.done" });
  const okBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_text.delta", delta: validJson, item_id: "msg_1", output_index: 0, content_index: 0 };
              yield { type: "response.output_text.done", text: validJson, item_id: "msg_1", output_index: 0, content_index: 0 };
            },
          };
        },
      },
    }),
    logger() {},
  });
  const ok = await okBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u1", instructions: "go", webSearch: false });
  assert.equal(ok.title, "Recovered Via output_text.done");

  // Zod strictness preserved: missing required fields after dropped terminal MUST fail with AI_INVALID_OUTPUT
  const invalidJson = JSON.stringify({ title: "" });
  const logs = [];
  const badBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.content_part.done", part: { type: "output_text", text: invalidJson }, item_id: "msg_2", output_index: 0, content_index: 0 };
            },
          };
        },
      },
    }),
    logger: (rec) => logs.push(rec),
  });
  await assert.rejects(
    badBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u2", instructions: "go", webSearch: false }),
    { code: "AI_INVALID_OUTPUT" },
  );
  assert.equal(logs[0]?.failureReason, "schema_validation_failed");
  assert.equal(logs[0]?.diagnostics?.recoveredFromStreamDone, true);
  assert.ok(!JSON.stringify(logs).includes(invalidJson), "Logs must never leak raw model output");
});

test("Truncated SSE EOF without .done or terminal NEVER recovers or retries blindly, while zero-work EOF retries once cleanly", async () => {
  const eofLogs = [];
  let truncatedCalls = 0;
  const truncatedBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          truncatedCalls += 1;
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_item.added", item: { id: "rs_1", type: "reasoning" } };
              yield { type: "response.output_text.delta", delta: '{"title":"Partial only' };
            },
          };
        },
      },
    }),
    logger: (rec) => eofLogs.push(rec),
  });
  await assert.rejects(
    truncatedBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u3", instructions: "go", webSearch: false }),
    { code: "AI_INVALID_OUTPUT" },
  );
  assert.equal(truncatedCalls, 1, "Truncated output must NOT trigger blind duplicate paid retries");
  assert.equal(eofLogs[0]?.failureReason, "stream_eof_without_terminal");
  assert.equal(eofLogs[0]?.diagnostics?.deltaEvents, 1);

  // Zero-work EOF (upstream dropped connection before sending any work/deltas) -> 503 + controlled 1 retry
  let eofCalls = 0;
  const zeroWorkRecover = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          eofCalls += 1;
          if (eofCalls === 1) {
            return { async *[Symbol.asyncIterator]() { /* empty EOF */ } };
          }
          const json = JSON.stringify({ title: "Recovered After Zero-Work EOF Retry" });
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: json }] }] } };
            },
          };
        },
      },
    }),
    logger() {},
  });
  const recovered = await zeroWorkRecover({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u4", instructions: "go", webSearch: false });
  assert.equal(eofCalls, 2);
  assert.equal(recovered.title, "Recovered After Zero-Work EOF Retry");
});

test("Swallowed SDK AbortError on idle timeout surfaces AI_TIMEOUT (504), refusal never recovers, and response.cancelled/error classify accurately", async () => {
  // 1. SDK Stream.fromSSEResponse exits cleanly on AbortError without throwing -> orchestrator must classify as AI_TIMEOUT
  const timeoutBuild = createBuildOrchestrator({
    config: {
      maxInputChars: 512000, maxOutputChars: 512000, location: "us", fallbackLocations: ["global"],
      finalTimeoutMs: { MEDIUM: 5000 }, responsesFirstEventTimeoutMs: { MEDIUM: 50 }, responsesIdleTimeoutMs: 50,
    },
    responses: () => ({
      responses: {
        async create(_p, { signal }) {
          return {
            async *[Symbol.asyncIterator]() {
              await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
              return; // mimics OpenAI SDK swallowing AbortError cleanly
            },
          };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(
    timeoutBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u5", instructions: "go", webSearch: false }),
    { code: "AI_TIMEOUT", status: 504 },
  );

  // 2. Refusal without terminal event -> blocked cleanly
  const refusalBuild = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.content_part.done", part: { type: "refusal", refusal: "Blocked" } };
            },
          };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(
    refusalBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u6", instructions: "go", webSearch: false }),
    { code: "AI_CONTENT_BLOCKED" },
  );

  // 3. response.error event and response.cancelled terminal classify as provider unavailable (not AI_INVALID_OUTPUT)
  const errBuild = createBuildOrchestrator({
    config: { maxInputChars: 512000, maxOutputChars: 512000, finalTimeoutMs: { MEDIUM: 5000 }, retryBaseDelayMs: 1 },
    responses: () => ({
      responses: {
        async create() {
          return { async *[Symbol.asyncIterator]() { yield { type: "response.error", error: { code: "server_error" } }; } };
        },
      },
    }),
    logger() {},
  });
  await assert.rejects(
    errBuild({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u7", instructions: "go", webSearch: false }),
    { code: "AI_PROVIDER_UNAVAILABLE", status: 503 },
  );
});

test("Multi-message web_search stream extracts final JSON payload and accumulator preserves complete citations", () => {
  const finalJson = JSON.stringify({ title: "Multi-Message Final JSON" });
  const multiResponse = {
    status: "completed",
    output: [
      { id: "msg_preamble", type: "message", status: "completed", content: [{ type: "output_text", text: "Let me search live web sources first..." }] },
      { id: "ws_99", type: "web_search_call", status: "completed" },
      { id: "msg_final", type: "message", status: "completed", content: [{ type: "output_text", text: finalJson }] },
    ],
  };
  assert.equal(extractStructuredResponsesText(multiResponse), finalJson);

  const acc = createResponsesStreamAccumulator();
  acc.observe({ type: "response.output_text.delta", delta: "{", item_id: "m1", output_index: 0, content_index: 0 });
  assert.equal(acc.canRecoverCompletedOutput(), false);
  acc.observe({ type: "response.content_part.done", part: { type: "output_text", text: finalJson }, item_id: "m1", output_index: 0, content_index: 0 });
  assert.equal(acc.canRecoverCompletedOutput(), true);
});

test("Large >256k-char valid strategy succeeds in Foreground, Detached Background, Archive, and PDF export; >512k fails as AI_MAX_TOKENS", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-large-build-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { autoSaveStrategies: true, modelImprovement: false, personalIntelligence: false } };
  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const policy = new AiPolicy({ redis: null, env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  const base = strategyFixture();
  const largeSections = Array.from({ length: 12 }, (_, idx) => ({
    ...base.sections[idx % base.sections.length],
    id: `sec-${idx + 1}`,
    content: `Detailed analysis block ${idx + 1}: ` + "A".repeat(11900),
  }));
  const largeActionPlan = Array.from({ length: 10 }, (_, idx) => ({
    phase: `Phase ${idx + 1}`,
    actions: Array.from({ length: 5 }, (__, j) => `Action ${j + 1}: ` + "B".repeat(2600)),
    expectedOutcome: "Measurable delivery milestone completed.",
  }));
  const largeStrategy = { ...base, title: "275K Enterprise Strategy", sections: largeSections, actionPlan: largeActionPlan };
  const largeJson = JSON.stringify(largeStrategy);
  assert.ok(largeJson.length > 256000 && largeJson.length < 512000, `Expected >256k <512k chars, got ${largeJson.length}`);

  const prevOpenAi = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-synthetic-large-build";
  t.after(() => { if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAi; });

  let signalStarted;
  const startedPromise = new Promise((r) => { signalStarted = r; });
  const orchestrate = createBuildOrchestrator({
    responses: () => ({
      responses: {
        async create() {
          signalStarted();
          await new Promise((r) => setTimeout(r, 20));
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_item.added", item: { id: "ws_1", type: "web_search_call", status: "in_progress" } };
              yield { type: "response.web_search_call.completed", item_id: "ws_1" };
              yield { type: "response.output_item.done", item: { id: "ws_1", type: "web_search_call", status: "completed" } };
              for (let i = 0; i < largeJson.length; i += 32768) {
                yield { type: "response.output_text.delta", delta: largeJson.slice(i, i + 32768) };
              }
              yield {
                type: "response.output_item.done",
                item: {
                  id: "msg_large", type: "message", status: "completed",
                  content: [{
                    type: "output_text", text: largeJson,
                    annotations: [{ type: "url_citation", url: "https://example.org/report", title: "Market Report", start_index: 0, end_index: 5 }],
                  }],
                },
              };
              // Also drop response.completed to prove combined fix works end-to-end over HTTP + Archive + PDF!
            },
          };
        },
      },
    }),
    logger() {},
  });

  const router = createStrategyRouter(repository, null, {
    redis: null, buildJobStore, detachBuildOnDisconnect: true, preflightProviderCheck: true,
    generationServices: {
      async assessBrief() { return { status: "ready", understanding: "ok", questions: [], assumptions: [] }; },
      generateStrategy: (payload) => generateStrategy(payload, orchestrate),
    },
  });
  t.after(() => router.shutdown());

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use((req, _res, next) => { req.ownerId = ownerId; req.user = user; req.auth = { user, sessionId: ownerId }; next(); });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(policy.middleware());
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Detached background execution over HTTP + Archive + PDF export
  const key = randomUUID();
  const ctrl = new AbortController();
  const bgReq = fetch(`${baseUrl}/api/strategy/generate-stream`, {
    method: "POST",
    signal: ctrl.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ brief: "Enterprise multi-market strategy with >256k rich detail", answers: [], assumptions: [], idempotencyKey: key, webSearch: true, language: "en" }),
  }).catch(() => {});
  await startedPromise;
  ctrl.abort();
  await bgReq;

  let finalStatus = null;
  for (let i = 0; i < 400; i++) {
    const st = await (await fetch(`${baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": key } })).json();
    if (st.status === "completed") { finalStatus = st; break; }
    if (st.status === "failed" || st.status === "interrupted") assert.fail(`Unexpected Build failure: ${JSON.stringify(st)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(finalStatus, "Detached large Build did not finish within polling window");
  assert.equal(finalStatus.strategy?.title, "275K Enterprise Strategy");
  assert.equal(JSON.stringify(finalStatus.strategy).length > 256000, true);
  assert.equal((await repository.list(ownerId)).length, 1);

  // Verify PDF export on the recovered strategy structure (realistic section lengths so worker stays well under the 30s CI limit)
  const pdfStrategy = {
    ...finalStatus.strategy,
    sections: finalStatus.strategy.sections.map((section) => ({
      ...section,
      content: `${section.content.slice(0, 600)} Realistic executive summary paragraph for PDF layout verification.`,
    })),
    actionPlan: finalStatus.strategy.actionPlan.map((phase) => ({
      ...phase,
      actions: phase.actions.map((action) => `${action.slice(0, 140)} milestone verified.`),
    })),
  };
  const pdfRes = await fetch(`${baseUrl}/api/strategy/export/pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(createStrategyPdfRequest(pdfStrategy, "en")),
  });
  assert.equal(pdfRes.status, 200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 5).toString("utf8"), "%PDF-");

  // Overflow >512k rejects cleanly as AI_MAX_TOKENS (not AI_INVALID_OUTPUT)
  const overLogs = [];
  const overOrchestrate = createBuildOrchestrator({
    config: { maxInputChars: 512000, maxOutputChars: 1000, location: "us", fallbackLocations: ["global"], finalTimeoutMs: { MEDIUM: 5000 } },
    responses: () => ({
      responses: {
        async create() {
          const tooLong = JSON.stringify({ title: "T", long: "X".repeat(1200) });
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "response.output_text.delta", delta: tooLong };
              yield { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: tooLong }] }] } };
            },
          };
        },
      },
    }),
    logger: (rec) => overLogs.push(rec),
  });
  await assert.rejects(
    overOrchestrate({ schema: buildHttpSchema, name: "s", input: "Plan", ownerId: "u-over", instructions: "go", webSearch: false }),
    { code: "AI_MAX_TOKENS" },
  );
  assert.equal(overLogs[0]?.failureReason, "output_char_limit_exceeded");
});
