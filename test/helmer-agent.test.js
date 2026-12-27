import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FilePlannerRepository } from "../src/repositories/file-planner-repository.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { isGroundedAssistantMessage, MAX_GROUNDED_CHAT_RETENTION_MS } from "../src/services/ai/grounded-chat-retention.js";
import { getRelevantUserContext } from "../src/services/ai/personal-context.js";
import {
  AGENT_HELIUM_EFFORTS,
  AGENT_HELIUM_MODEL,
  AGENT_SOL_EFFORTS,
  AGENT_SOL_MODEL,
  isAgentFallbackEligibleError,
  resolveAgentAutoRoute,
  resolveAgentFallbackRoute,
} from "../src/services/ai/agent-routing.js";
import {
  createAgentService,
  planLocalAgentContext,
  sanitizeCodingAgentHandoff,
  collectAcceptedCodingHandoffs,
  isDuplicateAcceptedCodingHandoff,
} from "../src/services/ai/agent-service.js";
import { createAgentRouter } from "../src/http/agent-router.js";
import { LANGUAGES, TRANSLATIONS } from "../public/i18n.js";

function deferred() {
  return Promise.withResolvers();
}

function makeRes() {
  const headers = new Map();
  let statusCode = 200;
  let jsonBody = null;
  let ended = false;
  const listeners = new Map();
  const res = {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    headersSent: false,
    setHeader(name, value) { headers.set(String(name).toLowerCase(), value); },
    getHeader(name) { return headers.get(String(name).toLowerCase()); },
    status(code) { statusCode = code; res.statusCode = code; return res; },
    json(body) { jsonBody = body; ended = true; res.writableEnded = true; res.headersSent = true; return res; },
    write() { return true; },
    flush() {},
    flushHeaders() { res.headersSent = true; },
    end() { ended = true; res.writableEnded = true; return res; },
    once(event, cb) { listeners.set(event, [...(listeners.get(event) || []), cb]); return res; },
    on(event, cb) { listeners.set(event, [...(listeners.get(event) || []), cb]); return res; },
    off() { return res; },
    getStatus: () => statusCode,
    getBody: () => jsonBody,
    isEnded: () => ended,
  };
  return res;
}

async function invokeRouter(router, { method, url, body = undefined, headers = {}, user = null, ownerId = null }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId || user?.id || "guest_anon";
    req.auth = user ? { sessionId: "sess-1", user } : null;
    next();
  });
  app.use("/api/agent", router);
  return new Promise((resolve) => {
    const req = {
      method,
      url: `/api/agent${url}`,
      originalUrl: `/api/agent${url}`,
      path: `/api/agent${url}`,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      body,
      user,
      ownerId: ownerId || user?.id || "guest_anon",
      auth: user ? { sessionId: "sess-1", user } : null,
      get(name) { return this.headers[String(name).toLowerCase()]; },
      on() { return this; },
      once() { return this; },
      off() { return this; },
    };
    const res = makeRes();
    const origJson = res.json.bind(res);
    const origEnd = res.end.bind(res);
    res.json = (payload) => { origJson(payload); resolve({ status: res.getStatus(), body: payload }); return res; };
    res.end = () => { origEnd(); resolve({ status: res.getStatus(), body: res.getBody() }); return res; };
    app.handle(req, res, () => resolve({ status: 404, body: { code: "NOT_FOUND" } }));
  });
}

async function waitForRunStatus(service, ownerId, runId, targetStatuses, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  const targets = new Set(Array.isArray(targetStatuses) ? targetStatuses : [targetStatuses]);
  while (Date.now() < deadline) {
    const run = await service.getRun(ownerId, runId);
    if (run && targets.has(run.status)) return run;
    await new Promise((r) => setTimeout(r, 15));
  }
  const last = await service.getRun(ownerId, runId);
  throw new Error(`Timed out waiting for run ${runId} to reach ${[...targets].join("|")}; last=${last?.status}`);
}

function makeAgentTurn(overrides = {}) {
  return {
    plan: ["Check Planner tasks"],
    toolCalls: [],
    artifacts: [],
    summary: "Done.",
    done: true,
    ...overrides,
  };
}

async function approveAllPendingExternal(service, ownerId, runId) {
  let current = await service.getRun(ownerId, runId);
  for (let round = 0; round < 6 && current; round += 1) {
    if (current.status === "working") {
      current = await waitForRunStatus(service, ownerId, runId, ["awaiting_approval", "completed", "stopped", "failed"]);
    }
    if (current.status !== "awaiting_approval") return current;
    const pending = (current.approvals || []).filter((a) => a.kind === "external_tool" && a.status === "pending");
    if (pending.length === 0) return current;
    for (const action of pending) {
      await service.decideApproval({
        ownerId,
        runId,
        actionId: action.actionId,
        approvalToken: action.approvalToken,
        decision: "approve",
        idempotencyKey: `idem_ext_approve_${action.actionId}`,
        toolName: action.toolName,
        connector: action.connector,
        paramsHash: action.paramsHash,
        requireExternalVerification: true,
      });
    }
    current = await waitForRunStatus(service, ownerId, runId, ["awaiting_approval", "completed", "stopped", "failed"]);
  }
  return current;
}

test("1. Auto routing: stage/intent/structure-based routing caps plan/discovery/research at LOW and reserves HIGH for deep synthesize", () => {
  const trivial = resolveAgentAutoRoute({ prompt: "List tasks" });
  assert.equal(trivial.model, AGENT_HELIUM_MODEL);
  assert.equal(trivial.mode, "auto");
  assert.equal(trivial.effort, "minimal");
  assert.equal(trivial.vertexThinkingLevel, "MINIMAL");
  assert.equal(trivial.routeReason, "stage=plan:trivial_minimal");
  assert.ok(AGENT_HELIUM_EFFORTS.includes(trivial.effort));

  // Plan stage caps at LOW even when tools or keywords exist
  const planSingleTool = resolveAgentAutoRoute({
    prompt: "Prioritet tapşırıqlarımı çıxar və bu həftə üçün plan qur",
    toolCount: 1,
    stage: "plan",
  });
  assert.equal(planSingleTool.model, AGENT_HELIUM_MODEL);
  assert.equal(planSingleTool.effort, "low");
  assert.equal(planSingleTool.vertexThinkingLevel, "LOW");
  assert.equal(planSingleTool.routeReason, "stage=plan:capped_low");

  // Synthesize stage escalates to MEDIUM for multi-source/constrained comparison
  const medium = resolveAgentAutoRoute({
    prompt: "Compare multiple sources and prioritize tasks under strict budget and deadline constraints",
    toolCount: 2,
    stage: "synthesize",
  });
  assert.equal(medium.model, AGENT_HELIUM_MODEL);
  assert.equal(medium.effort, "medium");
  assert.equal(medium.vertexThinkingLevel, "MEDIUM");

  // Synthesize stage allows HIGH ONLY for deep multi-variable strategic trade-off / root-cause analysis
  const highHelium = resolveAgentAutoRoute({
    prompt: "Evaluate strategic trade-offs across competitor pricing and market positioning for our Q1 launch",
    stage: "synthesize",
  });
  assert.equal(highHelium.model, AGENT_HELIUM_MODEL);
  assert.equal(highHelium.effort, "high");
  assert.equal(highHelium.vertexThinkingLevel, "HIGH");
  assert.equal(highHelium.routeReason, "synth:deep_tradeoff_or_root_cause");

  const complex = resolveAgentAutoRoute({
    prompt: "Perform comprehensive market research and competitor analysis for our Q1 launch, then update our Build brief and add Planner tasks.",
    modulesInvolved: ["planner", "build", "research"],
    contextChars: 9500,
    historyCount: 8,
    stage: "research",
  });
  assert.equal(complex.model, AGENT_SOL_MODEL);
  assert.equal(complex.provider, "openai");
  assert.ok(AGENT_SOL_EFFORTS.includes(complex.effort));
  assert.ok(["high", "xhigh", "max"].includes(complex.effort));

  const maxSol = resolveAgentAutoRoute({
    prompt: "Exhaustive end-to-end overhaul with systematic verification of contradictory evidence and multi-phase financial model across all modules.",
    contextChars: 18000,
    historyCount: 20,
    modulesInvolved: ["planner", "build", "research"],
    stage: "research",
  });
  assert.equal(maxSol.model, AGENT_SOL_MODEL);
  assert.equal(maxSol.effort, "max");

  // Bidirectional stage-aware fallback routes
  const toSol = resolveAgentFallbackRoute(medium);
  assert.equal(toSol.model, AGENT_SOL_MODEL);
  assert.equal(toSol.fallbackFromModel, AGENT_HELIUM_MODEL);

  // Plan/research fallback MUST cap at LOW even when primary Sol effort was max
  const toHeliumResearch = resolveAgentFallbackRoute(maxSol);
  assert.equal(toHeliumResearch.model, AGENT_HELIUM_MODEL);
  assert.equal(toHeliumResearch.fallbackFromModel, AGENT_SOL_MODEL);
  assert.equal(toHeliumResearch.vertexThinkingLevel, "LOW");

  // Synthesize fallback allows HIGH for deep high-effort Sol routes
  const toHeliumSynth = resolveAgentFallbackRoute(maxSol, { stage: "synthesize" });
  assert.equal(toHeliumSynth.model, AGENT_HELIUM_MODEL);
  assert.equal(toHeliumSynth.fallbackFromModel, AGENT_SOL_MODEL);
  assert.equal(toHeliumSynth.vertexThinkingLevel, "HIGH");

  // Fallback eligibility rules
  assert.equal(isAgentFallbackEligibleError(Object.assign(new Error("down"), { code: "AI_PROVIDER_UNAVAILABLE" })), true);
  assert.equal(isAgentFallbackEligibleError(Object.assign(new Error("timeout"), { code: "ASK_PROVIDER_TIMEOUT" })), true);
  assert.equal(isAgentFallbackEligibleError(Object.assign(new Error("abort"), { name: "AbortError" })), false);
  assert.equal(isAgentFallbackEligibleError(Object.assign(new Error("budget"), { code: "DAILY_BUDGET_EXCEEDED" })), false);
  assert.equal(isAgentFallbackEligibleError(Object.assign(new Error("safety"), { code: "AI_SAFETY_BLOCKED" })), false);
});

test("2. Router enforces auth, Auto-only strict schema, Idempotency-Key, and UUID validation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-router-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-secret-key-123456",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => ({ text: JSON.stringify(makeAgentTurn()) }),
      },
    }),
  });
  t.after(() => service.shutdown());

  const router = createAgentRouter({ agentService: service });
  const user = { id: randomUUID(), status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };

  // Guest blocked
  const guestRes = await invokeRouter(router, { method: "GET", url: "/threads", user: null, ownerId: "guest_123" });
  assert.equal(guestRes.status, 401);

  // Manual model selection rejected
  const manualModel = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user,
    headers: { "Idempotency-Key": "idem-agent-test-0001" },
    body: { prompt: "List tasks", model: "gpt-6.2-sol" },
  });
  assert.equal(manualModel.status, 400);
  assert.equal(manualModel.body.code, "VALIDATION_ERROR");

  // Manual effort override rejected
  const manualEffort = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user,
    headers: { "Idempotency-Key": "idem-agent-test-0002" },
    body: { prompt: "List tasks", effort: "high" },
  });
  assert.equal(manualEffort.status, 400);

  // Missing Idempotency-Key rejected
  const missingIdem = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user,
    body: { prompt: "List tasks" },
  });
  assert.equal(missingIdem.status, 400);
  assert.equal(missingIdem.body.code, "IDEMPOTENCY_KEY_REQUIRED");

  // Invalid UUID rejected
  const badUuid = await invokeRouter(router, { method: "GET", url: "/threads/not-a-uuid", user });
  assert.equal(badUuid.status, 400);

  // Valid Auto run succeeds
  const okRes = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user,
    headers: { "Idempotency-Key": "idem-agent-test-0003" },
    body: { prompt: "List tasks", mode: "auto", language: "en" },
  });
  assert.equal(okRes.status, 202);
  assert.equal(okRes.body.run.mode, "auto");
  await waitForRunStatus(service, user.id, okRes.body.run.runId, "completed");
  await service.shutdown();
});

