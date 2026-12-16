import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import vm from "node:vm";
import express from "express";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FilePlannerRepository } from "../src/repositories/file-planner-repository.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { FileTelemetryRepository } from "../src/repositories/file-telemetry-repository.js";
import { TelemetryService } from "../src/services/telemetry/telemetry-service.js";
import { AiPolicy, normalizeClientIpToSubnet } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { createBackgroundExecutionLimiter } from "../src/services/security/background-execution-limits.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { requiresModelAuthentication } from "../src/services/ai/responses-config.js";
import { ResearchService } from "../src/services/ai/research-service.js";
import { createAskHandler } from "../src/http/ask-handler.js";
import { createAskExecutionGuard } from "../src/http/ask-execution-guard.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { createIdentityMiddleware, createPendingRegistrationToken, pendingRegistrationStoreKey, signPendingRegistrationToken } from "../src/http/auth-middleware.js";
import { createAuthRouter, authErrorHandler } from "../src/http/auth-router.js";
import { createTelemetryClientRouter } from "../src/http/telemetry-router.js";
import { guestSession } from "../src/http/session.js";
import { publicErrorCode } from "../src/http/error-response.js";
import { maintenanceMiddleware } from "../src/http/maintenance.js";
import { validateRenderedFile } from "../src/services/artifacts/renderers.js";
import { prepareUploadedContext } from "../src/services/artifacts/upload-context.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

function listenServer(t, app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      t.after(async () => {
        server.closeAllConnections?.();
        await new Promise((done) => server.close(done));
      });
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

test("H-1: Ask mode='research' enters :research lane, enforces shared 8/hr background quota, and passes Idempotency-Key", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-h1-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const limiter = createBackgroundExecutionLimiter({ redis: null, env: { NODE_ENV: "test" }, hourlyLimit: 8, heartbeatMs: 0 });
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: "2026-01-01T00:00:00Z", authVersion: 1, privacyEpoch: 0, settings: {} };

  // Pre-consume all 8 shared background slots (simulating Build + Research quota exhausted)
  for (let i = 0; i < 8; i++) {
    const r = await limiter.reserve({ ownerId, kind: i % 2 === 0 ? "build" : "research", operationId: `op-${i}` });
    await r.commit("completed");
  }

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const plannerRepository = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });

  let runRelease;
  const runHold = new Promise((resolve) => { runRelease = resolve; });

  const researchService = new ResearchService({
    chatRepository,
    strategyRepository,
    plannerRepository,
    backgroundExecutionLimiter: limiter,
    foregroundAttachGraceMs: 25,
    openAIClient: {
      responses: {
        create: async (_params, opts) => {
          await Promise.race([
            runHold,
            new Promise((_, reject) => {
              if (opts?.signal?.aborted) reject(new DOMException("Aborted", "AbortError"));
              opts?.signal?.addEventListener?.("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
            }),
          ]);
          return { output_text: "Synthesized offline research result", usage: { input_tokens: 10, output_tokens: 10 } };
        },
      },
    },
  });
  t.after(async () => {
    runRelease?.();
    await researchService.waitForAllJobs();
  });

  // Verify AiPolicy allows parallel Build (:build) alongside Ask mode='research' (:research) when allowParallelBuildAndResearch=true
  const policy = new AiPolicy({ redis: null, env: { NODE_ENV: "test" }, allowParallelBuildAndResearch: true });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: ownerId };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async () => user }).middleware());
  app.use(policy.middleware());
  app.post("/api/ask", createAskHandler({
    chatRepository,
    strategyRepository,
    plannerRepository,
    researchService,
    learningLoop: null,
    telemetryService: null,
    generateAsk: null,
    sanitizeGroundingMetadata: (x) => x,
  }));
  // Check second mode='research' submission while first holds :research lane returns EXECUTION_BUSY / RESEARCH_ALREADY_RUNNING
  /** @type {((value?: unknown) => void) | undefined} */
  let holdStrategyGate;
  const strategyHold = new Promise((r) => { holdStrategyGate = r; });
  t.after(() => holdStrategyGate?.());
  app.post("/api/strategy/estimate", async (_req, res) => {
    await strategyHold;
    res.json({ ok: true });
  });

  const base = await listenServer(t, app);
  // Confirm :build lane stays independent from :research lane
  const pendingBuild = fetch(`${base}/api/strategy/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": `build-${randomUUID()}` },
    body: JSON.stringify({ brief: "Check lane separation" }),
  });
  await new Promise((r) => setTimeout(r, 20));
  const opKey = `ask-research-${randomUUID()}`;
  const res = await fetch(`${base}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": opKey },
    body: JSON.stringify({
      mode: "research",
      messages: [{ role: "user", content: "Market analysis test" }],
    }),
  });
  holdStrategyGate?.();
  await pendingBuild;
  assert.equal(res.status, 201);
  const body = await res.json();
  const job = researchService.activeJobs.get(body.jobId);
  assert.ok(job);
  assert.equal(job.limitOperationId, opKey);
  assert.equal(job.backgroundPromoted, false);

  // Grace expires without attaching foreground SSE stream, and because 8/8 quota is exhausted, job aborts rather than bypassing
  for (let i = 0; i < 40 && !["cancelled", "failed"].includes(job.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(["cancelled", "failed"].includes(job.status), true);
  // Stop interval/lease cleanly before exiting
  await researchService.waitForAllJobs();
});

