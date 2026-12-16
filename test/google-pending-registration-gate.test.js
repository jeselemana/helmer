import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import express from "express";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { hashPassword } from "../src/auth/password.js";
import { PendingRegistrationConfirmSchema, SignupSchema } from "../src/auth/validation.js";
import {
  PENDING_REGISTRATION_PATH,
  createIdentityMiddleware,
  enforcePendingRegistrationGate,
  pendingRegistrationStoreKey,
  requireAuth,
  signPendingRegistrationToken,
  verifyPendingRegistrationCookie,
} from "../src/http/auth-middleware.js";
import { authErrorHandler, createAuthRouter } from "../src/http/auth-router.js";
import { guestSession } from "../src/http/session.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { TRANSLATIONS } from "../public/i18n.js";

function extractCookies(response) {
  const raw = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")].filter(Boolean);
  return raw.filter(Boolean);
}

function cookieHeaderFrom(response) {
  return extractCookies(response)
    .map((c) => c.split(";")[0])
    .join("; ");
}

function findCookie(response, prefix) {
  return extractCookies(response)
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith(prefix));
}

async function createPendingGateTestServer(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-pending-gate-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const users = new FileUserRepository(path.join(directory, "users.json"), null, { cloud: false });
  const store = new FileAuthStore(path.join(directory, "auth-store.json"), null, { cloud: false });
  await users.ensure();

  const originalClientId = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "pending-gate-client.apps.googleusercontent.com";
  t.after(() => {
    if (originalClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = originalClientId;
  });

  let mockIdTokenPayload = null;
  let lastAuthOpts = null;
  const verificationCodes = new Map();

  const mockGoogleClient = {
    generateAuthUrl(opts) {
      lastAuthOpts = opts;
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      for (const [k, v] of Object.entries(opts)) {
        if (v !== undefined) url.searchParams.set(k, Array.isArray(v) ? v.join(" ") : String(v));
      }
      return url.toString();
    },
    async getToken() {
      return { tokens: { id_token: "mock.google.id_token" } };
    },
    async verifyIdToken({ idToken, audience }) {
      assert.equal(audience, "pending-gate-client.apps.googleusercontent.com");
      if (idToken !== "mock.google.id_token") throw new Error("Invalid token");
      return {
        getPayload: () => ({
          iss: "https://accounts.google.com",
          aud: "pending-gate-client.apps.googleusercontent.com",
          exp: Math.floor(Date.now() / 1000) + 3600,
          email_verified: true,
          ...mockIdTokenPayload,
        }),
      };
    },
  };

  const app = express();
  app.use(guestSession);
  app.use(express.json());
  app.use(createIdentityMiddleware({ authStore: store, userRepository: users }));
  app.use(enforcePendingRegistrationGate);
  app.use("/api/auth", createAuthRouter({
    userRepository: users,
    authStore: store,
    emailService: {
      sendPasswordResetEmail: async () => {},
      sendEmailVerificationCode: async ({ email, code }) => verificationCodes.set(email, code),
    },
    strategyRepository: { claimOwner: async () => 0 },
    appUrl: "http://localhost:8080",
    googleClient: mockGoogleClient,
  }));

  // Protected API routes and SPA page routes mirroring server.js
  app.get("/api/strategy", (req, res) => res.json({ strategies: [], ownerId: req.ownerId }));
  app.post("/api/ask", (req, res) => res.json({ ok: true }));
  app.get("/api/planner", requireAuth, (req, res) => res.json({ tasks: [], userId: req.user.id }));
  app.get("/admin/api/telemetry", requireAuth, (req, res) => res.json({ ok: true }));
  app.get("/workspace", (_req, res) => res.status(200).type("html").send("<html>workspace</html>"));
  app.get("/complete-registration", (_req, res) => res.status(200).type("html").send("<html>complete-registration</html>"));
  app.get("/terms", (_req, res) => res.status(200).type("html").send("<html>terms</html>"));
  app.get("/privacy", (_req, res) => res.status(200).type("html").send("<html>privacy</html>"));
  app.get("/signup", (_req, res) => res.status(200).type("html").send("<html>signup</html>"));
  app.get("/login", (_req, res) => res.status(200).type("html").send("<html>login</html>"));
  app.use(authErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function startGoogleGis(profile, { intent = "signup", existingCookie = "", registrationConsent = undefined, returnTo = undefined } = {}) {
    const nonceRes = await fetch(`${base}/api/auth/google/nonce`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(existingCookie ? { Cookie: existingCookie } : {}) },
      body: "{}",
    });
    assert.equal(nonceRes.status, 200);
    const guestCookies = cookieHeaderFrom(nonceRes);
    const combinedCookie = [existingCookie, guestCookies].filter(Boolean).join("; ");
    const { nonce } = await nonceRes.json();
    mockIdTokenPayload = { ...profile, nonce };
    const res = await fetch(`${base}/api/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: combinedCookie },
      body: JSON.stringify({
        credential: "mock.google.id_token",
        nonce,
        ...(intent !== undefined ? { intent } : {}),
        ...(registrationConsent !== undefined ? { registrationConsent } : {}),
        ...(returnTo !== undefined ? { returnTo } : {}),
      }),
    });
    return { res, guestCookie: combinedCookie };
  }

  return {
    base,
    users,
    store,
    verificationCodes,
    setMockProfile: (p) => { mockIdTokenPayload = p; },
    getLastAuthOpts: () => lastAuthOpts,
    startGoogleGis,
  };
}

test("1. New Google signup (GIS & PKCE) does not create account immediately and issues signed pending_registration Hard Gate", async (t) => {
  const { base, users, startGoogleGis, setMockProfile, getLastAuthOpts } = await createPendingGateTestServer(t);

  // 1a. GIS signup without pre-OAuth checkbox -> 202 pending_registration, zero user created
  const { res: gisRes } = await startGoogleGis({
    sub: "google_new_gis_001",
    email: "new.gis@gmail.com",
    name: "New GIS User",
  }, { intent: "signup", returnTo: "/workspace?mode=ask" });

  assert.equal(gisRes.status, 202);
  const gisBody = await gisRes.json();
  assert.equal(gisBody.pendingRegistration, true);
  assert.equal(gisBody.code, "PENDING_REGISTRATION_REQUIRED");
  assert.equal(gisBody.redirectTo, PENDING_REGISTRATION_PATH);
  assert.equal(gisBody.email, "new.gis@gmail.com");
  assert.equal(gisBody.fullName, "New GIS User");
  assert.equal(gisBody.returnTo, "/workspace?mode=ask");
  assert.equal(await users.findByGoogleSub("google_new_gis_001"), null, "User must NOT exist in DB before confirmation");
  assert.equal((await users.readStore()).users.length, 0);

  const rawPendingHeaders = extractCookies(gisRes);
  const pendingSetCookie = rawPendingHeaders.find((c) => c.startsWith("helmer_pending_registration="));
  assert.ok(pendingSetCookie, "Must set helmer_pending_registration cookie");
  assert.match(pendingSetCookie, /HttpOnly/i);
  assert.match(pendingSetCookie, /SameSite=Lax/i);
  assert.equal(findCookie(gisRes, "helmer_session="), undefined, "Must NOT set helmer_session before confirmation");

  // 1b. Attempting to bypass Hard Gate by sending registrationConsent on initial POST /api/auth/google STILL forces pending_registration
  const { res: bypassAttempt } = await startGoogleGis({
    sub: "google_bypass_002",
    email: "bypass@gmail.com",
    name: "Bypass Attempt",
  }, {
    intent: "signup",
    registrationConsent: { ageConfirmed: true, legalRevision: LEGAL_REVISION },
  });
  assert.equal(bypassAttempt.status, 202);
  assert.equal((await bypassAttempt.json()).code, "PENDING_REGISTRATION_REQUIRED");
  assert.equal(await users.findByGoogleSub("google_bypass_002"), null, "Hard Gate must ignore pre-OAuth consent and never create user early");

  // 1c. PKCE redirect flow -> 302 redirect to /complete-registration, zero user created
  const initRes = await fetch(`${base}/api/auth/google/authorize?intent=signup&returnTo=%2Fworkspace`, { redirect: "manual" });
  assert.equal(initRes.status, 302);
  const initCookies = cookieHeaderFrom(initRes);
  const authUrl = new URL(initRes.headers.get("location"));
  const state = authUrl.searchParams.get("state");
  setMockProfile({
    sub: "google_new_pkce_003",
    email: "new.pkce@gmail.com",
    name: "New PKCE User",
    nonce: getLastAuthOpts().nonce,
  });
  const cbRes = await fetch(`${base}/api/auth/google/callback?code=valid_code&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: { Cookie: initCookies },
  });
  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.headers.get("location"), "/complete-registration");
  assert.ok(findCookie(cbRes, "helmer_pending_registration="));
  assert.equal(findCookie(cbRes, "helmer_session="), undefined);
  assert.equal(await users.findByGoogleSub("google_new_pkce_003"), null);
});

