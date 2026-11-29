import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";

import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { createAuthRouter } from "../src/http/auth-router.js";
import { createIdentityMiddleware, createSessionToken } from "../src/http/auth-middleware.js";
import { hashOpaqueToken, hashPassword } from "../src/auth/password.js";
import { OnboardingSchema } from "../src/auth/validation.js";
import { validateSecurityConfig, ensureStartupRedisConnection } from "../src/services/security/config.js";
import { configureProviderPolicy, wrapProvider } from "../src/services/security/provider-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { createSplitViewRouter } from "../src/http/split-view-router.js";
import { createStrategyRouter, strategyErrorHandler } from "../src/http/strategy-router.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { normalizeStructuredOutput } from "../src/services/ai/llm-router.js";
import { strategyFixture } from "./helpers/build-fixtures.js";

test("H-1: POST /api/auth/email-verification/confirm rejects unauthenticated email-change for password accounts", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer5-h1-email-change-"));
  try {
    const userRepository = new FileUserRepository(path.join(tmpDir, "users.json"));
    const authStore = new FileAuthStore(path.join(tmpDir, "auth.json"));
    const app = express();
    app.use(express.json());
    app.use(createIdentityMiddleware({ authStore, userRepository }));
    app.use("/api/auth", createAuthRouter({ authStore, userRepository }));

    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const passwordHash = await hashPassword("StrongPass123!");
      const user = await userRepository.create({
        fullName: "Victim User",
        username: "victimuser",
        email: "victim@example.com",
        passwordHash,
      });
      const updatedUser = await userRepository.update(
        user.id,
        {
          emailVerifiedAt: new Date().toISOString(),
          pendingEmail: "attacker@example.com",
          pendingEmailExpiresAt: Date.now() + 15 * 60 * 1000,
        },
        { allowSystemFields: true },
      );

      const code = "654321";
      const tokenId = hashOpaqueToken(`${updatedUser.id}:attacker@example.com:${updatedUser.authVersion || 1}:email-change:${code}`);
      await authStore.createEmailVerificationToken(tokenId, updatedUser.id, 900, {
        email: "attacker@example.com",
        authVersion: updatedUser.authVersion || 1,
        purpose: "email-change",
      });

      // Unauthenticated attacker with the 6-digit code MUST be rejected
      const attackerRes = await fetch(`${base}/api/auth/email-verification/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "attacker@example.com", code }),
      });
      assert.equal(attackerRes.status, 400);
      assert.equal((await attackerRes.json()).code, "INVALID_EMAIL_VERIFICATION_CODE");

      // Authenticated owner can still confirm the email change (token was not consumed by unauthenticated attempt)
      const ownerToken = createSessionToken();
      await authStore.createSession(hashOpaqueToken(ownerToken), updatedUser.id, 3600, { authVersion: updatedUser.authVersion || 1 });
      const ownerRes = await fetch(`${base}/api/auth/email-verification/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `helmer_session=${ownerToken}`,
        },
        body: JSON.stringify({ email: "attacker@example.com", code }),
      });
      assert.equal(ownerRes.status, 200);
      const ownerJson = await ownerRes.json();
      assert.equal(ownerJson.user.email, "attacker@example.com");
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("H-2 & L-2: Astra admission Lua script bounds pending expiration, enforces finite Redis TTL, and releases uncharged assess", async () => {
  const src = await fs.readFile(path.join(process.cwd(), "src/services/security/astra-build-admission.js"), "utf8");
  assert.match(src, /op\.pendingUntilAt\s*=\s*now\s*\+\s*1800000/);
  assert.match(src, /pendingExpired\s*=\s*active\.pending/);
  assert.match(src, /redis\.call\('SET',\s*key,\s*cjson\.encode\(state\),\s*'PX',\s*3600000\)/);
  assert.doesNotMatch(src, /redis\.call\('SET',\s*key,\s*cjson\.encode\(state\)\)/);
  assert.match(src, /if\s+op\.chargedAt\s+then[\s\S]*op\.untilAt\s*=\s*now\s*\+\s*1800000[\s\S]*else[\s\S]*state\.active\s*=\s*nil/);
});