test("3. Server-side approval gate blocks mutations until explicit valid approve; reject leaves stores clean; replay is idempotent", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userA = { id: ownerA, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };
  const userB = { id: ownerB, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const strategy = await strategyRepository.create({
    clientSaveId: randomUUID(),
    brief: "Initial SaaS growth brief",
    answers: [],
    assumptions: [],
    strategy: {
      title: "Growth Plan",
      summary: "Initial summary",
      context: { business: "SaaS", objective: "Grow", market: "B2B", targetAudience: "SMBs" },
      sections: [
        { id: "sec_gtm", title: "Go-to-Market", summary: "Old GTM", content: "Old GTM content", bullets: [] },
        { id: "sec_ops", title: "Operations", summary: "Ops", content: "Ops content", bullets: [] },
        { id: "sec_kpi", title: "KPIs", summary: "KPIs", content: "KPI content", bullets: [] },
      ],
      priorities: [{ title: "Onboarding", description: "Fix onboarding", priority: "high" }],
      actionPlan: [{ phase: "P1", actions: ["Ship flow"], expectedOutcome: "Higher activation" }],
      kpis: [{ name: "Activation", reason: "Key metric", target: "40%" }],
      risks: [],
      assumptions: [],
      nextSteps: ["Audit funnel"],
    },
    versions: [{
      id: randomUUID(),
      versionNumber: 1,
      createdAt: new Date().toISOString(),
      data: { title: "Growth Plan", summary: "Initial summary" },
    }],
  }, ownerA);

  let callCount = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-approval-secret-99999",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          callCount += 1;
          if (callCount === 1) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Propose task additions and brief section update"],
                toolCalls: [
                  {
                    name: "planner_add_tasks",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: [
                      { title: "Launch pricing page", timeframe: "This week", priority: "high", strategyId: strategy.id, strategyTitle: "Growth Plan" },
                    ],
                    taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  },
                  {
                    name: "build_update_brief",
                    statusFilter: null, priorityOnly: null, strategyId: strategy.id, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null,
                    sectionUpdates: [
                      { sectionId: "sec_gtm", title: null, summary: "Updated GTM", content: "New outbound + partner GTM content", bullets: null },
                    ],
                  },
                ],
                summary: "Waiting for your approval.",
                done: true,
              })),
            };
          }
          return { text: JSON.stringify(makeAgentTurn()) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const router = createAgentRouter({ agentService: service });
  const startRes = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user: userA,
    headers: { "Idempotency-Key": "idem-approval-start-001" },
    body: { prompt: "Add a launch task and update the GTM brief section", language: "en" },
  });
  assert.equal(startRes.status, 202);
  const runId = startRes.body.run.runId;

  const awaiting = await waitForRunStatus(service, ownerA, runId, "awaiting_approval");
  assert.equal(awaiting.approvals.length, 2);

  // CRITICAL: Zero mutations occurred before user approval!
  assert.equal((await plannerRepository.list(ownerA)).length, 0);
  assert.equal((await strategyRepository.getById(strategy.id, ownerA)).strategy.sections[0].content, "Old GTM content");

  const addAction = awaiting.approvals.find((a) => a.toolName === "planner_add_tasks");
  const briefAction = awaiting.approvals.find((a) => a.toolName === "build_update_brief");
  assert.ok(addAction.approvalToken);
  assert.equal(briefAction.preview.diffs[0].before, "Old GTM content");
  assert.equal(briefAction.preview.diffs[0].after, "New outbound + partner GTM content");

  // Forged token rejected
  const forged = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${addAction.actionId}/approve`,
    user: userA,
    headers: { "Idempotency-Key": "idem-forged-token-0001" },
    body: { approvalToken: "forged-token-value-123456" },
  });
  assert.equal(forged.status, 403);
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // Wrong owner rejected
  const crossTenant = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${addAction.actionId}/approve`,
    user: userB,
    headers: { "Idempotency-Key": "idem-cross-tenant-0001" },
    body: { approvalToken: addAction.approvalToken },
  });
  assert.equal(crossTenant.status, 403);
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // Valid approve executes Planner mutation once
  const approvedAdd = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${addAction.actionId}/approve`,
    user: userA,
    headers: { "Idempotency-Key": "idem-approve-add-0001" },
    body: { approvalToken: addAction.approvalToken, note: "Looks good" },
  });
  assert.equal(approvedAdd.status, 200);
  assert.equal(approvedAdd.body.action.status, "executed");
  assert.equal((await plannerRepository.list(ownerA)).length, 1);

  // Idempotent replay with same Idempotency-Key does not duplicate
  const replay = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${addAction.actionId}/approve`,
    user: userA,
    headers: { "Idempotency-Key": "idem-approve-add-0001" },
    body: { approvalToken: addAction.approvalToken },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal((await plannerRepository.list(ownerA)).length, 1);

  // Second approve with new Idempotency-Key returns 409
  const duplicate = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${addAction.actionId}/approve`,
    user: userA,
    headers: { "Idempotency-Key": "idem-approve-add-0002" },
    body: { approvalToken: addAction.approvalToken },
  });
  assert.equal(duplicate.status, 409);

  // Rejecting brief update applies ZERO changes and completes the run
  const rejectedBrief = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${runId}/approvals/${briefAction.actionId}/reject`,
    user: userA,
    headers: { "Idempotency-Key": "idem-reject-brief-0001" },
    body: { approvalToken: briefAction.approvalToken, note: "Keep old GTM" },
  });
  assert.equal(rejectedBrief.status, 200);
  assert.equal(rejectedBrief.body.action.status, "rejected");
  assert.equal(rejectedBrief.body.run.status, "completed");
  assert.equal((await strategyRepository.getById(strategy.id, ownerA)).strategy.sections[0].content, "Old GTM content");
});

test("4. History isolation: Agent threads never leak into Ask history, Ask context, or cross-tenant reads", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-isolation-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  // Create regular Ask chat
  const askChat = await chatRepository.saveChat({
    ownerId: ownerA,
    title: "Normal Ask Conversation",
    messages: [{ role: "user", content: "Explain pricing strategy" }],
  });

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-iso-secret-12345",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => ({
          text: JSON.stringify(makeAgentTurn({ summary: "Agent secret workflow roadmap" })),
        }),
      },
    }),
  });
  t.after(() => service.shutdown());

  const { threadId: agentThreadId, run } = await service.startRun({
    ownerId: ownerA,
    prompt: "Confidential agent workflow roadmap task",
    idempotencyKey: "idem-agent-iso-00001",
    language: "en",
  });
  await waitForRunStatus(service, ownerA, run.runId, "completed");

  // Default Ask list excludes Agent thread
  const askList = await chatRepository.list(ownerA);
  assert.equal(askList.length, 1);
  assert.equal(askList[0].id, askChat.id);

  // Scoped Ask getById / delete cannot access Agent thread
  assert.equal(await chatRepository.getById(agentThreadId, ownerA, { scope: "ask" }), null);
  assert.equal(await chatRepository.delete(agentThreadId, ownerA, { scope: "ask" }), false);

  // Agent list excludes Ask chat
  const agentThreads = await service.listThreads(ownerA);
  assert.equal(agentThreads.length, 1);
  assert.equal(agentThreads[0].id, agentThreadId);

  // Agent getThread / deleteThread cannot access Ask chat
  assert.equal(await service.getThread(ownerA, askChat.id), null);
  assert.equal(await service.deleteThread(ownerA, askChat.id), false);

  // Cross-tenant isolation
  assert.equal((await service.listThreads(ownerB)).length, 0);
  assert.equal(await service.getThread(ownerB, agentThreadId), null);
  assert.equal(await service.getRun(ownerB, run.runId), null);

  // Ask personal context excludes Agent threads
  const ctx = await getRelevantUserContext({
    ownerId: ownerA,
    userMessage: "workflow roadmap",
    chatRepository,
    strategyRepository,
  });
  assert.doesNotMatch(ctx, /Confidential agent workflow roadmap task/i);

  // Fresh AgentService instance restores durable run from Build Background Job store
  const restartedService = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-iso-secret-12345",
  });
  t.after(() => restartedService.shutdown());
  const restoredRun = await restartedService.getRun(ownerA, run.runId);
  assert.equal(restoredRun.status, "completed");
  assert.equal(restoredRun.summary, "Agent secret workflow roadmap");
});

test("5. Cancel stops an in-flight Agent run cleanly and fallback switches gemini-helium -> gpt-6.2-sol", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-cancel-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const started = deferred();
  let aborted = false;

  const cancelService = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    getVertexClientFn: () => ({
      models: {
        generateContent: (_req) => new Promise((_resolve, reject) => {
          started.resolve();
          const sig = _req.config?.abortSignal;
          sig?.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          }, { once: true });
        }),
      },
    }),
  });
  t.after(() => cancelService.shutdown());

  const { run } = await cancelService.startRun({
    ownerId: ownerA,
    prompt: "List tasks",
    idempotencyKey: "idem-agent-cancel-001",
    language: "en",
  });
  await started.promise;
  await cancelService.cancelRun(ownerA, run.runId);
  const stopped = await waitForRunStatus(cancelService, ownerA, run.runId, "stopped");
  assert.equal(stopped.status, "stopped");
  assert.equal(aborted, true);

  // Automatic failover from gemini-helium to gpt-6.2-sol
  let openAiCalled = false;
  const fallbackService = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          throw Object.assign(new Error("Vertex down"), { code: "AI_PROVIDER_UNAVAILABLE", status: 503 });
        },
      },
    }),
    getOpenAIClientFn: () => ({
      responses: {
        create: async function* () {
          openAiCalled = true;
          yield {
            type: "response.completed",
            response: {
              output: [{
                type: "message",
                content: [{ type: "output_text", text: JSON.stringify(makeAgentTurn({ summary: "Recovered via Sol" })) }],
              }],
            },
          };
        },
      },
    }),
  });
  t.after(() => fallbackService.shutdown());

  const fb = await fallbackService.startRun({
    ownerId: ownerA,
    prompt: "List tasks",
    idempotencyKey: "idem-agent-fallback-01",
    language: "en",
  });
  const doneFb = await waitForRunStatus(fallbackService, ownerA, fb.run.runId, "completed");
  assert.equal(openAiCalled, true);
  assert.equal(doneFb.summary, "Recovered via Sol");
  await cancelService.shutdown();
  await fallbackService.shutdown();
});

test("6. UI activation, zero innerHTML, Auto-only pill, and 5-language cliché-free localization parity", async () => {
  const [html, agentJs] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8"),
  ]);

  // Sidebar & rail Agent buttons are active
  assert.match(html, /id="agentNav"[^>]*>/);
  assert.doesNotMatch(html, /id="agentSoonBadge"/);
  assert.doesNotMatch(html, /id="agentNav"[^>]*disabled/);
  assert.doesNotMatch(html, /id="railAgentButton"[^>]*disabled/);
  assert.doesNotMatch(html, /id="agentNav"[^>]*is-coming-soon/);
  assert.doesNotMatch(html, /id="railAgentButton"[^>]*is-coming-soon/);

  // Zero dynamic innerHTML and no manual model selector/effort slider
  assert.doesNotMatch(agentJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(agentJs, /<select|effort-slider/i);
  assert.match(agentJs, /agent-auto-pill/);

  // Calm UI invariants: no developer telemetry (ms), no KPI stat tiles, no open plan box;
  // collapsed steps disclosure, date-grouped Activity history, Ask-matched Auto selector, + Connectors & New Chat icon present.
  assert.doesNotMatch(agentJs, /durationMs|durationSec|agent-metrics-strip|agent-metric-tile|agent-plan-block/);
  assert.match(agentJs, /agent-steps-disclosure/);
  assert.match(agentJs, /agent\.activity\.groups\./);
  assert.match(agentJs, /ask-model-selector-trigger agent-auto-pill/);
  assert.match(agentJs, /agent-plus-btn/);
  assert.match(agentJs, /agent-connectors-view/);
  assert.match(agentJs, /agent-new-chat-btn/);
  assert.match(agentJs, /ask-message-actions/);
  assert.match(agentJs, /ask-response-copy-btn/);
  assert.match(agentJs, /ask-response-positive-btn/);
  assert.match(agentJs, /ask-response-negative-btn/);

  // Every literal t("agent....") call without params must not reference a template requiring {param}
  for (const match of agentJs.matchAll(/\bt\(\s*"(agent\.[a-zA-Z0-9_.]+)"\s*\)/g)) {
    const fullKey = match[1];
    const parts = fullKey.split(".");
    /** @type {any} */
    let val = TRANSLATIONS.az;
    for (const p of parts) val = val?.[p];
    assert.equal(typeof val, "string", `Missing translation string for ${fullKey}`);
    assert.doesNotMatch(String(val), /\{[a-zA-Z0-9_]+\}/, `Uninterpolated placeholder in ${fullKey} called without params: ${val}`);
  }

  // Forbidden clichés absent across all 5 languages in agent catalog (Unicode-aware boundaries)
  const forbidden = /(?<![\p{L}\p{N}])(?:OS|Strategy OS|Core system|All-in-one|Super agent|AI-powered workspace|Magic|Next-gen)(?![\p{L}\p{N}])/iu;
  const checkStrings = (node, p = "") => {
    if (typeof node === "string") {
      assert.doesNotMatch(node, forbidden, `Forbidden cliché in ${p}: ${node}`);
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) checkStrings(v, `${p}.${k}`);
    }
  };
  for (const lang of LANGUAGES) {
    assert.ok(TRANSLATIONS[lang].agent, `Missing ${lang}.agent`);
    checkStrings(TRANSLATIONS[lang].agent, `${lang}.agent`);
  }

  // Recursive 5-language key & placeholder parity against az.agent
  const flattenEntries = (node, prefix = "", out = new Map()) => {
    for (const [k, v] of Object.entries(node || {})) {
      const nextKey = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        flattenEntries(v, nextKey, out);
      } else {
        out.set(nextKey, String(v ?? ""));
      }
    }
    return out;
  };
  const extractPlaceholders = (text) =>
    [...String(text).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort().join(",");

  const baseEntries = flattenEntries(TRANSLATIONS.az.agent);
  for (const lang of LANGUAGES) {
    if (lang === "az") continue;
    const langEntries = flattenEntries(TRANSLATIONS[lang].agent);
    assert.deepEqual(
      [...langEntries.keys()].sort(),
      [...baseEntries.keys()].sort(),
      `Key mismatch between az.agent and ${lang}.agent`
    );
    for (const [key, baseVal] of baseEntries.entries()) {
      assert.equal(
        extractPlaceholders(langEntries.get(key)),
        extractPlaceholders(baseVal),
        `Placeholder mismatch in ${lang}.agent.${key}`
      );
    }
  }
});

test("7. Production secret zero-fallback throws when AUTH_SECRET and SESSION_SECRET are missing", () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAuth = process.env.AUTH_SECRET;
  const prevSess = process.env.SESSION_SECRET;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.AUTH_SECRET;
    delete process.env.SESSION_SECRET;
    assert.throws(() => createAgentService({}), /AUTH_SECRET or SESSION_SECRET is required/);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAuth === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevAuth;
    if (prevSess === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSess;
  }
});

