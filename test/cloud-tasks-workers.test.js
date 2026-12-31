import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import express from "express";
import {
  buildAllowedOidcAudiences,
  buildSafeTaskId,
  createCloudTasksService,
  createRestTasksClient,
  isAlreadyExistsError,
  normalizeTaskUrl,
  validateCloudTasksConfig,
} from "../src/services/infra/cloud-tasks.js";
import { acquireTaskLease, isRedisSetAcquired, isRedisTruthyOne } from "../src/services/infra/task-lease.js";
import { createMaintenance } from "../src/services/infra/maintenance.js";
import { createBackgroundExecutionLimiter } from "../src/services/security/background-execution-limits.js";
import { coordinateServerShutdown } from "../src/services/infra/shutdown.js";
import { createInternalTasksRouter } from "../src/http/internal-tasks-router.js";
import { validateSecurityConfig } from "../src/services/security/config.js";
import { ResearchService } from "../src/services/ai/research-service.js";
import { DistributedResearchService } from "../src/services/ai/distributed-research.js";
import { createBuildWorker } from "../src/services/ai/build-worker.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { createResearchRouter } from "../src/http/research-router.js";
import { createAgentRouter } from "../src/http/agent-router.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { BUILD_RESEARCH_BARRIER } from "../src/services/security/owner-execution-lease.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { ResearchJobStore } from "../src/services/security/research-job-store.js";
import { createAgentService } from "../src/services/ai/agent-service.js";
import { createAskRunManager } from "../src/services/ai/ask-run-manager.js";
import {
  ASK_TASK_INPUT_MAX_BYTES,
  ASK_TASK_INPUT_TTL_SECONDS,
  askTaskInputKey,
  createAskWorker,
} from "../src/services/ai/ask-worker.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createAskResponsesService } from "../src/services/ai/ask-responses.js";
import { ASK_HELIUM_MODEL } from "../src/services/ai/ask-helium.js";
import { BuildCompletionEmails } from "../src/services/build-completion-emails.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

function createFakeRedis() {
  const store = new Map();
  const expiries = new Map();

  const isExpired = (k) => {
    const exp = expiries.get(k);
    if (exp !== undefined && Date.now() >= exp) {
      store.delete(k);
      expiries.delete(k);
      return true;
    }
    return false;
  };

  return {
    isReady: true,
    supportsAtomicLua: true,
    async get(key) {
      if (isExpired(key)) return null;
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value, opts = {}) {
      isExpired(key);
      if (opts.NX && store.has(key)) return null;
      store.set(key, String(value));
      if (opts.EX) expiries.set(key, Date.now() + Number(opts.EX) * 1000);
      else if (opts.PX) expiries.set(key, Date.now() + Number(opts.PX));
      return "OK";
    },
    async del(key) {
      const existed = store.delete(key);
      expiries.delete(key);
      return existed ? 1 : 0;
    },
    async expire(key, seconds) {
      if (isExpired(key) || !store.has(key)) return 0;
      expiries.set(key, Date.now() + Number(seconds) * 1000);
      return 1;
    },
    async pExpire(key, ms) {
      if (isExpired(key) || !store.has(key)) return 0;
      expiries.set(key, Date.now() + Number(ms));
      return 1;
    },
    async incr(key) {
      isExpired(key);
      const next = Number(store.get(key) || "0") + 1;
      store.set(key, String(next));
      return next;
    },
    async eval(script, { keys = [], arguments: args = [] } = {}) {
      const k = keys[0];
      isExpired(k);
      if (script.includes("redis.call('del', KEYS[1])") && script.includes("redis.call('get', KEYS[1]) == ARGV[1]")) {
        if (store.get(k) === args[0]) {
          store.delete(k);
          expiries.delete(k);
          return 1;
        }
        return 0;
      }
      if (script.includes("redis.call('expire', KEYS[1])") || script.includes("tonumber(ARGV[2])")) {
        if (store.get(k) === args[0]) {
          expiries.set(k, Date.now() + Number(args[1]) * 1000);
          return 1;
        }
        return 0;
      }
      if (script.includes("redis.call('pexpire', KEYS[1], ARGV[2])")) {
        if (store.get(k) === args[0]) {
          expiries.set(k, Date.now() + Number(args[1]));
          return 1;
        }
        return 0;
      }
      if (script.includes("redis.call('set', KEYS[2], ARGV[2], 'PX', ARGV[3])")) {
        if (store.get(k) === args[0]) {
          store.set(keys[1], args[1]);
          expiries.set(keys[1], Date.now() + Number(args[2]));
          return 1;
        }
        return 0;
      }
      if (script.includes("redis.call('set', KEYS[1], ARGV[2], 'PX', ARGV[3])")) {
        if ((store.get(k) || "") !== args[0]) return 0;
        store.set(k, args[1]);
        expiries.set(k, Date.now() + Number(args[2]));
        return 1;
      }
      if (script.includes("redis.call('decr', KEYS[1])")) {
        const v = Number(store.get(k) || "0");
        if (v <= 1) {
          store.delete(k);
          expiries.delete(k);
          return 0;
        }
        store.set(k, String(v - 1));
        return v - 1;
      }
      if (script.includes("laneIndex")) {
        return script.includes("return 'OK'") ? "OK" : 1;
      }
      return 0;
    },
    _expireNow(key) {
      expiries.set(key, Date.now() - 1);
    },
    _rawStore: store,
  };
}

const VALID_TASKS_ENV = {
  NODE_ENV: "test",
  CLOUD_TASKS_ENABLED: "true",
  GOOGLE_CLOUD_PROJECT: "helmer-prod-test",
  CLOUD_TASKS_LOCATION: "us-central1",
  CLOUD_TASKS_QUEUE: "helmer-background-tasks",
  INTERNAL_TASK_BASE_URL: "https://marketify-ai-xyz.a.run.app",
  INTERNAL_TASK_OIDC_EMAIL: "helmer-tasks-invoker@helmer-prod-test.iam.gserviceaccount.com",
  INTERNAL_TASK_MAX_ATTEMPTS: "3",
};

function makeValidIdTokenPayload(overrides = {}) {
  return {
    iss: "https://accounts.google.com",
    aud: VALID_TASKS_ENV.INTERNAL_TASK_BASE_URL,
    email: VALID_TASKS_ENV.INTERNAL_TASK_OIDC_EMAIL,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}

async function startTestApp(t, router, mountPath = "/internal/tasks") {
  const app = express();
  app.use(mountPath, router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

test("1. OIDC fail-closed middleware rejects missing/invalid tokens, bad claims, forged headers and missing config with 403", async (t) => {
  const validToken = "header.payload.signature_token_value_123456";
  let nextClaims = makeValidIdTokenPayload();
  let verifierCalls = 0;

  const router = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_SECRET: "shared-secret-value-abcdef" },
    verifyIdToken: async ({ idToken }) => {
      verifierCalls += 1;
      if (idToken !== validToken) throw new Error("Invalid signature");
      return nextClaims;
    },
    agentService: {
      executeQueuedTask: async () => ({ outcome: "completed", status: "completed" }),
    },
  });
  const { baseUrl } = await startTestApp(t, router);
  const url = `${baseUrl}/internal/tasks/agent-run`;
  const validBody = JSON.stringify({ ownerId: "usr_1", runId: randomUUID(), mode: "start" });

  // No token + forged X-CloudTasks-* headers -> 403
  let res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CloudTasks-QueueName": "helmer-background-tasks",
      "X-CloudTasks-TaskName": "forged-task",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);
  assert.equal(verifierCalls, 0);

  // Wrong shared secret -> 403
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "wrong-secret",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // Corrupted token -> 403
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer corrupted.token.value_1234567890",
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // Wrong audience -> 403
  nextClaims = makeValidIdTokenPayload({ aud: "https://evil.example.com" });
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // Wrong email -> 403
  nextClaims = makeValidIdTokenPayload({ email: "attacker@example.com" });
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // email_verified: false -> 403
  nextClaims = makeValidIdTokenPayload({ email_verified: false });
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // Expired token -> 403
  nextClaims = makeValidIdTokenPayload({ exp: Math.floor(Date.now() / 1000) - 60 });
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 403);

  // Valid token + valid secret -> 200
  nextClaims = makeValidIdTokenPayload();
  res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${validToken}`,
      "X-Helmer-Task-Secret": "shared-secret-value-abcdef",
    },
    body: validBody,
  });
  assert.equal(res.status, 200);

  // Missing OIDC config in production / K_SERVICE -> always 403
  const unconfRouter = createInternalTasksRouter({
    env: { NODE_ENV: "production", K_SERVICE: "marketify-ai" },
    verifyIdToken: async () => makeValidIdTokenPayload(),
  });
  const unconf = await startTestApp(t, unconfRouter);
  res = await fetch(`${unconf.baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${validToken}` },
    body: validBody,
  });
  assert.equal(res.status, 403);
});

test("2. Payload validation and not_found return 200 to prevent infinite Cloud Tasks retries", async (t) => {
  const token = "valid.oidc.token_payload_test_123456";
  const router = createInternalTasksRouter({
    env: VALID_TASKS_ENV,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: { executeQueuedTask: async () => ({ outcome: "not_found" }) },
    researchService: { executeQueuedTask: async () => ({ outcome: "not_found" }) },
    buildWorker: { executeBuildJob: async () => ({ outcome: "not_found" }) },
  });
  const { baseUrl } = await startTestApp(t, router);
  const authHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  // Malformed JSON -> 200
  let res = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: authHeaders,
    body: "{not-json",
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reason, "invalid_payload");

  // Extra unknown field (.strict()) -> 200
  res = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ ownerId: "usr_1", runId: randomUUID(), mode: "start", prompt: "forbidden" }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reason, "invalid_payload");

  // Invalid UUID -> 200
  res = await fetch(`${baseUrl}/internal/tasks/research-run`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ ownerId: "usr_1", jobId: "not-a-uuid" }),
  });
  assert.equal(res.status, 200);

  // Resume without approvalKey -> 200
  res = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ ownerId: "usr_1", runId: randomUUID(), mode: "resume" }),
  });
  assert.equal(res.status, 200);

  // Valid schema but target not_found -> 200 across all 3 routes
  for (const [ep, body] of [
    ["/internal/tasks/agent-run", { ownerId: "usr_1", runId: randomUUID(), mode: "start" }],
    ["/internal/tasks/research-run", { ownerId: "usr_1", jobId: randomUUID(), mode: "start" }],
    ["/internal/tasks/build-run", { ownerId: "usr_1", buildId: "build-idem-key-12345678", jobType: "generate" }],
  ]) {
    res = await fetch(`${baseUrl}${ep}`, { method: "POST", headers: authHeaders, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).outcome, "not_found");
  }
});

test("3. Idempotency and atomic Redis lease fencing prevent duplicate execution and stale release", async (t) => {
  const redis = createFakeRedis();
  const ownerId = "usr_lease_owner";
  const runId = randomUUID();

  // Acquire lease A
  const leaseA = await acquireTaskLease({ redis, scope: "agent", ownerId, resourceId: runId, ttlSeconds: 60 });
  assert.equal(leaseA.acquired, true);
  t.after(() => leaseA.release());

  // Duplicate acquire hits live lease
  const leaseB = await acquireTaskLease({ redis, scope: "agent", ownerId, resourceId: runId, ttlSeconds: 60 });
  assert.equal(leaseB.acquired, false);

  // Live lease conflict via HTTP endpoint -> 503 + Retry-After: 45
  const router = createInternalTasksRouter({
    env: VALID_TASKS_ENV,
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: { executeQueuedTask: async () => ({ outcome: "completed" }) },
  });
  const { baseUrl } = await startTestApp(t, router);
  let res = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456" },
    body: JSON.stringify({ ownerId, runId, mode: "start" }),
  });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "45");

  // Expire lease A -> lease C takes over
  redis._expireNow(leaseA.key);
  const leaseC = await acquireTaskLease({ redis, scope: "agent", ownerId, resourceId: runId, ttlSeconds: 60 });
  assert.equal(leaseC.acquired, true);
  t.after(() => leaseC.release());
  assert.notEqual(leaseC.attemptId, leaseA.attemptId);

  // Stale lease A CANNOT release or renew lease C
  assert.equal(await leaseA.release(), false);
  assert.equal(await leaseA.renew(), false);
  assert.equal(await leaseC.isOwned(), true);

  // Stale leaseEpoch / activeAttemptId write in buildWorker cannot overwrite newer attempt
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-fence-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fenceRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const fenceWorker = createBuildWorker({ repository: fenceRepo, options: { redis } });
  t.after(() => fenceWorker.shutdown());
  const buildId = "build-fence-key-12345678";
  await fenceWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "running",
    stage: "generating",
    leaseEpoch: 2,
    activeAttemptId: leaseC.attemptId,
  });
  await fenceWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "running",
    stage: "stale_stage",
    leaseEpoch: 1,
    activeAttemptId: leaseA.attemptId,
  });
  await fenceWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "running",
    stage: "wrong_attempt_stage",
    leaseEpoch: 2,
    activeAttemptId: leaseA.attemptId,
  });
  const fencedJobs = await fenceWorker.readOwnerBuildJobs(ownerId);
  const fenced = fencedJobs.find((j) => j.idempotencyKey === buildId);
  assert.equal(fenced.leaseEpoch, 2);
  assert.equal(fenced.activeAttemptId, leaseC.attemptId);
  assert.equal(fenced.stage, "generating");

  // Terminal / awaiting_approval returns 200 immediately without running worker
  assert.equal(await leaseC.release(), true);
  const routerTerm = createInternalTasksRouter({
    env: VALID_TASKS_ENV,
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: { executeQueuedTask: async () => ({ outcome: "awaiting_approval", status: "awaiting_approval" }) },
  });
  const termApp = await startTestApp(t, routerTerm);
  res = await fetch(`${termApp.baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456" },
    body: JSON.stringify({ ownerId, runId, mode: "start" }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).outcome, "awaiting_approval");
});

test("4. Error HTTP status matrix: domain error -> 200, transient non-final -> 503, transient final -> 200", async (t) => {
  const redis = createFakeRedis();
  let nextMode = "domain";
  const router = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_MAX_ATTEMPTS: "3" },
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: {
      executeQueuedTask: async ({ isFinalAttempt }) => {
        if (nextMode === "domain") {
          throw Object.assign(new Error("Budget exceeded"), { code: "DAILY_BUDGET_EXCEEDED", status: 429 });
        }
        if (nextMode === "transient") {
          throw Object.assign(new Error("Server shutting down"), { code: "SERVER_SHUTDOWN", transient: true, status: 503 });
        }
        return { outcome: isFinalAttempt ? "terminal_exhausted" : "retry" };
      },
    },
  });
  const { baseUrl } = await startTestApp(t, router);
  const headers = (retryCount) => ({
    "Content-Type": "application/json",
    Authorization: "Bearer valid.token.1234567890123456",
    "X-CloudTasks-TaskRetryCount": String(retryCount),
  });
  const body = () => JSON.stringify({ ownerId: "usr_err", runId: randomUUID(), mode: "start" });

  // Fatal/domain error -> 200
  nextMode = "domain";
  let res = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers: headers(0), body: body() });
  assert.equal(res.status, 200);

  // Transient error, attempt 0 (< max 3 - 1) -> 503
  nextMode = "transient";
  res = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers: headers(0), body: body() });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "30");

  // Transient error, final attempt (2 == max 3 - 1) -> 200
  res = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers: headers(2), body: body() });
  assert.equal(res.status, 200);
});