test("H-3 & M-6: Cross-replica Build cancel aborts active generation & detached refinement, and stateless /refine records idempotent result", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer5-h3-cancel-"));
  try {
    const kv = new Map();
    const subscribers = new Map();
    const makeRedis = () => ({
      isReady: true,
      async get(k) { return kv.has(k) ? kv.get(k) : null; },
      async set(k, v) { kv.set(k, v); return "OK"; },
      async del(k) { return kv.delete(k) ? 1 : 0; },
      async eval() { return 1; },
      async publish(ch, msg) {
        for (const fn of subscribers.get(ch) || []) fn(msg);
        return 1;
      },
      duplicate() {
        return {
          isReady: true,
          on() {},
          async connect() {},
          async subscribe(ch, fn) {
            if (!subscribers.has(ch)) subscribers.set(ch, new Set());
            subscribers.get(ch).add(fn);
          },
        };
      },
    });
    const redisA = makeRedis();
    const redisB = makeRedis();
    const owner = randomUUID();
    const repoA = new FileStrategyRepository(path.join(tmpDir, "sA.json"), null, { cloud: false });
    const repoB = new FileStrategyRepository(path.join(tmpDir, "sB.json"), null, { cloud: false });

    let refineAborted = false;
    let refineStartedResolve;
    const refineStarted = new Promise((r) => { refineStartedResolve = r; });

    let recordedIdempotent = null;
    const makeApp = (repo, redis, services) => {
      const app = express();
      app.use(express.json(), (req, _res, next) => {
        req.ownerId = owner;
        req.user = { id: owner, status: "active", emailVerifiedAt: "verified", settings: {} };
        req.auth = { user: req.user };
        req.securityContext = {
          ownerId: owner,
          recordIdempotentResult: (status, body) => { recordedIdempotent = { status, body }; },
        };
        next();
      });
      app.use("/api/strategy", createStrategyRouter(repo, null, { redis, generationServices: services }));
      app.use(strategyErrorHandler);
      return app;
    };

    const appA = makeApp(repoA, redisA, {
      async refineStrategy(_payload, _ownerId, signal) {
        refineStartedResolve();
        await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            refineAborted = true;
            reject(signal.reason || Object.assign(new Error("Aborted"), { code: "BUILD_CANCELLED", status: 499 }));
          }, { once: true });
        });
      },
    });
    const appB = makeApp(repoB, redisB, {
      async refineStrategy() {
        return { ...strategyFixture(), orchestration: { buildMode: "auto", generatorModel: "gpt-6.2-sol" } };
      },
    });

    const serverA = await new Promise((r) => { const s = appA.listen(0, "127.0.0.1", () => r(s)); });
    const serverB = await new Promise((r) => { const s = appB.listen(0, "127.0.0.1", () => r(s)); });
    const urlA = `http://127.0.0.1:${serverA.address().port}/api/strategy`;
    const urlB = `http://127.0.0.1:${serverB.address().port}/api/strategy`;

    try {
      const refineKey = "idem-cross-replica-refine-0001";
      const refineReq = fetch(`${urlA}/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": refineKey },
        body: JSON.stringify({
          brief: "Launch B2B SaaS product in Europe",
          strategy: strategyFixture(),
          action: "custom",
          request: "Tighten the Q1 pricing section",
          idempotencyKey: refineKey,
        }),
      });

      await refineStarted;
      // Cancel from Replica B -> must abort active refinement on Replica A via Redis pub/sub
      const cancelRes = await fetch(`${urlB}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotencyKey: refineKey }),
      });
      assert.equal(cancelRes.status, 200);
      await refineReq;
      assert.equal(refineAborted, true, "Cross-replica cancel must abort active refinement on Replica A");

      // M-6: Stateless /refine records idempotent result inside execute
      const okKey = "idem-stateless-refine-ok-0002";
      const okRes = await fetch(`${urlB}/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": okKey },
        body: JSON.stringify({
          brief: "Launch B2B SaaS product in Europe",
          strategy: strategyFixture(),
          action: "custom",
          request: "Tighten the Q1 pricing section",
          idempotencyKey: okKey,
        }),
      });
      assert.equal(okRes.status, 200);
      assert.ok(recordedIdempotent && recordedIdempotent.status === 200 && recordedIdempotent.body?.strategy);
    } finally {
      serverA.closeAllConnections?.();
      serverB.closeAllConnections?.();
      await Promise.all([
        new Promise((r) => serverA.close(r)),
        new Promise((r) => serverB.close(r)),
      ]);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("M-1, L-1, L-3 & L-9: public/script.js Release Intro uses state.currentUser, guards retry with identityEpoch, and cleans up Split View listeners", async () => {
  const scriptSrc = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  assert.doesNotMatch(scriptSrc, /\bstate\.user\b/, "public/script.js must never reference undefined state.user");
  assert.match(scriptSrc, /export function hasDismissedReleaseIntro\([^)]*user = state\.currentUser/);
  assert.match(scriptSrc, /export async function persistReleaseIntroDismissal\([^)]*user = state\.currentUser/);
  assert.match(scriptSrc, /releaseIntroDismissAbortController\?\.abort\(\)/);
  assert.match(scriptSrc, /!isIdentityStale\(epoch,\s*userId\)/);
  assert.match(scriptSrc, /function clearUserScopedWorkspaceState\(\)[\s\S]*splitViewportCleanup\(\)/);
  assert.match(scriptSrc, /function openGroundingSourcesModal\(groundingMetadata\)[\s\S]*extractGroundingWebChunks\(groundingMetadata\)/);
});

test("M-2: wrapProvider enforces store: false on OpenAI Responses API calls and rejects store: true", async (t) => {
  const seenParams = [];
  configureProviderPolicy({ assertEnabled: async () => {}, reserveProvider: async () => async () => {} });
  t.after(() => configureProviderPolicy(undefined));

  const client = wrapProvider({
    responses: {
      async create(params) {
        seenParams.push(params);
        return { status: "completed", output: [] };
      },
    },
  }, "openai");

  const ctx = { ownerId: "user-1", route: "/api/ask" };
  await executionContext.run(ctx, () => client.responses.create({ model: "gpt-6.1-sol", input: "hi" }));
  assert.equal(seenParams[0].store, false, "Missing store parameter must default to false");

  await assert.rejects(
    executionContext.run(ctx, () => client.responses.create({ model: "gpt-6.1-sol", input: "hi", store: true })),
    { code: "PROVIDER_STORE_FORBIDDEN" },
  );
});

test("M-3: Production security config fails closed on K_SERVICE, short secrets, and non-loopback plain redis://", async () => {
  const valid = {
    NODE_ENV: "production",
    SESSION_SECRET: "s".repeat(32),
    AUTH_SECRET: "a".repeat(32),
    REDIS_URL: "rediss://redis.internal.example.com:6379",
    APP_URL: "https://helmeros.com",
  };
  assert.doesNotThrow(() => validateSecurityConfig(valid));

  // K_SERVICE without NODE_ENV=production must still enforce production secrets
  assert.throws(
    () => validateSecurityConfig({ NODE_ENV: "development", K_SERVICE: "helmer-cloud-run" }),
    /requires configured secrets/i,
  );
  await assert.rejects(
    ensureStartupRedisConnection(null, { NODE_ENV: "development", K_SERVICE: "helmer-cloud-run" }),
    /Redis client is required/i,
  );

  // Short secrets rejected
  assert.throws(
    () => validateSecurityConfig({ ...valid, SESSION_SECRET: "short-secret" }),
    /at least 32 characters/i,
  );
  assert.throws(
    () => validateSecurityConfig({ ...valid, AUTH_SECRET: "short-secret" }),
    /at least 32 characters/i,
  );

  // Non-loopback plaintext redis:// rejected in production
  assert.throws(
    () => validateSecurityConfig({ ...valid, REDIS_URL: "redis://redis.internal.example.com:6379" }),
    /rediss:\/\//i,
  );
  // Explicit private VPC override allowed
  assert.doesNotThrow(() =>
    validateSecurityConfig({ ...valid, REDIS_URL: "redis://redis.internal.example.com:6379", REDIS_ALLOW_INSECURE_PRIVATE_NETWORK: "true" }),
  );
});

test("M-4: ask-responses.js buffers chunks once web_search starts until sanitizeGroundedInlineLinks runs", async () => {
  const src = await fs.readFile(path.join(process.cwd(), "src/services/ai/ask-responses.js"), "utf8");
  assert.match(src, /if\s*\(!mustVerify\s*&&\s*searchStartedAt\s*===\s*null\)\s*await\s+onChunk\?\.\(chunk\)/);
  assert.match(src, /if\s*\(mustVerify\s*\|\|\s*searchStartedAt\s*!==\s*null\)\s*await\s+onChunk\?\.\(text,\s*evidence\.metadata\)/);
});

test("M-5: AiPolicy enforces IP-scoped guest execution lock even when guest cookies rotate", async () => {
  const kv = new Map();
  const fakeRedis = {
    isReady: true,
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async set(k, v, opts) {
      if (opts?.NX && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    async eval(script, { keys = [], arguments: args = [] } = {}) {
      if (script.includes("zremrangebyscore")) return 0; // reserveMinuteRate -> allowed
      if (script.includes("redis.call('del', KEYS[1])")) {
        if (kv.get(keys[0]) === args[0]) { kv.delete(keys[0]); return 1; }
        return 0;
      }
      if (script.includes("redis.call('set',KEYS[1],ARGV[2]")) {
        if (kv.get(keys[0]) !== args[0]) return 0;
        kv.set(keys[0], args[1]);
        return 1;
      }
      return 1;
    },
  };

  const policy = new AiPolicy({ redis: fakeRedis, allowParallelAskChats: false, guestAskQuotaEnabled: false });
  const mw = policy.middleware();
  const makeReqRes = (ownerId, idemKey) => {
    const req = {
      method: "POST",
      path: "/api/strategy/generate",
      ip: "203.0.113.55",
      ownerId,
      user: null,
      body: { brief: "Test brief" },
      headers: { "idempotency-key": idemKey },
      securityContext: { ownerId, assertAuthorized: async () => {} },
      get(name) { return this.headers[name.toLowerCase()]; },
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      destroyed: false,
      writableEnded: false,
      listeners: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; this.writableEnded = true; return this; },
      once(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      emit(ev) { for (const fn of this.listeners[ev] || []) fn(); },
    };
    return { req, res };
  };

  const first = makeReqRes(`guest_${randomUUID()}`, "guest-idem-key-00001");
  let firstNext = false;
  await mw(first.req, first.res, () => { firstNext = true; });
  assert.equal(firstNext, true);

  // Second request from SAME IP with a BRAND-NEW guest cookie must be rejected with 429 EXECUTION_BUSY
  const second = makeReqRes(`guest_${randomUUID()}`, "guest-idem-key-00002");
  let secondNext = false;
  await mw(second.req, second.res, () => { secondNext = true; });
  assert.equal(secondNext, false);
  assert.equal(second.res.statusCode, 429);
  assert.equal(second.res.body?.code, "EXECUTION_BUSY");

  // Finish first request -> releases guest IP lock
  first.res.emit("finish");
  await new Promise((r) => setTimeout(r, 20));
});

test("L-4, L-6, L-7, L-8 & L-11: Onboarding sensitive guard, Split View DELETE empty body, Research artifact provenance, log hygiene, and URL credentials", async () => {
  // L-4: OnboardingSchema blocks phone numbers / passwords
  const sensitiveOnboarding = OnboardingSchema.safeParse({ role: "Founder", goal: "Call me at +994 50 123 45 67" });
  assert.equal(sensitiveOnboarding.success, false);

  // L-6: DELETE /api/split-view/link rejects non-empty body
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.user = { id: randomUUID(), status: "active", emailVerifiedAt: "verified" };
    req.auth = { user: req.user, sessionId: randomUUID() };
    req.ownerId = req.user.id;
    next();
  });
  app.use("/api/split-view", createSplitViewRouter({ enabled: true, async unlink() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/split-view/link/${randomUUID()}/${randomUUID()}/1`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unexpected: true }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "VALIDATION_ERROR");
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }

  // L-7: research-artifact-builder persists grounded provenance flags
  const builderSrc = await fs.readFile(path.join(process.cwd(), "src/services/artifacts/research-artifact-builder.js"), "utf8");
  assert.match(builderSrc, /groundingActive:\s*true/);
  assert.match(builderSrc, /searchGrounded:\s*true/);
  assert.match(builderSrc, /intent:\s*"web_research"/);

  // L-8: Repository logs use tenantKey instead of raw ownerId
  for (const rel of [
    "src/repositories/file-chat-repository.js",
    "src/repositories/file-planner-repository.js",
    "src/repositories/file-strategy-repository.js",
  ]) {
    const src = await fs.readFile(path.join(process.cwd(), rel), "utf8");
    assert.doesNotMatch(src, /Redis .* write error \(\$\{ownerId\}\)/);
  }

  // L-11: normalizeStructuredOutput strips searchEntryPoint and rejects embedded URL credentials
  const normalized = normalizeStructuredOutput({
    title: "Test Strategy",
    executiveSummary: "Summary",
    sections: [{ id: "sec_1", title: "Market", content: "Content" }],
    orchestration: {
      models: ["gemini-4-hydrogen"],
      searchGrounded: true,
      sources: [
        { title: "Good", url: "https://example.com/report" },
        { title: "Creds", url: "https://user:pass@example.com/leak" },
      ],
      searchEntryPoint: { renderedContent: "<script>alert(1)</script>" },
    },
  }, "helmer_strategy");
  assert.equal(normalized.orchestration.searchEntryPoint, undefined);
  assert.equal(normalized.orchestration.sources.length, 1);
  assert.equal(normalized.orchestration.sources[0].url, "https://example.com/report");
});