test("8. Full write-tool approval coverage: planner_update_task, planner_delete_task, build_update_brief versions, and deleteThread cleanup", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-writes-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const [taskToUpdate, taskToDelete] = await plannerRepository.addBatch(ownerA, [
    { title: "Draft launch email", timeframe: "This week", priority: "normal", isPriority: false },
    { title: "Obsolete checklist item", timeframe: "Later", priority: "normal", isPriority: false },
  ]);

  const strategy = await strategyRepository.create({
    clientSaveId: randomUUID(),
    brief: "Old brief",
    answers: [],
    assumptions: [],
    strategy: {
      title: "Q2 Strategy",
      summary: "Old summary",
      context: { business: "SaaS", objective: "Expand", market: "EMEA", targetAudience: "Mid-market" },
      sections: [
        { id: "sec_gtm", title: "Go-to-Market", summary: "Old GTM", content: "Old GTM text", bullets: [] },
      ],
      priorities: [],
      actionPlan: [],
      kpis: [],
      risks: [],
      assumptions: [],
      nextSteps: [],
    },
    versions: [{
      id: randomUUID(),
      versionNumber: 1,
      createdAt: new Date().toISOString(),
      data: { title: "Q2 Strategy", summary: "Old summary" },
    }],
  }, ownerA);

  let mode = "writes";
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-writes-secret-123456",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          if (mode === "writes") {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Update task, delete obsolete task, and revise GTM section"],
                toolCalls: [
                  {
                    name: "planner_update_task",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null,
                    taskId: taskToUpdate.id, taskTitle: "Send launch email v2", taskTimeframe: null, taskStatus: "completed", taskPriority: "high",
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  },
                  {
                    name: "planner_delete_task",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null,
                    taskId: taskToDelete.id, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  },
                  {
                    name: "build_update_brief",
                    statusFilter: null, priorityOnly: null, strategyId: strategy.id, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null,
                    sectionUpdates: [
                      { sectionId: "sec_gtm", title: null, summary: "Revised GTM", content: "Revised partner-led GTM text", bullets: null },
                    ],
                  },
                ],
                summary: "Review all three changes.",
                done: true,
              })),
            };
          }
          return {
            text: JSON.stringify(makeAgentTurn({
              plan: ["Propose task addition"],
              toolCalls: [{
                name: "planner_add_tasks",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: [{ title: "Temporary pending task", timeframe: "Today", priority: "high", strategyId: null, strategyTitle: null }],
                taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
              }],
              summary: "Pending confirmation.",
              done: true,
            })),
          };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const { run } = await service.startRun({
    ownerId: ownerA,
    prompt: "Update task, delete obsolete task, and update GTM brief",
    idempotencyKey: "idem-writes-all-00001",
    language: "en",
  });
  const awaiting = await waitForRunStatus(service, ownerA, run.runId, "awaiting_approval");
  assert.equal(awaiting.approvals.length, 3);

  const updAction = awaiting.approvals.find((a) => a.toolName === "planner_update_task");
  const delAction = awaiting.approvals.find((a) => a.toolName === "planner_delete_task");
  const brfAction = awaiting.approvals.find((a) => a.toolName === "build_update_brief");

  // Preview semantics verified & zero mutations before approval
  assert.equal(updAction.preview.kind, "diff");
  assert.ok(updAction.preview.diffs.some((d) => d.field === "title" && d.before === "Draft launch email" && d.after === "Send launch email v2"));
  assert.ok(updAction.preview.diffs.some((d) => d.field === "status" && d.after === "completed"));
  assert.ok(updAction.preview.diffs.some((d) => d.field === "priority" && d.after === "high"));
  assert.equal(delAction.preview.kind, "planner_delete");
  assert.equal((await plannerRepository.list(ownerA)).length, 2);
  assert.equal((await strategyRepository.getById(strategy.id, ownerA)).versions.length, 1);

  await service.decideApproval({
    ownerId: ownerA, runId: run.runId, actionId: updAction.actionId,
    approvalToken: updAction.approvalToken, decision: "approve", idempotencyKey: "idem-upd-approve-0001",
  });
  const updatedTask = await plannerRepository.getById(taskToUpdate.id, ownerA);
  assert.equal(updatedTask.title, "Send launch email v2");
  assert.equal(updatedTask.status, "completed");
  assert.equal(updatedTask.priority, "high");

  await service.decideApproval({
    ownerId: ownerA, runId: run.runId, actionId: delAction.actionId,
    approvalToken: delAction.approvalToken, decision: "approve", idempotencyKey: "idem-del-approve-0001",
  });
  assert.equal(await plannerRepository.getById(taskToDelete.id, ownerA), null);

  await service.decideApproval({
    ownerId: ownerA, runId: run.runId, actionId: brfAction.actionId,
    approvalToken: brfAction.approvalToken, decision: "approve", idempotencyKey: "idem-brf-approve-0001",
  });
  const updatedStrategy = await strategyRepository.getById(strategy.id, ownerA);
  assert.equal(updatedStrategy.strategy.sections[0].content, "Revised partner-led GTM text");
  assert.equal(updatedStrategy.versions.length, 2);

  // deleteThread purges awaiting_approval run so listActiveRuns has zero ghosts
  mode = "ghost";
  const ghost = await service.startRun({
    ownerId: ownerA,
    prompt: "Add temp task",
    idempotencyKey: "idem-ghost-run-00001",
    language: "en",
  });
  await waitForRunStatus(service, ownerA, ghost.run.runId, "awaiting_approval");
  assert.equal((await service.listActiveRuns(ownerA)).length, 1);

  const deletedOk = await service.deleteThread(ownerA, ghost.threadId);
  assert.equal(deletedOk, true);
  assert.equal((await service.listActiveRuns(ownerA)).length, 0);
  await service.shutdown();
});