test("5. Cloud Tasks enqueue: top-level dispatchDeadline, minimal payload, ALREADY_EXISTS dedupe, distinct resume IDs, and enqueue failure handling", async (t) => {
  const captured = [];
  let shouldReturnExists = false;
  const mockClient = {
    async createTask({ parent, task }) {
      captured.push({ parent, task });
      if (shouldReturnExists) {
        throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
      }
      return [{ name: task.name }];
    },
  };
  const ct = createCloudTasksService({ env: VALID_TASKS_ENV, tasksClient: mockClient });
  assert.equal(ct.isEnabled(), true);

  const runId = randomUUID();
  const r1 = await ct.enqueueAgentTask({ ownerId: "usr_1", runId, mode: "start" });
  const r2 = await ct.enqueueAgentTask({ ownerId: "usr_1", runId, mode: "resume", approvalKey: "r1-abc123" });
  const r3 = await ct.enqueueAgentTask({ ownerId: "usr_1", runId, mode: "resume", approvalKey: "r2-def456" });
  assert.notEqual(r1.taskId, r2.taskId);
  assert.notEqual(r2.taskId, r3.taskId);
  assert.equal(r1.taskId, `agent-${runId}-start`);
  assert.equal(r2.taskId, `agent-${runId}-resume-r1-abc123`);

  // Verify dispatchDeadline is top-level ONLY and payload < 1 KB
  for (const call of captured) {
    assert.ok(call.task.dispatchDeadline && typeof call.task.dispatchDeadline.seconds === "number");
    assert.equal(call.task.httpRequest.dispatchDeadline, undefined);
    const decoded = Buffer.from(call.task.httpRequest.body, "base64");
    assert.ok(decoded.byteLength < 1024);
    assert.equal(call.task.httpRequest.oidcToken.serviceAccountEmail, VALID_TASKS_ENV.INTERNAL_TASK_OIDC_EMAIL);
    assert.equal(call.task.httpRequest.oidcToken.audience, VALID_TASKS_ENV.INTERNAL_TASK_BASE_URL);
  }

  // ALREADY_EXISTS (gRPC code 6) -> deduplicated: true
  shouldReturnExists = true;
  const dup = await ct.enqueueResearchTask({ ownerId: "usr_1", jobId: randomUUID() });
  assert.equal(dup.ok, true);
  assert.equal(dup.deduplicated, true);

  // Forbidden payload key rejected
  await assert.rejects(
    () => ct.enqueueTask({ path: "/internal/tasks/agent-run", taskId: "bad", payload: { prompt: "secret" }, dispatchDeadlineSeconds: 720 }),
    (err) => err.code === "CLOUD_TASKS_FORBIDDEN_PAYLOAD",
  );

  // Safe task ID normalization & 500-char limit
  const longId = buildSafeTaskId(["build", "a".repeat(600), "generate", "rev:1/2"]);
  assert.ok(/^[A-Za-z0-9_-]{1,500}$/.test(longId));
  assert.equal(isAlreadyExistsError({ code: 6 }), true);

  // REST client HTTP 409 -> ALREADY_EXISTS and top-level Duration string
  let restBody = null;
  const restServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      restBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(409, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 409, status: "ALREADY_EXISTS", message: "exists" } }));
    });
  });
  await new Promise((r) => restServer.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => restServer.close(r)));
  const restClient = createRestTasksClient({
    apiOrigin: `http://127.0.0.1:${restServer.address().port}`,
    auth: { getAccessToken: async () => "fake-access-token" },
  });
  const ctRest = createCloudTasksService({ env: VALID_TASKS_ENV, tasksClient: restClient });
  const restDup = await ctRest.enqueueBuildTask({ ownerId: "usr_1", buildId: "build-idem-key-99999999", jobType: "generate", revisionKey: "v1" });
  assert.equal(restDup.deduplicated, true);
  assert.equal(restBody.task.dispatchDeadline, "900s");
  assert.equal(restBody.task.httpRequest.dispatchDeadline, undefined);

  // Enqueue failure handling: Agent startRun and Research createResearchJob mark dispatch_failed and throw 503
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-enqfail-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const failingCloudTasks = {
    isEnabled: () => true,
    enqueueAgentTask: async () => { throw Object.assign(new Error("RPC failed"), { code: "CLOUD_TASKS_ENQUEUE_FAILED", status: 503 }); },
    enqueueResearchTask: async () => { throw Object.assign(new Error("RPC failed"), { code: "CLOUD_TASKS_ENQUEUE_FAILED", status: 503 }); },
  };
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const researchJobStore = new ResearchJobStore(path.join(dir, "research-jobs-v1"), { cloud: false });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { personalIntelligence: true, modelImprovement: false, language: "en" } };

  const agentSvc = createAgentService({ buildJobStore, chatRepository: chatRepo, cloudTasks: failingCloudTasks, approvalSecret: "test-secret-012345678901234567890" });
  t.after(() => agentSvc.shutdown());
  await assert.rejects(
    () => agentSvc.startRun({ ownerId, prompt: "Check tasks", idempotencyKey: "idem-enqfail-agent-0001", user, language: "en" }),
    (err) => err.code === "EXECUTION_UNAVAILABLE" && err.status === 503,
  );
  const agentThreads = await agentSvc.listThreads(ownerId);
  assert.equal(agentThreads.length, 1);
  assert.equal(agentThreads[0].status, "stopped");
  const fullThread = await agentSvc.getThread(ownerId, agentThreads[0].id);
  const failedAgentMsg = fullThread.messages.find((m) => m.type === "agent_run");
  assert.equal(failedAgentMsg.agentRun.status, "stopped");
  assert.equal(failedAgentMsg.agentRun.error.code, "DISPATCH_FAILED");

  const distRes = new DistributedResearchService({
    jobStore: researchJobStore,
    chatRepository: chatRepo,
    openAIClient: {},
    cloudTasks: failingCloudTasks,
    recoveryIntervalMs: 60_000,
  });
  t.after(() => distRes.shutdown({ drainMs: 50 }));
  await assert.rejects(
    () => distRes.createResearchJob({ ownerId, prompt: "Analyze SaaS market", user, language: "en" }),
    (err) => err.code === "EXECUTION_UNAVAILABLE" && err.status === 503,
  );
  assert.equal(distRes.activeJobs.size, 0);
  const resEntries = [];
  for await (const j of researchJobStore.jobsForOwner(ownerId)) resEntries.push(j);
  assert.equal(resEntries.length, 1);
  assert.equal(resEntries[0].status, "failed");
  assert.equal(resEntries[0].dispatchState, "dispatch_failed");
});

test("6. res.on('close') disconnect triggers abort + lease release; normal request body end does not abort", async (t) => {
  const redis = createFakeRedis();
  let abortedCode = null;
  let capturedLeaseKey = null;
  const started = Promise.withResolvers();
  const router = createInternalTasksRouter({
    env: VALID_TASKS_ENV,
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: {
      executeQueuedTask: async ({ signal, lease }) => {
        capturedLeaseKey = lease.key;
        started.resolve();
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 2000);
          timer.unref?.();
          signal.addEventListener("abort", () => {
            abortedCode = signal.reason?.code;
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        return { outcome: "retry", code: abortedCode };
      },
    },
  });
  const { server } = await startTestApp(t, router);
  const runId = randomUUID();
  const req = http.request({
    hostname: "127.0.0.1",
    port: server.address().port,
    path: "/internal/tasks/agent-run",
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456" },
  });
  req.on("error", () => {}); // Intentional client socket destroy emits ECONNRESET
  req.write(JSON.stringify({ ownerId: "usr_disc", runId, mode: "start" }));
  req.end(); // Ends request body (req emits close) while response is STILL open.

  await started.promise;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(abortedCode, null, "req body close must NOT abort active task");

  // Drop socket mid-flight -> res emits close with !res.writableEnded
  req.destroy();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(abortedCode, "TASK_CLIENT_DISCONNECTED");
  assert.equal(await redis.get(capturedLeaseKey), null, "lease must be released after disconnect");
});

test("7. researchService.shutdown() exists and resumeOrphanedJobs() skips cloud_tasks jobs", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-research-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jobStore = new ResearchJobStore(dir, { cloud: false });
  const base = new ResearchService({ chatRepository: { readAll: async () => [] } });
  assert.equal(typeof base.shutdown, "function");
  await base.shutdown({ drainMs: 50 });

  const cloudJobId = randomUUID();
  const ownerId = "usr_ct_res";
  await jobStore.index({ id: cloudJobId, ownerId, createdAt: new Date().toISOString(), status: "pending" });
  await jobStore.mutateJob(cloudJobId, ownerId, () => ({
    value: {
      id: cloudJobId,
      ownerId,
      chatId: randomUUID(),
      status: "pending",
      dispatchMode: "cloud_tasks",
      provider: "openai",
      createdAt: new Date().toISOString(),
      deadlineAt: Date.now() + 600_000,
      version: 1,
      privacySnapshot: { enabled: false, epoch: 0 },
    },
  }));

  const dist = new DistributedResearchService({
    jobStore,
    redis: null,
    openAIClient: {},
    cloudTasks: { isEnabled: () => false },
    recoveryIntervalMs: 60_000,
  });
  t.after(() => dist.shutdown({ drainMs: 50 }));
  await dist.resumeOrphanedJobs();
  assert.equal(dist.activeJobs.has(cloudJobId), false, "cloud_tasks job must not be hijacked by orphan sweeper");
});

test("8. Build worker extraction, dispatchUncertain guard, committingBuilds drain, and deliverNow email await", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-build-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const redis = createFakeRedis();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const user = {
    id: ownerId,
    email: "builder@example.org",
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { autoSaveStrategies: true, modelImprovement: false, buildCompletionEmails: true, language: "en" },
  };
  let emailDelivered = 0;
  let emailFinishedBeforeReturn = false;
  const mail = new BuildCompletionEmails({
    store: buildJobStore,
    strategies: repo,
    users: { findById: async (id) => (id === ownerId ? user : null) },
    email: {
      deliver: async () => {
        await new Promise((r) => setTimeout(r, 40));
        emailDelivered += 1;
      },
    },
    appUrl: "https://helmer.example",
  });

  const worker = createBuildWorker({
    repository: repo,
    options: {
      redis,
      buildJobStore,
      userRepository: { findById: async (id) => (id === ownerId ? user : null) },
      buildCompletionEmails: mail,
      detachBuildOnDisconnect: true,
      generationServices: {
        generateStrategy: async () => ({ ...strategyFixture(), title: "Cloud Tasks Built Strategy" }),
      },
    },
  });
  t.after(() => worker.shutdown());

  // dispatchUncertain guard blocks double-paid retry
  const uncertainId = "build-uncertain-key-0001";
  await worker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: uncertainId,
    operation: "generate",
    status: "interrupted",
    stage: "interrupted",
    dispatchState: "dispatched",
    dispatchUncertain: true,
  }, { checkpoint: true });
  const blocked = await worker.executeBuildJob({ ownerId, buildId: uncertainId, jobType: "generate" });
  assert.equal(blocked.outcome, "domain_error");
  assert.equal(blocked.code, "BUILD_DISPATCH_UNCERTAIN");

  // Complete background Build awaits deliverNow() before returning 200
  const okBuildId = "build-ok-email-key-00002";
  await buildJobStore.mutate(
    `build-task-inputs/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}/${(await import("node:crypto")).createHash("sha256").update(okBuildId).digest("hex")}`,
    () => ({
      value: {
        payload: {
          idempotencyKey: okBuildId,
          brief: "Launch a focused B2B SaaS marketing plan for small teams.",
          answers: [],
          assumptions: [],
        },
        autoSave: true,
        language: "en",
        modelImprovement: false,
      },
    }),
  );
  await worker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: okBuildId,
    operation: "generate",
    status: "queued",
    stage: "queued",
    dispatchState: "pre_dispatch",
    dispatchMode: "cloud_tasks",
    background: true,
  }, { checkpoint: true });

  const done = await worker.executeBuildJob({ ownerId, buildId: okBuildId, jobType: "generate", attemptId: randomUUID() });
  emailFinishedBeforeReturn = emailDelivered === 1;
  assert.equal(done.outcome, "completed");
  assert.equal(emailFinishedBeforeReturn, true, "Cloud Tasks Build completion must await completion email before returning");

  // Strategy router exposes worker & shutdown cleanly
  const router = createStrategyRouter(repo, null, { buildWorker: worker });
  assert.equal(router.buildWorker, worker);
  assert.ok(strategyErrorHandler);

  // committingBuilds is protected from SIGTERM abort
  const commitKey = `${ownerId}:build-committing-0003`;
  const commitCtrl = new AbortController();
  let commitResolved = false;
  const commitPromise = new Promise((resolve) => setTimeout(() => { commitResolved = true; resolve(); }, 60));
  worker.committingBuilds.add(commitKey);
  worker.activeGenerations.set(commitKey, { ownerId, masterAbortController: commitCtrl, promise: commitPromise });
  await worker.shutdown({ commitGraceMs: 500, abortGraceMs: 100 });
  assert.equal(commitCtrl.signal.aborted, false);
  assert.equal(commitResolved, true);

  // jobType: "refine" via executeBuildJob invokes refineStrategy and appends a new strategy version
  const refStrategy = await repo.create({
    clientSaveId: "build-refine-base-0001",
    saveOrigin: "generate",
    brief: "Refinement base strategy brief for testing.",
    answers: [],
    assumptions: [],
    strategy: { ...strategyFixture(), title: "Initial Strategy" },
    versions: [{ versionNumber: 1, data: { ...strategyFixture(), title: "Initial Strategy" }, changeRequest: "Initial", createdAt: new Date().toISOString() }],
  }, ownerId);
  const refineWorker = createBuildWorker({
    repository: repo,
    options: {
      redis,
      buildJobStore,
      userRepository: { findById: async (id) => (id === ownerId ? user : null) },
      detachBuildOnDisconnect: true,
      generationServices: {
        refineStrategy: async () => ({ ...strategyFixture(), title: "Refined Via Cloud Tasks" }),
      },
    },
  });
  t.after(() => refineWorker.shutdown());
  const refineBuildId = "build-refine-job-00004";
  const cryptoMod = await import("node:crypto");
  const ownerHash = cryptoMod.createHash("sha256").update(ownerId).digest("hex");
  const refineHash = cryptoMod.createHash("sha256").update(refineBuildId).digest("hex");
  await buildJobStore.mutate(`build-task-inputs/${ownerHash}/${refineHash}`, () => ({
    value: {
      strategyId: refStrategy.id,
      payload: {
        idempotencyKey: refineBuildId,
        action: "custom",
        request: "Sharpen the channel plan",
        brief: "Refinement base strategy brief for testing.",
        answers: [],
        strategy: refStrategy.strategy,
      },
      language: "en",
      modelImprovement: false,
    },
  }));
  await refineWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: refineBuildId,
    operation: "refine",
    status: "queued",
    stage: "queued",
    dispatchState: "pre_dispatch",
    dispatchMode: "cloud_tasks",
  }, { checkpoint: true });
  const refDone = await refineWorker.executeBuildJob({ ownerId, buildId: refineBuildId, jobType: "refine", attemptId: randomUUID() });
  assert.equal(refDone.outcome, "completed");
  const updatedStrat = await repo.getById(refStrategy.id, ownerId, { coalesce: false });
  assert.equal(updatedStrat.strategy.title, "Refined Via Cloud Tasks");
  assert.equal(updatedStrat.versions.length, 2);
});

