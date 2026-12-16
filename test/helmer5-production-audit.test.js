import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createSplitViewRouter, guardSplitAsk } from "../src/http/split-view-router.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { createSplitView, serializeSplitStrategy } from "../src/services/ai/split-view.js";
import { createAskResponsesService } from "../src/services/ai/ask-responses.js";
import { ASK_RESPONSES_MODEL, BUILD_ROUTER_MODEL, SOL_RESPONSES_MODEL } from "../src/services/ai/responses-config.js";
import { validateSecurityConfig } from "../src/services/security/config.js";
import { configureLocalRuntime } from "../src/services/security/local-runtime.js";
import { PrivacyPolicy, privacySnapshot } from "../src/services/security/privacy-policy.js";
import { createSplitWorkspace } from "../public/split-view.js";
import { TRANSLATIONS } from "../public/i18n.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

function memoryChats() {
  const chats = new Map();
  return {
    async getById(id, ownerId) {
      const chat = chats.get(id);
      return chat && chat.ownerId === ownerId ? chat : null;
    },
    async list(ownerId) {
      return [...chats.values()].filter(c => c.ownerId === ownerId);
    },
    async saveChat({ id = randomUUID(), ownerId, messages, strategyId = null, briefId = null, taskId = null, onCommitted }) {
      const prev = chats.get(id);
      const next = {
        id,
        ownerId,
        revision: (prev?.revision || 0) + 1,
        messages,
        strategyId,
        briefId,
        taskId,
        createdAt: prev?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      chats.set(id, next);
      await onCommitted?.(next);
      return next;
    },
    seed(chat) { chats.set(chat.id, chat); },
  };
}

function makeSyntheticUser(id, overrides = {}) {
  return {
    id,
    email: `${id.slice(0, 8)}@synthetic.local`,
    username: `user_${id.slice(0, 8)}`,
    status: "active",
    authVersion: 1,
    privacyEpoch: 1,
    emailVerifiedAt: new Date().toISOString(),
    settings: {
      personalIntelligence: true,
      modelImprovement: true,
      autoSaveStrategies: true,
      brandName: "SyntheticNordicLabs",
      industry: "B2B SaaS",
      primaryMarket: "Nordics",
      targetAudience: "Enterprise CTOs",
      tone: "concise_executive",
      customInstructions: "Always highlight unit economics in bullet points.",
      memories: [
        { id: randomUUID(), category: "constraint", text: "Nəticəni xülasə edərkən və strateji riskləri qiymətləndirərkən maksimum büdcə $50k limiti qorunmalıdır.", pinned: true },
      ],
      ...(overrides.settings || {}),
    },
    ...overrides,
  };
}

test("Production & Cloud Run fail-closed guards reject local runtime and local live AI flags", () => {
  const validProd = {
    NODE_ENV: "production",
    SESSION_SECRET: "s".repeat(32),
    AUTH_SECRET: "a".repeat(32),
    REDIS_URL: "redis://127.0.0.1:6379",
    APP_URL: "https://helmeros.com",
  };
  assert.doesNotThrow(() => validateSecurityConfig(validProd));
  assert.throws(
    () => validateSecurityConfig({ ...validProd, HELMER_LOCAL_LIVE_AI: "true" }),
    /forbidden in production/i,
  );
  assert.throws(
    () => validateSecurityConfig({ ...validProd, HELMER_LOCAL_RUNTIME: "true" }),
    /forbidden in production/i,
  );
  assert.throws(
    () => validateSecurityConfig({ NODE_ENV: "development", K_SERVICE: "helmer-prod", HELMER_LOCAL_LIVE_AI: "true" }),
    /forbidden in production/i,
  );
  assert.throws(
    () => configureLocalRuntime({
      NODE_ENV: "development",
      K_SERVICE: "helmer-prod",
      HELMER_LOCAL_SESSION_SECRET: "a",
      HELMER_LOCAL_AUTH_SECRET: "b",
    }),
    /development environment/i,
  );
});

test("Single-device logout preserves already-authorized detached Build while logout-all, deletion and privacyEpoch revoke immediately", async () => {
  const userId = randomUUID();
  const sessionId = randomUUID();
  /** @type {ReturnType<typeof makeSyntheticUser> & {scheduledDeletionAt?: string}} */
  let user = makeSyntheticUser(userId);
  let session = { userId, sessionId, protocolVersion: 2, authVersion: 1, expiresAt: Date.now() + 60_000 };
  const users = { async findById(id) { return id === userId ? user : null; } };
  const authStore = { async getSession(id) { return id === sessionId ? session : null; } };
  const policy = new PrivacyPolicy(users, authStore);

  const baseCtx = {
    ownerId: userId,
    sessionId,
    guest: false,
    privacySnapshot: privacySnapshot(user),
    detachedBackground: false,
  };

  // Interactive foreground session fails immediately on single-device logout
  session = null;
  await assert.rejects(() => policy.assertExecution(baseCtx), { code: "EXECUTION_REVOKED", status: 403 });

  // Already-authorized detached background Build survives single-device logout
  const detachedCtx = { ...baseCtx, detachedBackground: true };
  await assert.doesNotReject(() => policy.assertExecution(detachedCtx));

  // Logout-all / password change (authVersion increment) MUST revoke detached Build immediately
  user = { ...user, authVersion: 2 };
  await assert.rejects(() => policy.assertExecution(detachedCtx), { code: "EXECUTION_REVOKED", status: 403 });

  // Privacy epoch bump MUST revoke detached Build immediately
  user = { ...user, authVersion: 1, privacyEpoch: 2 };
  await assert.rejects(() => policy.assertExecution(detachedCtx), { code: "EXECUTION_REVOKED", status: 403 });

  // Scheduled deletion MUST revoke detached Build immediately
  user = { ...user, authVersion: 1, privacyEpoch: 1, scheduledDeletionAt: new Date().toISOString() };
  await assert.rejects(() => policy.assertExecution(detachedCtx), { code: "EXECUTION_REVOKED", status: 403 });
});

test("Background Build active discovery, explicit cancel, tenant isolation and graceful shutdown recovery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-bg-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = new FileStrategyRepository(join(dir, "strategies.json"), null, { cloud: false });
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  let currentUser = makeSyntheticUser(ownerA);

  /** @type {(value?: unknown) => void} */
  let releaseProvider;
  let providerAborted = false;
  const strategyRouter = createStrategyRouter(repository, null, {
    detachBuildOnDisconnect: true,
    generationServices: {
      async generateStrategy(payload) {
        return await new Promise((resolve, reject) => {
          const onAbort = () => {
            providerAborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          };
          if (payload?.signal?.aborted) return onAbort();
          payload?.signal?.addEventListener("abort", onAbort, { once: true });
          releaseProvider = () => resolve(strategyFixture());
        });
      },
    },
  });

  const app = express();
  app.use(express.json(), (req, _res, next) => {
    const actor = req.get("x-test-actor") === "b" ? makeSyntheticUser(ownerB) : currentUser;
    req.user = actor;
    req.ownerId = actor.id;
    req.auth = { user: actor, sessionId: "sess-1" };
    req.securityContext = {
      ownerId: actor.id,
      privacySnapshot: privacySnapshot(actor),
      transferToBackground: ({ detachedBackground = false } = {}) => {
        req.securityContext.isBackgroundJob = true;
        req.securityContext.detachedBackground = detachedBackground;
        const c = new AbortController();
        return { signal: c.signal, release: async () => {} };
      },
    };
    req.detachAskExecutionGuard = () => async () => {};
    next();
  });
  app.use("/api/strategy", strategyRouter);
  app.use(strategyErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/strategy`;

  // 1. Start Build with autoSave=false and disconnect client mid-flight -> detached Build survives & completes
  const key1 = randomUUID();
  const clientAbort = new AbortController();
  const streamPromise = fetch(`${baseUrl}/generate-stream`, {
    method: "POST",
    signal: clientAbort.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": key1 },
    body: JSON.stringify({ brief: "Build synthetic B2B GTM strategy", idempotencyKey: key1, autoSave: true }),
  }).catch(() => {});

  // Wait until provider is invoked
  for (let i = 0; i < 40 && !releaseProvider; i++) await new Promise(r => setTimeout(r, 25));
  assert.ok(releaseProvider, "provider should have started");

  // Passive client disconnect (tab close / reload)
  clientAbort.abort();
  await streamPromise;
  await new Promise(r => setTimeout(r, 50));
  assert.equal(providerAborted, false, "passive disconnect must NOT abort detached Build");

  // Owner A sees active running job; Owner B sees nothing (tenant isolation)
  const jobsA = await (await fetch(`${baseUrl}/jobs/active`)).json();
  assert.equal(jobsA.jobs.length, 1);
  assert.equal(jobsA.jobs[0].idempotencyKey, key1);
  assert.equal(jobsA.jobs[0].status, "running");

  const jobsB = await (await fetch(`${baseUrl}/jobs/active`, { headers: { "x-test-actor": "b" } })).json();
  assert.deepEqual(jobsB.jobs, []);

  // Cross-tenant cancel attempt by Owner B must NOT abort Owner A's Build
  const crossCancel = await fetch(`${baseUrl}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-actor": "b" },
    body: JSON.stringify({ idempotencyKey: key1 }),
  });
  assert.equal(crossCancel.status, 200);
  assert.equal((await crossCancel.json()).activeAborted, false);
  assert.equal(providerAborted, false);

  // Unknown field rejected by Zod .strict()
  const badCancel = await fetch(`${baseUrl}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: key1, ownerId: ownerA }),
  });
  assert.equal(badCancel.status, 400);

  // Complete Build while user is disconnected -> saved to Owner A's archive
  releaseProvider();
  await new Promise(r => setTimeout(r, 80));
  const afterDoneA = await (await fetch(`${baseUrl}/jobs/active`)).json();
  assert.equal(afterDoneA.jobs[0].status, "completed");
  assert.ok(afterDoneA.jobs[0].savedId, "completed detached Build must persist to archive");
  const archived = await repository.list(ownerA);
  assert.equal(archived.length, 1);
  assert.equal((await repository.list(ownerB)).length, 0);

  // 2. Explicit Cancel aborts active detached Build immediately
  releaseProvider = null;
  providerAborted = false;
  const key2 = randomUUID();
  const req2 = fetch(`${baseUrl}/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key2 },
    body: JSON.stringify({ brief: "Second strategy to explicitly cancel", idempotencyKey: key2 }),
  }).catch(() => {});
  for (let i = 0; i < 40 && !releaseProvider; i++) await new Promise(r => setTimeout(r, 25));
  assert.ok(releaseProvider);
  const cancelRes = await fetch(`${baseUrl}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: key2 }),
  });
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).activeAborted, true);
  assert.equal(providerAborted, true, "explicit cancel MUST abort active detached Build");
  await req2;
  await new Promise(r => setTimeout(r, 80));

  // 3. Graceful shutdown aborts active Builds cleanly with preCommitFailure
  releaseProvider = null;
  providerAborted = false;
  const key3 = randomUUID();
  const req3 = fetch(`${baseUrl}/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key3, "x-test-actor": "b" },
    body: JSON.stringify({ brief: "Third strategy interrupted by server shutdown", idempotencyKey: key3 }),
  }).catch(() => {});
  for (let i = 0; i < 40 && !releaseProvider; i++) await new Promise(r => setTimeout(r, 25));
  assert.ok(releaseProvider);
  await strategyRouter.shutdown();
  assert.equal(providerAborted, true, "graceful shutdown must cleanly abort in-flight Build");
  await req3;
});