test("9. Grounded deep_research_start sanitizes unsafe URLs, redacts learningLoop, and is exempt from Build 8/hr limit", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-research-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const recordedLogs = [];
  const learningLoop = {
    createInteractionId: () => randomUUID(),
    recordInteraction: async (entry) => { recordedLogs.push(entry); },
  };

  let researchDone = false;
  let capturedSources = [];
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    learningLoop,
    approvalSecret: "test-research-secret-123",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req.config?.tools?.[0]?.googleSearch) {
            return {
              text: "Market briefing from web.",
              candidates: [{
                groundingMetadata: {
                  webSearchQueries: ["market report"],
                  groundingChunks: [
                    { web: { title: "Valid Report", uri: "https://example.com/report" } },
                    { web: { title: "Bad JS", uri: "javascript:alert(1)" } },
                    { web: { title: "Bad Data", uri: "data:text/html,hi" } },
                  ],
                },
              }],
            };
          }
          if (!researchDone) {
            researchDone = true;
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Run web research"],
                toolCalls: [{
                  name: "deep_research_start",
                  statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: "SaaS benchmarks 2026",
                  tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                }],
                summary: "Researching.",
                done: false,
              })),
            };
          }
          const lastMsg = String(req.contents?.at(-1)?.parts?.[0]?.text || "");
          if (lastMsg.includes("Tool results")) {
            capturedSources = [];
            try {
              const match = lastMsg.match(/\[[\s\S]*\]/);
              if (match) {
                const parsed = JSON.parse(match[0]);
                capturedSources = parsed?.[0]?.result?.sources || [];
              }
            } catch {}
          }
          return {
            text: JSON.stringify(makeAgentTurn({
              plan: ["Deliver summary"],
              artifacts: [{
                type: "research_report",
                title: "Market Summary",
                subtitle: null,
                phases: null,
                metrics: null,
                highlights: ["Strong demand"],
                gaps: null,
                recommendations: null,
                sources: [
                  { title: "Valid Report", url: "https://example.com/report", domain: "example.com" },
                  { title: "Bad JS", url: "javascript:alert(1)", domain: "bad" },
                  { title: "Bad Data", url: "data:text/html,hi", domain: "bad" },
                ],
              }],
              summary: "Here is the grounded summary.",
              done: true,
            })),
          };
        },
      },
    }),
    getOpenAIClientFn: () => ({
      responses: {
        create: async function* () {
          yield {
            type: "response.completed",
            response: {
              output: [{
                type: "message",
                content: [{ type: "output_text", text: JSON.stringify(makeAgentTurn({ summary: "Sol summary" })) }],
              }],
            },
          };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const user = { id: ownerA, status: "active", settings: { modelImprovement: true, personalIntelligence: true } };
  const first = await service.startRun({
    ownerId: ownerA,
    prompt: "Check market trends",
    idempotencyKey: "idem-research-run-0001",
    language: "en",
    user,
  });
  const doneFirst = await waitForRunStatus(service, ownerA, first.run.runId, "completed");

  // Only https:// source survived in both tool results and sanitized artifact
  assert.deepEqual(
    capturedSources.map((s) => s.url),
    ["https://example.com/report"]
  );
  assert.deepEqual(
    doneFirst.artifacts[0].sources.map((s) => s.url),
    ["https://example.com/report"]
  );

  // Privacy redaction applied on grounded run even when modelImprovement=true
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(recordedLogs.length >= 1);
  assert.equal(recordedLogs[0].onlyNecessaryData, true);
  assert.equal(recordedLogs[0].groundingActive, true);
  assert.equal(recordedLogs[0].userPrompt, "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]");
  assert.equal(recordedLogs[0].modelResponse, "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]");

  // Exempt from Build 8/hour background task limit: 9 sequential runs all succeed
  for (let i = 0; i < 9; i++) {
    const r = await service.startRun({
      ownerId: ownerA,
      prompt: `Quick status check ${i}`,
      idempotencyKey: `idem-exempt-limit-000${i}`,
      language: "en",
      user,
    });
    const completed = await waitForRunStatus(service, ownerA, r.run.runId, "completed");
    assert.equal(completed.status, "completed");
  }
  await service.shutdown();
});

test("10. Connectors permissions: strict API, tenant isolation, disabled connector blocks tools, requireApproval=false executes directly", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-connectors-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userA = { id: ownerA, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };
  const userB = { id: ownerB, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  let turnMode = "add_planner";
  let turnSeq = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-connectors-secret-1234",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          turnSeq += 1;
          if (turnSeq % 2 === 1 && turnMode === "add_planner") {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Add task to Planner"],
                toolCalls: [{
                  name: "planner_add_tasks",
                  statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                  tasks: [{ title: "Auto-created roadmap task", timeframe: "This week", priority: "high", strategyId: null, strategyTitle: null }],
                  taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                }],
                summary: "",
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeAgentTurn({ summary: "Done.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const router = createAgentRouter({ agentService: service });

  // Guest rejected on GET/PATCH connectors
  assert.equal((await invokeRouter(router, { method: "GET", url: "/connectors", user: null })).status, 401);

  // Default connectors enabled & requireApproval=true
  const initRes = await invokeRouter(router, { method: "GET", url: "/connectors", user: userA });
  assert.equal(initRes.status, 200);
  assert.deepEqual(initRes.body.connectors, {
    build: { enabled: true, requireApproval: true },
    planner: { enabled: true, requireApproval: true },
    ask: { enabled: true, requireApproval: true },
  });

  // Strict schema validation rejects unknown connector IDs, empty bodies, and extra fields
  assert.equal((await invokeRouter(router, { method: "PATCH", url: "/connectors/unknown", user: userA, body: { enabled: false } })).status, 400);
  assert.equal((await invokeRouter(router, { method: "PATCH", url: "/connectors/planner", user: userA, body: {} })).status, 400);
  assert.equal((await invokeRouter(router, { method: "PATCH", url: "/connectors/planner", user: userA, body: { enabled: false, extra: 1 } })).status, 400);

  // 1) Disable planner connector -> tool blocked, zero tasks added, blockedConnectors includes "planner"
  const disableRes = await invokeRouter(router, {
    method: "PATCH",
    url: "/connectors/planner",
    user: userA,
    body: { enabled: false },
  });
  assert.equal(disableRes.status, 200);
  assert.equal(disableRes.body.connectors.planner.enabled, false);

  // Tenant B remains unaffected
  const userBRes = await invokeRouter(router, { method: "GET", url: "/connectors", user: userB });
  assert.equal(userBRes.body.connectors.planner.enabled, true);

  turnSeq = 0;
  const blockedRun = await service.startRun({
    ownerId: ownerA,
    prompt: "Add a planner task while disabled",
    idempotencyKey: "idem-conn-blocked-0001",
    language: "en",
  });
  const blockedDone = await waitForRunStatus(service, ownerA, blockedRun.run.runId, "completed");
  assert.deepEqual(blockedDone.blockedConnectors, ["planner"]);
  assert.equal(blockedDone.approvals.length, 0);
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // 2) Re-enable planner with requireApproval=true -> pauses in awaiting_approval
  await invokeRouter(router, {
    method: "PATCH",
    url: "/connectors/planner",
    user: userA,
    body: { enabled: true, requireApproval: true },
  });
  turnSeq = 0;
  const gatedRun = await service.startRun({
    ownerId: ownerA,
    prompt: "Add a planner task with gate on",
    idempotencyKey: "idem-conn-gated-0001",
    language: "en",
  });
  const awaiting = await waitForRunStatus(service, ownerA, gatedRun.run.runId, "awaiting_approval");
  assert.equal(awaiting.approvals.length, 1);
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // Defense-in-depth: disabling planner AFTER approval card was created blocks approval execution (403)
  await invokeRouter(router, { method: "PATCH", url: "/connectors/planner", user: userA, body: { enabled: false } });
  const blockedApprove = await invokeRouter(router, {
    method: "POST",
    url: `/runs/${gatedRun.run.runId}/approvals/${awaiting.approvals[0].actionId}/approve`,
    user: userA,
    headers: { "Idempotency-Key": "idem-conn-approve-blk1" },
    body: { approvalToken: awaiting.approvals[0].approvalToken },
  });
  assert.equal(blockedApprove.status, 403);
  assert.equal(blockedApprove.body.code, "CONNECTOR_DISABLED");
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // 3) Enable planner with requireApproval=false -> executes directly without approval card
  const directRes = await invokeRouter(router, {
    method: "PATCH",
    url: "/connectors/planner",
    user: userA,
    body: { enabled: true, requireApproval: false },
  });
  assert.equal(directRes.status, 200);
  assert.equal(directRes.body.connectors.planner.requireApproval, false);

  // Persists durably across fresh AgentService instances
  const restarted = createAgentService({ buildJobStore, chatRepository, plannerRepository, strategyRepository, approvalSecret: "test-connectors-secret-1234" });
  t.after(() => restarted.shutdown());
  const persisted = await restarted.getConnectors(ownerA);
  assert.deepEqual(persisted.planner, { enabled: true, requireApproval: false });

  turnSeq = 0;
  const directRun = await service.startRun({
    ownerId: ownerA,
    prompt: "Add a planner task directly",
    idempotencyKey: "idem-conn-direct-0001",
    language: "en",
  });
  const directDone = await waitForRunStatus(service, ownerA, directRun.run.runId, "completed");
  assert.equal(directDone.approvals.length, 0);
  assert.ok(directDone.steps.some((s) => s.toolName === "planner_add_tasks" && s.autoExecuted === true && s.status === "done"));
  const tasksAfterDirect = await plannerRepository.list(ownerA);
  assert.equal(tasksAfterDirect.length, 1);
  assert.equal(tasksAfterDirect[0].title, "Auto-created roadmap task");

  await service.shutdown();
  await restarted.shutdown();
});

test("11. JSON-first local context routing: greetings skip all reads (1 API call); Ask history & personalization preload locally", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-localctx-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // Pure greetings & general prompts skip every module synchronously
  assert.deepEqual(planLocalAgentContext("Salam"), { smalltalk: true, modules: [] });
  assert.deepEqual(planLocalAgentContext("Necəsən?"), { smalltalk: true, modules: [] });
  assert.deepEqual(planLocalAgentContext("Hello, how are you?"), { smalltalk: true, modules: [] });
  assert.deepEqual(planLocalAgentContext("What is compound interest?"), { smalltalk: false, modules: [] });

  const ownerA = randomUUID();
  const userA = {
    id: ownerA,
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    settings: {
      modelImprovement: false,
      personalIntelligence: true,
      brandName: "NordicRoast",
      industry: "Specialty Coffee",
      memories: [{ text: "Prefers concise bullet action plans" }],
    },
  };

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  await plannerRepository.addBatch(ownerA, [
    { title: "Finalize Q2 pricing sheet", timeframe: "This week", priority: "high", isPriority: true },
  ]);
  await chatRepository.saveChat({
    ownerId: ownerA,
    scope: "ask",
    title: "NordicRoast launch ideas",
    messages: [
      { role: "user", content: "Let's plan NordicRoast wholesale launch in Baku." },
      { role: "assistant", content: "Focus on 5 specialty cafes first." },
    ],
  });

  let modelCalls = 0;
  let lastUserPayload = "";
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-localctx-secret-1234",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          modelCalls += 1;
          lastUserPayload = String(req.contents?.at(-1)?.parts?.[0]?.text || "");
          return { text: JSON.stringify(makeAgentTurn({ summary: "Direct 1-call answer.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // 1) "Salam" -> ZERO reads, ZERO context steps, 1 single model call
  modelCalls = 0;
  const greet = await service.startRun({
    ownerId: ownerA,
    prompt: "Salam",
    idempotencyKey: "idem-localctx-greet-01",
    language: "az",
    user: userA,
  });
  assert.equal(greet.run.statusHintKey, "agent.statusHints.responding");
  const greetDone = await waitForRunStatus(service, ownerA, greet.run.runId, "completed");
  assert.equal(modelCalls, 1);
  assert.equal(greetDone.steps.length, 0);
  assert.doesNotMatch(lastUserPayload, /Preloaded workspace JSON context/);

  // 2) Ask history + Personalization query -> preloads Ask JSON + personalization locally in 1 single model call
  modelCalls = 0;
  const recall = await service.startRun({
    ownerId: ownerA,
    prompt: "Əvvəlki söhbətdə danışdığımız brend launch planını və yaddaş qeydlərimi xatırlat",
    idempotencyKey: "idem-localctx-ask-0001",
    language: "az",
    user: userA,
  });
  assert.equal(recall.run.statusHintKey, "agent.statusHints.readingHistory");
  const recallDone = await waitForRunStatus(service, ownerA, recall.run.runId, "completed");
  assert.equal(modelCalls, 1);
  assert.ok(recallDone.steps.some((s) => s.toolName === "ask_read_history"));
  assert.ok(recallDone.steps.some((s) => s.toolName === "ask_read_personalization"));
  assert.match(lastUserPayload, /NordicRoast wholesale launch/);
  assert.match(lastUserPayload, /Prefers concise bullet action plans/);

  // 3) Planner query -> preloads Planner JSON locally in 1 single model call (no pre-API call!)
  modelCalls = 0;
  const tasksRun = await service.startRun({
    ownerId: ownerA,
    prompt: "Prioritet tapşırıqlarımı çıxar",
    idempotencyKey: "idem-localctx-plan-001",
    language: "az",
    user: userA,
  });
  assert.equal(tasksRun.run.statusHintKey, "agent.statusHints.readingPlanner");
  const tasksDone = await waitForRunStatus(service, ownerA, tasksRun.run.runId, "completed");
  assert.equal(modelCalls, 1);
  assert.ok(tasksDone.steps.some((s) => s.toolName === "planner_read_tasks" && s.count === 1));
  assert.match(lastUserPayload, /Finalize Q2 pricing sheet/);

  // 4) Disabling Ask Access connector blocks Ask history & personalization reads
  await service.updateConnector(ownerA, "ask", { enabled: false });
  modelCalls = 0;
  const blockedAsk = await service.startRun({
    ownerId: ownerA,
    prompt: "Əvvəlki söhbətdə nə danışmışdıq?",
    idempotencyKey: "idem-localctx-askblk-1",
    language: "az",
    user: userA,
  });
  const blockedAskDone = await waitForRunStatus(service, ownerA, blockedAsk.run.runId, "completed");
  assert.deepEqual(blockedAskDone.blockedConnectors, ["ask"]);
  assert.equal(blockedAskDone.steps.length, 0);
  assert.doesNotMatch(lastUserPayload, /NordicRoast wholesale launch/);

  await service.shutdown();
});

test("12. Personalization gate blocks every Agent route (403) when off/unset, unlocks when enabled, and wires Ask mobile foundation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-persgate-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const dummyId = randomUUID();
  const dummyActionId = randomUUID();

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  let modelCalls = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          modelCalls += 1;
          return { text: JSON.stringify(makeAgentTurn({ summary: "OK" })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const router = createAgentRouter({ agentService: service });
  const userOff = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: false } };
  const userUnset = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false } };
  const userOn = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, personalIntelligence: true } };

  const endpoints = [
    { method: "GET", url: "/connectors" },
    { method: "PATCH", url: "/connectors/planner", body: { enabled: false } },
    { method: "GET", url: "/threads" },
    { method: "GET", url: `/threads/${dummyId}` },
    { method: "DELETE", url: `/threads/${dummyId}`, body: {} },
    { method: "GET", url: "/runs/active" },
    { method: "POST", url: "/runs", headers: { "Idempotency-Key": "idem-persgate-off-0001" }, body: { prompt: "Salam" } },
    { method: "GET", url: `/runs/${dummyId}` },
    { method: "GET", url: `/runs/${dummyId}/stream` },
    { method: "POST", url: `/runs/${dummyId}/cancel`, body: {} },
    { method: "POST", url: `/runs/${dummyId}/approvals/${dummyActionId}/approve`, headers: { "Idempotency-Key": "idem-persgate-app-0001" }, body: { approvalToken: "x".repeat(24) } },
    { method: "POST", url: `/runs/${dummyId}/approvals/${dummyActionId}/reject`, headers: { "Idempotency-Key": "idem-persgate-rej-0001" }, body: { approvalToken: "x".repeat(24) } },
  ];

  // Every route must return 403 PERSONALIZATION_REQUIRED when false OR undefined
  for (const user of [userOff, userUnset]) {
    for (const ep of endpoints) {
      const res = await invokeRouter(router, {
        method: ep.method,
        url: ep.url,
        user,
        headers: ep.headers,
        body: ep.body,
      });
      assert.equal(res.status, 403, `${ep.method} ${ep.url} should be 403`);
      assert.equal(res.body?.code, "PERSONALIZATION_REQUIRED", `${ep.method} ${ep.url} code`);
    }
  }
  assert.equal(modelCalls, 0);
  const threadsAfterBlocked = await chatRepository.list(ownerId, { scope: "agent" });
  assert.equal(threadsAfterBlocked.length, 0);

  // Direct service-level guard
  await assert.rejects(
    () => service.startRun({ ownerId, prompt: "Salam", idempotencyKey: "idem-persgate-svc-0001", user: userOff }),
    (/** @type {any} */ err) => err?.code === "PERSONALIZATION_REQUIRED" && err?.status === 403
  );
  assert.equal(modelCalls, 0);

  // Enabling personalIntelligence unlocks routes normally
  const connRes = await invokeRouter(router, { method: "GET", url: "/connectors", user: userOn });
  assert.equal(connRes.status, 200);
  const runRes = await invokeRouter(router, {
    method: "POST",
    url: "/runs",
    user: userOn,
    headers: { "Idempotency-Key": "idem-persgate-on-00001" },
    body: { prompt: "Salam", language: "az" },
  });
  assert.equal(runRes.status, 202);
  await waitForRunStatus(service, ownerId, runRes.body.run.runId, "completed");
  assert.equal(modelCalls, 1);

  // UI Personalization gate & Ask mobile foundation static assertions
  const agentJs = await fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8");
  const agentCss = await fs.readFile(path.join(process.cwd(), "public/agent.css"), "utf8");
  const scriptJs = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  assert.match(agentJs, /agent-personalization-gate/);
  assert.match(agentJs, /agent\.personalizationGate\.title/);
  assert.match(agentJs, /agent\.personalizationGate\.description/);
  assert.match(agentJs, /agent\.personalizationGate\.action/);
  assert.match(agentJs, /openPersonalizationSettings/);
  assert.match(agentJs, /isMobileViewport/);
  assert.match(agentJs, /ask-composer-area/);
  assert.match(agentJs, /agent-zero-cards/);
  assert.match(agentJs, /agent-zero-card/);
  assert.match(agentJs, /agent-ambient-glow/);
  assert.match(agentJs, /agent-ambient-stage/);
  assert.match(agentJs, /agent-dot-matrix/);
  assert.doesNotMatch(agentJs, /agent-zero-composer-wrap/);
  assert.match(agentCss, /agent-dot-matrix-intro/);
  assert.match(agentCss, /agent-ambient-glow-intro/);
  assert.match(agentJs, /agent-activity-toggle/);
  assert.match(agentJs, /agent-activity-btn-label/);
  assert.match(agentJs, /agent\.mobilePlaceholder/);
  assert.match(agentJs, /agent\.mobileFollowUpPlaceholder/);
  assert.match(agentCss, /@media \(max-width: 767px\)/);
  assert.match(agentCss, /100dvh - 60px/);
  assert.match(agentCss, /\.agent-personalization-gate/);
  assert.match(agentCss, /\.agent-topbar-actions \.agent-activity-btn-label/);
  assert.match(agentCss, /border-radius:\s*26px/);
  assert.match(agentCss, /calc\(100%\s*\+\s*32px\)/);
  assert.match(agentCss, /line-height:\s*24px/);
  assert.match(scriptJs, /openPersonalizationSettings:\s*\(\)\s*=>\s*\{\s*openSettings\("experience"\)/);

  // 5-language catalog check for personalizationGate & mobile placeholders
  const i18nJs = await fs.readFile(path.join(process.cwd(), "public/i18n.js"), "utf8");
  assert.match(i18nJs, /Helmer Agent-dən istifadə etmək üçün Fərdiləşdirmə \(Personalization\) aktiv olmalıdır\./);
  assert.match(i18nJs, /mobilePlaceholder:\s*"Tapşırıq yazın…"/);
  assert.match(i18nJs, /mobileFollowUpPlaceholder:\s*"Davamı üçün yazın…"/);
  assert.match(i18nJs, /mobilePlaceholder:\s*"Describe a task…"/);
  assert.match(i18nJs, /mobileFollowUpPlaceholder:\s*"Write a follow-up…"/);
  for (const localeFile of ["tr-core.js", "es-core.js", "ru-core.js"]) {
    const src = await fs.readFile(path.join(process.cwd(), "public/locales", localeFile), "utf8");
    assert.match(src, /"personalizationGate"\s*:/);
    assert.match(src, /"mobilePlaceholder"\s*:/);
    assert.match(src, /"mobileFollowUpPlaceholder"\s*:/);
    assert.doesNotMatch(src, /"Core system"|"Strategy OS"|"Super agent"|"AI-powered workspace"|"All-in-one"|"Next-gen"|"Magic"/i);
  }
});

test("13. Dynamic Zero State cards use Personal Intelligence JSON, respect disabled Connectors, and match 5-language parity", async () => {
  const { buildDynamicZeroCards } = await import("../public/agent.js");
  const dict = {
    "agent.zeroCards.planner.title": "Tapşırıqlar",
    "agent.zeroCards.planner.fallback": "Prioritetləri müəyyən et",
    "agent.zeroCards.planner.fallbackPrompt": "FALLBACK_PLANNER",
    "agent.zeroCards.planner.priorityCount.one": "{count} prioritet iş gözləyir",
    "agent.zeroCards.planner.priorityCount.other": "{count} prioritet iş gözləyir",
    "agent.zeroCards.planner.priorityPrompt": "PRIORITY_PROMPT",
    "agent.zeroCards.planner.openCount.one": "{count} açıq tapşırıq var",
    "agent.zeroCards.planner.openCount.other": "{count} açıq tapşırıq var",
    "agent.zeroCards.planner.openPrompt": "OPEN_PROMPT",
    "agent.zeroCards.research.title": "Araşdırma",
    "agent.zeroCards.research.fallback": "Yeni araşdırma başlat",
    "agent.zeroCards.research.fallbackPrompt": "FALLBACK_RESEARCH",
    "agent.zeroCards.research.topicSubtitle": "{topic} üzrə yeniliklər",
    "agent.zeroCards.research.topicPrompt": "RESEARCH:{topic}",
    "agent.zeroCards.build.title": "Brief-lər",
    "agent.zeroCards.build.fallback": "Mövcud işi davam etdir",
    "agent.zeroCards.build.fallbackPrompt": "FALLBACK_BUILD",
    "agent.zeroCards.build.continueBrief": "{name} işinə davam et",
    "agent.zeroCards.build.continuePrompt": "BUILD:{name}",
  };
  const mockT = (key, vars = {}) => {
    let text = dict[key] || key;
    for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
    return text;
  };

  // Empty state -> clean neutral fallbacks
  const emptyCards = buildDynamicZeroCards({ state: {}, t: mockT, lang: "en" });
  assert.equal(emptyCards.length, 3);
  assert.equal(emptyCards[0].subtitle, "Prioritetləri müəyyən et");
  assert.equal(emptyCards[1].subtitle, "Yeni araşdırma başlat");
  assert.equal(emptyCards[2].subtitle, "Mövcud işi davam etdir");

  // Rich JSON state -> dynamic personalized content (zero AI calls)
  const richState = {
    currentUser: { settings: { personalIntelligence: true, industry: "Specialty Coffee", brandName: "NordicRoast" } },
    plannerTasks: [
      { id: "1", title: "Pricing sheet", completed: false, isPriority: true },
      { id: "2", title: "Ad review", completed: false, priority: "high" },
      { id: "3", title: "Old task", completed: true, isPriority: true },
    ],
    savedChats: [
      { title: "Yeni söhbət", updatedAt: "2026-12-21T12:00:00Z" },
      { title: "B2B SaaS Launch", updatedAt: "2026-12-21T11:00:00Z" },
    ],
    savedStrategies: [
      { title: "Q1 Growth Strategy", updatedAt: "2026-12-21T10:00:00Z" },
    ],
  };

  const activeCards = buildDynamicZeroCards({
    state: richState,
    connectors: {
      planner: { enabled: true, requireApproval: true },
      research: { enabled: true, requireApproval: true },
      build: { enabled: true, requireApproval: true },
      ask: { enabled: true, requireApproval: true },
    },
    t: mockT,
    lang: "en",
  });
  assert.equal(activeCards[0].subtitle, "2 prioritet iş gözləyir");
  assert.equal(activeCards[0].prompt, "PRIORITY_PROMPT");
  assert.equal(activeCards[1].subtitle, "B2B SaaS Launch üzrə yeniliklər");
  assert.equal(activeCards[1].prompt, "RESEARCH:B2B SaaS Launch");
  assert.equal(activeCards[2].subtitle, "Q1 Growth Strategy işinə davam et");
  assert.equal(activeCards[2].prompt, "BUILD:Q1 Growth Strategy");

  // Disabled Planner/Build/Ask connectors fall back without leaking private data
  const restrictedCards = buildDynamicZeroCards({
    state: richState,
    connectors: {
      planner: { enabled: false, requireApproval: true },
      research: { enabled: true, requireApproval: true },
      build: { enabled: false, requireApproval: true },
      ask: { enabled: false, requireApproval: true },
    },
    t: mockT,
    lang: "en",
  });
  assert.equal(restrictedCards[0].subtitle, "Prioritetləri müəyyən et");
  assert.equal(restrictedCards[1].subtitle, "Yeni araşdırma başlat");
  assert.equal(restrictedCards[2].subtitle, "Mövcud işi davam etdir");

  // 5-language catalog check for zeroCards
  const i18nJs = await fs.readFile(path.join(process.cwd(), "public/i18n.js"), "utf8");
  assert.match(i18nJs, /zeroSubtitle:\s*"Planlaşdırın, yönləndirin və nəticələri idarə edin\."/);
  assert.match(i18nJs, /zeroSubtitle:\s*"Plan, coordinate, and manage your outcomes\."/);
  assert.match(i18nJs, /title:\s*"İcazələr və Bağlantılar"/);
  assert.match(i18nJs, /title:\s*"Permissions & Connectors"/);
  assert.equal((i18nJs.match(/zeroCards:\s*\{/g) || []).length, 2);
  for (const localeFile of ["tr-core.js", "es-core.js", "ru-core.js"]) {
    const src = await fs.readFile(path.join(process.cwd(), "public/locales", localeFile), "utf8");
    assert.match(src, /"zeroCards"\s*:/);
    assert.match(src, /"priorityCount"\s*:/);
    assert.match(src, /"continueBrief"\s*:/);
    assert.match(src, /"thirdParty"\s*:/);
    assert.match(src, /"comingSoon"\s*:/);
  }
  const agentJsSrc = await fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8");
  assert.match(agentJsSrc, /agent-connectors-section/);
  assert.match(agentJsSrc, /agent-connectors-grid-3/);
  assert.match(agentJsSrc, /const CONNECTOR_IDS = \["build", "planner", "ask"\];/);
  assert.match(agentJsSrc, /if \(id !== "ask"\)/);
  assert.match(agentJsSrc, /agent\.connectors\.backgroundNote/);
  assert.match(agentJsSrc, /agent\.connectors\.sections\.helmer/);
  assert.match(agentJsSrc, /agent\.connectors\.sections\.thirdParty/);
  assert.match(agentJsSrc, /is-coming-soon/);
  assert.match(agentJsSrc, /buildGithubConnectorRow\(\)/);
  assert.match(agentJsSrc, /buildGoogleDriveConnectorRow\(\)/);
  assert.match(agentJsSrc, /buildComingSoonRow\("microsoftWord"/);
  assert.match(agentJsSrc, /buildComingSoonRow\("microsoftExcel"/);
  assert.match(i18nJs, /backgroundNote:\s*"Agent-də arxa fon əməliyyatları default olaraq aktivdir\."/);
  assert.match(i18nJs, /backgroundNote:\s*"Background operations are enabled by default in Agent\."/);
});

function createHashRedisFixture() {
  const strings = new Map();
  const hashes = new Map();
  return {
    isReady: true,
    strings,
    hashes,
    async get(key) { return strings.has(key) ? strings.get(key) : null; },
    async set(key, value, options = {}) {
      if (options?.NX && strings.has(key)) return null;
      strings.set(key, String(value));
      return "OK";
    },
    async del(key) {
      let count = 0;
      if (strings.delete(key)) count += 1;
      if (hashes.delete(key)) count += 1;
      return count;
    },
    async eval(script, { keys, arguments: args }) {
      if (script.includes("redis.call('get', KEYS[1]) == ARGV[1]")) {
        if (strings.get(keys[0]) === args[0]) {
          strings.delete(keys[0]);
          return 1;
        }
        return 0;
      }
      return 0;
    },
    async hSet(key, field, value) {
      let map = hashes.get(key);
      if (!map) { map = new Map(); hashes.set(key, map); }
      map.set(field, String(value));
      return 1;
    },
    async hGet(key, field) {
      return hashes.get(key)?.get(field) ?? null;
    },
    async hGetAll(key) {
      const map = hashes.get(key);
      if (!map) return {};
      return Object.fromEntries(map.entries());
    },
    async hDel(key, fields) {
      const map = hashes.get(key);
      if (!map) return 0;
      const list = Array.isArray(fields) ? fields : [fields];
      let removed = 0;
      for (const f of list) if (map.delete(f)) removed += 1;
      return removed;
    },
    async expire() { return 1; },
    async publish() { return 0; },
  };
}

test("14. P0 #1 & #2: Google-grounded runs pin subsequent turns to Vertex, block build_update_brief, and prune after 2 years", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-grounding-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const userA = { id: ownerA, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: true, personalIntelligence: true } };
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const strategy = await strategyRepository.create({
    clientSaveId: randomUUID(),
    brief: "Untouched original brief",
    answers: [],
    assumptions: [],
    strategy: {
      title: "Original Brief",
      summary: "Original summary",
      context: { business: "SaaS", objective: "Grow", market: "Global", targetAudience: "SMBs" },
      sections: [{ id: "sec_1", title: "GTM", summary: "Orig", content: "Original GTM", bullets: [] }],
      priorities: [],
      actionPlan: [],
      kpis: [],
      risks: [],
      assumptions: [],
      nextSteps: [],
    },
    versions: [{ id: randomUUID(), versionNumber: 1, createdAt: new Date().toISOString(), data: { title: "Original Brief", summary: "Original summary" } }],
  }, ownerA);

  let openaiCalls = 0;
  let vertexTurn = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    approvalSecret: "test-grounding-pin-secret-1234",
    getOpenAIClientFn: () => ({
      responses: {
        create: async () => {
          openaiCalls += 1;
          throw new Error("OpenAI MUST NOT receive Google-grounded Agent turns");
        },
      },
    }),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req.config?.tools?.[0]?.googleSearch) {
            return {
              text: "G".repeat(7000),
              candidates: [{
                groundingMetadata: {
                  webSearchQueries: ["market analysis"],
                  groundingChunks: [{ web: { title: "Example Source", uri: "https://example.com/analysis" } }],
                },
              }],
            };
          }
          vertexTurn += 1;
          if (vertexTurn === 1) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Run web search"],
                toolCalls: [{
                  name: "deep_research_start",
                  statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: "Enterprise SaaS market analysis",
                  tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                }],
                summary: "",
                done: false,
              })),
            };
          }
          if (vertexTurn === 2) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Attempt build brief mutation"],
                toolCalls: [{
                  name: "build_update_brief",
                  statusFilter: null, priorityOnly: null, strategyId: strategy.id, jobId: null, query: null,
                  tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: "Poisoned Google Title", briefText: null, briefSummary: null, sectionUpdates: null,
                }],
                summary: "",
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeAgentTurn({ summary: "Completed safely on Vertex.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const groundedRun = await service.startRun({
    ownerId: ownerA,
    prompt: "Comprehensive market research and update my brief",
    idempotencyKey: "idem-p0-grounding-0001",
    language: "en",
    user: userA,
  });
  const done = await waitForRunStatus(service, ownerA, groundedRun.run.runId, "completed");

  // P0 #1: Zero OpenAI calls, build_update_brief blocked, original brief untouched
  assert.equal(openaiCalls, 0);
  assert.equal(done.approvals.length, 0);
  assert.ok(done.steps.some((s) => s.toolName === "build_update_brief" && s.status === "blocked"));
  assert.equal((await strategyRepository.getById(strategy.id, ownerA)).title, "Original Brief");

  // P0 #2: Grounded message is flagged for 2-year retention and pruned cleanly
  const storedThread = await chatRepository.getById(groundedRun.threadId, ownerA, { scope: "agent" });
  const groundedMsg = storedThread.messages.find((m) => m.type === "agent_run" && m.agentRunId === done.runId);
  assert.equal(groundedMsg.searchGrounded, true);
  assert.equal(groundedMsg.groundingActive, true);
  assert.equal(isGroundedAssistantMessage(groundedMsg), true);

  // Add a non-grounded Agent message in the same thread; only the grounded message should be pruned after 2 years
  const plainRunId = randomUUID();
  await chatRepository.saveChat({
    id: groundedRun.threadId,
    ownerId: ownerA,
    scope: "agent",
    appendMessages: [{ role: "assistant", type: "agent_run", agentRunId: plainRunId, content: "Non-grounded note" }],
  });
  const removed = await chatRepository.pruneGroundedHistory(ownerA, Date.now() + MAX_GROUNDED_CHAT_RETENTION_MS + 60_000);
  assert.equal(removed, 1);
  const afterPrune = await chatRepository.getById(groundedRun.threadId, ownerA, { scope: "agent" });
  assert.equal(afterPrune.messages.some((m) => m.agentRunId === done.runId), false);
  assert.equal(afterPrune.messages.some((m) => m.agentRunId === plainRunId), true);
});