test("9. CLOUD_TASKS_ENABLED=false falls back cleanly; CLOUD_TASKS_ENABLED=true with missing env fails closed", () => {
  const disabled = createCloudTasksService({ env: { CLOUD_TASKS_ENABLED: "false" } });
  assert.equal(disabled.isEnabled(), false);
  assert.equal(validateCloudTasksConfig({ CLOUD_TASKS_ENABLED: "false" }).enabled, false);

  for (const omitKey of [
    "GOOGLE_CLOUD_PROJECT",
    "CLOUD_TASKS_LOCATION",
    "CLOUD_TASKS_QUEUE",
    "INTERNAL_TASK_BASE_URL",
    "INTERNAL_TASK_OIDC_EMAIL",
  ]) {
    const partial = { ...VALID_TASKS_ENV };
    delete partial[omitKey];
    assert.throws(
      () => validateCloudTasksConfig(partial),
      (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR",
      `Expected fail-closed error when missing ${omitKey}`,
    );
    assert.throws(
      () => validateSecurityConfig(partial),
      (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR",
      `Expected validateSecurityConfig fail-closed error when missing ${omitKey}`,
    );
    const svc = createCloudTasksService({ env: partial });
    assert.throws(() => svc.isEnabled(), (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR");
  }
});

test("10. Agent SSE stream closes cleanly immediately on awaiting_approval", async (t) => {
  const ownerId = randomUUID();
  const runId = randomUUID();
  const user = {
    id: ownerId,
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    settings: { personalIntelligence: true, language: "az" },
  };
  const router = createAgentRouter({
    agentService: {
      getRun: async () => ({ runId, ownerId, status: "awaiting_approval", approvals: [{ actionId: randomUUID(), status: "pending" }] }),
      subscribe: () => () => {},
    },
  });
  const app = express();
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: "sess-1" };
    next();
  });
  app.use("/api/agent", router);
  const { baseUrl } = await startTestApp(t, app, "/");
  const res = await fetch(`${baseUrl}/api/agent/runs/${runId}/stream`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('"status":"awaiting_approval"'));
});

test("11. OIDC audience and trailing-slash normalization parity between enqueue and verifier", async (t) => {
  assert.equal(normalizeTaskUrl("https://MARKETIFY-AI-XYZ.a.run.app:443///"), "https://marketify-ai-xyz.a.run.app");
  assert.equal(normalizeTaskUrl("https://marketify-ai-xyz.a.run.app/prefix/"), "https://marketify-ai-xyz.a.run.app/prefix");
  assert.throws(() => normalizeTaskUrl("https://user:pass@marketify-ai-xyz.a.run.app"), (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR");
  assert.throws(() => normalizeTaskUrl("https://marketify-ai-xyz.a.run.app/?a=1"), (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR");
  assert.throws(() => normalizeTaskUrl("https://marketify-ai-xyz.a.run.app/#frag"), (err) => err.code === "CLOUD_TASKS_CONFIG_ERROR");

  const auds = buildAllowedOidcAudiences({
    baseUrl: "https://marketify-ai-xyz.a.run.app///",
    oidcAudience: "https://marketify-ai-xyz.a.run.app/",
    routePath: "/internal/tasks/agent-run/",
  });
  assert.deepEqual(auds.canonical, [
    "https://marketify-ai-xyz.a.run.app",
    "https://marketify-ai-xyz.a.run.app/internal/tasks/agent-run",
  ]);
  assert.ok(auds.verify.includes("https://marketify-ai-xyz.a.run.app/"));
  assert.ok(auds.verify.includes("https://marketify-ai-xyz.a.run.app/internal/tasks/agent-run/"));

  let capturedTask = null;
  const ct = createCloudTasksService({
    env: {
      ...VALID_TASKS_ENV,
      INTERNAL_TASK_BASE_URL: "https://marketify-ai-xyz.a.run.app///",
      INTERNAL_TASK_OIDC_AUDIENCE: "https://marketify-ai-xyz.a.run.app/",
    },
    tasksClient: {
      async createTask({ task }) {
        capturedTask = task;
        return [{ name: task.name }];
      },
    },
  });
  await ct.enqueueAgentTask({ ownerId: "usr_slash", runId: randomUUID(), mode: "start" });
  assert.equal(capturedTask.httpRequest.url, "https://marketify-ai-xyz.a.run.app/internal/tasks/agent-run");
  assert.equal(capturedTask.httpRequest.oidcToken.audience, "https://marketify-ai-xyz.a.run.app");

  let nextAud = "";
  let seenVerifyAuds = null;
  const router = createInternalTasksRouter({
    env: {
      ...VALID_TASKS_ENV,
      INTERNAL_TASK_BASE_URL: "https://marketify-ai-xyz.a.run.app///",
      INTERNAL_TASK_OIDC_AUDIENCE: "https://marketify-ai-xyz.a.run.app/",
    },
    verifyIdToken: async ({ audience }) => {
      seenVerifyAuds = audience;
      return makeValidIdTokenPayload({ aud: nextAud });
    },
    agentService: {
      executeQueuedTask: async () => ({ outcome: "completed", status: "completed" }),
    },
  });
  const { baseUrl } = await startTestApp(t, router);
  const authHeaders = { "Content-Type": "application/json", Authorization: "Bearer valid.oidc.token_1234567890" };
  const payload = JSON.stringify({ ownerId: "usr_slash", runId: randomUUID(), mode: "start" });

  for (const okAud of [
    "https://marketify-ai-xyz.a.run.app",
    "https://marketify-ai-xyz.a.run.app/",
    "https://marketify-ai-xyz.a.run.app/internal/tasks/agent-run",
    "https://marketify-ai-xyz.a.run.app/internal/tasks/agent-run/",
  ]) {
    nextAud = okAud;
    const res = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers: authHeaders, body: payload });
    assert.equal(res.status, 200, `Expected 200 for aud=${okAud}`);
    assert.ok(Array.isArray(seenVerifyAuds) && seenVerifyAuds.includes(okAud));
  }

  for (const badAud of [
    "https://marketify-ai-xyz.a.run.app/internal/tasks/build-run",
    "https://other-service.a.run.app",
    "https://marketify-ai-xyz.a.run.app/?evil=1",
  ]) {
    nextAud = badAud;
    const res = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers: authHeaders, body: payload });
    assert.equal(res.status, 403, `Expected 403 for aud=${badAud}`);
  }
});

test("12. SIGTERM/drain flushes 503 + Retry-After + Connection: close and releases Redis lease before resolving", async (t) => {
  const redis = createFakeRedis();
  let shuttingDown = false;
  let capturedLeaseKey = null;
  let leasePresentDuringAbort = false;
  let leasePresentAfterDrain = null;
  const started = Promise.withResolvers();

  const router = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_MAX_ATTEMPTS: "3" },
    redis,
    isShuttingDown: () => shuttingDown,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: {
      executeQueuedTask: async ({ signal, lease }) => {
        capturedLeaseKey = lease.key;
        started.resolve();
        await new Promise((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener("abort", resolve, { once: true });
        });
        leasePresentDuringAbort = Boolean(await redis.get(capturedLeaseKey));
        return { outcome: "retry", code: signal.reason?.code || "SERVER_SHUTDOWN" };
      },
    },
  });
  const { baseUrl } = await startTestApp(t, router);
  const runId = randomUUID();
  const reqPromise = fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer valid.token.1234567890123456",
      "X-CloudTasks-TaskRetryCount": "0",
    },
    body: JSON.stringify({ ownerId: "usr_sigterm", runId, mode: "start" }),
  });

  await started.promise;
  shuttingDown = true;
  await router.drain({ drainMs: 3000 });
  leasePresentAfterDrain = Boolean(await redis.get(capturedLeaseKey));

  const res = await reqPromise;
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "30");
  assert.equal(res.headers.get("connection")?.toLowerCase(), "close");
  assert.equal(body.retry, true);
  assert.equal(body.reason, "SERVER_SHUTDOWN");
  assert.equal(leasePresentDuringAbort, true);
  assert.equal(leasePresentAfterDrain, false);

  // Build in committing phase ignores SERVER_SHUTDOWN abort from external task signal and completes with 200.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-commit-grace-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const buildId = "build-commit-grace-123456";
  const ownerId = randomUUID();
  const commitReached = Promise.withResolvers();
  const releaseCommit = Promise.withResolvers();
  const originalCreate = repo.create.bind(repo);
  repo.create = async (...args) => {
    commitReached.resolve();
    await releaseCommit.promise;
    return originalCreate(...args);
  };
  const buildWorker = createBuildWorker({
    repository: repo,
    options: {
      redis,
      buildJobStore,
      generationServices: {
        generateStrategy: async () => ({ ...strategyFixture(), title: "Committed Under SIGTERM" }),
        refineStrategy: async () => ({ ...strategyFixture(), title: "Refined" }),
        assessBrief: async () => ({ ready: true, questions: [] }),
      },
      buildDecisionRouter: { decide: async () => ({ route: "standard", routerSource: "test" }) },
    },
  });
  const buildRouter = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_MAX_ATTEMPTS: "3" },
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    buildWorker,
  });
  const buildApp = await startTestApp(t, buildRouter);
  await buildWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "queued",
    stage: "queued",
    dispatchState: "pre_dispatch",
    dispatchMode: "cloud_tasks",
  }, { checkpoint: true });
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
  await buildJobStore.mutate(`build-task-inputs/${sha(ownerId)}/${sha(buildId)}`, () => ({
    value: {
      payload: { brief: "Test coffee kiosk brief", answers: [], assumptions: [], idempotencyKey: buildId, buildMode: "auto" },
      autoSave: true,
      language: "en",
      modelImprovement: false,
      userSnapshot: { id: ownerId, status: "active", settings: { autoSaveStrategies: true, modelImprovement: false } },
    },
  }));

  const buildReq = fetch(`${buildApp.baseUrl}/internal/tasks/build-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456" },
    body: JSON.stringify({ ownerId, buildId, jobType: "generate", revisionKey: "v1" }),
  });
  await commitReached.promise;
  const drainPromise = buildRouter.drain({ drainMs: 3000 });
  await new Promise((r) => setTimeout(r, 30));
  releaseCommit.resolve();
  await drainPromise;
  const buildRes = await buildReq;
  assert.equal(buildRes.status, 200);
  const buildJson = await buildRes.json();
  assert.equal(buildJson.outcome, "completed");
});

test("13. task-lease Redis 7 / Upstash return-type compatibility helpers and Lua eval handling", async () => {
  assert.equal(isRedisSetAcquired("OK"), true);
  assert.equal(isRedisSetAcquired(true), true);
  assert.equal(isRedisSetAcquired(1), true);
  assert.equal(isRedisSetAcquired("1"), true);
  assert.equal(isRedisSetAcquired(null), false);
  assert.equal(isRedisSetAcquired(false), false);
  assert.equal(isRedisSetAcquired(0), false);
  assert.equal(isRedisSetAcquired("0"), false);
  assert.equal(isRedisSetAcquired(undefined), false);

  assert.equal(isRedisTruthyOne(1), true);
  assert.equal(isRedisTruthyOne("1"), true);
  assert.equal(isRedisTruthyOne(true), true);
  assert.equal(isRedisTruthyOne(0), false);
  assert.equal(isRedisTruthyOne("0"), false);
  assert.equal(isRedisTruthyOne(false), false);
  assert.equal(isRedisTruthyOne(null), false);
  assert.equal(isRedisTruthyOne(undefined), false);
  assert.equal(isRedisTruthyOne("OK"), false);

  for (const [setVal, evalOk, evalFail] of [
    ["OK", 1, 0],
    [true, "1", "0"],
    [1, true, false],
    ["1", 1, null],
  ]) {
    let nextEval = evalOk;
    const mockRedis = {
      isReady: true,
      async set() { return setVal; },
      async eval() { return nextEval; },
    };
    const lease = await acquireTaskLease({ redis: mockRedis, scope: "agent", ownerId: "u1", resourceId: randomUUID(), ttlSeconds: 60 });
    assert.equal(lease.acquired, true);
    assert.equal(await lease.renew(), true);
    nextEval = evalFail;
    assert.equal(await lease.renew(), false);
    nextEval = evalOk;
    assert.equal(await lease.release(), true);
  }

  for (const deniedSetVal of [null, false, 0, "0", undefined]) {
    const mockRedis = { isReady: true, async set() { return deniedSetVal; } };
    const lease = await acquireTaskLease({ redis: mockRedis, scope: "agent", ownerId: "u1", resourceId: randomUUID(), ttlSeconds: 60 });
    assert.equal(lease.acquired, false);
  }
});

test("14. POST /api/strategy/background promotes queued Cloud Tasks build and dispatchCloudTasksBuild cleans up on disconnect", async (t) => {
  const redis = createFakeRedis();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-bg-promote-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { autoSaveStrategies: true, modelImprovement: false } };
  const buildId = "build-queued-promote-1234";

  const reserveCalls = [];
  const limiter = {
    async reserve(args) {
      reserveCalls.push(args);
      return {
        stopped: false,
        stopHeartbeat() { this.stopped = true; },
        async release() {},
        async commit() {},
      };
    },
  };
  const router = createStrategyRouter(repo, null, {
    redis,
    buildJobStore,
    detachBuildOnDisconnect: true,
    backgroundExecutionLimiter: limiter,
    cloudTasks: {
      isEnabled: () => true,
      enqueueBuildTask: async () => ({ ok: true, deduplicated: false }),
    },
  });
  t.after(() => router.shutdown());
  await router.buildWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "queued",
    stage: "queued",
    dispatchState: "pre_dispatch",
    dispatchMode: "cloud_tasks",
    background: false,
  }, { checkpoint: true });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    next();
  });
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);
  const { baseUrl } = await startTestApp(t, app, "/");

  const promoteRes = await fetch(`${baseUrl}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: buildId }),
  });
  assert.equal(promoteRes.status, 200);
  const promoteBody = await promoteRes.json();
  assert.equal(promoteBody.background, true);
  assert.equal(reserveCalls.length, 1);
  assert.equal(reserveCalls[0].operationId, buildId);
  const savedJobs = await router.buildWorker.readOwnerBuildJobs(ownerId);
  assert.equal(savedJobs.find((j) => j.idempotencyKey === buildId)?.background, true);

  // Already promoted queued job -> alreadyBackground: true without second reserve
  const promoteAgain = await fetch(`${baseUrl}/api/strategy/background`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: buildId }),
  });
  assert.equal(promoteAgain.status, 200);
  assert.equal((await promoteAgain.json()).alreadyBackground, true);
  assert.equal(reserveCalls.length, 1);

  // dispatchCloudTasksBuild stops polling & decrements fgKey immediately on res.close
  const { EventEmitter } = await import("node:events");
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
  const discBuildId = "build-disc-cleanup-123456";
  const fakeRes = new EventEmitter();
  fakeRes.writableEnded = false;
  fakeRes.destroyed = false;
  const dispatchPromise = router.buildWorker.dispatchCloudTasksBuild({
    ownerId,
    user,
    req: { body: { autoSave: true }, res: fakeRes },
    payload: { brief: "Quick disconnect test", answers: [], assumptions: [], idempotencyKey: discBuildId, buildMode: "auto" },
  });
  const fgKey = `helmer:build-fg:v1:${sha(`${ownerId}:${discBuildId}`)}`;
  for (let i = 0; i < 40 && (await redis.get(fgKey)) !== "1"; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(await redis.get(fgKey), "1");
  fakeRes.destroyed = true;
  fakeRes.emit("close");
  await assert.rejects(() => dispatchPromise, (err) => err.code === "CLIENT_ABORTED");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await redis.get(fgKey), null);
});

