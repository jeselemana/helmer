import { t as translate } from "../public/i18n.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import express from "express";
import { createClient } from "redis";
import { JSDOM } from "jsdom";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { ASTRA_ACTIVE_MESSAGE, astraDispatchContext, createAstraBuildAdmission } from "../src/services/security/astra-build-admission.js";
import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

const redisPort = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT);
const useRedis = Number.isInteger(redisPort) && redisPort > 0 && redisPort <= 65535;
const build = (userId, operationId = randomUUID(), phase = "generate") => ({ userId, operationId, brief: "Synthetic workshop launch", phase });
const keyFor = userId => `helmer:astra-build:v1:${createHash("sha256").update(userId).digest("hex")}`;

async function clients(t) {
  const primary = createClient({ url: `redis://127.0.0.1:${redisPort}`, socket: { reconnectStrategy: false } });
  const other = primary.duplicate();
  await Promise.all([primary.connect(), other.connect()]);
  t.after(() => { primary.destroy(); other.destroy(); });
  return [primary, other];
}

async function complete(permit) {
  await permit.beforeDispatch();
  await permit.settleDispatch();
  await permit.finish(true);
}

test("Astra makes Redis and authenticated identity prerequisites", async () => {
  await assert.rejects(createAstraBuildAdmission(null)(build(randomUUID())), { code: "ASTRA_ADMISSION_UNAVAILABLE" });
  await assert.rejects(createAstraBuildAdmission(null)(build(null)), { code: "ASTRA_AUTH_REQUIRED" });
});