test("15. P0 #3: Multi-replica approval gate atomic claim prevents double execution, rolls back failed mutation, and never reverts executed approval", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-multireplica-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const redis = createHashRedisFixture();

  const origAddBatch = plannerRepository.addBatch.bind(plannerRepository);
  let mutationAttempts = 0;
  let shouldFailMutation = false;
  plannerRepository.addBatch = async (ownerId, tasks) => {
    mutationAttempts += 1;
    await new Promise((r) => setTimeout(r, 35));
    if (shouldFailMutation) throw Object.assign(new Error("Transient planner failure"), { code: "STORAGE_BUSY", status: 503 });
    return origAddBatch(ownerId, tasks);
  };

  const makeReplica = (workerId) => createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    redis,
    approvalSecret: "test-replica-secret-123456",
    workerInstanceId: workerId,
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => ({
          text: JSON.stringify(makeAgentTurn({
            plan: ["Add single task"],
            toolCalls: [{
              name: "planner_add_tasks",
              statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
              tasks: [{ title: "Exactly-once task", timeframe: "Today", priority: "high", strategyId: null, strategyTitle: null }],
              taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
              briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
            }],
            summary: "",
            done: true,
          })),
        }),
      },
    }),
  });

  const replicaA = makeReplica("replica-a");
  const replicaB = makeReplica("replica-b");
  t.after(async () => { await replicaA.shutdown(); await replicaB.shutdown(); });

  const started = await replicaA.startRun({
    ownerId: ownerA,
    prompt: "Add exactly-once task",
    idempotencyKey: "idem-p0-replica-start-1",
    language: "en",
  });
  const awaiting = await waitForRunStatus(replicaA, ownerA, started.run.runId, "awaiting_approval");
  const action = awaiting.approvals[0];

  // 1) Failed mutation rolls back "executing" -> "pending" so retry can succeed cleanly
  shouldFailMutation = true;
  await assert.rejects(
    () => replicaA.decideApproval({
      ownerId: ownerA, runId: awaiting.runId, actionId: action.actionId,
      approvalToken: action.approvalToken, decision: "approve", idempotencyKey: "idem-p0-fail-once-0001",
    }),
    { code: "STORAGE_BUSY" }
  );
  const afterRollback = await replicaB.getRun(ownerA, awaiting.runId);
  assert.equal(afterRollback.approvals[0].status, "pending");
  assert.equal((await plannerRepository.list(ownerA)).length, 0);

  // 2) Concurrent approvals across Replica A and Replica B with DIFFERENT idempotency keys -> exactly once!
  shouldFailMutation = false;
  mutationAttempts = 0;
  const race = await Promise.allSettled([
    replicaA.decideApproval({
      ownerId: ownerA, runId: awaiting.runId, actionId: action.actionId,
      approvalToken: action.approvalToken, decision: "approve", idempotencyKey: "idem-p0-race-alpha-001",
    }),
    replicaB.decideApproval({
      ownerId: ownerA, runId: awaiting.runId, actionId: action.actionId,
      approvalToken: action.approvalToken, decision: "approve", idempotencyKey: "idem-p0-race-beta-0002",
    }),
  ]);
  const fulfilled = race.filter((r) => r.status === "fulfilled");
  const rejected = race.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason?.status, 409);
  assert.equal(mutationAttempts, 1);
  assert.equal((await plannerRepository.list(ownerA)).length, 1);

  // 3) After mutation succeeded, stale "pending" persistRun cannot regress "executed"
  const staleRun = structuredClone(awaiting);
  await assert.rejects(
    () => replicaB.decideApproval({
      ownerId: ownerA, runId: staleRun.runId, actionId: action.actionId,
      approvalToken: action.approvalToken, decision: "approve", idempotencyKey: "idem-p0-late-third-003",
    }),
    { status: 409 }
  );
  assert.equal((await plannerRepository.list(ownerA)).length, 1);
});