test("15. Build pre-enqueue disconnect skips enqueue and dispatchCloudTasksBuild awaits fgKey decrement in finally", async (t) => {
  const redis = createFakeRedis();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-pre-disc-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", settings: { autoSaveStrategies: true, modelImprovement: false } };

  let enqueueCalls = 0;
  let decrFinishedBeforeReject = false;
  let decrCompleted = false;
  const origEval = redis.eval.bind(redis);
  redis.eval = async (script, params) => {
    if (script.includes("redis.call('decr', KEYS[1])")) {
      await new Promise((r) => setTimeout(r, 60));
      const out = await origEval(script, params);
      decrCompleted = true;
      return out;
    }
    return origEval(script, params);
  };

  const worker = createBuildWorker({
    repository: repo,
    options: {
      redis,
      buildJobStore,
      detachBuildOnDisconnect: true,
      cloudTasks: {
        isEnabled: () => true,
        async enqueueBuildTask() {
          enqueueCalls += 1;
          return { ok: true, deduplicated: false };
        },
      },
    },
  });
  t.after(() => worker.shutdown());

  // Already aborted before enqueue -> zero enqueueBuildTask calls, no queued job
  const preDiscId = "build-pre-enqueue-disc-001";
  await assert.rejects(
    () => worker.dispatchCloudTasksBuild({
      ownerId,
      user,
      req: { aborted: true, body: { autoSave: true } },
      payload: { brief: "Abort before enqueue", answers: [], assumptions: [], idempotencyKey: preDiscId, buildMode: "auto" },
    }),
    (err) => err.code === "CLIENT_ABORTED",
  );
  assert.equal(enqueueCalls, 0);
  const jobsAfterPre = await worker.readOwnerBuildJobs(ownerId);
  assert.equal(jobsAfterPre.find((j) => j.idempotencyKey === preDiscId), undefined);

  // Mid-stream disconnect MUST await LUA_DECR_FLOOR_ZERO before rejecting
  const { EventEmitter } = await import("node:events");
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
  const waitDiscId = "build-await-decr-disc-002";
  const fakeRes = new EventEmitter();
  fakeRes.writableEnded = false;
  fakeRes.destroyed = false;
  const p = worker.dispatchCloudTasksBuild({
    ownerId,
    user,
    req: { body: { autoSave: true }, res: fakeRes },
    payload: { brief: "Await decr test", answers: [], assumptions: [], idempotencyKey: waitDiscId, buildMode: "auto" },
  });
  const waitFgKey = `helmer:build-fg:v1:${sha(`${ownerId}:${waitDiscId}`)}`;
  for (let i = 0; i < 40 && (await redis.get(waitFgKey)) !== "1"; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(await redis.get(waitFgKey), "1");
  fakeRes.destroyed = true;
  fakeRes.emit("close");
  await assert.rejects(() => p, (err) => {
    decrFinishedBeforeReject = decrCompleted;
    return err.code === "CLIENT_ABORTED";
  });
  assert.equal(decrFinishedBeforeReject, true, "dispatchCloudTasksBuild must await fgKey decrement before returning");
  assert.equal(await redis.get(`helmer:build-fg:v1:${sha(`${ownerId}:${waitDiscId}`)}`), null);
});

test("16. Build executeBuildJob passive disconnect enforces 8/hour background quota (promote / block / reconnect)", async (t) => {
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-passive-bg-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createFakeRedis();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    email: "passive@example.org",
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { autoSaveStrategies: true, modelImprovement: false, buildCompletionEmails: true, language: "en" },
  };

  const seedBuild = async (buildId) => {
    await buildJobStore.mutate(`build-task-inputs/${sha(ownerId)}/${sha(buildId)}`, () => ({
      value: {
        payload: { idempotencyKey: buildId, brief: "Passive disconnect brief", answers: [], assumptions: [], buildMode: "auto" },
        autoSave: true,
        language: "en",
        modelImprovement: false,
      },
    }));
    await worker.saveOwnerBuildJob(ownerId, {
      idempotencyKey: buildId,
      operation: "generate",
      status: "queued",
      stage: "queued",
      dispatchState: "pre_dispatch",
      dispatchMode: "cloud_tasks",
      background: false,
    }, { checkpoint: true });
  };

  let reserveBehavior = "allow";
  let reserveCalls = 0;
  let committed = 0;
  let deliveredEmails = 0;
  const mail = new BuildCompletionEmails({
    store: buildJobStore,
    strategies: repo,
    users: { findById: async (id) => (id === ownerId ? user : null) },
    email: { deliver: async () => { deliveredEmails += 1; } },
    appUrl: "https://helmer.example",
  });
  const limiter = {
    async reserve() {
      reserveCalls += 1;
      if (reserveBehavior === "exhausted") {
        throw Object.assign(new Error("Hourly limit reached"), {
          code: "BACKGROUND_TASK_LIMIT_REACHED",
          status: 429,
          retryAfterSeconds: 60,
        });
      }
      return {
        stopHeartbeat() {},
        async commit() { committed += 1; },
        async release() {},
      };
    },
  };
  const worker = createBuildWorker({
    repository: repo,
    options: {
      redis,
      buildJobStore,
      userRepository: { findById: async (id) => (id === ownerId ? user : null) },
      buildCompletionEmails: mail,
      backgroundExecutionLimiter: limiter,
      detachBuildOnDisconnect: true,
      foregroundAttachGraceMs: 40,
      foregroundDisconnectGraceMs: 40,
      foregroundWatchIntervalMs: 30,
      generationServices: {
        generateStrategy: async ({ signal }) => {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 140);
            signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
            }, { once: true });
          });
          return { ...strategyFixture(), title: "Passive Build Result" };
        },
      },
    },
  });
  t.after(() => worker.shutdown());

  // (a) fgCount === 0 + quota allows -> promotes, commits reservation, sends completion email
  const promoteId = "build-passive-promote-001";
  reserveBehavior = "allow";
  await seedBuild(promoteId);
  const resA = await worker.executeBuildJob({ ownerId, buildId: promoteId, jobType: "generate", attemptId: randomUUID() });
  assert.equal(resA.outcome, "completed");
  assert.equal(reserveCalls, 1);
  assert.equal(committed, 1);
  assert.equal(deliveredEmails, 1);

  // (b) fgCount === 0 + quota exhausted -> aborts cleanly (no 8/hour bypass)
  const blockedId = "build-passive-blocked-002";
  reserveBehavior = "exhausted";
  await seedBuild(blockedId);
  const resB = await worker.executeBuildJob({ ownerId, buildId: blockedId, jobType: "generate", attemptId: randomUUID() });
  assert.equal(resB.outcome, "domain_error");
  assert.equal(resB.code, "BACKGROUND_TASK_LIMIT_REACHED");
  const blockedJob = (await worker.readOwnerBuildJobs(ownerId)).find((j) => j.idempotencyKey === blockedId);
  assert.equal(blockedJob?.status, "failed");
  assert.equal(deliveredEmails, 1);

  // (c) fgCount >= 1 (connected / reconnected) -> stays foreground without touching background quota
  const fgId = "build-passive-connected-003";
  const prevReserves = reserveCalls;
  await seedBuild(fgId);
  await redis.set(`helmer:build-fg:v1:${sha(`${ownerId}:${fgId}`)}`, "1", { EX: 60 });
  const resC = await worker.executeBuildJob({ ownerId, buildId: fgId, jobType: "generate", attemptId: randomUUID() });
  assert.equal(resC.outcome, "completed");
  assert.equal(reserveCalls, prevReserves, "Connected foreground Build must consume zero background quota");
  assert.equal(deliveredEmails, 1);
});

test("17. coordinateServerShutdown waits for ALL drains even when internalTasksDrain resolves immediately", async () => {
  const startedAt = Date.now();
  let closeAllAt = null;
  let idleClosed = false;
  let serverClosed = false;
  let finishCalled = false;

  const fakeServer = {
    close(cb) {
      serverClosed = true;
      setTimeout(() => cb?.(), 400).unref?.();
    },
    closeIdleConnections() { idleClosed = true; },
    closeAllConnections() { closeAllAt = Date.now() - startedAt; },
  };

  const internalTasksDrain = Promise.resolve(); // 0ms (no active Cloud Tasks requests)
  const slowAskDrain = new Promise((resolve) => setTimeout(resolve, 240));
  const coord = coordinateServerShutdown({
    server: fakeServer,
    drains: [slowAskDrain, internalTasksDrain],
    postDrainCloseDelayMs: 60,
    closeAllBackstopMs: 2000,
    hardExitBackstopMs: 4000,
    finishExit: () => { finishCalled = true; },
  });

  await new Promise((r) => setTimeout(r, 150));
  assert.equal(idleClosed, true);
  assert.equal(serverClosed, true);
  assert.equal(closeAllAt, null, "closeAllConnections must NOT fire at 100ms while other drains are still running");

  await new Promise((r) => setTimeout(r, 200));
  coord.clearTimers();
  assert.ok(closeAllAt !== null && closeAllAt >= 280, `Expected closeAllConnections after slow drain (~300ms), got ${closeAllAt}ms`);
  assert.equal(finishCalled, false);
});