test("Personalization parity across Standard Ask, Split View Luna and Split View Terra + disabled isolation + fail-closed revocation + guest Sol block", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-ask-parity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const strategies = new FileStrategyRepository(join(dir, "strategies.json"), null, { cloud: false });
  const chats = memoryChats();
  const splitView = createSplitView({ enabled: true, chats, strategies, linkedGroundedAsk: true });

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userA = makeSyntheticUser(ownerA);
  const userB = makeSyntheticUser(ownerB, {
    settings: {
      personalIntelligence: true,
      modelImprovement: true,
      brandName: "OtherTenantSecretBrand",
      customInstructions: "Secret instructions belonging to tenant B.",
      memories: [{ id: randomUUID(), category: "constraint", text: "Tenant B confidential memory." }],
    },
  });
  const strategy = strategyFixture();
  strategy.sections[0].content = "The launch price is 173 AZN. Offer a 27-seat pilot.";
  const savedStrategy = await strategies.create({
    brief: "Launch B2B analytics platform in Nordics",
    clientSaveId: randomUUID(),
    strategy,
    versions: [{ versionNumber: 1, data: strategy, changeRequest: "Initial", createdAt: new Date().toISOString() }],
  }, ownerA);

  const capturedCalls = [];
  const providerPayloads = [];
  const nativeAsk = createAskResponsesService({ getClient: () => ({
    responses: { create: async function* (payload) {
      providerPayloads.push(payload);
      yield { type: "response.completed", response: { status: "completed", output: [
        { type: "message", content: [{ type: "output_text", text: "Synthetic verified reply", annotations: [] }] },
      ] } };
    } },
  }) });
  const recordedLearning = [];
  let activeActor = userA;
  let forceGuest = false;

  const app = express();
  app.use(express.json(), (req, _res, next) => {
    if (forceGuest) {
      req.user = null;
      req.ownerId = "guest_test_1";
      req.guestOwnerId = "guest_test_1";
      req.auth = null;
    } else {
      req.user = activeActor;
      req.ownerId = activeActor.id;
      req.auth = { user: activeActor, sessionId: `sess-${activeActor.id}` };
    }
    req.securityContext = {
      ownerId: req.ownerId,
      guest: !req.user,
      privacySnapshot: req.user ? privacySnapshot(req.user) : null,
      assertAuthorized: async () => { await req.securityContext.assertResources?.(); },
    };
    next();
  });
  app.use("/api/split-view", createSplitViewRouter(splitView));
  app.post(
    "/api/ask",
    guardSplitAsk(splitView),
    createAskHandler({
    plannerRepository: null, researchService: null,
      chatRepository: chats,
      strategyRepository: strategies,
      learningLoop: {
        createInteractionId: () => randomUUID(),
        async recordInteraction(entry) { recordedLearning.push(entry); },
        async recordSignal() {},
      },
      telemetryService: { async trackAskQuery() {} },
      sanitizeGroundingMetadata: (m) => m,
      configured: () => true,
      generateAsk: async (params) => {
        capturedCalls.push(params);
        return nativeAsk(params);
      },
    }),
  );

  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Link Split View for User A
  const workspaceId = randomUUID();
  const linkId = randomUUID();
  const linkRes = await fetch(`${baseUrl}/api/split-view/link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, linkId, sequence: 1, buildId: savedStrategy.id, savedId: savedStrategy.id, chatId: null }),
  });
  assert.equal(linkRes.status, 204);

  const ask = (body) => fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify(body),
  });

  // 1. Standard Ask with attached strategyId
  const stdRes = await ask({
    messages: [{ role: "user", content: "Nəticəni xülasə et" }],
    strategyId: savedStrategy.id,
    googleSearchEnabled: false,
  });
  const stdBody = await stdRes.json();
  assert.equal(stdRes.status, 200, JSON.stringify(stdBody));

  // 2. Split View / Dual View Ask Luna (Summary -> BUILD_ROUTER_MODEL / gpt-6-luna)
  const lunaRes = await ask({
    messages: [{ role: "user", content: "Nəticəni xülasə et" }],
    splitView: { workspaceId, linkId },
    googleSearchEnabled: false,
  });
  assert.equal(lunaRes.status, 200);

  // 3. Split View / Dual View Ask Terra (brand-relevant strategic risk evaluation -> ASK_RESPONSES_MODEL / gpt-6.1-terra)
  const terraRes = await ask({
    messages: [{ role: "user", content: "Bizim brend üçün bu nəticənin əsas strateji risklərini qiymətləndir" }],
    splitView: { workspaceId, linkId },
    googleSearchEnabled: false,
  });
  assert.equal(terraRes.status, 200);

  assert.equal(capturedCalls.length, 3);
  const [stdCall, lunaCall, terraCall] = capturedCalls;
  assert.equal(stdCall.model, ASK_RESPONSES_MODEL);
  assert.equal(lunaCall.model, BUILD_ROUTER_MODEL);
  assert.equal(providerPayloads[1].reasoning.effort, "low");
  assert.equal(terraCall.model, ASK_RESPONSES_MODEL);
  assert.equal(providerPayloads[2].reasoning.effort, "medium");

  // Provider-request-level Personalization Parity across Standard Ask, Split Luna and Split Terra
  for (const call of [stdCall, lunaCall, terraCall]) {
    assert.ok(call.personalizationContext.includes("Always highlight unit economics"), `${call.model} must receive customInstructions`);
    assert.ok(call.personalizationContext.includes("maksimum büdcə $50k"), `${call.model} must receive constraint memory`);
    assert.ok(!call.personalizationContext.includes("OtherTenantSecretBrand"), "never leak other tenant data");
  }
  assert.ok(terraCall.personalizationContext.includes("SyntheticNordicLabs"), "brand-relevant Split Terra must receive brand profile");
  assert.equal(lunaCall.personalizationContext, stdCall.personalizationContext, "Split View Luna must have exact personalization parity with Standard Ask");
  assert.ok(lunaCall.referenceContext.includes("<linked_build_json>"), "Luna Split Build context must be XML-fenced");
  assert.ok(terraCall.referenceContext.includes("<linked_build_json>"), "Terra Split Build context must be XML-fenced");

  const linkedPayload = payload => {
    const reference = payload.input.at(-1).content.find(part => part.text?.includes("<linked_build_json>"));
    return JSON.parse(reference.text.match(/<linked_build_json>\n([\s\S]+)\n<\/linked_build_json>/)[1]);
  };
  for (const payload of providerPayloads.slice(1, 3)) {
    assert.equal(linkedPayload(payload).output.result.sections[0].content, strategy.sections[0].content);
    assert.match(payload.instructions, /latest request indicates Azerbaijani/);
    assert.equal(payload.tools, undefined);
  }

  const groundedDate = new Date(Date.now() - 86_400_000).toISOString();
  const groundedResult = { ...strategy,
    sections: [{ ...strategy.sections[0], content: `${strategy.sections[0].content} [Source](https://example.test/source-private)` }, ...strategy.sections.slice(1)],
    orchestration: { searchGrounded: true, firstGroundedAt: groundedDate, sources: [{ title: "Raw provenance", url: "https://example.test/internal" }] },
  };
  const grounded = await strategies.create({
    brief: "User-owned launch brief",
    clientSaveId: randomUUID(),
    strategy: groundedResult,
    versions: [{ versionNumber: 1, data: groundedResult, changeRequest: "Initial", createdAt: new Date().toISOString() }],
  }, ownerA);
  const groundedRef = { workspaceId: randomUUID(), linkId: randomUUID() };
  const groundedLink = await fetch(`${baseUrl}/api/split-view/link`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...groundedRef, sequence: 1, buildId: grounded.id, savedId: grounded.id, chatId: null }),
  });
  assert.equal(groundedLink.status, 204);
  const statusRes = await fetch(`${baseUrl}/api/split-view/status/${groundedRef.workspaceId}/${groundedRef.linkId}`);
  assert.equal((await statusRes.json()).snapshot.context, "ready");
  const groundedAsk = await ask({ messages: [{ role: "user", content: "Konteksti görürsən?" }], splitView: groundedRef });
  assert.equal(groundedAsk.status, 200);
  const groundedOutput = await groundedAsk.json();
  const payload = providerPayloads.at(-1);
  const linked = linkedPayload(payload);
  assert.equal(linked.output.completeness.coverage.mode, "full");
  assert.equal(linked.output.groundedBuildReferenceAt, groundedDate);
  assert.match(linked.output.result.sections[0].content, /173 AZN.*27-seat pilot/);
  assert.equal(payload.tools, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /example\.test|Raw provenance|searchGrounded/);
  assert.equal(groundedOutput.chat.messages.at(-1).searchGrounded, true);
  assert.equal(groundedOutput.chat.messages.at(-1).groundedAt, groundedDate);
  assert.equal(recordedLearning.at(-1).onlyNecessaryData, true);
  const reverseWorkspace = randomUUID();
  const observerReq = {
    ownerId: ownerA, user: userA, auth: { sessionId: `sess-${ownerA}` },
    get(name) {
      return { "X-Helmer-Workspace-Id": reverseWorkspace, "X-Helmer-Build-Id": grounded.id }[name];
    },
  };
  await splitView.link(observerReq, {
    workspaceId: reverseWorkspace, linkId: randomUUID(), sequence: 1,
    buildId: grounded.id, savedId: grounded.id, chatId: groundedOutput.chat.id,
  });
  const observer = splitView.observe(observerReq, "refining", { brief: grounded.brief }, undefined, grounded.id);
  assert.equal(await observer.askContext(), "", "Grounded Build-derived Ask turns must not flow back into Build");
  observer.fail();
  await observer.flush();
  const standaloneGroundedAsk = await ask({
    messages: [{ role: "user", content: "Summarize this strategy" }],
    strategyId: grounded.id, googleSearchEnabled: false,
  });
  assert.equal(standaloneGroundedAsk.status, 422);
  assert.equal((await standaloneGroundedAsk.json()).code, "GROUNDED_STRATEGY_RESTRICTED");

  // Learning loop redacts Split View Ask content
  const splitLearning = recordedLearning.slice(-2);
  for (const entry of splitLearning) {
    assert.equal(entry.onlyNecessaryData, true);
    assert.equal(entry.userPrompt, "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]");
  }

  // 4. Personalization disabled -> completely excluded in Split View
  activeActor = makeSyntheticUser(ownerA, { settings: { personalIntelligence: false, modelImprovement: false } });
  const noPersRes = await ask({
    messages: [{ role: "user", content: "Nəticəni xülasə et" }],
    splitView: { workspaceId, linkId },
    googleSearchEnabled: false,
  });
  assert.equal(noPersRes.status, 200);
  assert.equal(capturedCalls.at(-1).personalizationContext || "", "", "personalization must be completely omitted when disabled");

  // 5. Cross-user IDOR attempt: User B cannot use User A's Split View link
  activeActor = userB;
  const idorRes = await ask({
    messages: [{ role: "user", content: "Nəticəni xülasə et" }],
    splitView: { workspaceId, linkId },
    googleSearchEnabled: false,
  });
  assert.equal(idorRes.status, 404);

  // 6. Revocation takes immediate effect
  activeActor = userA;
  const unlinkRes = await fetch(`${baseUrl}/api/split-view/link/${workspaceId}/${linkId}/2`, { method: "DELETE" });
  assert.equal(unlinkRes.status, 204);
  const afterUnlink = await ask({
    messages: [{ role: "user", content: "Nəticəni xülasə et" }],
    splitView: { workspaceId, linkId },
    googleSearchEnabled: false,
  });
  assert.equal(afterUnlink.status, 404);

  // 7. Guest users cannot invoke gpt-6.2-sol
  forceGuest = true;
  const beforeGuestCalls = capturedCalls.length;
  const guestSol = await ask({
    messages: [{ role: "user", content: "Hello" }],
    model: SOL_RESPONSES_MODEL,
    googleSearchEnabled: false,
  });
  assert.equal(guestSol.status, 403);
  assert.equal((await guestSol.json()).code, "AUTH_REQUIRED");
  assert.equal(capturedCalls.length, beforeGuestCalls);
  const guestAuto = await ask({
    messages: [{ role: "user", content: "Hello" }],
    model: "auto",
    googleSearchEnabled: false,
  });
  assert.equal(guestAuto.status, 200);
  assert.equal((await guestAuto.json()).model, ASK_RESPONSES_MODEL);
  assert.equal(capturedCalls.at(-1).model, ASK_RESPONSES_MODEL);
});