test("Redis fences Astra across replicas, counts three dispatches and retains ambiguous work", { skip: !useRedis }, async t => {
  const [primary, other] = await clients(t);
  const replica1 = createAstraBuildAdmission(primary), replica2 = createAstraBuildAdmission(other);
  const owner = randomUUID();
  const first = build(owner, randomUUID(), "assess:0");
  const second = build(owner);
  const race = await Promise.allSettled([replica1(first), replica2(second)]);
  assert.equal(race.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(race.find(result => result.status === "rejected").reason.code, "ASTRA_BUILD_ACTIVE");
  // Keep the workflow under test stable regardless of which replica won the race.
  await race.find(result => result.status === "fulfilled").value.finish(false);

  const assessment = await replica1(first);
  assert.equal(assessment.mode, "astra");
  await complete(assessment);
  await assert.rejects(replica2(second), { code: "ASTRA_BUILD_ACTIVE" });
  await assert.rejects(replica2(first), { code: "ASTRA_OPERATION_COMPLETE" });
  const generation = { ...first, phase: "generate" };
  const retry = await replica2(generation);
  await retry.beforeDispatch();
  await retry.settleDispatch();
  await retry.finish(false);
  await complete(await replica1(generation));
  await assert.rejects(replica2(generation), { code: "ASTRA_OPERATION_COMPLETE" });

  const rejected = await replica1(second);
  await rejected.beforeDispatch();
  await rejected.cancelUndispatched();
  await rejected.finish(false);
  await complete(await replica2(second));
  await complete(await replica1(build(owner)));
  const fourth = build(owner);
  assert.deepEqual(await replica2(fourth), { mode: "auto" });

  const key = keyFor(owner);
  const time = await primary.sendCommand(["TIME"]);
  const now = Number(time[0]) * 1000 + Math.floor(Number(time[1]) / 1000);
  const state = JSON.parse(String(await primary.get(key)));
  assert.equal(Object.values(state.operations).filter(op => op.chargedAt).length, 3);
  const oldest = Object.values(state.operations).find(op => op.assessed);
  oldest.chargedAt = now - 1_800_000;
  await primary.set(key, JSON.stringify(state));
  assert.deepEqual(await replica1(fourth), { mode: "auto" });
  const restarted = await replica2(build(owner));
  assert.equal(restarted.mode, "astra");
  await restarted.beforeDispatch();
  const crashed = JSON.parse(String(await primary.get(key)));
  crashed.operations[crashed.active].untilAt = now - 1;
  await primary.set(key, JSON.stringify(crashed), { KEEPTTL: true });
  const pendingTtl = Number(await primary.pTTL(key));
  assert.ok(pendingTtl > 0 && pendingTtl <= 3_600_000, `Expected bounded Redis TTL for pending Astra op, got ${pendingTtl}`);
  await restarted.finish(false);
  await assert.rejects(replica1(build(owner)), { code: "ASTRA_BUILD_ACTIVE" });
  await restarted.settleDispatch();
  await restarted.finish(false);
  assert.deepEqual(await replica1(build(owner)), { mode: "auto" });
});

test("Astra provider wrapper requires an owner permit and only clears it on terminal evidence", async t => {
  let dispatched = 0, settled = 0, attempts = 0;
  const release = async () => {};
  configureProviderPolicy({ assertEnabled: async () => {}, reserveProvider: async () => release });
  t.after(() => configureProviderPolicy(undefined));
  const client = wrapProvider({ responses: { async create() {
    if (++attempts === 1) return { status: "completed" };
    throw Object.assign(new Error("connection lost"), { status: 503 });
  } } }, "openai");
  const params = { model: "gpt-6.3-astra" };
  const context = { ownerId: "fixture", route: "/API/STRATEGY/GENERATE" };
  const execute = () => executionContext.run(context, () => client.responses.create(params));
  await assert.rejects(execute(), { code: "ASTRA_ADMISSION_UNAVAILABLE" });
  const permit = { mode: "astra", userId: context.ownerId, beforeDispatch: async () => { dispatched++; }, settleDispatch: async () => { settled++; } };
  await assert.rejects(astraDispatchContext.run({ ...permit, userId: "other-owner" }, execute), { code: "ASTRA_ADMISSION_UNAVAILABLE" });
  await astraDispatchContext.run(permit, execute);
  await assert.rejects(astraDispatchContext.run(permit, execute), /connection lost/);
  assert.equal(dispatched, 2);
  assert.equal(settled, 1);
});

test("HTTP Astra Build and archive preserve the Auto result and generation replay", { skip: !useRedis }, async t => {
  const [redis] = await clients(t);
  const duplicate = redis.duplicate.bind(redis);
  const subscribers = [];
  redis.duplicate = (...args) => {
    const subscriber = duplicate(...args);
    subscribers.push(subscriber);
    return subscriber;
  };
  t.after(() => {
    for (const subscriber of subscribers) {
      if (subscriber.isOpen) subscriber.destroy();
    }
  });
  const owner = randomUUID();
  const directory = await mkdtemp(join(tmpdir(), "helmer-astra-http-"));
  const repository = new FileStrategyRepository(join(directory, "strategy.json"), null, { cloud: false });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = [];
  let guest = false;
  const run = async ({ buildMode, fasterThinkingLevel }) => {
    requests.push({ buildMode, fasterThinkingLevel });
    const permit = astraDispatchContext.getStore();
    if (permit?.mode === "astra") {
      await permit.beforeDispatch();
      await permit.settleDispatch();
    }
  };
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.ownerId = guest ? "guest_astra_http" : owner;
    req.user = guest ? null : { id: owner, status: "active", emailVerifiedAt: "verified", settings: {} };
    req.auth = { user: req.user };
    next();
  });
  app.use("/api/strategy", createStrategyRouter(repository, null, { redis, astraReceiptSecret: "fixture-only-receipt-secret", generationServices: {
    async assessBrief(payload) {
      await run(payload);
      return { status: "ready", understanding: "Brief", questions: [], assumptions: [] };
    },
    async generateStrategy(payload) {
      await run(payload);
      return { ...strategyFixture(), orchestration: { buildMode: payload.buildMode, generatorModel: payload.buildMode === "astra" ? "gpt-6.3-astra" : "gpt-6.2-sol" } };
    },
  } }));
  app.use(strategyErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const body = { brief: "Plan a synthetic workshop rollout", buildMode: "astra", fasterThinkingLevel: "high" };
  const url = `http://127.0.0.1:${server.address().port}/api/strategy`;
  const post = (path, payload, key = randomUUID()) => fetch(`${url}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(payload),
  });
  guest = true;
  for (const endpoint of ["estimate", "assess", "generate", "generate-stream", "refine", `${randomUUID()}/refine`]) {
    const response = await post(endpoint, body);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, "ASTRA_AUTH_REQUIRED");
  }
  assert.deepEqual(requests, []);
  guest = false;
  const operationId = randomUUID();
  assert.equal((await post("assess", { ...body, buildOperationId: operationId })).status, 200);
  const blocked = await post("assess", { ...body, buildOperationId: randomUUID() });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, ASTRA_ACTIVE_MESSAGE);
  const generate = (idempotencyKey, params = body) => post("generate", { ...params, idempotencyKey }, idempotencyKey);
  assert.equal((await generate(operationId)).status, 200);
  assert.equal((await generate(operationId)).status, 200);
  assert.equal((await generate(randomUUID())).status, 200);
  assert.equal((await generate(randomUUID())).status, 200);
  const divertedKey = randomUUID();
  assert.equal((await post("assess", { ...body, buildOperationId: divertedKey })).status, 200);
  const diverted = await (await generate(divertedKey)).json();
  assert.equal(diverted.strategy.orchestration.generatorModel, "gpt-6.2-sol");
  const { receipt, ...usage } = diverted.strategy.orchestration.astraUsage;
  assert.match(receipt, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(usage, {
    requestedModel: "gpt-6.3-astra", effectiveMode: "auto", reason: "rolling_limit",
  });
  const archived = await (await fetch(`${url}/${diverted.savedId}`)).json();
  assert.deepEqual(archived.strategy.strategy.orchestration, diverted.strategy.orchestration);
  const status = await (await fetch(`${url}/generation-status`, { headers: { "Idempotency-Key": divertedKey } })).json();
  assert.deepEqual(status.strategy.orchestration, diverted.strategy.orchestration);
  async function manualSave(strategy) {
    const response = await post("save", { brief: body.brief, clientSaveId: randomUUID(), strategy,
      versions: [{ versionNumber: 1, data: strategy, changeRequest: "Fixture", createdAt: new Date().toISOString() }] });
    assert.equal(response.status, 201);
    return (await response.json()).strategy.strategy;
  }
  assert.equal((await manualSave(diverted.strategy)).orchestration.astraUsage.receipt, receipt);
  const forged = { ...diverted.strategy, title: "Different strategy with copied metadata" };
  assert.equal((await manualSave(forged)).orchestration.astraUsage, undefined);
  assert.deepEqual(requests, [
    ...Array(4).fill({ buildMode: "astra", fasterThinkingLevel: "high" }),
    ...Array(2).fill({ buildMode: "auto", fasterThinkingLevel: undefined }),
  ]);
  assert.equal((await generate(randomUUID(), { ...body, buildMode: "auto" })).status, 200);
  assert.equal(requests.at(-1).buildMode, "auto");
});

test("Astra UI keeps the brief and waits for explicit Auto selection, with a separate result notice", async () => {
  const source = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const dom = new JSDOM();
  const document = dom.window.document;
  const state = { buildModel: "astra", brief: "Preserved brief", answers: ["One answer"], currentUser: { id: "a" } };
  let startCount = 0;
  /** @type {{message: string, label: string, retry(): void}} */
  let banner;
  const context = vm.createContext({
    state, Error, t: (key, params) => translate(key, params, "az"), getLanguage: () => "az", isIdentityStale: () => false,
    setError: (error, retry, _status, label) => { banner = { message: error.message, retry, label }; },
    element: (tag, cls, content) => { const node = document.createElement(tag); node.className = cls; node.textContent = content ?? ""; return node; },
  });
  const functions = [
    source.slice(source.indexOf("function offerBuildAuto("), source.indexOf("function openSidebar(")),
    source.slice(source.indexOf("function buildAstraUsageNotice("), source.indexOf("function renderStrategyWorkspace(")),
  ].join("\n");
  vm.runInContext(functions, context);
  context.offerBuildAuto({ code: "ASTRA_BUILD_ACTIVE" }, () => { startCount++; }, "draft");
  assert.equal(banner.message, ASTRA_ACTIVE_MESSAGE);
  assert.equal(startCount, 0);
  assert.equal(state.buildModel, "astra");
  assert.equal(banner.label, "Auto ilə davam et");
  banner.retry();
  assert.equal(startCount, 1);
  assert.equal(state.buildModel, "auto");
  assert.equal(state.brief, "Preserved brief");
  assert.deepEqual(state.answers, ["One answer"]);
  assert.equal(context.buildAstraUsageNotice({ orchestration: { buildMode: "astra" } }), null);
  const notice = context.buildAstraUsageNotice({
    orchestration: { astraUsage: { reason: "rolling_limit", effectiveMode: "auto" }, generatorModel: "gpt-6.2-sol" },
  });
  assert.equal(notice.getAttribute("role"), "status");
  assert.equal(notice.querySelector("p").textContent, "Astra modeli üçün son 30 dəqiqəlik istifadə limitinə çatdığın üçün bu Build Auto rejimində tamamlandı.");
  assert.match(notice.querySelector("small").textContent, /Auto.*gpt-6.2-sol/);
  dom.window.close();
});