test("18. TASK_LEASE_LOST handles retry, takeover protection, and final-attempt terminal closure without clobbering", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-leaselost-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { personalIntelligence: true, modelImprovement: false, language: "en" } };

  let lostController = null;
  const mockVertex = {
    models: {
      generateContent: async () => {
        lostController?.abort(Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", transient: true, status: 503 }));
        throw Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", transient: true, status: 503 });
      },
    },
  };
  let capturedTask = null;
  const svc = createAgentService({
    buildJobStore,
    chatRepository: chatRepo,
    redis,
    cloudTasks: {
      isEnabled: () => true,
      async enqueueAgentTask(payload) { capturedTask = payload; return { ok: true, deduplicated: false }; },
    },
    userRepository: { findById: async (id) => (id === ownerId ? user : null) },
    getVertexClientFn: () => mockVertex,
    approvalSecret: "test-secret-012345678901234567890",
  });
  t.after(() => svc.shutdown());

  // (a) !isFinalAttempt + same attempt -> retry_pending + 503 via internal router
  const router = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_MAX_ATTEMPTS: "3" },
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: svc,
  });
  const { baseUrl } = await startTestApp(t, router);
  await svc.startRun({ ownerId, prompt: "Lease lost retry", idempotencyKey: "idem-ll-retry-0001", user, language: "en" });
  const runIdA = capturedTask.runId;
  const resA = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456", "X-CloudTasks-TaskRetryCount": "0" },
    body: JSON.stringify(capturedTask),
  });
  assert.equal(resA.status, 503);
  const runAfterA = await svc.getRun(ownerId, runIdA);
  assert.equal(runAfterA.status, "retry_pending");

  // (b) isFinalAttempt + unowned non-terminal -> terminal stopped (AGENT_INTERRUPTED) + 200
  const resB = await fetch(`${baseUrl}/internal/tasks/agent-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456", "X-CloudTasks-TaskRetryCount": "2" },
    body: JSON.stringify(capturedTask),
  });
  assert.equal(resB.status, 200);
  const runAfterB = await svc.getRun(ownerId, runIdA);
  assert.equal(runAfterB.status, "stopped");
  assert.equal(runAfterB.error?.code, "AGENT_INTERRUPTED");

  // (c) isFinalAttempt when another worker already completed -> must NOT overwrite completed + returns 200
  await svc.startRun({ ownerId, prompt: "Lease lost takeover", idempotencyKey: "idem-ll-takeover-0002", user, language: "en" });
  const runIdC = capturedTask.runId;
  const attemptOld = randomUUID();
  const keyC = `helmer:agent-jobs:v1:${ownerId}`;
  assert.ok(keyC);
  const takeoverSvc = createAgentService({
    buildJobStore,
    chatRepository: chatRepo,
    redis,
    cloudTasks: { isEnabled: () => true, async enqueueAgentTask() { return { ok: true }; } },
    userRepository: { findById: async (id) => (id === ownerId ? user : null) },
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          // Simulate another worker completing the run in durable store while this old attempt loses its lease.
          const ownerHash = createHash("sha256").update(ownerId).digest("hex");
          const winTs = Date.now() + 5000;
          await buildJobStore.mutate(`agent-tenants/${ownerHash}`, (cur) => ({
            value: (Array.isArray(cur) ? cur : []).map((r) => (
              r.runId === runIdC ? { ...r, status: "completed", leaseEpoch: (r.leaseEpoch || 1) + 1, activeAttemptId: "new-worker", summary: "Winner output", updatedAt: winTs } : r
            )),
          }));
          const rawList = JSON.parse((await redis.get(`helmer:agent-jobs:v2:${ownerHash}`)) || "[]");
          await redis.set(
            `helmer:agent-jobs:v2:${ownerHash}`,
            JSON.stringify(rawList.map((r) => (
              r.runId === runIdC ? { ...r, status: "completed", leaseEpoch: (r.leaseEpoch || 1) + 1, activeAttemptId: "new-worker", summary: "Winner output", updatedAt: winTs } : r
            ))),
          );
          throw Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", transient: true, status: 503 });
        },
      },
    }),
    approvalSecret: "test-secret-012345678901234567890",
  });
  t.after(() => takeoverSvc.shutdown());
  const { createHash } = await import("node:crypto");
  const outcomeC = await takeoverSvc.executeQueuedTask({
    ownerId,
    runId: runIdC,
    mode: "start",
    attemptId: attemptOld,
    isFinalAttempt: true,
    signal: new AbortController().signal,
  });
  assert.equal(outcomeC.outcome, "already_terminal");
  assert.equal(outcomeC.status, "completed");
  const winnerRun = await takeoverSvc.getRun(ownerId, runIdC);
  assert.equal(winnerRun.status, "completed");
  assert.equal(winnerRun.summary, "Winner output");

  // (d) !isFinalAttempt when another live worker holds newer leaseEpoch -> returns retry (503) without overwriting live status
  await svc.startRun({ ownerId, prompt: "Lease lost live worker", idempotencyKey: "idem-ll-live-0003", user, language: "en" });
  const runIdD = capturedTask.runId;
  const liveSvc = createAgentService({
    buildJobStore,
    chatRepository: chatRepo,
    redis,
    cloudTasks: { isEnabled: () => true, async enqueueAgentTask() { return { ok: true }; } },
    userRepository: { findById: async (id) => (id === ownerId ? user : null) },
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          const ownerHash = createHash("sha256").update(ownerId).digest("hex");
          const winTs = Date.now() + 5000;
          await buildJobStore.mutate(`agent-tenants/${ownerHash}`, (cur) => ({
            value: (Array.isArray(cur) ? cur : []).map((r) => (
              r.runId === runIdD ? { ...r, status: "working", leaseEpoch: (r.leaseEpoch || 1) + 5, activeAttemptId: "live-winner", updatedAt: winTs } : r
            )),
          }));
          const rawList = JSON.parse((await redis.get(`helmer:agent-jobs:v2:${ownerHash}`)) || "[]");
          await redis.set(
            `helmer:agent-jobs:v2:${ownerHash}`,
            JSON.stringify(rawList.map((r) => (
              r.runId === runIdD ? { ...r, status: "working", leaseEpoch: (r.leaseEpoch || 1) + 5, activeAttemptId: "live-winner", updatedAt: winTs } : r
            ))),
          );
          throw Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", transient: true, status: 503 });
        },
      },
    }),
    approvalSecret: "test-secret-012345678901234567890",
  });
  t.after(() => liveSvc.shutdown());
  const outcomeD = await liveSvc.executeQueuedTask({
    ownerId,
    runId: runIdD,
    mode: "start",
    attemptId: randomUUID(),
    isFinalAttempt: false,
    signal: new AbortController().signal,
  });
  assert.equal(outcomeD.outcome, "retry");
  const liveRun = await liveSvc.getRun(ownerId, runIdD);
  assert.equal(liveRun.status, "working");
});

test("19. USER_STORE_UNAVAILABLE on isFinalAttempt persists terminal stopped/failed and returns 200", async (t) => {
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-userstore-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createFakeRedis();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { personalIntelligence: true, modelImprovement: false, language: "en" } };

  const downUserRepo = {
    async findById() {
      throw Object.assign(new Error("User store down"), { code: "USER_STORE_UNAVAILABLE", status: 503 });
    },
  };
  let capturedTask = null;
  const agentSvc = createAgentService({
    buildJobStore,
    chatRepository: chatRepo,
    redis,
    cloudTasks: { isEnabled: () => true, async enqueueAgentTask(p) { capturedTask = p; return { ok: true }; } },
    userRepository: downUserRepo,
    approvalSecret: "test-secret-012345678901234567890",
  });
  t.after(() => agentSvc.shutdown());
  await agentSvc.startRun({ ownerId, prompt: "User store down", idempotencyKey: "idem-userdown-0001", user, language: "en" });

  const buildId = "build-userstore-down-0001";
  const buildWorker = createBuildWorker({
    repository: repo,
    options: { redis, buildJobStore, userRepository: downUserRepo, detachBuildOnDisconnect: true },
  });
  t.after(() => buildWorker.shutdown());
  await buildJobStore.mutate(`build-task-inputs/${sha(ownerId)}/${sha(buildId)}`, () => ({
    value: { payload: { idempotencyKey: buildId, brief: "Brief", answers: [], assumptions: [] }, autoSave: true, language: "en" },
  }));
  await buildWorker.saveOwnerBuildJob(ownerId, {
    idempotencyKey: buildId,
    operation: "generate",
    status: "queued",
    stage: "queued",
    dispatchState: "pre_dispatch",
    dispatchMode: "cloud_tasks",
  }, { checkpoint: true });

  const router = createInternalTasksRouter({
    env: { ...VALID_TASKS_ENV, INTERNAL_TASK_MAX_ATTEMPTS: "3" },
    redis,
    verifyIdToken: async () => makeValidIdTokenPayload(),
    agentService: agentSvc,
    buildWorker,
  });
  const { baseUrl } = await startTestApp(t, router);
  const headers = { "Content-Type": "application/json", Authorization: "Bearer valid.token.1234567890123456", "X-CloudTasks-TaskRetryCount": "2" };

  const agentRes = await fetch(`${baseUrl}/internal/tasks/agent-run`, { method: "POST", headers, body: JSON.stringify(capturedTask) });
  assert.equal(agentRes.status, 200);
  const agentRun = await agentSvc.getRun(ownerId, capturedTask.runId);
  assert.equal(agentRun.status, "stopped");
  assert.equal(agentRun.error?.code, "USER_STORE_UNAVAILABLE");

  const buildRes = await fetch(`${baseUrl}/internal/tasks/build-run`, { method: "POST", headers, body: JSON.stringify({ ownerId, buildId, jobType: "generate", revisionKey: "v1" }) });
  assert.equal(buildRes.status, 200);
  const savedBuild = (await buildWorker.readOwnerBuildJobs(ownerId)).find((j) => j.idempotencyKey === buildId);
  assert.equal(savedBuild?.status, "failed");
  assert.equal(savedBuild?.failure?.code, "USER_STORE_UNAVAILABLE");
});

test("20. Deep Research pending cloud_tasks cold-start promote stops heartbeat and completionPending awaits recordCompletion", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-res-promote-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const researchJobStore = new ResearchJobStore(path.join(dir, "research-jobs-v1"), { cloud: false });
  const ownerId = randomUUID();
  const chat = await chatRepo.saveChat({ ownerId, scope: "ask", title: "Research Chat", messages: [] });
  const pendingJobId = randomUUID();

  let heartbeatStopped = false;
  let reserveCalls = 0;
  let completionHooksFinished = false;
  const limiter = {
    async reserve() {
      reserveCalls += 1;
      return {
        stopHeartbeat() { heartbeatStopped = true; },
        async release() {},
        async commit() {},
      };
    },
    async commitExisting() {},
  };

  const svc = new DistributedResearchService({
    jobStore: researchJobStore,
    chatRepository: chatRepo,
    redis,
    openAIClient: {},
    backgroundExecutionLimiter: limiter,
    cloudTasks: { isEnabled: () => true, enqueueResearchTask: async () => ({ ok: true }) },
    recoveryIntervalMs: 60_000,
  });
  t.after(() => svc.shutdown({ drainMs: 50 }));

  await svc.persistCheckpoint(pendingJobId, {
    id: pendingJobId,
    ownerId,
    chatId: chat.id,
    status: "pending",
    dispatchMode: "cloud_tasks",
    backgroundPromoted: false,
    limitOperationId: pendingJobId,
    createdAt: new Date().toISOString(),
    deadlineAt: Date.now() + 600_000,
    version: 1,
    privacySnapshot: { enabled: false, epoch: 0, ownerId, authVersion: 1 },
  }, { create: true, control: true });

  // Cold-start promote on pending cloud_tasks job succeeds immediately without waiting 2s for worker ack
  const t0 = Date.now();
  const promo = await svc.promoteJobToBackground(pendingJobId, ownerId);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(promo.ok, true);
  assert.equal(promo.background, true);
  assert.equal(reserveCalls, 1);
  assert.equal(heartbeatStopped, true, "Heartbeat must be stopped to avoid leaking timers");
  const savedAfterPromo = await svc.readCheckpoint(pendingJobId, ownerId);
  assert.equal(savedAfterPromo.backgroundPromoted, true);

  // completionPending awaits recordCompletion(job) before returning 200
  const compJobId = randomUUID();
  const compChat = await chatRepo.saveChat({
    ownerId,
    scope: "ask",
    title: "Completion Pending Chat",
    messages: [{ id: randomUUID(), role: "assistant", content: "", jobId: compJobId, status: "running", createdAt: new Date().toISOString() }],
  });
  await svc.persistCheckpoint(compJobId, {
    id: compJobId,
    ownerId,
    chatId: compChat.id,
    status: "running",
    completionPending: true,
    dispatchMode: "cloud_tasks",
    backgroundPromoted: true,
    content: "Final research report",
    sources: [],
    steps: [],
    createdAt: new Date().toISOString(),
    deadlineAt: Date.now() + 600_000,
    version: 1,
    privacySnapshot: { enabled: false, epoch: 0, ownerId, authVersion: 1 },
  }, { create: true, control: true });
  svc.publishCompletion = async () => true;
  svc.recordCompletion = async () => {
    await new Promise((r) => setTimeout(r, 60));
    completionHooksFinished = true;
  };
  const compOutcome = await svc.executeQueuedTask({
    ownerId,
    jobId: compJobId,
    attemptId: randomUUID(),
    isFinalAttempt: true,
  });
  assert.equal(compOutcome.outcome, "completed");
  assert.equal(completionHooksFinished, true, "completionPending must await recordCompletion before returning");
});

function createLaneAwareFakeRedis() {
  const base = createFakeRedis();
  const store = base._rawStore;
  const origEval = base.eval.bind(base);

  base.eval = async (script, opts = {}) => {
    const { keys = [], arguments: args = [] } = opts;
    if (script.includes("redis.call('set',KEYS[1],ARGV[2],'EX',900)")) {
      if (store.get(keys[0]) !== args[0]) return 0;
      store.set(keys[0], args[1]);
      return 1;
    }
    // Rate limit script in AiPolicy
    if (script.includes("security:rate") || script.includes("tonumber(redis.call('get',k) or '0')")) {
      for (const k of keys) {
        const next = Number(store.get(k) || "0") + 1;
        store.set(k, String(next));
      }
      return 1;
    }
    // acquireLaneOwnerLease
    if (script.includes("laneIndex") && script.includes("return 'OK'")) {
      const [ownerKey, researchKey, buildKey] = keys;
      const [lane, token] = args;
      const idxKey = lane === "research" ? researchKey : buildKey;
      const otherKey = lane === "research" ? buildKey : researchKey;
      if (store.get(idxKey)) return "SAME_LANE_BUSY";
      const owner = store.get(ownerKey);
      const otherVal = store.get(otherKey);
      if (!owner) {
        store.set(idxKey, token);
        store.set(ownerKey, token);
        return "OK";
      }
      if (otherVal && (owner === otherVal || owner === BUILD_RESEARCH_BARRIER)) {
        store.set(idxKey, token);
        store.set(ownerKey, BUILD_RESEARCH_BARRIER);
        return "OK";
      }
      return "BUSY";
    }
    // isLaneOwnerLeaseOwned
    if (script.includes("laneIndex") && script.includes("if laneVal ~= ARGV[2] then return 0 end")) {
      const [ownerKey, researchKey, buildKey] = keys;
      const [lane, token, barrier] = args;
      const idxKey = lane === "research" ? researchKey : buildKey;
      const owner = store.get(ownerKey);
      return store.get(idxKey) === token && (owner === token || owner === barrier) ? 1 : 0;
    }
    // renewLaneOwnerLease
    if (script.includes("laneIndex") && script.includes("pexpire")) {
      const [ownerKey, researchKey, buildKey] = keys;
      const [lane, token, _ms, barrier] = args;
      const idxKey = lane === "research" ? researchKey : buildKey;
      const owner = store.get(ownerKey);
      return store.get(idxKey) === token && (owner === token || owner === barrier) ? 1 : 0;
    }
    // releaseLaneOwnerLease
    if (script.includes("laneIndex") && script.includes("redis.call('del', KEYS[idx])")) {
      const [ownerKey, researchKey, buildKey] = keys;
      const [lane, token, _askBarrier, _leaseMs, barrier] = args;
      const idxKey = lane === "research" ? researchKey : buildKey;
      const otherKey = lane === "research" ? buildKey : researchKey;
      if (store.get(idxKey) !== token) return 0;
      store.delete(idxKey);
      const owner = store.get(ownerKey);
      const otherVal = store.get(otherKey);
      if (otherVal) {
        if (owner === token || owner === barrier) store.set(ownerKey, otherVal);
        return 1;
      }
      if (owner === token || owner === barrier) store.delete(ownerKey);
      return 1;
    }
    return origEval(script, opts);
  };
  return base;
}

test("21. Deep Research AiPolicy Cloud Tasks handoff returns 202 (no AbortError), releases research lane lease, and persists completed idempotency state", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-res-handoff-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createLaneAwareFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const researchJobStore = new ResearchJobStore(path.join(dir, "research-jobs-v1"), { cloud: false });
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "handoff@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false } };

  let enqueuedPayload = null;
  let leaseWasFreeDuringWorker = false;
  const aiPolicy = new AiPolicy({
    redis,
    env: { ...process.env, NODE_ENV: "test", SESSION_SECRET: "test-secret-0123456789" },
    allowParallelBuildAndResearch: true,
  });

  const svc = new DistributedResearchService({
    jobStore: researchJobStore,
    chatRepository: chatRepo,
    redis,
    openAIClient: { responses: { create: async () => ({ output_text: "ok", output: [] }) } },
    cloudTasks: {
      isEnabled: () => true,
      enqueueResearchTask: async (args) => {
        enqueuedPayload = args;
        return { ok: true };
      },
    },
    recoveryIntervalMs: 60_000,
  });
  t.after(() => svc.shutdown({ drainMs: 50 }));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { user };
    req.securityContext = { ownerId, userId: ownerId, sessionId: "sess-1" };
    next();
  });
  app.use(aiPolicy.middleware());
  app.use((req, _res, next) => executionContext.run(req.securityContext, next));
  app.use("/api/ask/research", createResearchRouter({
    researchService: svc,
    chatRepository: chatRepo,
    redis,
  }));

  const { baseUrl } = await startTestApp(t, app, "/");
  const idemKey = `research-handoff-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const res = await fetch(`${baseUrl}/api/ask/research`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify({ prompt: "2025 Kubernetes cost trends", language: "az" }),
  });

  const body = await res.json();
  assert.equal(res.status, 202, `Expected 202 but got ${res.status}: ${JSON.stringify(body)}`);
  assert.equal(body.status, "pending");
  assert.ok(enqueuedPayload?.jobId);

  // Immediately after 202, the research lane lease must be free in Redis (not held by the API request).
  assert.equal(await redis.get(`security:owner-execution:${ownerId}:research`), null);
  assert.equal(await redis.get(`security:owner-execution:${ownerId}`), null);

  // Verify Redis idempotency record was persisted as completed (202), not started.
  const reqRecords = [...redis._rawStore.entries()].filter(([k]) => k.startsWith("security:request:"));
  assert.equal(reqRecords.length, 1);
  const parsedReq = JSON.parse(reqRecords[0][1]);
  assert.equal(parsedReq.state, "completed");
  assert.equal(parsedReq.result?.status, 202);

  // Worker can acquire the research lane lease immediately on first attempt.
  const { acquireOwnerExecutionLease } = await import("../src/services/security/owner-execution-lease.js");
  const workerLease = await acquireOwnerExecutionLease(redis, ownerId, new AbortController(), { lane: "research" });
  leaseWasFreeDuringWorker = Boolean(workerLease);
  await workerLease.release();
  assert.equal(leaseWasFreeDuringWorker, true);
});

