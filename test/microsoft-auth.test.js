import { LEGAL_REVISION } from "../public/legal-revision.js";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { JSDOM } from "jsdom";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { createMicrosoftOidc } from "../src/auth/microsoft-oidc.js";
import { hashOpaqueToken } from "../src/auth/password.js";
import { createIdentityMiddleware, requireAuth, SESSION_COOKIE } from "../src/http/auth-middleware.js";
import { authErrorHandler, computeCodeChallenge, createAuthRouter } from "../src/http/auth-router.js";
import { GUEST_COOKIE, guestSession } from "../src/http/session.js";
import { createAskExecutionGuard } from "../src/http/ask-execution-guard.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";

const APP = "https://app.example.com";
const MICROSOFT = "https://login.microsoftonline.com";
const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PERSONAL = "9188040d-6c67-4c5b-b112-36a304b66dad";
const FIRST_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SECOND_ORG = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const issuer = tenant => `${MICROSOFT}/${tenant}/v2.0`;
const templateIssuer = issuer("{tenantid}");
const env = {
  NODE_ENV: "production",
  MICROSOFT_CLIENT_ID: CLIENT,
  MICROSOFT_CLIENT_SECRET: "test-only-placeholder",
  MICROSOFT_REDIRECT_URI: `${APP}/api/auth/microsoft/callback`,
  MICROSOFT_TENANT_ID: "common",
};
const keypair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeypair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keypair.publicKey.export({ format: "jwk" }), kid: "fixture-kid", use: "sig", issuer: templateIssuer };