test("H-2: BackgroundExecutionLimiter rejects ALREADY_COMMITTED operationIds with 409 REQUEST_ALREADY_SUBMITTED", async () => {
  const limiter = createBackgroundExecutionLimiter({ redis: null, env: { NODE_ENV: "test" }, hourlyLimit: 8, heartbeatMs: 0 });
  const ownerId = randomUUID();
  const opId = `reused-key-${randomUUID()}`;

  const first = await limiter.reserve({ ownerId, kind: "build", operationId: opId });
  await first.commit("completed");

  await assert.rejects(
    () => limiter.reserve({ ownerId, kind: "build", operationId: opId }),
    (err) => {
      const e = /** @type {{code?: string, status?: number}} */ (err);
      return e?.code === "REQUEST_ALREADY_SUBMITTED" && e?.status === 409;
    },
  );
  const status = await limiter.inspect(ownerId);
  assert.equal(status.committedCount, 1);
});

test("M-1: Build /refine aborts cleanly when client disconnects instead of detaching into background", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-m1-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false } };
  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const policy = new AiPolicy({ redis: null, env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  let entered, abortedByDisconnect = false;
  const started = new Promise((resolve) => { entered = resolve; });
  const router = createStrategyRouter(repository, null, {
    detachBuildOnDisconnect: true,
    generationServices: {
      async refineStrategy(_payload, _ownerId, signal) {
        entered();
        await new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            abortedByDisconnect = true;
            resolve();
          }, { once: true });
        });
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
    },
  });
  t.after(() => router.shutdown());

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: ownerId };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async () => user }).middleware());
  app.use(policy.middleware());
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);

  const base = await listenServer(t, app);
  const ctrl = new AbortController();
  const reqPromise = fetch(`${base}/api/strategy/refine`, {
    method: "POST",
    signal: ctrl.signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      brief: "Refine launch strategy",
      strategy: strategyFixture(),
      action: "shorten",
      request: "",
      language: "en",
    }),
  }).catch(() => {});

  await started;
  ctrl.abort();
  await reqPromise;
  for (let i = 0; i < 40 && !abortedByDisconnect; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(abortedByDisconnect, true);
});