test("22. Build AiPolicy Cloud Tasks handoff releases build lane lease while SSE stays open so worker completes without lease_busy", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-build-handoff-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createLaneAwareFakeRedis();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null);
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false });
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "build-handoff@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: false, autoSaveStrategies: true } };
  const buildId = `build-handoff-${randomUUID().replace(/-/g, "").slice(0, 16)}`;

  let capturedTask = null;
  let enqueueResolved = false;
  let workerOutcome = null;
  let streamSignalAbortedAfterEnqueue = null;
  let buildLeaseDuringOpenStream = "unset";

  const aiPolicy = new AiPolicy({
    redis,
    env: { ...process.env, NODE_ENV: "test", SESSION_SECRET: "test-secret-0123456789" },
    allowParallelBuildAndResearch: true,
  });

  const buildWorker = createBuildWorker({
    repository: repo,
    learningLoop: null,
    options: {
      redis,
      buildJobStore,
      detachBuildOnDisconnect: true,
      userRepository: { findById: async () => user },
      cloudTasks: {
        isEnabled: () => true,
        enqueueBuildTask: async (args) => {
          capturedTask = args;
          setImmediate(() => { enqueueResolved = true; });
          return { ok: true };
        },
      },
      generationServices: {
        generateStrategy: async (payload) => strategyFixture({ title: payload.brief.slice(0, 40) }),
        refineStrategy: async (payload) => payload.strategy,
        assessBrief: async () => ({ ready: true }),
      },
    },
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { user };
    req.securityContext = { ownerId, userId: ownerId, sessionId: "sess-build-1" };
    next();
  });
  app.use(aiPolicy.middleware());
  app.post("/api/strategy/generate-stream", async (req, res) => {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.flushHeaders?.();
    res.write(": stream-open\n\n");
    const workerTrigger = setInterval(() => {
      if (!enqueueResolved || !capturedTask) return;
      clearInterval(workerTrigger);
      buildLeaseDuringOpenStream = redis._rawStore.get(`security:owner-execution:${ownerId}:build`) || null;
      streamSignalAbortedAfterEnqueue = req.securityContext?.signal?.aborted;
      void buildWorker.executeBuildJob({
        ownerId: capturedTask.ownerId,
        buildId: capturedTask.buildId,
        jobType: capturedTask.jobType,
        revisionKey: capturedTask.revisionKey,
        attemptId: randomUUID(),
        isFinalAttempt: true,
      }).then((out) => {
        workerOutcome = out;
      });
    }, 25);
    workerTrigger.unref?.();
    try {
      const tracked = await buildWorker.dispatchCloudTasksBuild({
        ownerId: req.ownerId,
        payload: req.body,
        user: req.user,
        req,
        language: "az",
        modelImprovement: false,
      });
      res.end(`data: ${JSON.stringify({ done: true, savedId: tracked.savedRecord?.id || null })}\n\n`);
    } catch (err) {
      res.end(`data: ${JSON.stringify({ error: err?.code || "ERROR" })}\n\n`);
    } finally {
      clearInterval(workerTrigger);
    }
  });

  const { baseUrl } = await startTestApp(t, app, "/");
  const res = await fetch(`${baseUrl}/api/strategy/generate-stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": buildId,
    },
    body: JSON.stringify({
      idempotencyKey: buildId,
      brief: "Bakıda kiçik çay evi açılışı üçün qısa plan. Büdcə 4000 AZN.",
      answers: [],
      assumptions: [],
      language: "az",
      autoSave: true,
    }),
  });
  assert.equal(res.status, 200);
  const sseText = await res.text();
  assert.match(sseText, /"done":true/);
  assert.equal(buildLeaseDuringOpenStream, null, "Build lane lease must be released while SSE stream stays open");
  assert.equal(streamSignalAbortedAfterEnqueue, false, "req.securityContext.signal must NOT abort during open SSE handoff");
  assert.equal(workerOutcome?.outcome, "completed", "Cloud Tasks worker must complete on attempt 1 without lease_busy");
});

function createAskFakeRedis() {
  const base = createLaneAwareFakeRedis();
  const store = base._rawStore;
  const setCalls = [];
  const zsets = new Map();
  const published = [];
  const origSet = base.set.bind(base);
  const origEval = base.eval.bind(base);

  base.set = async (key, value, opts = {}) => {
    setCalls.push({ key, opts });
    return origSet(key, value, opts);
  };
  base.publish = async (channel, payload) => {
    published.push({ channel, payload });
    return 1;
  };
  base.zRem = async (key, member) => {
    const s = zsets.get(key);
    if (!s) return 0;
    return s.delete(member) ? 1 : 0;
  };
  base.eval = async (script, opts = {}) => {
    const { keys = [], arguments: args = [] } = opts;
    // admitSharedAskAtomic
    if (script.includes("return {'OK'}")) {
      const requestKey = keys[1];
      const ownerKey = keys[4];
      const zKey = keys[5];
      const [candidate, token, _win, _l1, _l2, barrier, leaseMs] = args;
      const existing = store.get(requestKey);
      if (existing) return ["EXISTS", existing];
      const owner = store.get(ownerKey);
      if (owner && owner !== barrier) return ["BUSY"];
      store.set(requestKey, candidate);
      let s = zsets.get(zKey);
      if (!s) { s = new Map(); zsets.set(zKey, s); }
      s.set(token, Date.now() + Number(leaseMs));
      store.set(ownerKey, barrier);
      return ["OK"];
    }
    // registerRun / registerQueuedRun atomic Lua
    if (script.includes("local raw = redis.call('get', KEYS[3])")) {
      if (keys[0] && store.get(keys[0])) return 0;
      if (keys[1] && store.get(keys[1])) return 0;
      store.set(keys[3], args[1]);
      store.set(keys[4], args[1]);
      if (keys[5]) store.set(keys[5], args[1]);
      return 1;
    }
    // acquireSharedAskLease
    if (script.includes("zremrangebyscore") && script.includes("zadd") && !script.includes("zscore")) {
      const ownerKey = keys[0];
      const zKey = keys[1];
      const [barrier, token, leaseMs] = args;
      const owner = store.get(ownerKey);
      if (owner && owner !== barrier) return 0;
      let s = zsets.get(zKey);
      if (!s) { s = new Map(); zsets.set(zKey, s); }
      s.set(token, Date.now() + Number(leaseMs));
      store.set(ownerKey, barrier);
      return 1;
    }
    // sharedAskLease isOwned / renew
    if (script.includes("zscore")) {
      const ownerKey = keys[0];
      const zKey = keys[1];
      const [barrier, token, leaseMs] = args;
      const s = zsets.get(zKey);
      const exp = s?.get(token);
      if (store.get(ownerKey) !== barrier || !exp || exp <= Date.now()) return 0;
      if (script.includes("zadd") && s) s.set(token, Date.now() + Number(leaseMs));
      return 1;
    }
    // sharedAskLease release
    if (script.includes("zrem") && script.includes("zcard")) {
      const ownerKey = keys[0];
      const zKey = keys[1];
      const [barrier, token] = args;
      const s = zsets.get(zKey);
      s?.delete(token);
      if (store.get(ownerKey) === barrier && (!s || s.size === 0)) {
        store.delete(ownerKey);
      }
      return 1;
    }
    // AiPolicy rate-limit sorted-set script
    if (script.includes("reserveMinuteRate") || script.includes("oldest")) {
      return 0;
    }
    // ask-run-manager cancel cleanup (safeRedisDelIfEqual)
    if (script.includes("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1])")) {
      if (store.get(keys[0]) === args[0]) {
        store.delete(keys[0]);
        return 1;
      }
      return 0;
    }
    return origEval(script, opts);
  };
  base._setCalls = setCalls;
  base._published = published;
  return base;
}

function makeFakeLearningLoop() {
  const interactions = [];
  const signals = [];
  return {
    interactions,
    signals,
    createInteractionId: () => randomUUID(),
    async recordInteraction(entry) {
      interactions.push(entry);
      return entry;
    },
    async recordSignal(id, ownerId, patch) {
      signals.push({ id, ownerId, patch });
    },
  };
}

function makeFakeTelemetry() {
  const calls = [];
  return {
    calls,
    async trackAskQuery(entry) {
      calls.push(entry);
    },
  };
}

test("23. Registered Ask enqueue: <1KB base64 payload, ask-<runId>-start, dispatchDeadline 300s, ALREADY_EXISTS dedupe, and AiPolicy releaseExecutionLeaseForCloudTasks handoff", async (t) => {
  const captured = [];
  let dupMode = false;
  const client = createRestTasksClient({
    auth: { getAccessToken: async () => "mock-token" },
    apiOrigin: "https://cloudtasks.googleapis.com",
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body);
      captured.push(parsed.task);
      if (dupMode) {
        return new Response(JSON.stringify({ error: { status: "ALREADY_EXISTS", message: "exists" } }), { status: 409 });
      }
      return new Response(JSON.stringify({ name: parsed.task.name }), { status: 200 });
    },
  });
  const ct = createCloudTasksService({ env: VALID_TASKS_ENV, tasksClient: client });
  const runId = randomUUID();
  const chatId = randomUUID();
  const res1 = await ct.enqueueAskTask({ ownerId: "usr_1", runId, chatId });
  assert.equal(res1.deduplicated, false);
  assert.equal(res1.taskId, `ask-${runId}-start`);
  assert.equal(captured[0].dispatchDeadline, "300s");
  assert.equal(captured[0].httpRequest.dispatchDeadline, undefined);
  assert.equal(captured[0].httpRequest.url, `${VALID_TASKS_ENV.INTERNAL_TASK_BASE_URL}/internal/tasks/ask-run`);
  const decoded = Buffer.from(captured[0].httpRequest.body, "base64").toString("utf8");
  assert.ok(Buffer.byteLength(decoded, "utf8") < 1024);
  assert.deepEqual(Object.keys(JSON.parse(decoded)).sort(), ["chatId", "dispatchedAt", "ownerId", "runId"]);

  dupMode = true;
  const res2 = await ct.enqueueAskTask({ ownerId: "usr_1", runId, chatId });
  assert.equal(res2.deduplicated, true);

  // Verify AiPolicy handoff releases sharedAskLease without aborting req.securityContext.signal
  const redis = createAskFakeRedis();
  const aiPolicy = new AiPolicy({
    redis,
    env: { ...process.env, NODE_ENV: "test", SESSION_SECRET: "test-secret-0123456789" },
    allowParallelAskChats: true,
  });
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "ask@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1 };
  let abortedDuringHandoff = null;
  let leaseAfterHandoff = "unset";
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { user };
    req.securityContext = { ownerId, userId: ownerId, sessionId: "s-1" };
    next();
  });
  app.use(aiPolicy.middleware());
  app.post("/api/ask", async (req, res) => {
    await req.securityContext.releaseExecutionLeaseForCloudTasks();
    abortedDuringHandoff = req.securityContext.signal.aborted;
    leaseAfterHandoff = await redis.get(`security:owner-execution:${ownerId}`);
    res.status(200).json({ ok: true });
  });
  const { baseUrl } = await startTestApp(t, app, "/");
  const hRes = await fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": `ask-handoff-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(hRes.status, 200);
  assert.equal(abortedDuringHandoff, false);
  assert.equal(leaseAfterHandoff, null);
});

test("24. POST /api/ask Cloud Tasks proxy preserves SSE stream and non-stream JSON 200 contracts", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-proxy-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "ask@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: true } };

  const askWorker = createAskWorker({
    chatRepository: chatRepo,
    learningLoop,
    telemetryService,
    askRunManager,
    redis,
    userRepository: { findById: async () => user },
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async ({ onChunk }) => {
      await onChunk?.("Hel");
      await onChunk?.("lo!");
      return { text: "Hello!", provider: "openai", model: "gpt-6.1-terra", usage: { total_tokens: 10 } };
    },
  });

  const cloudTasks = {
    isEnabled: () => true,
    enqueueAskTask: async (args) => {
      setTimeout(() => {
        void askWorker.executeQueuedTask({ ...args, attemptId: randomUUID(), isFinalAttempt: true });
      }, 20);
      return { ok: true, taskId: `ask-${args.runId}-start` };
    },
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { user };
    req.securityContext = {
      ownerId, userId: ownerId, sessionId: "s-1",
      markMutationPending() {},
      releaseExecutionLeaseForCloudTasks: async () => {},
    };
    next();
  });
  app.post("/api/ask", createAskHandler({
    chatRepository: chatRepo,
    learningLoop,
    telemetryService,
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async () => { throw new Error("Must not execute inline when Cloud Tasks enabled"); },
    configured: () => true,
    askRunManager,
    cloudTasks,
    askWorker,
    redis,
  }));

  const { baseUrl } = await startTestApp(t, app, "/");

  // SSE stream contract
  const sseRes = await fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `ask-sse-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "say hello" }] }),
  });
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.headers.get("content-type")?.includes("text/event-stream"));
  assert.ok(sseRes.headers.get("x-helmer-ask-run-id"));
  const sseText = await sseRes.text();
  assert.match(sseText, /"chunk":"Hel"/);
  assert.match(sseText, /"chunk":"lo!"/);
  assert.match(sseText, /"done":true/);

  // Non-stream JSON contract
  const jsonRes = await fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": `ask-json-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ stream: false, messages: [{ role: "user", content: "say hello json" }] }),
  });
  assert.equal(jsonRes.status, 200);
  const jsonBody = await jsonRes.json();
  assert.equal(jsonBody.reply, "Hello!");
  assert.equal(jsonBody.done, true);
  assert.ok(jsonBody.chat?.id);
});