function token(nonce, tenantId, { claims = {}, header = {}, privateKey = keypair.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = {
    iss: issuer(tenantId), aud: CLIENT, exp: now + 300, iat: now - 5, nbf: now - 5,
    ver: "2.0", tid: tenantId, sub: "pairwise-fixture", name: "Fixture User", nonce, ...claims,
  };
  const signed = `${encode({ alg: "RS256", kid: jwk.kid, ...header })}.${encode(payload)}`;
  return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url")}`;
}

function provider({ tenant = "common", signingKey = jwk, discoveryOverride = {} } = {}) {
  const codes = new Map();
  const requests = [];
  const independence = tenant === "common" || tenant === "organizations";
  const oauth = `${MICROSOFT}/${tenant}/oauth2/v2.0`;
  const discovery = {
    issuer: independence ? templateIssuer : issuer(tenant === "consumers" ? PERSONAL : tenant),
    jwks_uri: `${MICROSOFT}/${tenant}/discovery/v2.0/keys`,
    authorization_endpoint: `${oauth}/authorize`,
    token_endpoint: `${oauth}/token`,
    ...discoveryOverride,
  };
  return {
    codes, requests,
    async fetcher(url, options) {
      requests.push(url);
      assert.equal(options.redirect, "error");
      if (url.endsWith("/.well-known/openid-configuration")) return Response.json(discovery);
      if (url === `${MICROSOFT}/${tenant}/discovery/v2.0/keys`) return Response.json({ keys: [signingKey] });
      assert.equal(url, `${oauth}/token`);
      assert.equal(options.method, "POST");
      assert.equal(options.body.get("grant_type"), "authorization_code");
      assert.equal(options.body.get("client_id"), CLIENT);
      assert.equal(options.body.get("redirect_uri"), env.MICROSOFT_REDIRECT_URI);
      assert.equal(options.body.get("client_secret"), env.MICROSOFT_CLIENT_SECRET);
      const code = options.body.get("code");
      const record = codes.get(code);
      codes.delete(code);
      assert.ok(record, "exchange must use an issued code only once");
      assert.equal(computeCodeChallenge(options.body.get("code_verifier")), record.challenge);
      return Response.json({ id_token: record.jwt, access_token: "discarded-access-token", refresh_token: "discarded-refresh-token" });
    },
  };
}

test("Microsoft discovery, signature, token claims and signing-key issuer are enforced", async () => {
  for (const [label, tenant, options, signingKey] of [
    ["expired", FIRST_ORG, { claims: { exp: 1 } }],
    ["future", FIRST_ORG, { claims: { iat: Math.floor(Date.now() / 1000) + 3600 } }],
    ["invalid tenant", FIRST_ORG, { claims: { tid: "organizations" } }],
    ["wrong issuer", FIRST_ORG, { claims: { iss: issuer(SECOND_ORG) } }],
    ["wrong audience", FIRST_ORG, { claims: { aud: SECOND_ORG } }],
    ["wrong authorized party", FIRST_ORG, { claims: { azp: SECOND_ORG } }],
    ["wrong nonce", FIRST_ORG, { claims: { nonce: "wrong" } }],
    ["wrong version", FIRST_ORG, { claims: { ver: "1.0" } }],
    ["missing subject", FIRST_ORG, { claims: { sub: undefined } }],
    ["wrong algorithm", FIRST_ORG, { header: { alg: "none" } }],
    ["foreign embedded key URL", FIRST_ORG, { header: { jku: "https://invalid.example/" } }],
    ["unknown key", FIRST_ORG, { header: { kid: "unknown" } }],
    ["wrong signature", FIRST_ORG, { privateKey: otherKeypair.privateKey }],
    ["key scoped to another tenant", FIRST_ORG, {}, { ...jwk, issuer: issuer(SECOND_ORG) }],
    ["organization key used by personal account", PERSONAL, {}, { ...jwk, issuer: issuer(FIRST_ORG) }],
  ]) {
    const upstream = provider({ signingKey });
    const client = createMicrosoftOidc({ env, appUrl: APP, fetcher: upstream.fetcher });
    upstream.codes.set(label, { jwt: token("expected", tenant, options), challenge: computeCodeChallenge("verifier") });
    await assert.rejects(client.exchangeAndVerify({
      code: label, codeVerifier: "verifier", nonceHash: hashOpaqueToken("expected"),
    }), undefined, label);
  }

  for (const [authority, tid, accepted] of [
    ["organizations", PERSONAL, false],
    ["consumers", PERSONAL, true],
    ["consumers", FIRST_ORG, false],
    [FIRST_ORG, SECOND_ORG, false],
    [FIRST_ORG, FIRST_ORG, true],
  ]) {
    const upstream = provider({ tenant: authority, signingKey: { ...jwk, issuer: issuer(tid) } });
    const client = createMicrosoftOidc({ env: { ...env, MICROSOFT_TENANT_ID: authority }, appUrl: APP, fetcher: upstream.fetcher });
    upstream.codes.set(authority, { jwt: token("expected", tid), challenge: computeCodeChallenge("verifier") });
    const result = client.exchangeAndVerify({ code: authority, codeVerifier: "verifier", nonceHash: hashOpaqueToken("expected") });
    if (accepted) assert.equal((await result).identity.tenantId, tid);
    else await assert.rejects(result);
  }

  const untrusted = provider({ discoveryOverride: { token_endpoint: "https://invalid.example/token" } });
  const client = createMicrosoftOidc({ env, appUrl: APP, fetcher: untrusted.fetcher });
  await assert.rejects(client.authorizationUrl({}));
  assert.equal(untrusted.requests.length, 1);
  assert.equal(createMicrosoftOidc({ env: { ...env, MICROSOFT_REDIRECT_URI: "https://invalid.example/api/auth/microsoft/callback" }, appUrl: APP }), null);
  assert.equal(createMicrosoftOidc({ env: { ...env, MICROSOFT_CLIENT_SECRET: "" }, appUrl: APP }), null);
});

test("development can use a loopback callback on the configured port with a public APP_URL", () => {
  const development = { ...env, NODE_ENV: "development", PORT: "5050" };
  const callback = "http://localhost:5050/api/auth/microsoft/callback";
  const configured = (overrides) => createMicrosoftOidc({
    env: { ...development, MICROSOFT_REDIRECT_URI: callback, ...overrides },
    appUrl: APP,
  });
  assert.ok(configured());
  assert.equal(configured({ NODE_ENV: "production" }), null);
  assert.equal(configured({ PORT: "5051" }), null);
  assert.equal(configured({ MICROSOFT_REDIRECT_URI: callback + "?unexpected=1" }), null);
  assert.equal(configured({ MICROSOFT_REDIRECT_URI: callback.replace("localhost", "external.example") }), null);
});

test("Microsoft JWKS refreshes on a new signing key and verifies its tenant binding", async t => {
  const signingKey = { ...jwk };
  const upstream = provider({ signingKey });
  const client = createMicrosoftOidc({ env, appUrl: APP, fetcher: upstream.fetcher });
  const proof = { codeVerifier: "verifier", nonceHash: hashOpaqueToken("expected") };
  const challenge = computeCodeChallenge("verifier");
  upstream.codes.set("first", { jwt: token("expected", FIRST_ORG), challenge });
  assert.equal((await client.exchangeAndVerify({ ...proof, code: "first" })).identity.tenantId, FIRST_ORG);
  const time = Date.now() + 61_000;
  t.mock.method(Date, "now", () => time);
  Object.assign(signingKey, otherKeypair.publicKey.export({ format: "jwk" }), { kid: "new-key", issuer: issuer(FIRST_ORG) });
  const options = { header: { kid: "new-key" }, privateKey: otherKeypair.privateKey };
  upstream.codes.set("rotated", { jwt: token("expected", FIRST_ORG, options), challenge });
  assert.equal((await client.exchangeAndVerify({ ...proof, code: "rotated" })).identity.tenantId, FIRST_ORG);
  upstream.codes.set("other-tenant", { jwt: token("expected", SECOND_ORG, options), challenge });
  await assert.rejects(client.exchangeAndVerify({ ...proof, code: "other-tenant" }));
  assert.equal(upstream.requests.filter(url => url.endsWith("/keys")).length, 2);
});

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-microsoft-auth-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const users = new FileUserRepository(path.join(directory, "users.json"), null, { cloud: false });
  const store = new FileAuthStore(path.join(directory, "sessions.json"), { cloud: false });
  const upstream = provider();
  const outbox = new Map();
  const claims = [];
  const oldGoogleClientId = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "google-test-client";
  t.after(() => {
    if (oldGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = oldGoogleClientId;
  });
  const app = express();
  app.use(express.json(), express.urlencoded({ extended: false }), guestSession, createIdentityMiddleware({ authStore: store, userRepository: users }));
  app.get("/api/auth/workspace-probe", requireAuth, (_req, res) => res.status(204).end());
  app.use("/api/auth", createAuthRouter({
    appUrl: APP, authStore: store, userRepository: users, microsoftEnv: env, microsoftFetcher: upstream.fetcher,
    emailService: { async sendEmailVerificationCode({ email, code }) { outbox.set(email, code); } },
    strategyRepository: { async claimOwner(guestId, userId) { claims.push({ guestId, userId }); } },
    googleClient: {
      async verifyIdToken({ idToken, audience }) {
        assert.equal(audience, "google-test-client");
        return { getPayload: () => ({
          sub: "google-sub", email: "google@example.com", email_verified: true, nonce: idToken,
          iss: "https://accounts.google.com", aud: audience,
        }) };
      },
    },
  }));
  app.use(authErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  function browser(jar = new Map()) {
    return {
      jar,
      callback(route) {
        return this.request("/microsoft/callback", new URL(route, APP).searchParams);
      },
      async request(route, payload, extraHeaders = {}) {
        const form = payload instanceof URLSearchParams;
        const response = await fetch(base + route, {
          redirect: "manual",
          headers: {
            "X-Forwarded-Proto": "https",
            Cookie: Array.from(jar, ([name, value]) => `${name}=${value}`).join("; "),
            ...(payload ? { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" } : {}),
            ...extraHeaders,
          },
          ...(payload ? { method: "POST", body: form ? payload.toString() : JSON.stringify(payload) } : {}),
        });
        for (const cookie of response.headers.getSetCookie()) {
          const [pair] = cookie.split(";");
          const equals = pair.indexOf("=");
          const name = pair.slice(0, equals);
          if (cookie.includes("Max-Age=0")) jar.delete(name);
          else jar.set(name, pair.slice(equals + 1));
        }
        return response;
      },
    };
  }
  async function begin(client, tid, code, returnTo = "/workspace", options = {}) {
    const params = new URLSearchParams({ returnTo });
    if (options.reauth) params.set("reauth", options.reauth);
    else if (options.confirm !== false) {
      params.set("ageConfirmed", "true");
      params.set("legalRevision", LEGAL_REVISION);
    }
    const start = await client.request(`/microsoft/authorize?${params}`);
    assert.equal(start.status, 302);
    assert.equal(start.headers.get("cache-control"), "no-store");
    assert.match(start.headers.getSetCookie().find(cookie => cookie.startsWith("__Host-helmer_microsoft_oauth=")), /Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure/);
    const auth = new URL(start.headers.get("location"));
    assert.equal(auth.origin, MICROSOFT);
    assert.equal(auth.pathname, "/common/oauth2/v2.0/authorize");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    assert.ok(auth.searchParams.get("scope").split(" ").includes("email"));
    assert.equal(auth.searchParams.get("response_mode"), "fragment");
    assert.equal(auth.searchParams.get("prompt"), options.reauth ? "login" : "select_account");
    assert.equal(auth.searchParams.get("max_age"), options.reauth ? "0" : null);
    assert.equal(auth.searchParams.get("redirect_uri"), env.MICROSOFT_REDIRECT_URI);
    assert.equal(auth.searchParams.has("client_secret"), false);
    upstream.codes.set(code, {
      jwt: token(auth.searchParams.get("nonce"), tid, options),
      challenge: auth.searchParams.get("code_challenge"),
    });
    return `/microsoft/callback?${new URLSearchParams({ state: auth.searchParams.get("state"), code })}`;
  }
  return { base, users, store, browser, begin, outbox, claims };
}

test("personal and organizational accounts enter the workspace directly and stay tenant scoped", async t => {
  const { users, store, browser, begin, outbox, claims } = await fixture(t);
  const deniedClient = browser();
  const denied = await begin(deniedClient, FIRST_ORG, "no-consent", "/workspace", { confirm: false });
  assert.match((await deniedClient.callback(denied)).headers.get("location"), /REGISTRATION_CONSENT_REQUIRED/);
  assert.equal(await users.findByMicrosoftIdentity({ tenantId: FIRST_ORG, subject: "pairwise-fixture" }), null);
  assert.equal((await deniedClient.request("/me")).status, 401);
  const ids = [];
  for (const tid of [PERSONAL, FIRST_ORG, SECOND_ORG]) {
    const client = browser();
    const callback = await begin(client, tid, `code-${tid}`, "//invalid.example/path");
    const response = await client.callback(callback);
    assert.equal(response.headers.get("location"), "/workspace");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await client.request("/workspace-probe")).status, 204);
    const { user } = await (await client.request("/me")).json();
    ids.push(user.id);
    assert.equal(user.emailVerified, false);
    assert.equal(user.email, null);
    assert.equal(user.microsoftProfileEmail, null);
    assert.match(user.username, /^fixture_user\d*$/);
    assert.equal(user.microsoftIdentity, undefined);
    const persisted = await users.findByMicrosoftIdentity({ tenantId: tid, subject: "pairwise-fixture" });
    assert.equal(persisted.id, user.id);
    assert.equal(persisted.registrationAcceptance.ageConfirmed, true);
    assert.equal(persisted.registrationAcceptance.termsVersion, LEGAL_REVISION);
    assert.equal(persisted.registrationAcceptance.privacyVersion, LEGAL_REVISION);
    assert.equal(persisted.registrationAcceptance.method, "microsoft");
    assert.equal(user.registrationAcceptance, undefined);
    assert.equal(claims.filter(claim => claim.userId === user.id).length, 1);

    const oldSession = client.jar.get(SESSION_COOKIE);
    const returning = await begin(client, tid, `return-${tid}`, "/workspace?mode=ask", { confirm: false, claims: { email: "untrusted@example.com" } });
    assert.equal((await client.callback(returning)).headers.get("location"), "/workspace?mode=ask");
    assert.notEqual(client.jar.get(SESSION_COOKIE), oldSession);
    assert.equal(await store.getSession(hashOpaqueToken(oldSession)), null);
    assert.equal((await (await client.request("/me")).json()).user.email, null);
    assert.equal((await client.request("/logout", {})).status, 204);
    assert.equal((await client.request("/me")).status, 401);
  }
  assert.equal(new Set(ids).size, 3);
  assert.equal(outbox.size, 0);
});

test("OAuth state is browser and provider bound, single use, and safe on cancellation", async t => {
  const { browser, begin, store } = await fixture(t);
  const client = browser();
  const config = await (await client.request("/config")).json();
  assert.equal(config.microsoftOAuthEnabled, true);
  assert.equal(config.googleOAuthEnabled, true);
  assert.equal(config.microsoftClientSecret, undefined);
  assert.equal((await client.request("/microsoft/authorize", undefined, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  const callback = await begin(client, FIRST_ORG, "good");
  const bridge = await client.request("/microsoft/callback");
  assert.equal(bridge.status, 200);
  assert.match(bridge.headers.get("content-security-policy"), /form-action 'self'/);
  assert.match(await bridge.text(), /microsoft-oauth-callback\.js/);
  assert.match((await client.request(callback)).headers.get("location"), /INVALID_MICROSOFT_STATE/);
  const original = new Map(client.jar);
  const oauthCookie = "__Host-helmer_microsoft_oauth";
  const differentGuest = browser();
  await differentGuest.request("/config");
  assert.notEqual(differentGuest.jar.get(GUEST_COOKIE), original.get(GUEST_COOKIE));
  differentGuest.jar.set(oauthCookie, original.get(oauthCookie));
  assert.match((await differentGuest.callback(callback)).headers.get("location"), /INVALID_MICROSOFT_STATE/);
  const googleCookie = browser(new Map([[GUEST_COOKIE, original.get(GUEST_COOKIE)], ["helmer_oauth_state", original.get(oauthCookie)]]));
  assert.match((await googleCookie.callback(callback)).headers.get("location"), /INVALID_MICROSOFT_STATE/);
  assert.match((await client.callback(callback + "&state=duplicate")).headers.get("location"), /INVALID_MICROSOFT_STATE/);
  const contenders = await Promise.all([client, browser(new Map(original))].map(b => b.callback(callback)));
  assert.equal(contenders.filter(response => response.headers.get("location") === "/workspace").length, 1);
  assert.equal(contenders.filter(response => response.headers.get("location").includes("INVALID_MICROSOFT_STATE")).length, 1);
  assert.match((await browser(original).callback(callback)).headers.get("location"), /INVALID_MICROSOFT_STATE/);

  const cancel = await begin(client, FIRST_ORG, "cancel");
  const recordState = new URL(cancel, APP).searchParams.get("state");
  const cancelled = await client.callback(`/microsoft/callback?${new URLSearchParams({ state: recordState, error: "access_denied", error_description: "provider-only-detail" })}`);
  assert.match(cancelled.headers.get("location"), /MICROSOFT_OAUTH_CANCELLED/);
  assert.doesNotMatch(await cancelled.text(), /provider-only-detail/);
  assert.match((await client.callback(cancel)).headers.get("location"), /INVALID_MICROSOFT_STATE/);

  const priorSession = client.jar.get(SESSION_COOKIE);
  const wrongToken = await begin(client, FIRST_ORG, "bad-issuer", "/workspace", { claims: { iss: issuer(SECOND_ORG) } });
  const bad = await client.callback(wrongToken);
  assert.match(bad.headers.get("location"), /MICROSOFT_OAUTH_FAILED/);
  assert.equal(client.jar.get(SESSION_COOKIE), priorSession);
  const persisted = JSON.stringify(await store.read());
  assert.doesNotMatch(persisted, /test-only-placeholder|discarded-access-token|discarded-refresh-token|provider-only-detail/);
});

test("Microsoft email claims cannot take over a Google account or mutate provider identity", async t => {
  const { users, browser, begin, outbox } = await fixture(t);
  const original = await users.create({
    fullName: "Existing Google User", username: "existing.google", email: "google@example.com",
    passwordHash: "unused-fixture", googleSub: "google-sub", emailVerifiedAt: new Date().toISOString(),
  });
  const client = browser();
  const callback = await begin(client, FIRST_ORG, "google-collision", "/workspace", {
    claims: { email: original.email, email_verified: true, preferred_username: original.email },
  });
  assert.equal((await client.callback(callback)).headers.get("location"), "/workspace");
  assert.equal(outbox.has(original.email), false);
  const { user: microsoftUser } = await (await client.request("/me")).json();
  assert.notEqual(microsoftUser.id, original.id);
  assert.equal(microsoftUser.email, null);
  assert.equal(microsoftUser.microsoftProfileEmail, original.email);
  assert.equal((await users.findByEmail(original.email)).id, original.id);

  const identity = { tenantId: FIRST_ORG, subject: "pairwise-fixture" };
  await users.update(original.id, { microsoftIdentity: identity });
  await users.update(original.id, { microsoftIdentity: identity }, { allowSystemFields: true });
  assert.equal((await users.findById(original.id)).microsoftIdentity, undefined);

  const google = browser();
  const nonce = (await (await google.request("/google/nonce", {})).json()).nonce;
  const response = await google.request("/google", { credential: nonce, nonce });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.id, original.id);

  const rows = ["one", "two"].map(label => users.create({
    fullName: label, username: label, email: `${label}@example.com`,
    passwordHash: "unused-fixture", microsoftIdentity: { ...identity, subject: "concurrent-fixture" },
  }, { allowSystemFields: true }));
  const outcomes = await Promise.allSettled(rows);
  assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
  assert.equal(outcomes.find(row => row.status === "rejected").reason.field, "microsoftIdentity");
  assert.equal((await users.findByGoogleSub("google-sub")).id, original.id);
});

test("Microsoft profile refresh repairs generated usernames and preserves account settings and email verification", async t => {
  const { base, users, browser, begin } = await fixture(t);
  const legacy = await users.create({
    fullName: "Saved Name", username: "ms_1234567890abcdef1234", email: null, passwordHash: null,
    microsoftIdentity: { tenantId: PERSONAL, subject: "pairwise-fixture" },
  }, { allowSystemFields: true });
  await users.create({ fullName: "Existing User", username: "preferred", email: "existing@example.com", passwordHash: "fixture" });
  const client = browser();
  const first = await begin(client, PERSONAL, "legacy-profile", "/workspace", {
    claims: { preferred_username: "Preferred@example.com", email: "Preferred@example.com" },
  });
  assert.equal((await client.callback(first)).headers.get("location"), "/workspace");
  let { user } = await (await client.request("/me")).json();
  assert.equal(user.id, legacy.id);
  assert.equal(user.fullName, "Saved Name");
  assert.equal(user.username, "preferred1");
  assert.equal(user.email, null);
  assert.equal(user.emailVerified, false);
  assert.equal(user.microsoftProfileEmail, "preferred@example.com");
  assert.equal(await users.findByEmail("preferred@example.com"), null);

  const changes = { fullName: "Updated Name", username: "chosen_name" };
  const patch = payload => fetch(base + "/account", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: `${SESSION_COOKIE}=${client.jar.get(SESSION_COOKIE)}` },
    body: JSON.stringify(payload),
  });
  assert.equal((await patch({ ...changes, microsoftProfileEmail: "forged@example.com" })).status, 400);
  assert.equal((await patch({ ...changes, email: "preferred@example.com" })).status, 403);
  assert.equal((await patch(changes)).status, 200);

  const returning = await begin(client, PERSONAL, "updated-profile", "/workspace", {
    claims: { preferred_username: "different", email: "updated@example.com" },
  });
  assert.equal((await client.callback(returning)).headers.get("location"), "/workspace");
  ({ user } = await (await client.request("/me")).json());
  assert.equal(user.id, legacy.id);
  assert.equal(user.username, "chosen_name");
  assert.equal(user.fullName, "Updated Name");
  assert.equal(user.microsoftProfileEmail, "updated@example.com");
});

test("Microsoft step-up binds fresh provider authentication to the same browser, tenant and subject", async t => {
  const { users, browser, begin, base, outbox } = await fixture(t);
  const client = browser();
  const login = await begin(client, FIRST_ORG, "step-up-login");
  assert.equal((await client.callback(login)).headers.get("location"), "/workspace");
  const priorSession = client.jar.get(SESSION_COOKIE);
  const challenge = "x".repeat(43);
  const props = { reauth: challenge, claims: { auth_time: Math.floor(Date.now() / 1000) } };
  const complete = () => client.request("/microsoft/reauth/complete", { challenge });
  for (const [id, tenant, claims, status] of [
    ["another-tenant", SECOND_ORG, props.claims, 403],
    ["another-subject", FIRST_ORG, { ...props.claims, sub: "different" }, 403],
    ["stale-auth", FIRST_ORG, { auth_time: props.claims.auth_time - 600 }, 302],
    ["missing-auth", FIRST_ORG, {}, 302],
  ]) {
    const callback = await begin(client, tenant, id, "/workspace", { reauth: challenge, claims });
    assert.equal((await client.callback(callback)).status, status);
    assert.equal((await complete()).status, 204);
    assert.equal(client.jar.get(SESSION_COOKIE), priorSession);
  }
  const fresh = await begin(client, FIRST_ORG, "fresh-auth", "/workspace", props);
  assert.equal((await client.callback(fresh)).status, 200);
  assert.equal((await client.callback(fresh)).status, 302);
  assert.equal(client.jar.get(SESSION_COOKIE), priorSession);
  assert.equal((await browser().request("/microsoft/reauth/complete", { challenge })).status, 401);
  assert.equal((await client.request("/microsoft/reauth/complete", { challenge: "z".repeat(43) })).status, 204);
  const { reauthToken } = await (await complete()).json();
  assert.equal((await complete()).status, 204);
  assert.match(reauthToken, /^[A-Za-z0-9_-]{43}$/);

  const email = "verified-contact@example.com";
  const profile = { fullName: "Fixture User", username: "fixture_user", email, reauthToken };
  const patch = () => fetch(base + "/account", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: `${SESSION_COOKIE}=${client.jar.get(SESSION_COOKIE)}` },
    body: JSON.stringify(profile),
  });
  assert.equal((await patch()).status, 200);
  assert.equal((await patch()).status, 403);
  const code = outbox.get(email);
  assert.match(code, /^\d{6}$/);
  assert.equal(await users.findByEmail(email), null);
  assert.equal((await browser().request("/email-verification/confirm", { email, code })).status, 400);
  assert.equal((await client.request("/email-verification/confirm", { email, code })).status, 200);
  assert.ok((await users.findByEmail(email)).emailVerifiedAt);

  const deletion = await begin(client, FIRST_ORG, "fresh-deletion", "/workspace", props);
  assert.equal((await client.callback(deletion)).status, 200);
  const deletionProof = await (await complete()).json();
  assert.equal((await client.request("/account/delete-request", deletionProof)).status, 200);
  assert.equal((await client.request("/me")).status, 401);
});

