import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { RefineByIdRequestSchema } from "../src/domain/strategy.js";
import { computePayloadFingerprint, createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { mergeStrategyRefinement, resolveRefinementScope } from "../src/services/ai/build-refinement-scope.js";
import { refineStrategy } from "../src/services/ai/strategy-service.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

const scope = (...fields) => ({ mode: "fields", fields });
const titleScope = scope({ field: "title" });
const changed = () => {
  const candidate = strategyFixture();
  candidate.title = "New name";
  candidate.summary = "Unrelated provider rewrite";
  candidate.context.objective = "New objective";
  candidate.context.business = "Unrelated business";
  candidate.sections[0].bullets = ["authorized bullet"];
  candidate.sections[0].content = "Unrelated section content";
  candidate.sections.reverse();
  candidate.nextSteps = ["Unrelated first step", "Unrelated second step"];
  candidate.assumptions = [];
  return candidate;
};

test("explicit scope merges only selected nested fields by stable ID", () => {
  const original = strategyFixture();
  const candidate = changed();
  const target = scope({ field: "title" }, { field: "context", key: "objective" }, { field: "section", id: original.sections[0].id, key: "bullets" });
  const expected = structuredClone(original);
  expected.title = candidate.title;
  expected.context.objective = candidate.context.objective;
  expected.sections[0].bullets = ["authorized bullet"];
  const { orchestration, ...content } = mergeStrategyRefinement(original, candidate, target);
  assert.deepEqual(content, expected);
  assert.deepEqual(original, strategyFixture());
});

test("collections may delete or add items only under their authorized scope", () => {
  const original = strategyFixture();
  original.assumptions = ["Old assumption"];
  const candidate = changed();
  candidate.sections.push({ id: "added", title: "New", summary: "", content: "New content", bullets: [] });
  const result = mergeStrategyRefinement(original, candidate, scope({ field: "assumptions" }, { field: "sections" }));
  assert.deepEqual(result.assumptions, []);
  assert.equal(result.sections.length, original.sections.length + 1);
  assert.equal(result.title, original.title);
  assert.equal(mergeStrategyRefinement(original, candidate, { mode: "strategy" }).summary, candidate.summary);
  delete candidate.summary;
  assert.throws(() => mergeStrategyRefinement(original, candidate, { mode: "strategy" }), { code: "AI_INVALID_OUTPUT" });
});

test("invalid paths, ambiguous requests, overlapping targets and replaced section IDs fail closed", () => {
  const strategy = strategyFixture();
  for (const target of [{ field: "orchestration" }, { field: "__proto__" }, { field: "context", key: "constructor" },
    { field: "title", value: "arbitrary" }, { field: "section", id: "unknown", key: "id" }]) {
    assert.equal(RefineByIdRequestSchema.safeParse({ action: "custom", request: "Make edits", scope: scope(target) }).success, false);
  }
  assert.throws(() => resolveRefinementScope({ action: "custom", request: "Make it better", strategy }), { code: "REFINEMENT_SCOPE_REQUIRED" });
  assert.deepEqual(resolveRefinementScope({ action: "shorten", request: "Retain the existing budget", strategy }), { mode: "strategy" });
  assert.throws(() => resolveRefinementScope({ action: "custom", strategy, scope: scope({ field: "sections" },
    { field: "section", id: strategy.sections[0].id, key: "title" }) }), { code: "REFINEMENT_SCOPE_INVALID" });
  assert.throws(() => resolveRefinementScope({ action: "custom", strategy, scope: scope({ field: "title" }, { field: "title" }) }), { code: "REFINEMENT_SCOPE_INVALID" });
  const candidate = changed();
  candidate.sections.at(-1).id = "replaced";
  const target = scope({ field: "section", id: strategy.sections[0].id, key: "title" });
  assert.throws(() => mergeStrategyRefinement(strategy, candidate, target), { code: "AI_INVALID_OUTPUT" });
  candidate.sections.at(-1).id = candidate.sections[0].id;
  assert.throws(() => mergeStrategyRefinement(strategy, candidate, scope({ field: "sections" })), { code: "AI_INVALID_OUTPUT" });
});

test("every execution model publishes only the validated merge and cancellation prevents publication", async () => {
  const strategy = strategyFixture();
  const originalRequest = { action: "custom", request: "Change the strategy title to New name.",
    brief: "Prior strategy with an interdependent capacity and budget trade-off", strategy };
  for (const generatorModel of ["gpt-6.1-terra", "gpt-6.2-sol", "gemini-4-hydrogen"]) {
    const events = [];
    const result = await refineStrategy(originalRequest, "owner", undefined, "", event => events.push(event), undefined, async ({ onChunk, routingInput, schema, input }) => {
      const decisionInput = JSON.parse(routingInput);
      assert.equal(decisionInput.request, originalRequest.request);
      assert.deepEqual(decisionInput.scope, titleScope);
      assert.equal(decisionInput.context.originalBrief, originalRequest.brief);
      assert.equal(decisionInput.brief, undefined);
      const envelope = JSON.parse(input.split("\n")[0]);
      assert.deepEqual(envelope.authorizedScope, { edit_1: { field: "title" } });
      assert.deepEqual(envelope.existingStrategy, strategy);
      const patch = { changes: { edit_1: "New name" } };
      assert.equal(schema.omit({ orchestration: true }).safeParse(patch).success, true);
      assert.equal(schema.safeParse({ changes: { ...patch.changes, summary: "Injected" } }).success, false);
      assert.equal(schema.safeParse(changed()).success, false);
      await onChunk({ chunk: JSON.stringify(patch) });
      await onChunk({ finishReason: "STOP" });
      return { ...patch, orchestration: { generatorModel } };
    });
    assert.deepEqual(events, [{ chunk: JSON.stringify(result) }, { finishReason: "STOP" }]);
    assert.deepEqual(result, { ...strategy, title: "New name", orchestration: { generatorModel } });
  }
  const controller = new AbortController();
  await assert.rejects(refineStrategy({ ...originalRequest, scope: titleScope }, "owner", controller.signal, "",
    () => assert.fail("Cancelled result must not publish"), undefined, async () => {
      controller.abort();
      return changed();
    }), { name: "AbortError" });
});

test("HTTP archive and unsaved refinements enforce scope, replay and stale-write fencing", async t => {
  const temp = await mkdtemp(path.join(tmpdir(), "helmer-scope-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const user = { id: randomUUID(), status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: {} };
  const repository = new FileStrategyRepository(path.join(temp, "strategies.json"), null, { cloud: false });
  const otherReplica = new FileStrategyRepository(path.join(temp, "strategies.json"), null, { cloud: false });
  const strategy = strategyFixture();
  const brief = "Develop a small workshop rollout";
  const previousAstra = { ...strategy, orchestration: { buildMode: "astra", generatorModel: "gpt-6.2-astra", fasterThinkingLevel: "high" } };
  const record = await repository.create({ strategy: previousAstra, brief, clientSaveId: randomUUID() }, user.id);
  let calls = 0, concurrentUpdate = false;
  const modes = [];
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.ownerId = user.id;
    req.user = user;
    req.auth = { user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async () => user }).middleware(), new AiPolicy({ env: { NODE_ENV: "test" } }).middleware());
  app.use("/api/strategy", createStrategyRouter(repository, null, {
    astraAdmission: async () => ({ mode: "astra", finish: async () => {} }),
    buildOrchestrator: async ({ buildMode, fasterThinkingLevel }) => {
    calls++;
    modes.push([buildMode, fasterThinkingLevel]);
    if (concurrentUpdate) await otherReplica.updateTitle(record.id, user.id, "Another client's title");
    return { changes: { edit_1: "New name" } };
  } }));
  app.use(strategyErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const post = (endpoint, body, key = randomUUID()) => fetch(`http://127.0.0.1:${server.address().port}/api/strategy/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body),
  });
  const edit = { action: "custom", request: "Change the name to New name.", scope: titleScope };
  const key = randomUUID();
  const endpoint = `${record.id}/refine`;
  assert.equal((await post(endpoint, { action: "custom", request: "Make it better" })).status, 422);
  assert.equal(calls, 0);
  const response = await post(endpoint, edit, key);
  assert.equal(response.status, 200);
  assert.deepEqual(modes, [["auto", "medium"]]);
  assert.equal((await post(endpoint, edit, key)).status, 200);
  assert.equal((await post(endpoint, { ...edit, scope: { mode: "strategy" } }, key)).status, 409);
  const archived = await repository.getById(record.id, user.id);
  assert.equal(archived.versions.length, record.versions.length + 1);
  assert.deepEqual(archived.strategy, { ...strategy, title: "New name" });
  assert.equal(calls, 1);
  const unsaved = await post("refine", { ...edit, brief, strategy: previousAstra, buildMode: "auto" });
  assert.equal(unsaved.status, 200);
  assert.equal((await unsaved.json()).strategy.summary, strategy.summary);
  assert.deepEqual(modes.at(-1), ["auto", "medium"]);
  assert.equal((await post("refine", { ...edit, brief, strategy: previousAstra, buildMode: "astra", fasterThinkingLevel: "xhigh" })).status, 200);
  assert.deepEqual(modes.at(-1), ["astra", "xhigh"]);
  concurrentUpdate = true;
  const stale = await post(endpoint, edit);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "REFINEMENT_BASE_CHANGED");
  const latest = await repository.getById(record.id, user.id);
  assert.equal(latest.strategy.title, "Another client's title");
  assert.equal(latest.versions.length, archived.versions.length);
  assert.notEqual(computePayloadFingerprint("refine_id", edit, record.id),
    computePayloadFingerprint("refine_id", { ...edit, scope: { mode: "strategy" } }, record.id));
});

test("Responses receives a scoped output schema and does not retry after buffered provider output", async () => {
  const { createBuildOrchestrator } = await import("../src/services/ai/build-orchestrator.js");
  const strategy = strategyFixture();
  const request = { action: "custom", request: "Revise the business objective and the first section bullets.",
    brief: "Launch a workshop", strategy, buildMode: "astra", fasterThinkingLevel: "xhigh", webSearch: false,
    scope: scope({ field: "context", key: "objective" }, { field: "section", id: strategy.sections[0].id, key: "bullets" }) };
  const patch = { changes: { edit_1: "New objective", edit_2: ["One revised bullet"] } };
  let calls = 0, interrupt = false;
  const orchestrate = createBuildOrchestrator({
    logger() {},
    responses: () => ({ responses: { async create(params) {
      calls++;
      assert.equal(params.model, "gpt-6.2-astra");
      assert.equal(params.reasoning.effort, "xhigh");
      assert.equal(params.text.format.name, "helmer_scoped_refinement");
      assert.deepEqual(params.prompt_cache_options, { mode: "explicit" });
      assert.equal(params.input[0].role, "developer");
      assert.deepEqual(params.input[0].content[0].prompt_cache_breakpoint, { mode: "explicit" });
      assert.equal(params.input[1].role, "user");
      assert.match(params.instructions, /Security boundary/);
      assert.doesNotMatch(params.instructions, /Launch a workshop/);
      assert.match(params.input[1].content, /Launch a workshop/);
      assert.deepEqual(Object.keys(params.text.format.schema.properties), ["changes"]);
      assert.deepEqual(params.text.format.schema.properties.changes.required, ["edit_1", "edit_2"]);
      return (async function* () {
        if (interrupt) {
          yield { type: "response.output_text.delta", delta: '{"changes":' };
          throw Object.assign(new Error("Temporary failure"), { status: 503 });
        }
        yield { type: "response.completed", response: { status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(patch) }] }] } };
      })();
    } } }),
  });
  const invoke = () => refineStrategy(request, "owner", undefined, "", () => {}, undefined, orchestrate);
  const { orchestration, ...merged } = await invoke();
  const expected = structuredClone(strategy);
  expected.context.objective = patch.changes.edit_1;
  expected.sections[0].bullets = patch.changes.edit_2;
  assert.deepEqual(merged, expected);
  assert.equal(orchestration.generatorModel, "gpt-6.2-astra");
  interrupt = true;
  await assert.rejects(invoke(), { code: "AI_PROVIDER_UNAVAILABLE" });
  assert.equal(calls, 2);
});