test("16. P0 #4 & P1 #8: Max 2 parallel runs, hard timeout, expired lease recovery, Redis HSET concurrency, and Idempotency conflict", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-limits-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerA = randomUUID();
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const redis = createHashRedisFixture();

  const gates = [];
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    redis,
    maxConcurrentRunsPerOwner: 2,
    runTimeoutMs: 500,
    leaseTtlMs: 200,
    heartbeatIntervalMs: 80,
    getVertexClientFn: () => ({
      models: {
        generateContent: (req) => new Promise((resolve, reject) => {
          const d = deferred();
          gates.push({ resolve: () => resolve({ text: JSON.stringify(makeAgentTurn({ summary: "OK" })) }), reject });
          req.config?.abortSignal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          }, { once: true });
          void d.promise.then(resolve, reject);
        }),
      },
    }),
  });
  t.after(() => service.shutdown());

  // Start 2 concurrent runs -> both admitted & stored in Redis HASH (v2) with no lost updates
  const r1 = await service.startRun({ ownerId: ownerA, prompt: "First concurrent run", idempotencyKey: "idem-p0-conc-run-00001", language: "en" });
  const r2 = await service.startRun({ ownerId: ownerA, prompt: "Second concurrent run", idempotencyKey: "idem-p0-conc-run-00002", language: "en" });
  const hashKey = `helmer:agent-jobs:v2:${createHash("sha256").update(ownerA).digest("hex")}`;
  const storedHash = await redis.hGetAll(hashKey);
  assert.equal(Object.keys(storedHash).length, 2);
  assert.ok(storedHash[r1.run.runId] && storedHash[r2.run.runId]);

  // Same Idempotency-Key + DIFFERENT prompt -> 409 IDEMPOTENCY_CONFLICT
  await assert.rejects(
    () => service.startRun({ ownerId: ownerA, prompt: "Different prompt!", idempotencyKey: "idem-p0-conc-run-00001", language: "en" }),
    (/** @type {any} */ err) => err?.code === "IDEMPOTENCY_CONFLICT" && err?.status === 409
  );

  // 3rd parallel working run -> 429 EXECUTION_BUSY
  await assert.rejects(
    () => service.startRun({ ownerId: ownerA, prompt: "Third concurrent run", idempotencyKey: "idem-p0-conc-run-00003", language: "en" }),
    (/** @type {any} */ err) => err?.code === "EXECUTION_BUSY" && err?.status === 429
  );

  // Hard timeout aborts hung runs cleanly as failed (AGENT_TIMEOUT)
  const timed1 = await waitForRunStatus(service, ownerA, r1.run.runId, "failed", 3000);
  assert.equal(timed1.error?.code, "AGENT_TIMEOUT");
  await waitForRunStatus(service, ownerA, r2.run.runId, "failed", 3000);

  // Orphaned run with expired leaseExpiresAt reconciles immediately to stopped (AGENT_INTERRUPTED) on fresh instance
  const crashedRunId = randomUUID();
  await buildJobStore.mutate(`agent-tenants/${createHash("sha256").update(ownerA).digest("hex")}`, (current) => ({
    value: [{
      runId: crashedRunId,
      threadId: randomUUID(),
      ownerId: ownerA,
      status: "working",
      prompt: "Orphaned job",
      startedAt: Date.now() - 5000,
      updatedAt: Date.now() - 2000,
      leaseExpiresAt: Date.now() - 500,
    }, ...(Array.isArray(current) ? current : [])],
    result: true,
  }));
  const restarted = createAgentService({ buildJobStore, chatRepository, plannerRepository, strategyRepository, redis });
  t.after(() => restarted.shutdown());
  const reconciled = await restarted.getRun(ownerA, crashedRunId);
  assert.equal(reconciled.status, "stopped");
  assert.equal(reconciled.error?.code, "AGENT_INTERRUPTED");
});

test("17. P1 #5, #6, #7, #9 & P2 #10-14: connector cleanup, Ask research isolation, always-approve delete, sessionless privacy revoke, account deletion cascade, and UI polish", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-p1-fixes-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const userRepository = new FileUserRepository(path.join(dir, "users.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const redis = createHashRedisFixture();
  const privacyPolicy = new PrivacyPolicy(userRepository);

  const created = await userRepository.create({
    fullName: "Audit User",
    username: "audituser",
    email: "audit@example.com",
    passwordHash: "fixture-hash",
  });
  const user = await userRepository.update(created.id, {
    emailVerifiedAt: new Date().toISOString(),
    settings: { personalIntelligence: true, modelImprovement: true },
  }, { allowSystemFields: true });
  const ownerA = user.id;

  // Create Ask research chat and Planner task
  await chatRepository.saveChat({
    ownerId: ownerA,
    scope: "ask",
    title: "Secret Ask Research Title",
    messages: [{ role: "assistant", type: "research", jobId: randomUUID(), content: "Research result" }],
  });
  const [task] = await plannerRepository.addBatch(ownerA, [{ title: "Critical task", timeframe: "Today", priority: "high" }]);

  // Seed legacy disabled research connector in durable store (P1 #5)
  const ownerHash = createHash("sha256").update(ownerA).digest("hex");
  await buildJobStore.mutate(`agent-connectors/${ownerHash}`, () => ({
    value: { ownerId: ownerA, connectors: { build: { enabled: true, requireApproval: true }, planner: { enabled: true, requireApproval: false }, research: { enabled: false, requireApproval: true }, ask: { enabled: false, requireApproval: true } } },
    result: true,
  }));

  let turnMode = "delete_task";
  let turnSeq = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    plannerRepository,
    strategyRepository,
    redis,
    privacyPolicy,
    approvalSecret: "test-p1-fixes-secret-1234",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          turnSeq += 1;
          if (turnMode === "delete_task") {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Delete task"],
                toolCalls: [{
                  name: "planner_delete_task",
                  statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                  tasks: null, taskId: task.id, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                }],
                summary: "",
                done: true,
              })),
            };
          }
          if (turnMode === "research_read") {
            const payload = String(req.contents?.at(-1)?.parts?.[0]?.text || "");
            assert.doesNotMatch(payload, /Secret Ask Research Title/);
            return { text: JSON.stringify(makeAgentTurn({ summary: "No Ask leak", done: true })) };
          }
          // Revoke privacyEpoch mid-run with sessionId = null (P1 #9)
          await userRepository.update(ownerA, { settings: { personalIntelligence: false } });
          return { text: JSON.stringify(makeAgentTurn({ summary: "Must be revoked", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());
  const router = createAgentRouter({ agentService: service });

  // P1 #5: PATCH /connectors/research returns 400
  const badResearch = await invokeRouter(router, { method: "PATCH", url: "/connectors/research", user, body: { enabled: false } });
  assert.equal(badResearch.status, 400);

  // P2 #13: PATCH /connectors/ask with requireApproval returns 400
  const badAsk = await invokeRouter(router, { method: "PATCH", url: "/connectors/ask", user, body: { requireApproval: false } });
  assert.equal(badAsk.status, 400);

  // P1 #9: planner_delete_task STILL pauses in awaiting_approval even when planner.requireApproval === false
  turnMode = "delete_task";
  const delRun = await service.startRun({ ownerId: ownerA, prompt: "Delete critical task", idempotencyKey: "idem-p1-delete-gate-001", language: "en", user });
  const awaiting = await waitForRunStatus(service, ownerA, delRun.run.runId, "awaiting_approval");
  assert.equal(awaiting.approvals.length, 1);
  assert.equal(awaiting.approvals[0].toolName, "planner_delete_task");
  assert.equal((await plannerRepository.list(ownerA)).length, 1);

  // P1 #5 & #6: legacy research:false does NOT block deep_research_read preload, AND ask:false prevents Ask research title leak
  turnMode = "research_read";
  const researchRun = await service.startRun({ ownerId: ownerA, prompt: "Show my previous research history", idempotencyKey: "idem-p1-research-iso-01", language: "en", user });
  const researchDone = await waitForRunStatus(service, ownerA, researchRun.run.runId, "completed");
  assert.deepEqual(researchDone.blockedConnectors, []);
  assert.ok(researchDone.steps.some((s) => s.toolName === "deep_research_read" && s.count === 0));

  // P1 #9: sessionId = null still enforces privacyPolicy.assertExecution on privacyEpoch bump
  turnMode = "revoke_mid_run";
  const revokeRun = await service.startRun({ ownerId: ownerA, prompt: "Salam", idempotencyKey: "idem-p1-revoke-nosess-1", language: "en", user, sessionId: null });
  const revokeFailed = await waitForRunStatus(service, ownerA, revokeRun.run.runId, "failed");
  assert.equal(revokeFailed.error?.code, "EXECUTION_REVOKED");

  // P1 #7: deleteUser cascades to agent-tenants, agent-connectors, and Redis keys (v2, v1, connectors)
  await redis.set(`helmer:agent-jobs:v1:${ownerHash}`, "legacy");
  assert.ok(await buildJobStore.read(`agent-tenants/${ownerHash}`));
  assert.ok(await buildJobStore.read(`agent-connectors/${ownerHash}`));
  await userRepository.deleteUser(ownerA, { chatRepository, plannerRepository, strategyRepository, agentService: service });
  assert.equal((await buildJobStore.read(`agent-tenants/${ownerHash}`))?._tombstone, true);
  assert.equal((await buildJobStore.read(`agent-connectors/${ownerHash}`))?._tombstone, true);
  assert.deepEqual(await service.listActiveRuns(ownerA), []);
  assert.equal(await redis.get(`helmer:agent-jobs:v1:${ownerHash}`), null);
  assert.equal(await redis.get(`helmer:agent-connectors:v1:${ownerHash}`), null);
  assert.deepEqual(await redis.hGetAll(`helmer:agent-jobs:v2:${ownerHash}`), {});

  // P2 #10, #11, #12, #14 static assertions
  const [agentJs, agentCss, scriptJs, indexHtml] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/agent.css"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8"),
  ]);
  assert.match(agentJs, /function cleanDisplayTitle\(/);
  assert.match(agentJs, /cleanDisplayTitle\(item\.title\)/);
  assert.doesNotMatch(agentJs, /newBtn\.title\s*=/);
  assert.match(agentCss, /\.workspace\.workspace-agent:has\(\.ask-shell\.is-empty\)/);
  assert.match(scriptJs, /from "\.\/agent\.js\?v=1\.4"/);
  assert.match(indexHtml, /href="\/agent\.css\?v=1\.3"/);
  assert.doesNotMatch(agentJs, /agent-ghost-btn is-danger/);
  assert.match(agentJs, /agent-zero-cards-wrap/);
  assert.match(agentJs, /\[\.\.\.cards, appsCard\]/);
  assert.match(agentJs, /agent\.zeroAppsCardTitle/);
  assert.match(agentCss, /\.agent-zero-state\.is-typing \.agent-zero-cards-wrap/);
  assert.match(agentCss, /\.agent-zero-card:focus-visible/);
});