test("login and signup render the Microsoft action below Google only when enabled", async t => {
  const dom = new JSDOM('<main id="authRoot"></main><div id="appShell"></div>', {
    url: `${APP}/login?returnTo=%2Fworkspace%3Fmode%3Dask`,
  });
  const { window } = dom;
  t.after(() => window.close());
  for (const name of ["identifier", "username", "fullName"]) {
    Object.defineProperty(window.HTMLFormElement.prototype, name, {
      get() { return this.elements.namedItem(name); },
    });
  }
  window.localStorage.setItem("helmer_language", "en");
  let enabled = true;
  t.mock.method(globalThis, "fetch", async url => url === "/api/auth/config"
    ? Response.json({ microsoftOAuthEnabled: enabled })
    : Response.json({ code: "AUTH_REQUIRED" }, { status: 401 }));
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    localStorage: window.localStorage,
    CustomEvent: window.CustomEvent,
    requestAnimationFrame: () => {},
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const { setLanguage } = await import("../public/i18n.js");
  setLanguage("en");
  const { initializeAuthentication } = await import("../public/auth.js");
  await initializeAuthentication(() => {});
  await new Promise(resolve => setImmediate(resolve));
  function assertMicrosoftAction() {
    const button = document.querySelector(".microsoft-auth-button");
    assert.equal(button.hidden, false);
    assert.equal(button.previousElementSibling.className, "google-auth-wrapper");
    assert.equal(button.textContent, "Continue with Microsoft");
    const link = new URL(button.href);
    assert.equal(link.pathname, "/api/auth/microsoft/authorize");
    assert.equal(link.searchParams.get("returnTo"), "/workspace?mode=ask");
    assert.equal(link.searchParams.has("ageConfirmed"), false);
    const consent = document.querySelector('input[name="ageConfirmed"]');
    consent.click();
    const confirmed = new URL(button.href);
    assert.equal(confirmed.searchParams.get("ageConfirmed"), "true");
    assert.equal(confirmed.searchParams.get("legalRevision"), LEGAL_REVISION);
  }
  assertMicrosoftAction();
  document.querySelector('.auth-switch a[href="/signup"]').click();
  assert.equal(location.pathname, "/signup");
  await new Promise(resolve => setImmediate(resolve));
  assertMicrosoftAction();
  enabled = false;
  const disabled = await import("../public/auth.js?microsoft-disabled");
  await disabled.initializeAuthentication(() => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.querySelector(".microsoft-auth-button").hidden, true);
  await new Promise(resolve => setTimeout(resolve, 0));
});

