import { nextLanguage } from "../public/i18n.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { t } from "../public/i18n.js";

const authSourceRaw = await fs.readFile(new URL("../public/auth.js", import.meta.url), "utf8");
const scriptSourceRaw = await fs.readFile(new URL("../public/script.js", import.meta.url), "utf8");

function buildAuthHarness(tester, {
  url = "https://helmer.test/",
  fetchImpl = undefined,
  googleClientId = "test-one-tap-client.apps.googleusercontent.com",
  language = "az",
  hasGsi = true,
} = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body><main id="authRoot" hidden></main><div id="appShell"></div></body></html>`,
    { url, runScripts: "outside-only" },
  );
  tester.after(() => dom.window.close());

  const { window } = dom;
  const gsiCalls = {
    initialize: [],
    prompt: [],
    cancel: 0,
    disableAutoSelect: 0,
    renderButton: [],
  };
  let lastInitConfig = null;
  let lastPromptCallback = null;

  if (hasGsi) {
    window.google = {
      accounts: {
        id: {
          initialize(config) {
            gsiCalls.initialize.push(config);
            lastInitConfig = config;
          },
          prompt(cb) {
            gsiCalls.prompt.push(cb);
            lastPromptCallback = cb;
          },
          cancel() {
            gsiCalls.cancel += 1;
          },
          disableAutoSelect() {
            gsiCalls.disableAutoSelect += 1;
          },
          renderButton(el, opts) {
            gsiCalls.renderButton.push({ el, opts });
          },
        },
      },
    };
  }

  let currentLanguage = language;
  const fetchLog = [];
  const defaultFetch = async (path, options = {}) => {
    fetchLog.push({ path, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (fetchImpl) {
      const custom = await fetchImpl(path, options, fetchLog);
      if (custom) return custom;
    }
    if (path === "/api/auth/config") {
      return { ok: true, status: 200, json: async () => ({ googleClientId, googleOAuthEnabled: Boolean(googleClientId) }) };
    }
    if (path === "/api/auth/me") {
      return { ok: false, status: 401, json: async () => ({ code: "AUTH_REQUIRED" }) };
    }
    if (path === "/api/auth/google/nonce") {
      return { ok: true, status: 200, json: async () => ({ nonce: "n".repeat(43) }) };
    }
    if (path === "/api/auth/logout") {
      return { ok: true, status: 204, json: async () => ({}) };
    }
    return { ok: false, status: 404, json: async () => ({ code: "NOT_FOUND" }) };
  };

  const context = dom.getInternalVMContext();
  context.fetch = defaultFetch;
  context.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  context.t = (key, params) => t(key, params, currentLanguage);
  context.nextLanguage = nextLanguage;
  context.getLanguage = () => currentLanguage;
  context.setLanguage = (next) => { currentLanguage = next; };
  context.LEGAL_REVISION = LEGAL_REVISION;

  // Strip ESM import/export lines so public/auth.js executes verbatim inside the JSDOM VM context
  const runnableAuth = authSourceRaw
    .replace(/^import\s+.*?;$/gm, "")
    .replace(/^export\s+async\s+function\s+/gm, "async function ")
    .replace(/^export\s+function\s+/gm, "function ")
    .replace(/^export\s+\{[\s\S]*?\};?$/gm, "")
    + "\n;globalThis.__authExports = { initializeAuthentication, logout, cancelGoogleOneTap, authRequest: request };";

  vm.runInContext(runnableAuth, context);

  return {
    window,
    document: window.document,
    exports: context.__authExports,
    gsiCalls,
    fetchLog,
    getLastInitConfig: () => lastInitConfig,
    getLastPromptCallback: () => lastPromptCallback,
  };
}

async function flushAsync(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("1. Google One Tap initializes ONLY on / for unauthenticated guest AFTER config & guest bootstrap + nonce, with auto_select: false", async (t) => {
  const { exports, gsiCalls, fetchLog, getLastPromptCallback } = buildAuthHarness(t, {
    url: "https://helmer.test/",
  });

  const authenticatedUsers = [];
  await exports.initializeAuthentication(async (user) => {
    authenticatedUsers.push(user);
  });
  await flushAsync(40);

  assert.deepEqual(authenticatedUsers, [null]);

  // Verify exact call order: /api/auth/config -> /api/auth/me (guest bootstrap) -> /api/auth/google/nonce
  const paths = fetchLog.map((entry) => entry.path);
  const configIdx = paths.indexOf("/api/auth/config");
  const meIdx = paths.indexOf("/api/auth/me");
  const nonceIdx = paths.indexOf("/api/auth/google/nonce");
  assert.ok(configIdx !== -1 && meIdx !== -1 && nonceIdx !== -1, "Must call config, me, and nonce");
  assert.ok(configIdx < nonceIdx && meIdx < nonceIdx, "Nonce & One Tap must wait for config and guest session bootstrap");

  assert.equal(gsiCalls.initialize.length, 1, "google.accounts.id.initialize must be called once on /");
  assert.equal(gsiCalls.prompt.length, 1, "google.accounts.id.prompt must be called once on /");

  const initConfig = gsiCalls.initialize[0];
  assert.equal(initConfig.client_id, "test-one-tap-client.apps.googleusercontent.com");
  assert.equal(initConfig.nonce, "n".repeat(43));
  assert.equal(initConfig.auto_select, false, "auto_select MUST be false");
  assert.equal(initConfig.use_fedcm_for_prompt, true, "use_fedcm_for_prompt MUST be true");
  assert.equal(initConfig.cancel_on_tap_outside, true, "cancel_on_tap_outside MUST be true");

  // Silent handling when Google suppresses or dismisses One Tap (cooldown/dismissed)
  const promptCb = getLastPromptCallback();
  assert.equal(typeof promptCb, "function");
  assert.doesNotThrow(() => promptCb({ isNotDisplayed: () => true }));
  assert.doesNotThrow(() => promptCb({ isSkippedMoment: () => true }));
  assert.doesNotThrow(() => promptCb({ isDismissedMoment: () => true }));
});

test("2. Google One Tap is NEVER called on /login, /signup, /complete-registration, /workspace, or for authenticated / pending_registration users", async (t) => {
  // 2a. Disallowed routes for guest users
  for (const disallowedPath of ["/login", "/signup", "/complete-registration", "/workspace", "/settings", "/profile"]) {
    const { exports, gsiCalls } = buildAuthHarness(t, {
      url: `https://helmer.test${disallowedPath}`,
    });
    await exports.initializeAuthentication(async () => {});
    await flushAsync(40);
    assert.equal(gsiCalls.prompt.length, 0, `One Tap prompt() MUST NOT be called on ${disallowedPath}`);
    for (const cfg of gsiCalls.initialize) {
      assert.equal(cfg.auto_select, false, `Every GIS initialize() on ${disallowedPath} must set auto_select: false`);
    }
  }

  // 2b. Authenticated user on /
  const authHarness = buildAuthHarness(t, {
    url: "https://helmer.test/",
    fetchImpl: async (path) => {
      if (path === "/api/auth/me") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            user: { id: "usr_1", fullName: "Active User", email: "active@gmail.com", onboardingCompleted: true },
          }),
        };
      }
      return null;
    },
  });
  await authHarness.exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  assert.equal(authHarness.gsiCalls.prompt.length, 0, "Authenticated user on / must NEVER trigger One Tap");

  // 2c. Active pending_registration session on /
  const pendingHarness = buildAuthHarness(t, {
    url: "https://helmer.test/",
    fetchImpl: async (path) => {
      if (path === "/api/auth/me") {
        return {
          ok: false,
          status: 403,
          json: async () => ({ code: "PENDING_REGISTRATION_REQUIRED", redirectTo: "/complete-registration" }),
        };
      }
      if (path === "/api/auth/pending-registration") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pending: true, email: "pending@gmail.com", fullName: "Pending User", legalRevision: LEGAL_REVISION }),
        };
      }
      return null;
    },
  });
  await pendingHarness.exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  assert.equal(pendingHarness.gsiCalls.prompt.length, 0, "User with active pending_registration must NEVER trigger One Tap");
  assert.equal(pendingHarness.window.location.pathname, "/complete-registration");
});