test("18. Release-gate fixes: deleteAllByOwner prevents active-run resurrection via _tombstone, and same-turn dual deep_research_start pins 2nd call to Vertex", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-agent-final-gate-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // (a) Active run during deleteAllByOwner never resurrects durable or Redis data
  const ownerDel = randomUUID();
  const ownerDelHash = createHash("sha256").update(ownerDel).digest("hex");
  const chatRepo1 = new FileChatRepository(path.join(dir, "del-chats.json"), null, { cloud: false });
  const plannerRepo1 = new FilePlannerRepository(path.join(dir, "del-planner.json"), null, { cloud: false });
  const strategyRepo1 = new FileStrategyRepository(path.join(dir, "del-strategies.json"), null, { cloud: false });
  const store1 = new DurableStore(path.join(dir, "del-jobs"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const redis1 = createHashRedisFixture();
  const entered = deferred();

  const delService = createAgentService({
    buildJobStore: store1,
    chatRepository: chatRepo1,
    plannerRepository: plannerRepo1,
    strategyRepository: strategyRepo1,
    redis: redis1,
    approvalSecret: "test-tombstone-secret-1234",
    getVertexClientFn: () => ({
      models: {
        generateContent: (req) => new Promise((_resolve, reject) => {
          entered.resolve();
          req.config?.abortSignal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          }, { once: true });
        }),
      },
    }),
  });
  t.after(() => delService.shutdown());

  await delService.startRun({
    ownerId: ownerDel,
    prompt: "Long running task before account deletion",
    idempotencyKey: "idem-tombstone-active-01",
    language: "en",
  });
  await entered.promise;
  await delService.updateConnector(ownerDel, "planner", { enabled: false });
  await delService.deleteAllByOwner(ownerDel);
  await new Promise((r) => setTimeout(r, 40));

  const tenantSnap = await store1.read(`agent-tenants/${ownerDelHash}`);
  const connSnap = await store1.read(`agent-connectors/${ownerDelHash}`);
  assert.equal(tenantSnap?._tombstone, true);
  assert.ok(typeof tenantSnap?.deletedAt === "string");
  assert.equal(connSnap?._tombstone, true);
  assert.deepEqual(await redis1.hGetAll(`helmer:agent-jobs:v2:${ownerDelHash}`), {});
  assert.equal(await redis1.get(`helmer:agent-jobs:v1:${ownerDelHash}`), null);
  assert.equal(await redis1.get(`helmer:agent-connectors:v1:${ownerDelHash}`), null);
  assert.deepEqual(await delService.listActiveRuns(ownerDel), []);

  // (b) Same-turn dual deep_research_start: once 1st call runs on google-vertex, 2nd call in SAME turn stays on Vertex (0 OpenAI calls)
  const ownerG = randomUUID();
  const chatRepo2 = new FileChatRepository(path.join(dir, "g-chats.json"), null, { cloud: false });
  const plannerRepo2 = new FilePlannerRepository(path.join(dir, "g-planner.json"), null, { cloud: false });
  const strategyRepo2 = new FileStrategyRepository(path.join(dir, "g-strategies.json"), null, { cloud: false });
  const store2 = new DurableStore(path.join(dir, "g-jobs"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  let openaiCalls = 0;
  let vertexSearchCalls = 0;
  let vertexTurn = 0;
  const dualService = createAgentService({
    buildJobStore: store2,
    chatRepository: chatRepo2,
    plannerRepository: plannerRepo2,
    strategyRepository: strategyRepo2,
    approvalSecret: "test-dual-research-secret-1",
    getOpenAIClientFn: () => ({
      responses: {
        create: async () => {
          openaiCalls += 1;
          throw Object.assign(new Error("OpenAI unavailable"), { code: "AI_PROVIDER_UNAVAILABLE", status: 503 });
        },
      },
    }),
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req.config?.tools?.[0]?.googleSearch) {
            vertexSearchCalls += 1;
            return {
              text: `Vertex research result #${vertexSearchCalls}`,
              candidates: [{
                groundingMetadata: {
                  webSearchQueries: ["query"],
                  groundingChunks: [{ web: { title: "Source", uri: "https://example.com/s" } }],
                },
              }],
            };
          }
          vertexTurn += 1;
          if (vertexTurn === 1) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Run two web searches in one turn"],
                toolCalls: [
                  {
                    name: "deep_research_start",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: "First query",
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  },
                  {
                    name: "deep_research_start",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: "Comprehensive market research competitor analysis financial model",
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  },
                ],
                summary: "",
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeAgentTurn({ summary: "Both searches stayed on Vertex.", done: true })) };
        },
      },
    }),
  });
  t.after(() => dualService.shutdown());

  const dualRun = await dualService.startRun({
    ownerId: ownerG,
    prompt: "Compare two market topics",
    idempotencyKey: "idem-same-turn-dual-0001",
    language: "en",
  });
  const dualDone = await waitForRunStatus(dualService, ownerG, dualRun.run.runId, "completed");
  assert.equal(dualDone.status, "completed");
  assert.equal(vertexSearchCalls, 2);
  assert.equal(openaiCalls, 0);
});

test("Agent auto-routes Azerbaijani suffixed GitHub queries without @ and blocks conceptual definitions", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-az-autoroute-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    email: "az-auto@example.com",
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: { personalIntelligence: true, modelImprovement: true, language: "az" },
  };
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepo = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const store = new DurableStore(path.join(dir, "jobs"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const listCommitsCalls = [];
  const listReposCalls = [];
  const githubConnector = {
    isConfigured: () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "acme" }),
    isConnected: async () => true,
    getCachedRepos: async () => [{ owner: "acme", name: "helmer", fullName: "acme/helmer" }],
    listRepos: async () => {
      listReposCalls.push(1);
      return {
        totalCount: 1,
        repositories: [{ owner: "acme", name: "helmer", fullName: "acme/helmer", private: true, defaultBranch: "main" }],
      };
    },
    listCommits: async (_ownerId, args) => {
      listCommitsCalls.push(args);
      return {
        commits: [{ sha: "abc1234", message: "fix: routing", author: "dev", date: "2026-12-23T15:00:00Z" }],
      };
    },
  };

  const turnLog = [];
  const service = createAgentService({
    buildJobStore: store,
    chatRepository: chatRepo,
    plannerRepository: plannerRepo,
    strategyRepository: strategyRepo,
    githubConnector,
    approvalSecret: "test-az-autoroute-secret-123456",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          const sys = String(req?.config?.systemInstruction || "");
          const schemaStr = JSON.stringify(req?.config?.responseSchema || {});
          const hasGithubSystem = sys.includes("GitHub Connector");
          const hasGithubSchema = schemaStr.includes("github_list_commits");
          const promptText = String(req?.contents?.[0]?.parts?.[0]?.text || "");
          turnLog.push({ hasGithubSystem, hasGithubSchema, promptText });

          if (hasGithubSystem && !promptText.includes("fix: routing") && req?.contents?.length === 1) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["List commits"],
                toolCalls: [{
                  name: "github_list_commits",
                  statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                  tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                  briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                  repoOwner: "acme", repoName: "helmer", repoPath: null, repoRef: null, githubState: null, perPage: 5,
                }],
                summary: "",
                done: false,
              })),
            };
          }
          return {
            text: JSON.stringify(makeAgentTurn({
              plan: ["Answer"],
              toolCalls: [],
              summary: "Hazırdır.",
              done: true,
            })),
          };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // Positive AZ prompts without @
  for (const [idx, prompt] of [
    "Son commit-lərə bax",
    "Son commit nədir?",
    "Git tarixçəsini yoxla",
    "Repodakı son dəyişiklikləri göstər",
  ].entries()) {
    const startIdx = turnLog.length;
    const commitsBefore = listCommitsCalls.length;
    const started = await service.startRun({
      ownerId,
      prompt,
      connectors: [],
      idempotencyKey: `idem-az-pos-0000000${idx}`,
      language: "az",
      user,
    });
    const awaiting = await waitForRunStatus(service, ownerId, started.run.runId, "awaiting_approval");
    assert.equal(listCommitsCalls.length, commitsBefore, `GitHub must wait for approval for: ${prompt}`);
    assert.equal(awaiting.approvals[0]?.toolName, "github_list_commits");
    const done = await approveAllPendingExternal(service, ownerId, started.run.runId);
    assert.equal(done.status, "completed", `Run failed for: ${prompt}`);
    assert.deepEqual(done.usedConnectors, ["github"], `Expected github used for: ${prompt}`);
    assert.ok(turnLog[startIdx]?.hasGithubSystem, `Expected GitHub system addendum for: ${prompt}`);
    assert.ok(turnLog[startIdx]?.hasGithubSchema, `Expected GitHub tool schema for: ${prompt}`);
    assert.ok(listCommitsCalls.length > commitsBefore, `Expected github_list_commits called for: ${prompt}`);
  }

  // Negative conceptual AZ prompts without @
  for (const [idx, prompt] of [
    "GitHub nədir?",
    "git commit nə işə yarayır?",
  ].entries()) {
    const startIdx = turnLog.length;
    const commitsBefore = listCommitsCalls.length;
    const reposBefore = listReposCalls.length;
    const started = await service.startRun({
      ownerId,
      prompt,
      connectors: [],
      idempotencyKey: `idem-az-neg-0000000${idx}`,
      language: "az",
      user,
    });
    const done = await waitForRunStatus(service, ownerId, started.run.runId, "completed");
    assert.equal(done.status, "completed", `Run failed for: ${prompt}`);
    assert.deepEqual(done.usedConnectors, [], `Expected NO connectors for: ${prompt}`);
    assert.equal(turnLog[startIdx]?.hasGithubSystem, false, `Did not expect GitHub system addendum for: ${prompt}`);
    assert.equal(turnLog[startIdx]?.hasGithubSchema, false, `Did not expect GitHub tool schema for: ${prompt}`);
    assert.equal(listCommitsCalls.length, commitsBefore);
    assert.equal(listReposCalls.length, reposBefore);
  }
});