test("Oversized unsaved Build & oversized non-section fields never falsely report coverage.mode='full' and X-Helmer-Split-Linked=false blocks revoked Ask context", async () => {
  const bigSection = (idx) => ({
    id: `sec_${idx}`,
    title: `Section ${idx}`,
    summary: `Summary ${idx}`,
    content: `Detailed analysis ${idx} ` + "x".repeat(4000),
    bullets: ["Point A", "Point B"],
  });
  const huge = {
    ...strategyFixture(),
    sections: Array.from({ length: 15 }, (_, i) => bigSection(i + 1)),
  };
  const firstPass = serializeSplitStrategy(huge, { maxChars: 12_000 });
  assert.equal(firstPass.coverage.mode, "retrieved");
  assert.equal(firstPass.coverage.truncated, true);

  // Re-serializing the pre-truncated unsaved result must STILL signal retrieved/truncated, NEVER full
  const secondPass = serializeSplitStrategy(firstPass.result, { maxChars: 48_000 });
  assert.equal(secondPass.coverage.mode, "retrieved");
  assert.equal(secondPass.coverage.truncated, true);

  // Oversized base (non-section fields) is bounded and explicitly marked truncated
  const hugeBase = {
    ...strategyFixture(),
    summary: "S".repeat(5000),
    actionPlan: Array.from({ length: 20 }, (_, i) => ({ phase: `P${i}`, actions: ["A".repeat(400)] })),
  };
  const boundedBase = serializeSplitStrategy(hugeBase, { maxChars: 3000 });
  assert.equal(boundedBase.coverage.mode, "retrieved");
  assert.equal(boundedBase.coverage.truncated, true);

  // X-Helmer-Split-Linked: false prevents Build from reading Ask context right after closing Split View
  const chats = memoryChats();
  const ownerId = randomUUID();
  const chatId = randomUUID();
  chats.seed({ id: chatId, ownerId, revision: 1, messages: [{ role: "user", content: "Confidential chat turn" }] });
  const splitView = createSplitView({ enabled: true, chats, strategies: { async getById() { return null; } } });
  const workspaceId = randomUUID();
  const linkId = randomUUID();
  const buildId = randomUUID();
  const baseReq = { ownerId, user: { id: ownerId }, auth: { sessionId: "s1" }, get: () => "" };
  await splitView.link(baseReq, { workspaceId, linkId, sequence: 1, buildId, savedId: null, chatId });

  const closedReq = {
    ...baseReq,
    get: (h) => ({
      "X-Helmer-Workspace-Id": workspaceId,
      "X-Helmer-Build-Id": buildId,
      "X-Helmer-Split-Linked": "false",
    }[h] || ""),
  };
  const observer = splitView.observe(closedReq, "generating", { brief: "Test" }, new AbortController().signal);
  assert.equal(await observer.askContext(), "", "closed Split View Build must not read revoked Ask context");
});