test("3. Leaving / cancels an open One Tap prompt via google.accounts.id.cancel()", async (t) => {
  const { window, exports, gsiCalls } = buildAuthHarness(t, {
    url: "https://helmer.test/",
  });

  await exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  assert.equal(gsiCalls.prompt.length, 1);
  assert.equal(gsiCalls.cancel, 0);

  // Navigate away from / via popstate to /workspace
  window.history.pushState({}, "", "/workspace");
  window.dispatchEvent(new window.PopStateEvent("popstate"));
  assert.equal(gsiCalls.cancel, 1, "Leaving / must cancel open One Tap prompt");

  // Also test pagehide cancellation on a fresh / session
  const second = buildAuthHarness(t, { url: "https://helmer.test/" });
  await second.exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  assert.equal(second.gsiCalls.prompt.length, 1);
  second.window.dispatchEvent(new second.window.Event("pagehide"));
  assert.equal(second.gsiCalls.cancel, 1, "pagehide must cancel open One Tap prompt");

  // Verify script.js wires cancelGoogleOneTap on SPA route changes
  assert.ok(scriptSourceRaw.includes("cancelGoogleOneTap"), "public/script.js must cancel One Tap on SPA navigation");
});

test("4. One Tap credential callback handles existing Google user (-> /workspace), new user (-> /complete-registration Hard Gate), and password-account conflict (-> GOOGLE_ACCOUNT_LINK_REQUIRED)", async (t) => {
  // 4a. Existing Google user -> active session & /workspace
  const existing = buildAuthHarness(t, {
    url: "https://helmer.test/",
    fetchImpl: async (path, options) => {
      if (path === "/api/auth/google") {
        const body = JSON.parse(options.body);
        assert.equal(body.credential, "existing.google.jwt");
        assert.equal(body.nonce, "n".repeat(43));
        assert.equal(body.returnTo, "/workspace");
        assert.equal(body.intent, undefined, "One Tap should allow both existing login and new pending registration");
        return {
          ok: true,
          status: 200,
          json: async () => ({
            user: {
              id: "usr_existing",
              fullName: "Existing User",
              email: "existing@gmail.com",
              emailVerified: true,
              hasGoogleAuth: true,
              onboardingCompleted: true,
            },
          }),
        };
      }
      return null;
    },
  });
  /** @type {{id: string} | null} */
  let signedInUser = null;
  await existing.exports.initializeAuthentication(async (user) => {
    signedInUser = user;
  });
  await flushAsync(40);
  await existing.getLastInitConfig().callback({ credential: "existing.google.jwt" });
  assert.equal(signedInUser?.id, "usr_existing");
  assert.equal(existing.window.location.pathname, "/workspace");

  // 4b. New Google user -> pending_registration Hard Gate (/complete-registration)
  const fresh = buildAuthHarness(t, {
    url: "https://helmer.test/",
    fetchImpl: async (path) => {
      if (path === "/api/auth/google") {
        return {
          ok: true,
          status: 202,
          json: async () => ({
            pendingRegistration: true,
            code: "PENDING_REGISTRATION_REQUIRED",
            redirectTo: "/complete-registration",
            provider: "google",
            email: "new.onetap@gmail.com",
            fullName: "New OneTap User",
            legalRevision: LEGAL_REVISION,
            returnTo: "/workspace",
          }),
        };
      }
      return null;
    },
  });
  await fresh.exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  await fresh.getLastInitConfig().callback({ credential: "new.google.jwt" });
  assert.equal(fresh.window.location.pathname, "/complete-registration");
  assert.equal(fresh.document.querySelector("#authRoot").hidden, false);
  assert.ok(fresh.document.querySelector(".auth-pending-form"), "Must render Helmer 5.1 confirmation gate form");
  assert.ok(fresh.document.body.textContent.includes("new.onetap@gmail.com"));

  // 4c. Same email with existing password-only account -> GOOGLE_ACCOUNT_LINK_REQUIRED (no auto-linking)
  const conflict = buildAuthHarness(t, {
    url: "https://helmer.test/",
    fetchImpl: async (path) => {
      if (path === "/api/auth/google") {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            code: "GOOGLE_ACCOUNT_LINK_REQUIRED",
            error: "Bu e-poçt ünvanı ilə artıq hesab mövcuddur.",
          }),
        };
      }
      return null;
    },
  });
  await conflict.exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  await conflict.getLastInitConfig().callback({ credential: "conflict.google.jwt" });
  assert.equal(conflict.window.location.pathname, "/login");
  const params = new URLSearchParams(conflict.window.location.search);
  assert.equal(params.get("error"), "GOOGLE_ACCOUNT_LINK_REQUIRED");
  assert.equal(params.get("returnTo"), "/workspace");
  assert.equal(conflict.document.querySelector(".auth-error").hidden, false);
  assert.ok(conflict.document.querySelector(".auth-oauth-recovery"), "Must provide safe account-linking recovery link");
});

test("5. Logout calls google.accounts.id.disableAutoSelect(), cancels One Tap, and navigates to /login without prompting", async (t) => {
  const { window, exports, gsiCalls } = buildAuthHarness(t, {
    url: "https://helmer.test/",
  });

  await exports.initializeAuthentication(async () => {});
  await flushAsync(40);
  assert.equal(gsiCalls.prompt.length, 1);

  await exports.logout();
  await flushAsync(40);

  assert.equal(gsiCalls.disableAutoSelect, 1, "logout() MUST call google.accounts.id.disableAutoSelect()");
  assert.equal(gsiCalls.cancel, 1, "logout() MUST cancel any open One Tap prompt");
  assert.equal(window.location.pathname, "/login");
  assert.equal(gsiCalls.prompt.length, 1, "logout() to /login must NOT re-trigger One Tap prompt");
});