test("2. Server-side Hard Gate blocks /workspace and protected APIs while pending_registration is active", async (t) => {
  const { base, startGoogleGis } = await createPendingGateTestServer(t);

  const { res: gisRes, guestCookie } = await startGoogleGis({
    sub: "google_gate_001",
    email: "gate.user@gmail.com",
    name: "Gate User",
  });
  assert.equal(gisRes.status, 202);
  const pendingCookie = findCookie(gisRes, "helmer_pending_registration=");
  assert.ok(pendingCookie);

  // Test both with ONLY pendingCookie and with guestCookie + pendingCookie
  for (const cookieHeader of [pendingCookie, `${guestCookie}; ${pendingCookie}`]) {
    // Direct /workspace access -> 302 redirect to /complete-registration
    const wsRes = await fetch(`${base}/workspace`, {
      redirect: "manual",
      headers: { Cookie: cookieHeader },
    });
    assert.equal(wsRes.status, 302, "/workspace must redirect to confirmation gate");
    assert.equal(wsRes.headers.get("location"), "/complete-registration");

    // Protected APIs -> 403 PENDING_REGISTRATION_REQUIRED with redirectTo
    for (const [method, endpoint] of [
      ["GET", "/api/auth/me"],
      ["GET", "/api/auth/profile"],
      ["GET", "/api/strategy"],
      ["POST", "/api/ask"],
      ["GET", "/api/planner"],
      ["GET", "/admin/api/telemetry"],
    ]) {
      const apiRes = await fetch(`${base}${endpoint}`, {
        method,
        headers: {
          Cookie: cookieHeader,
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      assert.equal(apiRes.status, 403, `${method} ${endpoint} must be blocked while pending`);
      const body = await apiRes.json();
      assert.equal(body.code, "PENDING_REGISTRATION_REQUIRED");
      assert.equal(body.redirectTo, "/complete-registration");
    }
  }

  // Exempt confirmation & legal pages remain accessible
  for (const allowedPath of ["/complete-registration", "/terms", "/privacy", "/signup", "/login"]) {
    const res = await fetch(`${base}${allowedPath}`, {
      redirect: "manual",
      headers: { Cookie: pendingCookie },
    });
    assert.equal(res.status, 200, `${allowedPath} must remain accessible during pending registration`);
  }

  // Inspecting pending registration returns safe metadata
  const inspectRes = await fetch(`${base}/api/auth/pending-registration`, {
    headers: { Cookie: pendingCookie },
  });
  assert.equal(inspectRes.status, 200);
  const inspectBody = await inspectRes.json();
  assert.equal(inspectBody.pending, true);
  assert.equal(inspectBody.provider, "google");
  assert.equal(inspectBody.email, "gate.user@gmail.com");
  assert.equal(inspectBody.fullName, "Gate User");
  assert.equal(inspectBody.legalRevision, LEGAL_REVISION);
  assert.equal("googleSub" in inspectBody, false, "Internal googleSub must not be exposed");

  // Tampered HMAC signature on pending cookie is rejected and cleared
  const forgedCookie = `helmer_pending_registration=${"a".repeat(43)}.${"b".repeat(43)}`;
  assert.equal(verifyPendingRegistrationCookie(`${"a".repeat(43)}.${"b".repeat(43)}`), null);
  const forgedInspect = await fetch(`${base}/api/auth/pending-registration`, {
    headers: { Cookie: forgedCookie },
  });
  assert.equal(forgedInspect.status, 401);
  assert.equal((await forgedInspect.json()).code, "PENDING_REGISTRATION_EXPIRED");
  assert.ok(extractCookies(forgedInspect).some((c) => c.startsWith("helmer_pending_registration=;") && /Max-Age=0/i.test(c)));
});

test("3. Confirming on confirmation screen atomically creates user, records legal consent metadata, and opens active session", async (t) => {
  const { base, users, startGoogleGis } = await createPendingGateTestServer(t);

  // Schema strictness check
  assert.equal(PendingRegistrationConfirmSchema.safeParse({ ageConfirmed: true, legalRevision: LEGAL_REVISION }).success, true);
  assert.equal(PendingRegistrationConfirmSchema.safeParse({ ageConfirmed: false, legalRevision: LEGAL_REVISION }).success, false);
  assert.equal(PendingRegistrationConfirmSchema.safeParse({ ageConfirmed: true, legalRevision: "old-rev" }).success, false);
  assert.equal(PendingRegistrationConfirmSchema.safeParse({ ageConfirmed: true, legalRevision: LEGAL_REVISION, role: "admin" }).success, false);

  const { res: gisRes, guestCookie } = await startGoogleGis({
    sub: "google_confirm_001",
    email: "confirm.user@gmail.com",
    name: "Confirmed Leader",
  }, { intent: "signup", returnTo: "/workspace?mode=build" });
  assert.equal(gisRes.status, 202);
  const pendingCookie = findCookie(gisRes, "helmer_pending_registration=");
  const cookies = `${guestCookie}; ${pendingCookie}`;

  // Reject invalid confirmation payload WITHOUT destroying the pending session
  const badConfirm = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ ageConfirmed: false, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(badConfirm.status, 400);
  assert.equal(await users.findByGoogleSub("google_confirm_001"), null);

  // Valid confirmation -> creates account atomically and opens active session
  const confirmRes = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(confirmRes.status, 200);
  const confirmBody = await confirmRes.json();
  assert.equal(confirmBody.user.email, "confirm.user@gmail.com");
  assert.equal(confirmBody.user.fullName, "Confirmed Leader");
  assert.equal(confirmBody.user.hasGoogleAuth, true);
  assert.equal(confirmBody.user.emailVerified, true);
  assert.equal(confirmBody.returnTo, "/workspace?mode=build");

  const sessionCookie = findCookie(confirmRes, "helmer_session=");
  assert.ok(sessionCookie, "Confirm must issue active helmer_session cookie");
  assert.ok(
    extractCookies(confirmRes).some((c) => c.startsWith("helmer_pending_registration=;") && /Max-Age=0/i.test(c)),
    "Confirm must clear helmer_pending_registration cookie",
  );

  // Verify persisted legal consent metadata
  const stored = await users.findByGoogleSub("google_confirm_001");
  assert.ok(stored);
  assert.equal(stored.registrationAcceptance.ageConfirmed, true);
  assert.equal(stored.registrationAcceptance.termsVersion, LEGAL_REVISION);
  assert.equal(stored.registrationAcceptance.privacyVersion, LEGAL_REVISION);
  assert.equal(stored.registrationAcceptance.method, "google-gis");
  assert.ok(Number.isFinite(Date.parse(stored.registrationAcceptance.confirmedAt)));

  // Active session can now access /workspace and protected APIs
  const wsAfter = await fetch(`${base}/workspace`, { redirect: "manual", headers: { Cookie: sessionCookie } });
  assert.equal(wsAfter.status, 200);
  const plannerAfter = await fetch(`${base}/api/planner`, { headers: { Cookie: sessionCookie } });
  assert.equal(plannerAfter.status, 200);

  // Replay of consumed pending_registration cookie fails cleanly and creates no duplicate account
  const replayRes = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(replayRes.status, 401);
  assert.equal((await replayRes.json()).code, "PENDING_REGISTRATION_EXPIRED");
  assert.equal((await users.readStore()).users.length, 1);
});

test("4. Cancel or expiry resets pending_registration, leaves zero account in DB, and allows clean retry", async (t) => {
  const { base, users, store, startGoogleGis } = await createPendingGateTestServer(t);

  // 4a. Explicit Cancel flow
  const { res: firstAttempt, guestCookie } = await startGoogleGis({
    sub: "google_cancel_retry_001",
    email: "retry.user@gmail.com",
    name: "Retry User",
  });
  assert.equal(firstAttempt.status, 202);
  const pendingCookie1 = findCookie(firstAttempt, "helmer_pending_registration=");
  assert.ok(pendingCookie1);
  assert.equal(await users.findByGoogleSub("google_cancel_retry_001"), null);

  const cancelRes = await fetch(`${base}/api/auth/pending-registration/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `${guestCookie}; ${pendingCookie1}` },
    body: "{}",
  });
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).ok, true);
  assert.ok(extractCookies(cancelRes).some((c) => c.startsWith("helmer_pending_registration=;") && /Max-Age=0/i.test(c)));
  assert.equal(await users.findByGoogleSub("google_cancel_retry_001"), null, "No partial user may exist after cancel");

  // Old pending cookie is now dead on server
  const staleConfirm = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `${guestCookie}; ${pendingCookie1}` },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(staleConfirm.status, 401);
  assert.equal((await staleConfirm.json()).code, "PENDING_REGISTRATION_EXPIRED");

  // 4b. Abandon / Expiry simulation (TTL expired)
  const expiredTokenId = "x".repeat(43);
  await store.createResetToken(pendingRegistrationStoreKey(expiredTokenId), "pending_registration", -1, {
    purpose: "pending_registration",
    provider: "google",
    method: "google-gis",
    googleSub: "google_expired_002",
    email: "expired@gmail.com",
    fullName: "Expired User",
    googleOwnsEmail: true,
    returnTo: "/workspace",
  });
  const expiredCookie = `helmer_pending_registration=${encodeURIComponent(signPendingRegistrationToken(expiredTokenId))}`;
  const expiredCheck = await fetch(`${base}/api/auth/pending-registration`, {
    headers: { Cookie: expiredCookie },
  });
  assert.equal(expiredCheck.status, 401);
  assert.equal((await expiredCheck.json()).code, "PENDING_REGISTRATION_EXPIRED");
  assert.ok(extractCookies(expiredCheck).some((c) => c.startsWith("helmer_pending_registration=;") && /Max-Age=0/i.test(c)));
  assert.equal(await users.findByGoogleSub("google_expired_002"), null);

  // 4c. Subsequent retry with the exact same Google account succeeds cleanly (no blocklist)
  const { res: retryAttempt, guestCookie: retryGuestCookie } = await startGoogleGis({
    sub: "google_cancel_retry_001",
    email: "retry.user@gmail.com",
    name: "Retry User",
  }, { existingCookie: guestCookie });
  assert.equal(retryAttempt.status, 202);
  const pendingCookie2 = findCookie(retryAttempt, "helmer_pending_registration=");
  assert.ok(pendingCookie2);

  const retryConfirm = await fetch(`${base}/api/auth/pending-registration/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `${retryGuestCookie}; ${pendingCookie2}` },
    body: JSON.stringify({ ageConfirmed: true, legalRevision: LEGAL_REVISION }),
  });
  assert.equal(retryConfirm.status, 200);
  const created = await retryConfirm.json();
  assert.equal(created.user.email, "retry.user@gmail.com");
  assert.ok(await users.findByGoogleSub("google_cancel_retry_001"));
});

test("5. Existing Google users sign in directly without hitting pending_registration; account takeover guards remain intact", async (t) => {
  const { base, users, startGoogleGis, setMockProfile, getLastAuthOpts } = await createPendingGateTestServer(t);

  // Create an already-registered Google user
  const existingUser = await users.create({
    fullName: "Existing Google User",
    email: "existing.google@gmail.com",
    passwordHash: await hashPassword("ExistingPass123!"),
    emailVerifiedAt: new Date().toISOString(),
    googleSub: "google_existing_sub_999",
    googleEmail: "existing.google@gmail.com",
  }, { googleUsernameBase: "existing.google" });

  // 5a. Existing Google user via GIS -> 200 direct login, no pending_registration cookie
  const { res: gisLogin } = await startGoogleGis({
    sub: "google_existing_sub_999",
    email: "existing.google@gmail.com",
    name: "Existing Google User",
  }, { intent: "signup" });
  assert.equal(gisLogin.status, 200);
  const gisBody = await gisLogin.json();
  assert.equal(gisBody.user.id, existingUser.id);
  assert.ok(findCookie(gisLogin, "helmer_session="));
  assert.equal(findCookie(gisLogin, "helmer_pending_registration="), undefined);

  // 5b. Existing Google user via PKCE -> 302 directly to returnTo (/workspace), NOT /complete-registration
  const initRes = await fetch(`${base}/api/auth/google/authorize?returnTo=%2Fworkspace`, { redirect: "manual" });
  const initCookies = cookieHeaderFrom(initRes);
  const state = new URL(initRes.headers.get("location")).searchParams.get("state");
  setMockProfile({
    sub: "google_existing_sub_999",
    email: "existing.google@gmail.com",
    name: "Existing Google User",
    nonce: getLastAuthOpts().nonce,
  });
  const pkceCb = await fetch(`${base}/api/auth/google/callback?code=valid_code&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: { Cookie: initCookies },
  });
  assert.equal(pkceCb.status, 302);
  assert.equal(pkceCb.headers.get("location"), "/workspace");
  assert.ok(findCookie(pkceCb, "helmer_session="));
  assert.equal(findCookie(pkceCb, "helmer_pending_registration="), undefined);

  // 5c. Account takeover defense: existing email-only user cannot be auto-linked or enter pending_registration
  await users.create({
    fullName: "Password Only User",
    username: "pw_only_user",
    email: "pw.only@gmail.com",
    passwordHash: await hashPassword("StrongPassword99!"),
    emailVerifiedAt: new Date().toISOString(),
  });
  const { res: takeoverAttempt } = await startGoogleGis({
    sub: "google_attacker_sub",
    email: "pw.only@gmail.com",
    name: "Attacker",
  }, { intent: "signup" });
  assert.equal(takeoverAttempt.status, 409);
  assert.equal((await takeoverAttempt.json()).code, "GOOGLE_ACCOUNT_LINK_REQUIRED");
  assert.equal(findCookie(takeoverAttempt, "helmer_pending_registration="), undefined);
});

test("6. Internal (email/password) signup still requires age/legal checkbox, while Google signup UI is decoupled and uses Helmer 5.1 Pure design system", async (t) => {
  const { base, users } = await createPendingGateTestServer(t);

  // 6a. Backend internal signup requires ageConfirmed: true and current legalRevision
  assert.equal(SignupSchema.safeParse({
    fullName: "Internal User",
    username: "internal_user",
    email: "internal@example.com",
    password: "StrongPassword1",
    ageConfirmed: false,
    legalRevision: LEGAL_REVISION,
  }).success, false);

  const missingCheckboxRes = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Internal User",
      username: "internal_user",
      email: "internal@example.com",
      password: "StrongPassword1",
    }),
  });
  assert.equal(missingCheckboxRes.status, 400);
  assert.equal(await users.findByEmail("internal@example.com"), null);

  const validSignupRes = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Internal User",
      username: "internal_user",
      email: "internal@example.com",
      password: "StrongPassword1",
      ageConfirmed: true,
      legalRevision: LEGAL_REVISION,
    }),
  });
  assert.equal(validSignupRes.status, 201);
  const createdInternal = await users.findByEmail("internal@example.com");
  assert.equal(createdInternal.registrationAcceptance.method, "credentials");
  assert.equal(createdInternal.registrationAcceptance.ageConfirmed, true);
  assert.equal(createdInternal.registrationAcceptance.termsVersion, LEGAL_REVISION);

  // 6b. Frontend source & Helmer 5.1 Pure design system checks
  const authJs = await fs.readFile(path.join(process.cwd(), "public/auth.js"), "utf8");
  const styleCss = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  // Signup checkbox is decoupled from Google button
  assert.ok(authJs.includes('socialAuthOptions({ intent: "signup" })'), "Google button on /signup must not depend on ageCheckbox");
  assert.ok(!authJs.includes("options.ageCheckbox?.checked"), "handleGoogleCredential must not send pre-OAuth ageCheckbox state");
  assert.ok(authJs.includes('"/complete-registration"'), "auth.js must register /complete-registration route");
  assert.ok(authJs.includes("function renderPendingRegistration("), "auth.js must implement renderPendingRegistration");
  assert.ok(authJs.includes("/api/auth/pending-registration/confirm"), "auth.js must call confirm endpoint");
  assert.ok(authJs.includes("/api/auth/pending-registration/cancel"), "auth.js must call cancel endpoint");

  // Translations exist in both AZ and EN with exact button labels
  assert.equal(TRANSLATIONS.az.auth.pendingRegistration.confirmBtn, "Təsdiqlə və davam et");
  assert.equal(TRANSLATIONS.az.auth.pendingRegistration.cancelBtn, "Ləğv et");
  assert.equal(TRANSLATIONS.en.auth.pendingRegistration.confirmBtn, "Confirm and continue");
  assert.equal(TRANSLATIONS.en.auth.pendingRegistration.cancelBtn, "Cancel");

  // Helmer 5.1 Pure CSS tokens are strictly used
  assert.ok(styleCss.includes(".auth-layout.auth-pure .auth-pending-account"));
  assert.ok(styleCss.includes(".auth-layout.auth-pure .auth-pending-consent"));
  assert.ok(styleCss.includes(".auth-layout.auth-pure .auth-pending-actions"));
  assert.ok(styleCss.includes(".auth-layout.auth-pure .auth-pending-status"));
});