test("User repository increments privacyEpoch when tone changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-user-tone-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = new FileUserRepository(join(dir, "users.json"), null, { cloud: false });
  const created = await repo.create({
    fullName: "Tone Tester",
    email: "tone@synthetic.local",
    username: "toneuser",
    passwordHash: "hash",
    settings: { tone: "professional" },
  });
  const before = created.privacyEpoch || 0;
  const updated = await repo.update(created.id, { settings: { tone: "casual" } });
  assert.equal(updated.privacyEpoch, before + 1);
  const { user: updated2 } = await repo.updateSettingsAtomically(created.id, (settings) => ({
    settings: { ...settings, tone: "analytical" },
    modified: true,
  }));
  assert.equal(updated2.privacyEpoch, before + 2);
});

test("Live Follow client preserves following across initial Ask chatId creation, handles planned reconnects cleanly, and Mobile Dual View i18n keys exist", async () => {
  const buildId = randomUUID();
  const chatId = randomUUID();
  const requests = [];
  const ws = createSplitWorkspace({
    request: async (url, init) => {
      requests.push({ url, method: init?.method || "GET" });
      if (url.includes("/link") && init?.method === "POST") return new Response(null, { status: 204 });
      if (url.includes("/events/")) return new Response("");
      return Response.json({ snapshot: { buildId, version: 1, status: "generating", events: [{ version: 1, stage: "generating", at: Date.now() }] } });
    },
    readEvents: async (_reader, onEvent) => {
      onEvent({ snapshot: { buildId, version: 1, status: "generating", events: [{ version: 1, stage: "generating", at: Date.now() }] } });
      onEvent({ done: true, reason: "reconnect" });
    },
    identity: () => "1:user-a",
    changed: () => {},
  });

  // Closed Split View emits X-Helmer-Split-Linked: false
  assert.equal(ws.buildHeaders(buildId)["X-Helmer-Split-Linked"], "false");
  ws.open();
  assert.equal(ws.buildHeaders(buildId)["X-Helmer-Split-Linked"], undefined);

  ws.sync({ buildId, savedId: null, chatId: null }, "generating");
  await new Promise(r => setTimeout(r, 20));
  ws.follow();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ws.state.following, true);
  // Planned reconnect must NOT flash "disconnected"
  assert.notEqual(ws.state.connection, "disconnected");

  // First Ask turn creates chatId (null -> uuid): Live Follow and notices MUST be preserved!
  ws.sync({ buildId, savedId: null, chatId }, "generating");
  assert.equal(ws.state.following, true, "Live Follow must survive chatId creation on first Ask turn");
  assert.equal(ws.state.notices.length, 1);
  ws.close();

  // Verify Dual View mobile terminology vs Desktop Split View terminology
  assert.equal(TRANSLATIONS.az.split.openMenu, "Split-view aç");
  assert.equal(TRANSLATIONS.az.split.openMenuMobile, "Dual View aç");
  assert.equal(TRANSLATIONS.az.split.closeMobile, "Dual View-u bağla");
  assert.equal(TRANSLATIONS.en.split.openMenu, "Open split view");
  assert.equal(TRANSLATIONS.en.split.openMenuMobile, "Open Dual View");
  assert.equal(TRANSLATIONS.en.split.closeMobile, "Close Dual View");

  // Verify script.js uses dynamic Dual View helpers for mobile/tablet breakpoint
  const scriptSrc = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
  assert.match(scriptSrc, /splitOpenLabel\(/);
  assert.match(scriptSrc, /splitCloseTitle\(/);
});