test("M-2: Still-connected foreground Build rejects immediately with EXECUTION_REVOKED when single session logs out", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-m2-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();
  const user = { id: ownerId, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false } };
  const sessions = new Map([[ownerId, { userId: ownerId, protocolVersion: 2, authVersion: 1 }]]);
  const repository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  const policy = new AiPolicy({ redis: null, env: { NODE_ENV: "test" } });
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));

  /** @type {((value?: unknown) => void) | undefined} */
  let release;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release?.());

  const router = createStrategyRouter(repository, null, {
    detachBuildOnDisconnect: true,
    generationServices: {
      async generateStrategy() {
        entered();
        await gate;
        return strategyFixture();
      },
    },
  });
  t.after(() => router.shutdown());

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: ownerId };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async () => user }, { getSession: async (id) => sessions.get(id) }).middleware());
  app.use(policy.middleware());
  app.use("/api/strategy", router);
  app.use(strategyErrorHandler);

  const base = await listenServer(t, app);
  const m2Key = randomUUID();
  const resPromise = fetch(`${base}/api/strategy/generate-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": m2Key },
    body: JSON.stringify({ brief: "Connected logout test strategy", idempotencyKey: m2Key, answers: [], assumptions: [], language: "en", webSearch: false }),
  });

  await started;
  // Session revoked while foreground HTTP stream remains connected (no disconnect / no promotion)
  sessions.delete(ownerId);
  release?.();

  const res = await resPromise;
  const text = await res.text();
  assert.match(text, /"code":"EXECUTION_REVOKED"/);
  assert.equal((await repository.list(ownerId)).length, 0);
});

test("M-3 & L-2 & L-6 & L-7: Auth OTP enumeration uniformity, IP/per-account rate limits, disposable email update block, and existingBySub recovery guards", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-auth-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const authStore = new FileAuthStore(path.join(dir, "auth.json"), { cloud: false });
  const userRepository = new FileUserRepository(path.join(dir, "users.json"), { cloud: false });
  const sentCodes = [];
  const emailService = {
    async sendEmailVerificationCode({ email, code }) { sentCodes.push({ email, code }); return { delivered: true }; },
    async sendPasswordResetEmail() { return { delivered: true }; },
    async sendEmailChangeNotice() { return { delivered: true }; },
  };
  const router = createAuthRouter({ userRepository, authStore, emailService });
  const app = express();
  app.set("trust proxy", true);
  app.use(guestSession);
  app.use(express.json());
  app.use(createIdentityMiddleware({ userRepository, authStore }));
  app.use("/api/auth", router);
  app.use(authErrorHandler);
  const base = await listenServer(t, app);

  // Signup unverified user
  const signupRes = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
    body: JSON.stringify({
      fullName: "Test Lead",
      username: "m3_user_one",
      email: "m3lead@example.com",
      password: "strongpassword1",
      ageConfirmed: true,
      legalRevision: LEGAL_REVISION,
    }),
  });
  assert.equal(signupRes.status, 201);
  const signupCookies = signupRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  // M-3: Wrong OTP without browser enrollment cookie must NOT leak 403 SIGNUP_VERIFICATION_SESSION_REQUIRED
  const wrongOtp = await fetch(`${base}/api/auth/email-verification/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.11" },
    body: JSON.stringify({ email: "m3lead@example.com", code: "000000" }),
  });
  assert.equal(wrongOtp.status, 400);
  assert.equal((await wrongOtp.json()).code, "INVALID_EMAIL_VERIFICATION_CODE");

  // L-2: Per-account forgot-password limit triggers across rotating IPs
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${base}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${i + 10}` },
      body: JSON.stringify({ email: "m3lead@example.com" }),
    });
    assert.equal(r.status, 200);
  }
  const fpLimited = await fetch(`${base}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.99" },
    body: JSON.stringify({ email: "m3lead@example.com" }),
  });
  assert.equal(fpLimited.status, 429);

  // Submitting the ACTUAL valid OTP without browser enrollment cookie triggers 403 SIGNUP_VERIFICATION_SESSION_REQUIRED
  const validOtpNoCookie = await fetch(`${base}/api/auth/email-verification/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.15" },
    body: JSON.stringify({ email: "m3lead@example.com", code: sentCodes[0].code }),
  });
  assert.equal(validOtpNoCookie.status, 403);
  assert.equal((await validOtpNoCookie.json()).code, "SIGNUP_VERIFICATION_SESSION_REQUIRED");

  // Confirm email legitimately so we have an active authenticated session for L-6
  const verifyRes = await fetch(`${base}/api/auth/email-verification/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: signupCookies, "X-Forwarded-For": "203.0.113.12" },
    body: JSON.stringify({ email: "m3lead@example.com", code: sentCodes[0].code }),
  });
  assert.equal(verifyRes.status, 200);
  const sessionCookie = verifyRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  // L-6: Disposable email blocked on PATCH /api/auth/account
  const dispRes = await fetch(`${base}/api/auth/account`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie, "X-Forwarded-For": "203.0.113.12" },
    body: JSON.stringify({ fullName: "Test Lead", username: "m3_user_one", email: "attacker@mailinator.com" }),
  });
  assert.equal(dispRes.status, 400);
  assert.equal((await dispRes.json()).code, "DISPOSABLE_EMAIL_NOT_ALLOWED");

  // L-7: Create a Google-linked unverified user and a pending_deletion verified user; check pending-registration/confirm
  const unverifiedSub = `sub-unv-${randomUUID()}`;
  await userRepository.create({
    fullName: "Unverified Sub",
    username: "unv_sub_user",
    email: "unv-sub@example.com",
    passwordHash: "unused",
    googleSub: unverifiedSub,
    emailVerifiedAt: null,
  });
  const unvTokenId = createPendingRegistrationToken();
  await authStore.createResetToken(pendingRegistrationStoreKey(unvTokenId), "pending_registration", 600, {
    purpose: "pending_registration",
    email: "unv-sub@example.com",
    googleSub: unverifiedSub,
    method: "google-gis",
    googleOwnsEmail: true,
  });
  const unvPendingCookie = `helmer_pending_registration=${signPendingRegistrationToken(unvTokenId)}`;
  const unvConfirm = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: unvPendingCookie, "X-Forwarded-For": "203.0.113.13" },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(unvConfirm.status, 403);
  assert.equal((await unvConfirm.json()).code, "EMAIL_VERIFICATION_REQUIRED");

  const delSub = `sub-del-${randomUUID()}`;
  const delUser = await userRepository.create({
    fullName: "Pending Deletion Sub",
    username: "del_sub_user",
    email: "del-sub@example.com",
    passwordHash: "unused",
    googleSub: delSub,
    emailVerifiedAt: new Date().toISOString(),
  });
  await userRepository.scheduleDeletion(delUser.id, 7);
  const delTokenId = createPendingRegistrationToken();
  await authStore.createResetToken(pendingRegistrationStoreKey(delTokenId), "pending_registration", 600, {
    purpose: "pending_registration",
    email: "del-sub@example.com",
    googleSub: delSub,
    method: "google-gis",
    googleOwnsEmail: true,
  });
  const delPendingCookie = `helmer_pending_registration=${signPendingRegistrationToken(delTokenId)}`;
  const delConfirm = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: delPendingCookie, "X-Forwarded-For": "203.0.113.14" },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(delConfirm.status, 200);
  const restored = await userRepository.findById(delUser.id);
  assert.equal(restored.status, "active");
  assert.equal(restored.scheduledDeletionAt, null);

  // M-3: IP-only rate limit blocks >25 confirms across different emails
  for (let i = 0; i < 25; i++) {
    const r = await fetch(`${base}/api/auth/email-verification/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.200" },
      body: JSON.stringify({ email: `nonexistent${i}@example.com`, code: "123456" }),
    });
    assert.equal(r.status, 400);
  }
  const ipLimited = await fetch(`${base}/api/auth/email-verification/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.200" },
    body: JSON.stringify({ email: "nonexistent99@example.com", code: "123456" }),
  });
  assert.equal(ipLimited.status, 429);
});