test("Microsoft SSO accounts pass AiPolicy, Ask execution guard, and avoid per-request R2 sync storms while unverified email users stay blocked", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ms-ai-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new FileAuthStore(path.join(dir, "auth-store.json"));
  let cloudRecord = null;
  let cloudEtag = null;
  const users = new FileUserRepository(path.join(dir, "users.json"), null, {
    cloud: true,
    readCloud: async ({ clone = true } = {}) => ({
      record: cloudRecord ? (clone ? structuredClone(cloudRecord) : cloudRecord) : null,
      etag: cloudEtag,
      notFound: !cloudRecord,
      isCloud: true,
    }),
    writeCloud: async (record) => {
      cloudRecord = structuredClone(record);
      cloudEtag = `"etag-${Date.now()}"`;
      return true;
    },
  });
  await users.ensure();

  const msUser = await users.create({
    fullName: "MS Workspace User",
    username: "ms_workspace_user",
    email: null,
    passwordHash: null,
    microsoftIdentity: { tenantId: FIRST_ORG, subject: "ms-sub-1" },
  }, { allowSystemFields: true });

  const unverifiedEmailUser = await users.create({
    fullName: "Unverified Email User",
    username: "unverified_email_user",
    email: "pending@example.com",
    passwordHash: "unused-hash",
  });

  let syncCount = 0;
  const origSync = users.syncFromR2.bind(users);
  users.syncFromR2 = async (force) => {
    syncCount += 1;
    return origSync(force);
  };

  const msToken = "ms-session-token-12345678901234567890";
  const unverifiedToken = "unverified-session-token-1234567890";
  await store.createSession(hashOpaqueToken(msToken), msUser.id, 3600, {
    authVersion: msUser.authVersion || 1,
  });
  await store.createSession(hashOpaqueToken(unverifiedToken), unverifiedEmailUser.id, 3600, {
    authVersion: unverifiedEmailUser.authVersion || 1,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.securityContext = {}; next(); });
  app.use(guestSession);
  app.use(createIdentityMiddleware({ authStore: store, userRepository: users }));
  const policy = new AiPolicy({ env: { SESSION_SECRET: "test-secret" } });
  app.use(policy.middleware());
  const askRouter = express.Router();
  askRouter.post("/", (_req, res) => res.json({ ok: true }));
  app.use("/api/ask", createAskExecutionGuard({ allowGuest: false }), askRouter);
  app.get("/api/planner", requireAuth, (_req, res) => res.json({ ok: true }));

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const url = `http://127.0.0.1:${server.address().port}`;

  const msPlanner = await fetch(`${url}/api/planner`, {
    headers: { Cookie: `${SESSION_COOKIE}=${msToken}` },
  });
  assert.equal(msPlanner.status, 200);
  assert.equal(syncCount, 0);

  const msAsk = await fetch(`${url}/api/ask`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "ms_ask_idempotency_key_0001",
      Cookie: `${SESSION_COOKIE}=${msToken}`,
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "Salam" }] }),
  });
  assert.equal(msAsk.status, 200);
  assert.equal(syncCount, 0);

  const unverifiedPlanner = await fetch(`${url}/api/planner`, {
    headers: { Cookie: `${SESSION_COOKIE}=${unverifiedToken}` },
  });
  assert.equal(unverifiedPlanner.status, 403);
  assert.equal((await unverifiedPlanner.json()).code, "EMAIL_VERIFICATION_REQUIRED");
  assert.equal(syncCount, 1);
});