test("25. Ask pre-enqueue disconnect skips enqueue and SSE proxy disconnect lets worker complete and persist", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-disc-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "disc@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false } };

  let enqueueCount = 0;
  let capturedTask = null;
  let workerFinished = false;
  const askWorker = createAskWorker({
    chatRepository: chatRepo,
    learningLoop,
    telemetryService,
    askRunManager,
    redis,
    userRepository: { findById: async () => user },
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async ({ onChunk }) => {
      await new Promise((r) => setTimeout(r, 120));
      await onChunk?.("6");
      return { text: "6", provider: "openai", model: "gpt-6.1-terra", usage: { total_tokens: 5 } };
    },
  });

  // Pre-enqueue disconnect: enqueue must NOT be called, queued run and Redis input cleaned
  const preReq = {
    ownerId, user, auth: { user }, aborted: true,
    body: { stream: true, messages: [{ role: "user", content: "hi" }] },
    headers: { accept: "text/event-stream", "idempotency-key": `ask-pre-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    get: (k) => preReq.headers[k.toLowerCase()],
    securityContext: { ownerId, userId: ownerId },
    on() {}, off() {}, once() {},
  };
  const preRes = {
    destroyed: true, writableEnded: false, headersSent: false,
    setHeader() {}, status() { return this; }, json() { return this; }, end() {}, on() {}, off() {}, once() {},
  };
  const preHandler = createAskHandler({
    chatRepository: chatRepo, learningLoop, telemetryService,
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async () => { throw new Error("nope"); },
    configured: () => true,
    askRunManager, askWorker, redis,
    cloudTasks: { isEnabled: () => true, enqueueAskTask: async () => { enqueueCount += 1; return { ok: true }; } },
  });
  await preHandler(preReq, preRes);
  assert.equal(enqueueCount, 0, "Pre-enqueue disconnect must skip enqueue");

  // SSE proxy disconnect after enqueue: worker still finishes and persists
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user; req.ownerId = ownerId; req.auth = { user };
    req.securityContext = { ownerId, userId: ownerId, sessionId: "s-disc", markMutationPending() {}, releaseExecutionLeaseForCloudTasks: async () => {} };
    next();
  });
  app.post("/api/ask", createAskHandler({
    chatRepository: chatRepo, learningLoop, telemetryService,
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async () => { throw new Error("nope"); },
    configured: () => true,
    askRunManager, askWorker, redis,
    cloudTasks: {
      isEnabled: () => true,
      enqueueAskTask: async (args) => {
        capturedTask = args;
        setTimeout(() => {
          void askWorker.executeQueuedTask({ ...args, attemptId: randomUUID(), isFinalAttempt: true }).then(() => { workerFinished = true; });
        }, 80);
        return { ok: true, taskId: `ask-${args.runId}-start` };
      },
    },
  }));
  const { baseUrl } = await startTestApp(t, app, "/");
  const abortCtrl = new AbortController();
  const fetchPromise = fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    signal: abortCtrl.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `ask-pdisc-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "3+3" }] }),
  }).catch(() => null);
  await new Promise((r) => setTimeout(r, 25));
  abortCtrl.abort();
  await fetchPromise;

  const deadline = Date.now() + 2000;
  while (!workerFinished && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(workerFinished, true);
  assert.ok(capturedTask?.runId);
  const finalSnap = await askRunManager.getRun(ownerId, capturedTask.runId);
  assert.equal(finalSnap?.status, "completed");
  assert.equal(finalSnap?.partialContent, "6");
  assert.equal(await redis.get(askTaskInputKey(ownerId, capturedTask.runId)), null, "Redis task input must be deleted in finally");
});

test("26. Redis task-input EX 900 TTL, maxBytes 413 guard, enqueue failure dispatch_failed + DEL, and worker finally DEL", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-input-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const runId = randomUUID();
  const user = { id: ownerId, email: "inp@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0 };

  const askWorker = createAskWorker({
    chatRepository: chatRepo, learningLoop, telemetryService, askRunManager, redis,
    userRepository: { findById: async () => user },
    generateAsk: async () => ({ text: "ok", provider: "openai", model: "gpt-6.1-terra" }),
  });

  // EX 900 TTL
  await askWorker.saveTaskInput(ownerId, runId, { messages: [{ role: "user", content: "hi" }] });
  const setCall = redis._setCalls.find((c) => c.key === askTaskInputKey(ownerId, runId));
  assert.equal(setCall?.opts?.EX, ASK_TASK_INPUT_TTL_SECONDS);
  assert.equal(ASK_TASK_INPUT_TTL_SECONDS, 900);

  // maxBytes guard -> 413 FILE_TOO_LARGE
  await assert.rejects(
    () => askWorker.saveTaskInput(ownerId, randomUUID(), { blob: "x".repeat(ASK_TASK_INPUT_MAX_BYTES + 1024) }),
    (err) => err?.code === "FILE_TOO_LARGE" && err?.status === 413,
  );

  // Enqueue failure -> dispatch_failed + DEL
  let failedRunId = null;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user; req.ownerId = ownerId; req.auth = { user };
    req.securityContext = { ownerId, userId: ownerId, sessionId: "s-err" };
    next();
  });
  app.post("/api/ask", createAskHandler({
    chatRepository: chatRepo, learningLoop, telemetryService,
    sanitizeGroundingMetadata: (m) => m,
    generateAsk: async () => { throw new Error("nope"); },
    configured: () => true,
    askRunManager, askWorker, redis,
    cloudTasks: {
      isEnabled: () => true,
      enqueueAskTask: async ({ runId: rId }) => {
        failedRunId = rId;
        throw new Error("Cloud Tasks API down");
      },
    },
  }));
  const { baseUrl } = await startTestApp(t, app, "/");
  const failRes = await fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": `ask-enqfail-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(failRes.status, 503);
  assert.ok(failedRunId);
  assert.equal(await redis.get(askTaskInputKey(ownerId, failedRunId)), null);
  const failedSnap = await askRunManager.getRun(ownerId, failedRunId);
  assert.equal(failedSnap?.stage, "dispatch_failed");
  assert.equal(failedSnap?.status, "failed");
});

test("27. Ask pre_dispatch transient retry (503 -> stopped 200) vs dispatched interruption (interrupted 200, no 2nd LLM call)", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-retry-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "rt@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0 };

  // pre_dispatch transient failure (USER_STORE_UNAVAILABLE)
  let throwStore = true;
  const run1 = randomUUID();
  const w1 = createAskWorker({
    chatRepository: chatRepo, learningLoop, telemetryService, askRunManager, redis,
    userRepository: { findById: async () => { if (throwStore) throw new Error("db down"); return user; } },
    generateAsk: async () => ({ text: "ok", provider: "openai", model: "gpt-6.1-terra" }),
  });
  await w1.saveTaskInput(ownerId, run1, { messages: [{ role: "user", content: "hi" }], expectedAuthVersion: 1, expectedPrivacyEpoch: 0 });
  await askRunManager.registerQueuedRun({ runId: run1, ownerId, chatId: randomUUID(), prompt: "hi" });
  const rNonFinal = await w1.executeQueuedTask({ ownerId, runId: run1, attemptId: randomUUID(), isFinalAttempt: false });
  assert.equal(rNonFinal.outcome, "retry");
  assert.ok(await redis.get(askTaskInputKey(ownerId, run1)), "Input must stay for retry");
  const rFinal = await w1.executeQueuedTask({ ownerId, runId: run1, attemptId: randomUUID(), isFinalAttempt: true });
  assert.equal(rFinal.outcome, "terminal_exhausted");
  assert.equal((await askRunManager.getRun(ownerId, run1))?.status, "failed");
  assert.equal(await redis.get(askTaskInputKey(ownerId, run1)), null, "Input must be deleted on final attempt");

  // dispatched interruption: must NOT call LLM a 2nd time
  throwStore = false;
  let llmCalls = 0;
  const run2 = randomUUID();
  const w2 = createAskWorker({
    chatRepository: chatRepo, learningLoop, telemetryService, askRunManager, redis,
    userRepository: { findById: async () => user },
    generateAsk: async () => {
      llmCalls += 1;
      throw Object.assign(new Error("shutdown"), { code: "SERVER_SHUTDOWN", transient: true });
    },
  });
  await w2.saveTaskInput(ownerId, run2, { messages: [{ role: "user", content: "hi" }], expectedAuthVersion: 1, expectedPrivacyEpoch: 0 });
  await askRunManager.registerQueuedRun({ runId: run2, ownerId, chatId: randomUUID(), prompt: "hi" });
  const dispOut = await w2.executeQueuedTask({ ownerId, runId: run2, attemptId: randomUUID(), isFinalAttempt: false });
  assert.equal(dispOut.status, "interrupted", JSON.stringify(dispOut));
  assert.equal(dispOut.outcome, "domain_error");
  assert.equal(llmCalls, 1);
  assert.equal((await askRunManager.getRun(ownerId, run2))?.status, "interrupted");
  assert.equal(await redis.get(askTaskInputKey(ownerId, run2)), null);
});

test("28. TASK_LEASE_LOST protects live takeover worker and stops Helium->Terra fallback loop immediately", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-lease-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const user = { id: ownerId, email: "ll@test.local", status: "active", emailVerifiedAt: new Date().toISOString(), authVersion: 1, privacyEpoch: 0 };

  // Fallback loop guard in createAskResponsesService
  let openAICalls = 0;
  const gen = createAskResponsesService({
    getVertexClient: () => ({
      models: {
        generateContentStream: async () => {
          throw Object.assign(new Error("lease lost"), { code: "TASK_LEASE_LOST", heliumFallbackEligible: true });
        },
      },
    }),
    getClient: () => ({
      responses: {
        create: async () => { openAICalls += 1; return {}; },
      },
    }),
  });
  await assert.rejects(
    () => gen({ model: ASK_HELIUM_MODEL, messages: [{ role: "user", content: "hi" }], ownerId }),
    (err) => err?.code === "TASK_LEASE_LOST",
  );
  assert.equal(openAICalls, 0, "TASK_LEASE_LOST must never fall back to OpenAI");

  // Live takeover protection in askWorker
  const runId = randomUUID();
  const attemptOld = randomUUID();
  const attemptNew = randomUUID();
  const worker = createAskWorker({
    chatRepository: chatRepo, learningLoop, telemetryService, askRunManager, redis,
    userRepository: { findById: async () => user },
    generateAsk: async () => {
      // Simulate another worker taking over the run record while attemptOld loses its lease
      const cur = await askRunManager.getRunInternal(ownerId, runId);
      await redis.set(`helmer:ask:run:${ownerId}:${runId}`, JSON.stringify({ ...cur, activeAttemptId: attemptNew, status: "running" }), { EX: 600 });
      throw Object.assign(new Error("lease lost"), { code: "TASK_LEASE_LOST", transient: true });
    },
  });
  await worker.saveTaskInput(ownerId, runId, { messages: [{ role: "user", content: "hi" }], expectedAuthVersion: 1, expectedPrivacyEpoch: 0 });
  await askRunManager.registerQueuedRun({ runId, ownerId, chatId: randomUUID(), prompt: "hi" });
  await worker.executeQueuedTask({ ownerId, runId, attemptId: attemptOld, isFinalAttempt: true });
  const latest = await askRunManager.getRunInternal(ownerId, runId);
  assert.equal(latest?.status, "running", "Stale attempt must not overwrite live takeover worker");
  assert.equal(latest?.activeAttemptId, attemptNew);
});

test("29. privacyEpoch mismatch / revoked user aborts Ask worker with zero LLM call and deletes input", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-priv-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const learningLoop = makeFakeLearningLoop();
  const telemetryService = makeFakeTelemetry();
  const ownerId = randomUUID();
  const runId = randomUUID();
  let llmCalls = 0;
  const worker = createAskWorker({
    chatRepository: chatRepo, learningLoop, telemetryService, askRunManager, redis,
    userRepository: { findById: async () => ({ id: ownerId, status: "active", authVersion: 1, privacyEpoch: 5 }) },
    generateAsk: async () => { llmCalls += 1; return { text: "bad" }; },
  });
  await worker.saveTaskInput(ownerId, runId, { messages: [{ role: "user", content: "secret" }], expectedAuthVersion: 1, expectedPrivacyEpoch: 4 });
  await askRunManager.registerQueuedRun({ runId, ownerId, chatId: randomUUID(), prompt: "secret" });
  const out = await worker.executeQueuedTask({ ownerId, runId, attemptId: randomUUID(), isFinalAttempt: true });
  assert.equal(out.code, "EXECUTION_REVOKED");
  assert.equal(llmCalls, 0);
  assert.equal(await redis.get(askTaskInputKey(ownerId, runId)), null);
});

test("30. Post-hooks and terminal publish are awaited before HTTP 200; Guest Ask disconnect aborts LLM", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-ask-hooks-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createAskFakeRedis();
  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const askRunManager = createAskRunManager({ redis });
  t.after(() => askRunManager.dispose());
  const ownerId = randomUUID();
  const runId = randomUUID();
  let learningDone = false;
  let telemetryDone = false;
  let publishDone = false;
  const origPub = redis.publish.bind(redis);
  redis.publish = async (ch, payload) => {
    await new Promise((r) => setTimeout(r, 40));
    publishDone = true;
    return origPub(ch, payload);
  };
  const worker = createAskWorker({
    chatRepository: chatRepo,
    learningLoop: {
      createInteractionId: () => randomUUID(),
      async recordInteraction() { await new Promise((r) => setTimeout(r, 50)); learningDone = true; },
      async recordSignal() {},
    },
    telemetryService: {
      async trackAskQuery() { await new Promise((r) => setTimeout(r, 50)); telemetryDone = true; },
    },
    askRunManager,
    redis,
    userRepository: { findById: async () => ({ id: ownerId, status: "active", authVersion: 1, privacyEpoch: 0 }) },
    generateAsk: async () => ({ text: "done", provider: "openai", model: "gpt-6.1-terra", usage: { total_tokens: 4 } }),
  });
  await worker.saveTaskInput(ownerId, runId, {
    messages: [{ role: "user", content: "hi" }],
    expectedAuthVersion: 1, expectedPrivacyEpoch: 0,
    learningInteractionId: randomUUID(), learningPrompt: "hi", modelImprovement: false,
  });
  await askRunManager.registerQueuedRun({ runId, ownerId, chatId: randomUUID(), prompt: "hi" });
  const out = await worker.executeQueuedTask({ ownerId, runId, attemptId: randomUUID(), isFinalAttempt: true });
  assert.equal(out.outcome, "completed");
  assert.equal(learningDone, true, "learningLoop must finish before returning 200");
  assert.equal(telemetryDone, true, "telemetryService must finish before returning 200");
  assert.equal(publishDone, true, "terminal redis.publish must finish before returning 200");

  // Guest Ask disconnect must abort LLM immediately
  let guestSignalAborted = false;
  const guestApp = express();
  guestApp.use(express.json());
  guestApp.use((req, _res, next) => {
    req.user = null; req.ownerId = "guest_abc"; req.guestOwnerId = "guest_abc";
    req.securityContext = { ownerId: "guest_abc", isGuest: true };
    next();
  });
  guestApp.post("/api/ask", createAskHandler({
    chatRepository: chatRepo,
    learningLoop: makeFakeLearningLoop(),
    telemetryService: makeFakeTelemetry(),
    sanitizeGroundingMetadata: (m) => m,
    configured: () => true,
    askRunManager,
    generateAsk: async ({ signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1500);
        signal?.addEventListener("abort", () => {
          guestSignalAborted = true;
          clearTimeout(timer);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        }, { once: true });
      });
      return { text: "late", provider: "openai", model: "gpt-6.1-terra" };
    },
  }));
  const { baseUrl } = await startTestApp(t, guestApp, "/");
  const ac = new AbortController();
  const gPromise = fetch(`${baseUrl}/api/ask`, {
    method: "POST",
    signal: ac.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `guest-ask-${randomUUID().replace(/-/g, "").slice(0, 16)}` },
    body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "hi" }] }),
  }).catch(() => null);
  await new Promise((r) => setTimeout(r, 40));
  ac.abort();
  await gPromise;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(guestSignalAborted, true, "Guest Ask disconnect must abort LLM signal immediately");
});