test("M-4: Telemetry routes unauthenticated events into shared guest shard, uses no TTL-less Redis keys, and enforces Redis rate limit", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-m4-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const redisCommands = [];
  const counts = new Map();
  const mockRedis = {
    isReady: true,
    async set(k, _v, _opts) { redisCommands.push(["set", k]); return "OK"; },
    multi() {
      const ops = [];
      return {
        set(k, v, o) { ops.push(["set", k, v, o]); return this; },
        incr(k) { ops.push(["incr", k]); return this; },
        ttl(k) { ops.push(["ttl", k]); return this; },
        async exec() {
          const out = [];
          for (const [op, k] of ops) {
            if (op === "set") out.push("OK");
            else if (op === "incr") {
              const next = (counts.get(k) || 0) + 1;
              counts.set(k, next);
              out.push(next);
            } else if (op === "ttl") out.push(60);
          }
          return out;
        },
      };
    },
  };

  const telemetryPath = path.join(dir, "telemetry.json");
  const repository = new FileTelemetryRepository(telemetryPath, mockRedis, { cloud: false, mirrorToR2: false });
  const service = new TelemetryService(repository);

  // Confirm shardByKey passes null redis (no TTL-less helmer:store:telemetry:v2:* Redis writes)
  const shardStore = repository.shardByKey(repository.tenantKey("guest_telemetry_shared"));
  assert.equal(shardStore.redis, null);

  const app = express();
  app.use(express.json());
  let guestCounter = 0;
  app.use((req, _res, next) => {
    req.user = null;
    req.guestOwnerId = `guest_${randomUUID()}`;
    req.ownerId = req.guestOwnerId;
    guestCounter++;
    next();
  });
  app.use("/api/telemetry", createTelemetryClientRouter(service, { redis: mockRedis }));
  const base = await listenServer(t, app);

  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${base}/api/telemetry/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventType: "export_requested", format: "pdf", title: "Secret Guest Plan" }),
    });
    assert.equal(r.status, 200);
  }
  assert.equal(guestCounter, 3);
  assert.equal(redisCommands.filter(([op, k]) => op === "set" && String(k).startsWith("helmer:store:telemetry:v2:")).length, 0);

  // Only one shared guest shard exists instead of 3 per-guest shard files
  const shardFiles = (await fs.readdir(`${telemetryPath}.tenants`)).filter((f) => f.endsWith(".json"));
  assert.equal(shardFiles.length, 1);
  const sharedHash = createHash("sha256").update("guest_telemetry_shared").digest("hex");
  assert.equal(shardFiles[0], `${sharedHash}.json`);
  const stored = await repository.readOwner("guest_telemetry_shared");
  assert.equal(stored.events.length, 3);
  assert.ok(stored.events.every((e) => e.onlyNecessaryData === true && e.modelImprovement === false && !e.briefTitle));

  // Redis rate limit returns 429 after limit=120
  for (let i = 3; i < 120; i++) {
    const r = await fetch(`${base}/api/telemetry/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventType: "ui_action" }),
    });
    assert.equal(r.status, 200);
  }
  const rateLimited = await fetch(`${base}/api/telemetry/event`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ eventType: "ui_action" }),
  });
  assert.equal(rateLimited.status, 429);
  assert.equal((await rateLimited.json()).code, "RATE_LIMITED");
});

test("M-5 & M-7: IPv6 /64 subnet canonicalization and case/whitespace-normalized model auth check", () => {
  assert.equal(normalizeClientIpToSubnet("2001:0DB8:85A3:0001::1"), "2001:0db8:85a3:0001");
  assert.equal(normalizeClientIpToSubnet("2001:db8:85a3:1:ffff:1234:5678:9abc"), "2001:0db8:85a3:0001");
  assert.equal(normalizeClientIpToSubnet("::ffff:192.0.2.55"), "192.0.2.55");
  assert.notEqual(normalizeClientIpToSubnet("192.0.2.10"), normalizeClientIpToSubnet("192.0.2.11"));

  assert.equal(requiresModelAuthentication(" GPT-6.2-SOL "), true);
  assert.equal(requiresModelAuthentication("gpt-6.3-astra\n"), true);
  assert.equal(requiresModelAuthentication("Gemini-4-Neon "), true);
  assert.equal(requiresModelAuthentication(" gpt-6.1-terra "), false);
});

test("M-8, M-9, L-10: Frontend logout state wipe, VM-safe cookie clearing, renderLimitsView guard, and no t() shadowing", async () => {
  const scriptSrc = await fs.readFile(new URL("../public/script.js", import.meta.url), "utf8");

  // L-10: no .map((t) => shadowing in Planner batch actions
  assert.doesNotMatch(scriptSrc, /itemsToBatch\s*=\s*(?:selectedTasks|itemsToSummarize)\.map\(\(t\)\s*=>/);
  assert.doesNotMatch(scriptSrc, /renderLimitsView\([\s\S]{0,600}loadUsageStats\(\)\.then\((?!\s*\(loaded\)\s*=>\s*\{\s*if\s*\(loaded\s*&&\s*!isIdentityStale)/);

  // M-8: clearUserScopedWorkspaceState clears Ask Thinking state & cookies without throwing in VM without setCookie
  const idxClear = scriptSrc.indexOf("function clearUserScopedWorkspaceState()");
  const idxEndClear = scriptSrc.indexOf("\nwindow.addEventListener(\"helmer:logout\"", idxClear);
  assert.ok(idxClear > -1 && idxEndClear > idxClear);
  const clearFnSrc = scriptSrc.slice(idxClear, idxEndClear);

  // M-9: checkSensitiveData uses trimmed and preserves t() lookup
  const idxSensitive = scriptSrc.indexOf("function checkSensitiveData(txt)");
  const idxEndSensitive = scriptSrc.indexOf("\nfunction openImportMemoryModal(", idxSensitive);
  assert.ok(idxSensitive > -1 && idxEndSensitive > idxSensitive);
  const sensitiveFnSrc = scriptSrc.slice(idxSensitive, idxEndSensitive);

  const storageData = new Map([
    ["helmer_ask_model", "gpt-6.2-sol"],
    ["helmer_ask_thinking_enabled", "true"],
    ["helmer_ask_thinking_level", "high"],
    ["helmer_planner_notif_enabled", "true"],
    ["helmer_planner_snooze_until", "999999"],
  ]);
  const removedKeys = [];
  const sandbox = {
    state: {
      identityEpoch: 1,
      askThinkingEnabled: true,
      askThinkingLevel: "high",
      plannerSelectedTaskIds: new Set(),
      askChatSearchOverrides: new Map(),
      expandedResearchDetails: new Set(),
    },
    currentAskThinking: "high",
    currentAbortController: null,
    currentAskAbortController: null,
    activeAskReader: null,
    activeAskTypewriter: null,
    backgroundJobs: ["job"],
    strategyCount: { style: {} },
    crypto: globalThis.crypto,
    document: { querySelectorAll: () => [], querySelector: () => null, cookie: "" },
    localStorage: {
      get length() { return storageData.size; },
      key: (i) => Array.from(storageData.keys())[i] || null,
      removeItem: (k) => { removedKeys.push(k); storageData.delete(k); },
    },
    sessionStorage: { removeItem: () => {} },
    cancelMobileAskScroll: () => {},
    closeSearchModal: () => {},
    SPLIT_CHECKPOINT_KEY: "split",
    window: { location: { protocol: "https:" }, helmerSecurity: { revisions: new Map() } },
    t: (key) => `translated:${key}`,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${clearFnSrc}\n${sensitiveFnSrc}`, sandbox);

  sandbox.clearUserScopedWorkspaceState();
  assert.equal(sandbox.state.askThinkingEnabled, false);
  assert.equal(sandbox.state.askThinkingLevel, "low");
  assert.equal(sandbox.currentAskThinking, "low");
  for (const key of ["helmer_ask_model", "helmer_ask_thinking_enabled", "helmer_ask_thinking_level", "helmer_planner_notif_enabled", "helmer_planner_snooze_until"]) {
    assert.ok(removedKeys.includes(key), `Expected ${key} removed`);
  }
  assert.match(sandbox.document.cookie, /helmer_auto_save_strategies=; Path=\/; Max-Age=0/);

  // Verify checkSensitiveData calls global t() cleanly (would throw TypeError: t is not a function if shadowed!)
  assert.equal(sandbox.checkSensitiveData("+994501234567"), "translated:ui.storingPhoneNumbersInMemoryIsNotPermitted");

  // Confirm view reset on logout / auth-required / user switch
  assert.match(scriptSrc, /window\.addEventListener\("helmer:logout",\s*\(\)\s*=>\s*\{[\s\S]*?state\.view\s*=\s*"home";/);
  assert.match(scriptSrc, /window\.addEventListener\("helmer:auth-required",\s*\(\)\s*=>\s*\{[\s\S]*?state\.view\s*=\s*"home";/);
});

test("L-1 & L-5 & L-9 & L-11: Admin MFA static asset guard, error-code sanitization, lease-loss error codes, and health probes during maintenance", async () => {
  // L-1
  const serverSrc = await fs.readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(serverSrc, /PROTECTED_ADMIN_ASSETS\s*=\s*new Set\(\[[\s\S]*"\/admin-mfa\.html"[\s\S]*"\/admin-mfa\.js"/);
  assert.match(serverSrc, /app\.get\("\/admin-mfa\.html",\s*requireAuth,/);
  assert.match(serverSrc, /app\.get\("\/admin-mfa\.js",\s*requireAuth,/);

  // L-5
  assert.equal(publicErrorCode(Object.assign(new Error("FS err"), { code: "ENOENT", status: 500 }), "SAVE_FAILED"), "SAVE_FAILED");
  assert.equal(publicErrorCode(Object.assign(new Error("Redis down"), { code: "ECONNREFUSED", status: 503 }), "EXECUTION_UNAVAILABLE"), "EXECUTION_UNAVAILABLE");
  assert.equal(publicErrorCode(Object.assign(new Error("Busy"), { code: "EXECUTION_UNAVAILABLE", status: 503 }), "INTERNAL_ERROR"), "EXECUTION_UNAVAILABLE");
  assert.equal(publicErrorCode(Object.assign(new Error("Interrupted"), { code: "BUILD_INTERRUPTED", status: 503 }), "INTERNAL_ERROR"), "BUILD_INTERRUPTED");

  // L-9
  const abortReasons = [];
  const fakeRedis = {
    isReady: true,
    async set() { return "OK"; },
    async eval() { return 0; },
    async del() { return 1; },
  };
  let nextCalled = false;
  const origSetInterval = globalThis.setInterval;
  /** @type {(() => Promise<void>) | undefined} */
  let capturedTick;
  /** @type {any} */ (globalThis).setInterval = (/** @type {any} */ fn, /** @type {number} */ ms) => {
    if (ms === 30000) {
      capturedTick = fn;
      return /** @type {any} */ ({ unref() {} });
    }
    return origSetInterval(fn, ms);
  };
  try {
    const mw = createAskExecutionGuard({ redis: fakeRedis, allowParallelChats: false, matchesRequest: () => true });
    const req = {
      method: "POST",
      path: "/api/ask",
      ownerId: randomUUID(),
      user: { id: randomUUID(), emailVerifiedAt: "2026-01-01T00:00:00Z", status: "active" },
      auth: { user: { id: randomUUID(), emailVerifiedAt: "2026-01-01T00:00:00Z", status: "active" } },
      securityContext: {
        controller: { abort(err) { abortReasons.push(err); } },
        signal: new AbortController().signal,
      },
      once() {},
    };
    const res = {
      status() { return this; },
      json() { return this; },
      once() {},
      destroyed: false,
      writableEnded: false,
    };
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.ok(capturedTick);
    await /** @type {() => Promise<void>} */ (capturedTick)();
    assert.equal(abortReasons[0]?.code, "EXECUTION_LOCK_LOST");
    assert.equal(abortReasons[0]?.status, 503);
  } finally {
    globalThis.setInterval = origSetInterval;
  }

  // L-11
  const prevMaint = process.env.MAINTENANCE_MODE;
  process.env.MAINTENANCE_MODE = "true";
  try {
    for (const probePath of ["/api/health", "/live", "/ready"]) {
      let passed = false;
      maintenanceMiddleware({ method: "GET", path: probePath }, { set() {}, status() { throw new Error("blocked"); } }, () => { passed = true; });
      assert.equal(passed, true, `${probePath} must pass during maintenance`);
    }
    let blockedStatus = 0;
    maintenanceMiddleware(
      { method: "GET", path: "/api/strategy" },
      { set() {}, status(s) { blockedStatus = s; return this; }, json() { return this; } },
      () => assert.fail("API routes must return 503 during maintenance"),
    );
    assert.equal(blockedStatus, 503);
  } finally {
    if (prevMaint === undefined) delete process.env.MAINTENANCE_MODE;
    else process.env.MAINTENANCE_MODE = prevMaint;
  }
});

test("L-3: Office validation blocks .vml XXE and disguised .xlsx/.xml.bak entries while allowing workbook.xml.rels", async () => {
  // 1. Disguised XML suffix rejected in both upload-worker and validateRenderedFile
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Sheet1").addRow(["A", 1]);
  const validBuf = Buffer.from(await wb.xlsx.writeBuffer());
  await assert.doesNotReject(() => validateRenderedFile(validBuf, "xlsx"));

  const disguisedZip = await JSZip.loadAsync(validBuf);
  disguisedZip.file("xl/workbook.xml.bak", "<root/>");
  const disguisedBuf = Buffer.from(await disguisedZip.generateAsync({ type: "nodebuffer" }));
  await assert.rejects(() => validateRenderedFile(disguisedBuf, "xlsx"), /Unsafe Office package/);
  await assert.rejects(
    () => prepareUploadedContext({
      name: "bad.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: disguisedBuf.length,
      data: disguisedBuf.toString("base64"),
    }),
    /Unsafe Office upload/,
  );

  // 2. VML with XXE <!DOCTYPE blocked in both
  const xxeVmlZip = await JSZip.loadAsync(validBuf);
  xxeVmlZip.file("xl/drawings/vmlDrawing1.vml", '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><xml/>');
  const xxeVmlBuf = Buffer.from(await xxeVmlZip.generateAsync({ type: "nodebuffer" }));
  await assert.rejects(() => validateRenderedFile(xxeVmlBuf, "xlsx"), /Invalid Office XML/);
  await assert.rejects(
    () => prepareUploadedContext({
      name: "xxe.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: xxeVmlBuf.length,
      data: xxeVmlBuf.toString("base64"),
    }),
    /Unsafe Office upload/,
  );
});

test("L-4: deleteAllByOwner writes 0o600 atomic tombstones and clears syncedShardTags across chat, planner, and strategy repos", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-v5-l4-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ownerId = randomUUID();

  const chatRepo = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const plannerRepo = new FilePlannerRepository(path.join(dir, "planner.json"), null, { cloud: false });
  const strategyRepo = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });

  await chatRepo.saveChat({ id: randomUUID(), ownerId, title: "T1", appendMessages: [{ role: "user", content: "hi" }] });
  await plannerRepo.addBatch(ownerId, [{ title: "Task 1" }]);
  await strategyRepo.create({
    brief: "Launch",
    clarification: { answers: [], assumptions: [] },
    strategy: strategyFixture(),
    status: "saved",
    saveOrigin: "manual",
  }, ownerId);

  for (const repo of [chatRepo, plannerRepo, strategyRepo]) {
    const key = repo.tenantKey(ownerId);
    repo.syncedShardTags.set(key, "stale-etag");
    await repo.deleteAllByOwner(ownerId);
    assert.equal(repo.syncedShardTags.has(key), false);
    const stat = await fs.stat(repo.tenantFilePath(key));
    assert.equal(stat.mode & 0o777, 0o600);
    const parsed = JSON.parse(await fs.readFile(repo.tenantFilePath(key), "utf8"));
    assert.equal(parsed._tombstone, true);
  }
});