test("Agent auto-routed Google Drive with >=1 files returns zero-LLM choose_files card and scopes continuation reads", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-drive-auto-choose-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    email: "drive-choose@example.com",
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: { personalIntelligence: true, modelImprovement: true, language: "az" },
  };
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepo = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const store = new DurableStore(path.join(dir, "jobs"), { cloud: false, prefix: "build-jobs-v1", scoped: true });

  const readIds = [];
  const googleDriveConnector = {
    isConfigured: () => true,
    isConnected: async () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountEmail: "u@example.com" }),
    listAuthorizedFiles: async () => ({
      count: 2,
      files: [
        { fileId: "auto_drv_file_001", name: "Roadmap.docx", mimeType: "application/vnd.google-apps.document" },
        { fileId: "auto_drv_file_002", name: "Forecast.xlsx", mimeType: "application/vnd.google-apps.spreadsheet" },
      ],
    }),
    readDriveFileContent: async (_ownerId, fileId) => {
      readIds.push(fileId);
      return { fileId, name: "Roadmap.docx", content: "Roadmap content" };
    },
  };

  let llmCalls = 0;
  const service = createAgentService({
    buildJobStore: store,
    chatRepository: chatRepo,
    plannerRepository: plannerRepo,
    strategyRepository: strategyRepo,
    googleDriveConnector,
    approvalSecret: "test-drive-auto-choose-secret-123",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          llmCalls += 1;
          if (llmCalls === 1) {
            return {
              text: JSON.stringify(makeAgentTurn({
                plan: ["Read both files"],
                toolCalls: [
                  {
                    name: "google_drive_read_file",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                    driveFileId: "auto_drv_file_001",
                  },
                  {
                    name: "google_drive_read_file",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                    driveFileId: "auto_drv_file_002",
                  },
                ],
                summary: "",
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeAgentTurn({ plan: ["Done"], toolCalls: [], summary: "Hazırdır.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // Auto-routed Drive query without @ and without driveFileIds -> zero-LLM choose_files card
  const first = await service.startRun({
    ownerId,
    prompt: "Google Drive-dakı sənədimi oxu",
    connectors: [],
    idempotencyKey: "idem-auto-choose-0001",
    language: "az",
    user,
  });
  const firstDone = await waitForRunStatus(service, ownerId, first.run.runId, "completed");
  assert.equal(llmCalls, 0);
  assert.equal(firstDone.connectorAction?.connector, "google-drive");
  assert.equal(firstDone.connectorAction?.kind, "choose_files");
  assert.equal(firstDone.connectorAction?.files?.length, 2);

  // Continuation selecting only auto_drv_file_001 scopes reads strictly to auto_drv_file_001
  const cont = await service.startRun({
    ownerId,
    prompt: "Google Drive-dakı sənədimi oxu",
    threadId: first.threadId,
    continuationOfRunId: first.run.runId,
    connectorContext: { driveFileIds: ["auto_drv_file_001"] },
    connectors: ["google-drive"],
    idempotencyKey: "idem-auto-choose-0002",
    language: "az",
    user,
  });
  const contAwait = await waitForRunStatus(service, ownerId, cont.run.runId, "awaiting_approval");
  assert.deepEqual(readIds, [], "Google Drive must wait for approval");
  assert.equal(contAwait.approvals.length, 1);
  assert.equal(contAwait.approvals[0].toolName, "google_drive_read_file");
  const contDone = await approveAllPendingExternal(service, ownerId, cont.run.runId);
  assert.equal(contDone.status, "completed");
  assert.deepEqual(readIds, ["auto_drv_file_001"]);
  assert.ok(contDone.steps.some((s) => s.toolName === "google_drive_read_file" && s.status === "blocked"));
});

test("GitHub coding-agent handoff: strict 2-condition backend gate, sanitization, UI click/passive state, 5-lang parity, and zero innerHTML", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-coding-handoff-"));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const buildJobStore = new DurableStore(tmpDir, { cloud: false, scoped: true });
  const chatRepo = new FileChatRepository(path.join(tmpDir, "chats.json"), null, { cloud: false });
  await chatRepo.ensure();
  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    email: "handoff@example.com",
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: { personalIntelligence: true, modelImprovement: true, language: "az" },
  };

  let scenario = "serious_bug";
  let turnNum = 0;
  let readShouldFail = false;

  const githubConnector = {
    isConfigured: () => true,
    isConnected: async () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "octo" }),
    listRepos: async () => ({
      totalCount: 1,
      repositories: [{ owner: "acme", name: "helmer", fullName: "acme/helmer", private: true, defaultBranch: "main" }],
    }),
    readFile: async () => {
      if (readShouldFail) {
        throw Object.assign(new Error("GitHub unavailable"), { code: "GITHUB_API_ERROR", status: 502 });
      }
      return {
        type: "file",
        path: "src/auth.js",
        content: "export function verify(a, b) { return a == b; }",
        truncated: false,
      };
    },
  };

  const service = createAgentService({
    buildJobStore,
    chatRepository: chatRepo,
    githubConnector,
    approvalSecret: "test-coding-handoff-secret-123456",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          turnNum += 1;
          const sys = String(req?.config?.systemInstruction || "");
          if (scenario === "serious_bug") {
            assert.match(sys, /codingPromptSuggested/);
            if (turnNum === 1) {
              return {
                text: JSON.stringify({
                  plan: ["Read src/auth.js"],
                  toolCalls: [{
                    name: "github_read_file",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                    repoOwner: "acme", repoName: "helmer", repoPath: "src/auth.js", repoRef: null, githubState: null, perPage: null,
                  }],
                  artifacts: [],
                  summary: "",
                  done: false,
                  codingPromptSuggested: false,
                  codingPromptSummary: null,
                }),
              };
            }
            return {
              text: JSON.stringify({
                plan: ["Report bug"],
                toolCalls: [],
                artifacts: [],
                summary: "src/auth.js daxilində zəif müqayisə (`==`) aşkarlandı.",
                done: true,
                codingPromptSuggested: true,
                codingPromptSummary: "Auth check uses loose equality\n\u0007\u202Eallowing bypass " + "x".repeat(260),
              }),
            };
          }
          if (scenario === "normal_summary") {
            if (turnNum === 1) {
              return {
                text: JSON.stringify({
                  plan: ["List repos"],
                  toolCalls: [{
                    name: "github_list_repos",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                    repoOwner: null, repoName: null, repoPath: null, repoRef: null, githubState: null, perPage: 10,
                  }],
                  artifacts: [],
                  summary: "",
                  done: false,
                  codingPromptSuggested: false,
                  codingPromptSummary: null,
                }),
              };
            }
            return {
              text: JSON.stringify({
                plan: ["Summarize"],
                toolCalls: [],
                artifacts: [],
                summary: "Reponun ümumi strukturu hazırdır: acme/helmer.",
                done: true,
                codingPromptSuggested: false,
                codingPromptSummary: null,
              }),
            };
          }
          if (scenario === "github_failed_no_used") {
            if (turnNum === 1) {
              return {
                text: JSON.stringify({
                  plan: ["Attempt read"],
                  toolCalls: [{
                    name: "github_read_file",
                    statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                    tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                    briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                    repoOwner: "acme", repoName: "helmer", repoPath: "src/auth.js", repoRef: null, githubState: null, perPage: null,
                  }],
                  artifacts: [],
                  summary: "",
                  done: false,
                  codingPromptSuggested: false,
                  codingPromptSummary: null,
                }),
              };
            }
            return {
              text: JSON.stringify({
                plan: ["Report failure"],
                toolCalls: [],
                artifacts: [],
                summary: "Fayl oxuna bilmədi, amma bug ola bilər.",
                done: true,
                codingPromptSuggested: true,
                codingPromptSummary: "Should never appear when GitHub call failed",
              }),
            };
          }
          // no_github: non-GitHub run uses AgentModelTurnSchema (no handoff possible)
          return {
            text: JSON.stringify({
              plan: ["Answer"],
              toolCalls: [],
              artifacts: [],
              summary: "Ümumi cavab.",
              done: true,
            }),
          };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // 1) GitHub used + serious code issue -> codingAgentHandoff returned & sanitized
  const bugStart = await service.startRun({
    ownerId,
    prompt: "Check src/auth.js for security bugs",
    connectors: ["github"],
    idempotencyKey: "idem-handoff-bug-0001",
    language: "az",
    user,
  });
  const bugDone = await approveAllPendingExternal(service, ownerId, bugStart.run.runId);
  assert.ok(bugDone.usedConnectors.includes("github"));
  assert.ok(bugDone.codingAgentHandoff);
  assert.equal(bugDone.codingAgentHandoff.kind, "coding_prompt");
  assert.equal(bugDone.codingAgentHandoff.connector, "github");
  assert.equal(bugDone.codingAgentHandoff.repo, "acme/helmer");
  assert.ok(bugDone.codingAgentHandoff.summary.length <= 240);
  assert.doesNotMatch(bugDone.codingAgentHandoff.summary, /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/);

  // Persisted across getThread reload
  const reloadedThread = await service.getThread(ownerId, bugStart.threadId);
  const reloadedRunMsg = reloadedThread?.messages?.find((m) => m.agentRunId === bugStart.run.runId);
  assert.deepEqual(reloadedRunMsg?.agentRun?.codingAgentHandoff, bugDone.codingAgentHandoff);

  // 2) GitHub used + normal summary -> NO handoff
  scenario = "normal_summary";
  turnNum = 0;
  const sumStart = await service.startRun({
    ownerId,
    prompt: "List my GitHub repos",
    connectors: ["github"],
    idempotencyKey: "idem-handoff-sum-0001",
    language: "az",
    user,
  });
  const sumDone = await approveAllPendingExternal(service, ownerId, sumStart.run.runId);
  assert.ok(sumDone.usedConnectors.includes("github"));
  assert.equal(sumDone.codingAgentHandoff, null);

  // 3a) GitHub enabled, tool FAILED (usedConnectors does not include "github") even if model suggests codingPromptSuggested: true -> NO handoff
  scenario = "github_failed_no_used";
  turnNum = 0;
  readShouldFail = true;
  const ghFailStart = await service.startRun({
    ownerId,
    prompt: "Check src/auth.js for bugs",
    connectors: ["github"],
    idempotencyKey: "idem-handoff-ghfail-0001",
    language: "az",
    user,
  });
  const ghFailDone = await approveAllPendingExternal(service, ownerId, ghFailStart.run.runId);
  assert.equal(ghFailDone.usedConnectors.includes("github"), false);
  assert.equal(ghFailDone.codingAgentHandoff, null);
  readShouldFail = false;

  // 3b) GitHub NOT used -> NO handoff
  scenario = "no_github";
  turnNum = 0;
  const noGhStart = await service.startRun({
    ownerId,
    prompt: "Give me a quick general tip",
    connectors: [],
    idempotencyKey: "idem-handoff-nogh-0001",
    language: "az",
    user,
  });
  const noGhDone = await waitForRunStatus(service, ownerId, noGhStart.run.runId, "completed");
  assert.equal(noGhDone.usedConnectors.includes("github"), false);
  assert.equal(noGhDone.codingAgentHandoff, null);

  // Direct sanitizer & deduplication checks against invalid repo traversal, empty summary, same/new issues
  assert.equal(sanitizeCodingAgentHandoff({ kind: "coding_prompt", connector: "github", repo: "../etc/passwd", summary: "Bug" })?.repo, null);
  assert.equal(sanitizeCodingAgentHandoff({ kind: "coding_prompt", connector: "github", repo: "acme/repo", summary: "\u0000\n  " }), null);
  assert.equal(sanitizeCodingAgentHandoff({ kind: "coding_prompt", connector: "github", repo: "acme/helmer", summary: "Auth bug", accepted: true })?.accepted, true);
  assert.equal("accepted" in (sanitizeCodingAgentHandoff({ kind: "coding_prompt", connector: "github", repo: "acme/helmer", summary: "Auth bug" }) || {}), false);

  const acceptedSample = collectAcceptedCodingHandoffs([
    { agentRun: { codingAgentHandoff: { kind: "coding_prompt", connector: "github", repo: "acme/helmer", summary: "Auth token bypass bug in src/auth.js", accepted: true } } },
    { agentRun: { codingAgentHandoff: { kind: "coding_prompt", connector: "github", repo: "acme/helmer", summary: "Unaccepted notice" } } },
  ]);
  assert.equal(acceptedSample.length, 1);
  assert.equal(
    isDuplicateAcceptedCodingHandoff({ repo: "acme/helmer", summary: "Auth token bypass bug" }, acceptedSample),
    true
  );
  assert.equal(
    isDuplicateAcceptedCodingHandoff({ repo: "acme/helmer", summary: "SQL injection in invoice CSV exporter" }, acceptedSample),
    false
  );
  assert.equal(
    isDuplicateAcceptedCodingHandoff({ repo: "acme/other", summary: "Auth token bypass bug in src/auth.js" }, acceptedSample),
    false
  );

  // 3c) Accepting the handoff persists accepted: true, suppresses repeat on Yes fulfillment & same issue,
  //     and still permits offering on a completely new separate issue.
  const yesFulfillStart = await service.startRun({
    ownerId,
    threadId: bugStart.threadId,
    prompt: "Prepare the coding-agent prompt for the auth bug.",
    connectors: ["github"],
    acceptedCodingHandoffRunId: bugStart.run.runId,
    idempotencyKey: "idem-handoff-yes-0001",
    language: "az",
    user,
  });
  scenario = "serious_bug";
  turnNum = 0;
  const yesFulfillDone = await approveAllPendingExternal(service, ownerId, yesFulfillStart.run.runId);
  assert.equal(yesFulfillDone.codingAgentHandoff, null, "Yes fulfillment run must never repeat the handoff card");

  const reloadedAfterYes = await service.getThread(ownerId, bugStart.threadId);
  const originalMsgAfterYes = reloadedAfterYes?.messages?.find((m) => m.agentRunId === bugStart.run.runId);
  assert.equal(originalMsgAfterYes?.agentRun?.codingAgentHandoff?.accepted, true, "Accepted state must persist on reload");

  // Follow-up run on the same issue must suppress duplicate codingAgentHandoff
  scenario = "serious_bug";
  turnNum = 0;
  const sameIssueFollowUp = await service.startRun({
    ownerId,
    threadId: bugStart.threadId,
    prompt: "Any other detail about that auth issue?",
    connectors: ["github"],
    idempotencyKey: "idem-handoff-same-0001",
    language: "az",
    user,
  });
  const sameIssueDone = await approveAllPendingExternal(service, ownerId, sameIssueFollowUp.run.runId);
  assert.equal(sameIssueDone.codingAgentHandoff, null, "Same-issue follow-up must not repeat already-accepted offer");

  // 4) 5-language exact parity (Bəli / Yes / Evet / Sí / Да)
  const expectedConfirm = { az: "Bəli", en: "Yes", tr: "Evet", es: "Sí", ru: "Да" };
  assert.equal(
    TRANSLATIONS.az.agent.codingHandoff.question,
    "Bu problemin həlli üçün kodlaşdırma agentinə əmr hazırlamağımı istəyirsən?"
  );
  for (const lang of LANGUAGES) {
    assert.equal(TRANSLATIONS[lang].agent.codingHandoff.confirm, expectedConfirm[lang], lang);
    assert.ok(TRANSLATIONS[lang].agent.codingHandoff.question.trim().length > 0, lang);
    assert.match(TRANSLATIONS[lang].agent.codingHandoff.promptWithRepo, /\{repo\}/, lang);
    assert.match(TRANSLATIONS[lang].agent.codingHandoff.promptWithRepo, /\{summary\}/, lang);
    assert.match(TRANSLATIONS[lang].agent.codingHandoff.promptWithoutRepo, /\{summary\}/, lang);
  }

  // 5) Zero innerHTML / insertAdjacentHTML / outerHTML / dangerouslySetInnerHTML in public/agent.js
  const agentJsSrc = await fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8");
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML|dangerouslySetInnerHTML/.test(agentJsSrc), false);

  // 6) Frontend JSDOM: render handoff bar, click sends follow-up in same thread, transitions to passive disabled state
  const { JSDOM } = await import("jsdom");
  const { createAgentWorkspace } = await import("../public/agent.js");
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost" });
  const savedGlobals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent", "sessionStorage", "localStorage", "requestAnimationFrame"];
  const prevDesc = savedGlobals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const k of savedGlobals) {
      Object.defineProperty(globalThis, k, {
        value: k === "requestAnimationFrame" ? (cb) => setTimeout(cb, 0) : dom.window[k],
        configurable: true,
      });
    }
    const postCalls = [];
    const threadId = randomUUID();
    const runWithHandoff = {
      ...bugDone,
      threadId,
      codingAgentHandoff: {
        kind: "coding_prompt",
        connector: "github",
        repo: "acme/helmer",
        summary: "Auth check bypass <img src=x onerror=alert(1)>",
      },
    };
    const mockApi = async (url, init = {}) => {
      if (url === "/api/agent/runs" && init.method === "POST") {
        const body = JSON.parse(String(init.body || "{}"));
        postCalls.push(body);
        return {
          threadId,
          run: {
            runId: randomUUID(),
            threadId,
            status: "completed",
            mode: "auto",
            prompt: body.prompt,
            usedConnectors: [],
            steps: [],
            approvals: [],
            artifacts: [],
            codingAgentHandoff: null,
            summary: "Ready-to-paste coding prompt prepared.",
            startedAt: Date.now(),
            updatedAt: Date.now(),
          },
        };
      }
      if (url.startsWith(`/api/agent/threads/${threadId}`)) {
        return {
          thread: {
            id: threadId,
            title: "Auth review",
            status: "completed",
            messages: [
              { role: "user", content: "Check src/auth.js", createdAt: new Date().toISOString() },
              { role: "assistant", type: "agent_run", agentRunId: runWithHandoff.runId, content: runWithHandoff.summary, agentRun: runWithHandoff },
            ],
          },
        };
      }
      if (url === "/api/agent/threads") return { threads: [] };
      if (url === "/api/agent/runs/active") return { runs: [] };
      if (url === "/api/agent/connectors") return { connectors: {} };
      return {};
    };
    const tFn = (key, params = {}) => {
      const val = key.split(".").reduce((node, p) => node?.[p], TRANSLATIONS.az);
      if (typeof val !== "string") return key;
      return val.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`));
    };
    const workspace = createAgentWorkspace({
      api: mockApi,
      t: tFn,
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user }),
    });
    const root = dom.window.document.getElementById("root");
    workspace.render(root);
    await workspace.openThread(threadId);

    const bar = root.querySelector(".agent-coding-handoff");
    assert.ok(bar, "Expected coding handoff bar to render");
    const responseActions = root.querySelector(".ask-message-actions");
    assert.ok(responseActions, "Expected copy/like/dislike response actions to render");
    // Suggestion card MUST render strictly BEFORE copy/like/dislike action icons
    const orderMask = bar.compareDocumentPosition(responseActions);
    assert.ok(
      (orderMask & dom.window.Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      "Expected coding handoff card to sit above copy/like/dislike action icons"
    );
    const qText = bar.querySelector(".agent-coding-handoff-text");
    assert.equal(qText?.textContent, "Bu problemin həlli üçün kodlaşdırma agentinə əmr hazırlamağımı istəyirsən?");
    const btn = bar.querySelector(".agent-coding-handoff-btn");
    assert.equal(btn?.textContent, "Bəli");
    assert.equal(btn?.disabled, false);
    // XSS payload must never create injected elements
    assert.equal(bar.querySelectorAll("img").length, 0);

    // Click triggers follow-up in the same thread and becomes passive/disabled
    btn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(postCalls.length, 1);
    assert.equal(postCalls[0].threadId, threadId);
    assert.equal(postCalls[0].acceptedCodingHandoffRunId, runWithHandoff.runId);
    assert.match(postCalls[0].prompt, /acme\/helmer/);
    assert.match(postCalls[0].prompt, /Antigravity\/Codex/);

    const updatedBar = root.querySelector(".agent-coding-handoff");
    assert.ok(updatedBar?.classList.contains("is-completed"));
    const updatedBtn = updatedBar?.querySelector(".agent-coding-handoff-btn");
    assert.equal(updatedBtn?.disabled, true);
    assert.equal(updatedBtn?.getAttribute("aria-disabled"), "true");

    // Second click must be ignored
    updatedBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(postCalls.length, 1);
  } finally {
    for (const [k, d] of prevDesc) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    dom.window.close();
  }
});