test("31. POST /internal/tasks/ask-run enforces fail-closed OIDC 403 and strict schema rejects unknown fields with 200 ignored", async (t) => {
  const validToken = "header.payload.valid_ask_token_123456";
  let nextClaims = makeValidIdTokenPayload();
  const router = createInternalTasksRouter({
    env: VALID_TASKS_ENV,
    verifyIdToken: async ({ idToken }) => {
      if (idToken !== validToken) throw new Error("bad sig");
      return nextClaims;
    },
    askWorker: {
      executeQueuedTask: async () => ({ outcome: "completed", status: "completed" }),
    },
  });
  const { baseUrl } = await startTestApp(t, router);
  const url = `${baseUrl}/internal/tasks/ask-run`;
  const body = JSON.stringify({ ownerId: "usr_1", runId: randomUUID() });

  // No token + forged headers -> 403
  let res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CloudTasks-QueueName": "helmer-background-tasks" },
    body,
  });
  assert.equal(res.status, 403);

  // Wrong audience -> 403
  nextClaims = makeValidIdTokenPayload({ aud: "https://evil.example.com" });
  res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${validToken}` },
    body,
  });
  assert.equal(res.status, 403);

  // Valid token + unknown extra field -> 200 ignored (strict schema)
  nextClaims = makeValidIdTokenPayload();
  res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${validToken}` },
    body: JSON.stringify({ ownerId: "usr_1", runId: randomUUID(), prompt: "forbidden-extra" }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ignored, true);
  assert.equal(data.reason, "invalid_payload");
});

async function createRefineHarness(t, { refineStrategy }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-refine-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createLaneAwareFakeRedis();
  const repo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const buildJobStore = new DurableStore(path.join(dir, "build-jobs-v1"), { cloud: false, prefix: "build-jobs-v1", scoped: true });
  const limiter = createBackgroundExecutionLimiter({ redis: null, env: { NODE_ENV: "test" } });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: "now", authVersion: 1, settings: { modelImprovement: false } };
  const tasks = [];
  let worker;
  const runTask = (task) => worker.executeBuildJob({ ...task, attemptId: randomUUID(), isFinalAttempt: true });
  const cloudTasks = {
    isEnabled: () => true,
    enqueueBuildTask: async (task) => { tasks.push(runTask(task)); return { ok: true }; },
  };
  const router = createStrategyRouter(repo, null, {
    redis, buildJobStore, cloudTasks,
    backgroundExecutionLimiter: limiter,
    detachBuildOnDisconnect: true,
    foregroundAttachGraceMs: 40,
    foregroundDisconnectGraceMs: 40,
    foregroundWatchIntervalMs: 20,
    userRepository: { findById: async () => user },
    generationServices: { refineStrategy },
  });
  worker = router.buildWorker;
  t.after(() => router.shutdown({ abortGraceMs: 100, commitGraceMs: 100 }));
  const strategy = await repo.create({
    clientSaveId: randomUUID(), saveOrigin: "generate", brief: "Brief for the refinement test.", answers: [], assumptions: [],
    strategy: { ...strategyFixture(), title: "Original" },
    versions: [{ versionNumber: 1, data: { ...strategyFixture(), title: "Original" }, changeRequest: "Initial", createdAt: new Date().toISOString() }],
  }, ownerId);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; req.ownerId = ownerId; req.auth = { user, sessionId: "sess-refine" }; next(); });
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);
  const { baseUrl } = await startTestApp(t, app, "/");
  const refine = (key, signal) => fetch(`${baseUrl}/api/strategy/${strategy.id}/refine`, {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ action: "custom", request: "Sharpen the channel plan", idempotencyKey: key, language: "en" }),
  });
  const status = async (key) => (await fetch(`${baseUrl}/api/strategy/generation-status`, { headers: { "Idempotency-Key": key } })).json();
  const jobs = async () => (await (await fetch(`${baseUrl}/api/strategy/jobs/active`)).json()).jobs;
  return { repo, redis, buildJobStore, limiter, ownerId, strategy, tasks, worker, runTask, refine, status, jobs };
}

test("32. Saved refinement returns the new version over an open connection without using background quota", async (t) => {
  const h = await createRefineHarness(t, { refineStrategy: async () => ({ ...strategyFixture(), title: "Refined" }) });
  const res = await h.refine(randomUUID());
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.strategy.strategy.title, "Refined");
  assert.equal(body.strategy.versions.length, 2);
  assert.equal(body.strategy.ownerId, undefined);
  await Promise.all(h.tasks);
  assert.equal((await h.limiter.inspect(h.ownerId)).totalCount, 0);
});

test("33. Refinement continues after the tab closes, uses one background slot, and is discoverable on return", async (t) => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const h = await createRefineHarness(t, { refineStrategy: async () => {
    started.resolve();
    await gate.promise;
    return { ...strategyFixture(), title: "Refined in background" };
  } });
  const key = randomUUID();
  const tab = new AbortController();
  const request = h.refine(key, tab.signal);
  await started.promise;
  tab.abort();
  await assert.rejects(request);
  for (let i = 0; i < 100 && !(await h.jobs())[0]?.background; i++) await new Promise((r) => setTimeout(r, 20));
  const [job] = await h.jobs();
  assert.equal(job.operation, "refine");
  assert.equal(job.background, true);
  assert.equal((await h.status(key)).status, "running");

  gate.resolve();
  assert.equal((await h.tasks[0]).outcome, "completed");
  const saved = await h.repo.getById(h.strategy.id, h.ownerId, { coalesce: false });
  assert.equal(saved.versions.length, 2);
  assert.equal(saved.strategy.title, "Refined in background");
  const done = await h.status(key);
  assert.equal(done.status, "completed");
  assert.equal(done.savedStrategy.id, h.strategy.id);
  assert.equal((await h.limiter.inspect(h.ownerId)).committedCount, 1);
});

test("34. Closing the tab at the 8/hour limit stops the refinement and keeps the saved strategy", async (t) => {
  const started = Promise.withResolvers();
  const h = await createRefineHarness(t, { refineStrategy: async (_payload, _owner, signal) => {
    started.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  for (let i = 0; i < 8; i++) {
    const slot = await h.limiter.reserve({ ownerId: h.ownerId, kind: "research", operationId: `filled-${i}` });
    await slot.commit("completed");
  }
  const tab = new AbortController();
  const request = h.refine(randomUUID(), tab.signal);
  await started.promise;
  tab.abort();
  await assert.rejects(request);
  await h.tasks[0];
  const [job] = await h.jobs();
  assert.equal(job.status, "failed");
  assert.equal(job.failure.code, "BACKGROUND_TASK_LIMIT_REACHED");
  assert.equal((await h.repo.getById(h.strategy.id, h.ownerId, { coalesce: false })).versions.length, 1);
  assert.equal((await h.limiter.inspect(h.ownerId)).committedCount, 8);
});

test("35. A refinement never overwrites a version saved while it was running", async (t) => {
  let harness;
  harness = await createRefineHarness(t, { refineStrategy: async () => {
    await harness.repo.appendVersion(harness.strategy.id, harness.ownerId, { ...strategyFixture(), title: "Edited elsewhere" }, "edit", { clientSaveId: randomUUID() });
    return { ...strategyFixture(), title: "Stale refinement" };
  } });
  const res = await harness.refine(randomUUID());
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "REFINEMENT_BASE_CHANGED");
  const saved = await harness.repo.getById(harness.strategy.id, harness.ownerId, { coalesce: false });
  assert.equal(saved.strategy.title, "Edited elsewhere");
});

test("36. A Build dropped by the queue is reported as interrupted and a late delivery does not run it", async (t) => {
  const h = await createRefineHarness(t, { refineStrategy: async () => assert.fail("must not run") });
  const key = `dropped-build-${randomUUID()}`;
  const queued = { idempotencyKey: key, operation: "generate", status: "queued", dispatchState: "pre_dispatch", dispatchMode: "cloud_tasks" };
  await h.worker.saveOwnerBuildJob(h.ownerId, queued, { checkpoint: true });
  assert.equal((await h.status(key)).status, "running");

  const realNow = Date.now;
  t.mock.method(Date, "now", () => realNow() + 11 * 60 * 1000);
  const settled = await h.status(key);
  assert.equal(settled.status, "interrupted");
  assert.equal(settled.failure.code, "BUILD_INTERRUPTED");
  assert.equal((await h.jobs()).find((job) => job.idempotencyKey === key).status, "interrupted");
  assert.equal((await h.runTask({ ownerId: h.ownerId, buildId: key, jobType: "generate" })).outcome, "already_terminal");
});

async function createResearchHarness(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ct-stale-research-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const redis = createLaneAwareFakeRedis();
  redis.publish = async () => 0;
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const jobStore = new ResearchJobStore(path.join(dir, "research-jobs-v1"), { cloud: false });
  const service = new DistributedResearchService({
    jobStore, chatRepository, redis,
    openAIClient: { responses: { create: async () => assert.fail("must not run") } },
    backgroundExecutionLimiter: createBackgroundExecutionLimiter({ redis: null, env: { NODE_ENV: "test" } }),
    cloudTasks: { isEnabled: () => true, enqueueResearchTask: async () => ({ ok: true }) },
  });
  t.after(() => service.shutdown({ drainMs: 50 }));
  const ownerId = randomUUID();
  const { jobId, chatId } = await service.createResearchJob({ ownerId, prompt: "Market size", language: "en" });
  return { service, jobStore, chatRepository, redis, ownerId, jobId, chatId };
}

test("37. Research whose task was dropped becomes interrupted after its deadline unless a worker holds the lease", async (t) => {
  const h = await createResearchHarness(t);
  assert.equal((await h.service.getJob(h.jobId, h.ownerId)).status, "pending");
  await h.jobStore.mutateJob(h.jobId, h.ownerId, (job) => ({ value: { ...job, deadlineAt: Date.now() - 120_000 } }));

  await h.redis.set(`helmer:research:lease:${h.jobId}`, "worker");
  assert.equal((await h.service.getJob(h.jobId, h.ownerId)).status, "pending");

  await h.redis.del(`helmer:research:lease:${h.jobId}`);
  assert.equal((await h.service.getJob(h.jobId, h.ownerId)).status, "interrupted");
  const chat = await h.chatRepository.getById(h.chatId, h.ownerId, { coalesce: false });
  assert.equal(chat.messages.find((message) => message.jobId === h.jobId).status, "interrupted");
});

test("38. Moving Research to the background while a worker claims it keeps the job record", async (t) => {
  const h = await createResearchHarness(t);
  const readCheckpoint = h.service.readCheckpoint.bind(h.service);
  h.service.readCheckpoint = async (...args) => {
    const seen = await readCheckpoint(...args);
    h.service.readCheckpoint = readCheckpoint;
    await h.jobStore.mutateJob(h.jobId, h.ownerId, (job) => ({ value: { ...job, status: "running" } }));
    return seen;
  };
  await assert.rejects(h.service.promoteJobToBackground(h.jobId, h.ownerId), { code: "JOB_UNAVAILABLE" });
  assert.equal((await h.jobStore.readJob(h.jobId, h.ownerId))?.status, "running");
});

test("39. User activity requests one maintenance task per hour and the task runs every step", async (t) => {
  const redis = createFakeRedis();
  const enqueued = [];
  let failEnqueue = true;
  let clock = 1_000_000;
  const ran = [];
  const maintenance = createMaintenance({
    redis,
    now: () => clock,
    cloudTasks: { isEnabled: () => true, enqueueMaintenanceTask: async (args) => {
      if (failEnqueue) throw Object.assign(new Error("down"), { code: "CLOUD_TASKS_ENQUEUE_FAILED" });
      enqueued.push(args);
    } },
    steps: [async () => { throw new Error("first step fails"); }, async () => { ran.push("second"); }],
  });
  const visit = async (req) => {
    let continued = false;
    await maintenance.middleware({ method: "GET", user: null, ...req }, {}, () => { continued = true; });
    assert.equal(continued, true);
  };
  await visit({ path: "/robots.txt" });
  await visit({ path: "/api/auth/config" });
  await visit({ path: "/api/strategy", user: { id: "u1" } });
  assert.equal(enqueued.length, 0);

  failEnqueue = false;
  clock += 5 * 60 * 1000;
  await visit({ path: "/api/strategy", user: { id: "u1" } });
  clock += 5 * 60 * 1000;
  await visit({ path: "/api/ask", method: "POST" });
  assert.equal(enqueued.length, 1);

  const router = createInternalTasksRouter({
    env: VALID_TASKS_ENV, redis, maintenance, verifyIdToken: async () => makeValidIdTokenPayload(),
  });
  const { baseUrl } = await startTestApp(t, router);
  const post = (body) => fetch(`${baseUrl}/internal/tasks/maintenance-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer header.payload.signature_token_value_123456" },
    body: JSON.stringify(body),
  });
  assert.equal((await (await post({ ownerId: "usr_1", windowId: "1" })).json()).reason, "invalid_payload");
  assert.deepEqual(ran, []);
  assert.equal((await (await post({ ownerId: "system-maintenance", windowId: enqueued[0].windowId })).json()).outcome, "completed");
  assert.deepEqual(ran, ["second"]);
});

test("40. Deploy stops before building when throttled background work would have no working queue", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-deploy-guard-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "gcloud"), `#!/usr/bin/env bash
case "$*" in
  *"queues describe"*) echo "$FAKE_QUEUE" ;;
  *"--format=json"*) echo '{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"CLOUD_TASKS_ENABLED","value":"'"$FAKE_TASKS"'"}]}]}}}}' ;;
  *"services describe"*) echo "runtime@example-project.iam.gserviceaccount.com" ;;
  *"builds submit"*) echo "BUILD_STARTED"; exit 9 ;;
esac
`, { mode: 0o755 });
  const deploy = (env) => {
    const { stdout } = spawnSync("bash", ["scripts/deploy-cloudrun.sh"], {
      encoding: "utf8",
      env: { HOME: dir, PATH: `${dir}:${path.dirname(process.execPath)}:/usr/bin:/bin`, GOOGLE_CLOUD_PROJECT: "example-project", FAKE_TASKS: "true", FAKE_QUEUE: "RUNNING,4", ...env },
    });
    return stdout.includes("BUILD_STARTED");
  };
  assert.equal(deploy({}), true);
  assert.equal(deploy({ FAKE_TASKS: "false" }), false);
  assert.equal(deploy({ CLOUD_TASKS_ENABLED: "false" }), false);
  assert.equal(deploy({ FAKE_QUEUE: "PAUSED,4" }), false);
  assert.equal(deploy({ FAKE_QUEUE: "RUNNING,3" }), false);
  assert.equal(deploy({ FAKE_QUEUE: "" }), false);
  assert.equal(deploy({ CPU_THROTTLING_FLAG: "--no-cpu-throttling", CLOUD_TASKS_ENABLED: "false" }), true);
});
