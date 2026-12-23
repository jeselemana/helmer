import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, randomUUID, createVerify } from "node:crypto";
import express from "express";
import { JSDOM } from "jsdom";
import {
  createGitHubAppJwt,
  createGitHubConnector,
} from "../src/services/connectors/github-connector.js";
import { createConnectorsRouter, GITHUB_OAUTH_STATE_COOKIE } from "../src/http/connectors-router.js";
import { createAgentRouter } from "../src/http/agent-router.js";
import { createAgentService } from "../src/services/ai/agent-service.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { createAgentWorkspace } from "../public/agent.js";
import { t, TRANSLATIONS } from "../public/i18n.js";
import { LANGUAGES } from "../public/languages.js";

/** @param {any} err */
const errCode = (err) => err?.code;
/** @param {any} err */
const errStatus = (err) => err?.status;

const TEST_RSA = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function testEnv(overrides = {}) {
  return {
    NODE_ENV: "test",
    AUTH_SECRET: "test-auth-secret-for-github-connector-unit-tests-only",
    GITHUB_APP_ID: "6361095",
    GITHUB_APP_SLUG: "helmer-connector",
    GITHUB_APP_CLIENT_ID: "Iv23liTestClientId",
    GITHUB_APP_CLIENT_SECRET: "test-client-secret",
    GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(TEST_RSA.privateKey, "utf8").toString("base64"),
    GITHUB_CALLBACK_URL: "http://localhost:5050/api/connectors/github/callback",
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

function makeFakeAuthStore() {
  const tokens = new Map();
  return {
    tokens,
    async createResetToken(hash, userId, ttlSeconds, meta = {}) {
      tokens.set(hash, {
        userId,
        expiresAt: Date.now() + ttlSeconds * 1000,
        ...meta,
      });
    },
    async consumeResetToken(hash) {
      const record = tokens.get(hash) || null;
      tokens.delete(hash);
      if (!record || record.expiresAt <= Date.now()) return null;
      return record;
    },
  };
}

function makeTestUser(id, overrides = {}) {
  return {
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: {
      personalIntelligence: true,
      modelImprovement: true,
      language: "en",
      ...(overrides.settings || {}),
    },
    ...overrides,
  };
}

function createMemoryFetch({ installations = [], repos = [], onRequest = null } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {}, redirect: init.redirect, body: init.body });
    if (onRequest) {
      const custom = await onRequest(String(url), init, calls);
      if (custom) return custom;
    }
    const u = String(url);
    if (u === "https://github.com/login/oauth/access_token") {
      return jsonResponse({ access_token: "ghu_temp_user_token" });
    }
    if (u.startsWith("https://api.github.com/user/installations")) {
      return jsonResponse({ total_count: installations.length, installations });
    }
    if (/^https:\/\/api\.github\.com\/app\/installations\/\d+\/access_tokens$/.test(u)) {
      return jsonResponse({
        token: "ghs_installation_token_1",
        expires_at: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
      });
    }
    if (u.startsWith("https://api.github.com/installation/repositories")) {
      return jsonResponse({ total_count: repos.length, repositories: repos });
    }
    return jsonResponse({ message: "Not Found" }, 404);
  };
  return { fetchFn, calls };
}

test("GitHub App JWT is properly RS256-signed with valid claims", () => {
  const now = 1_700_000_000;
  const jwt = createGitHubAppJwt({
    appId: "6361095",
    privateKeyPem: TEST_RSA.privateKey,
    nowSeconds: now,
  });
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  assert.equal(header.alg, "RS256");
  assert.equal(payload.iss, "6361095");
  assert.equal(payload.iat, now - 60);
  assert.equal(payload.exp, now + 540);

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  assert.equal(verifier.verify(TEST_RSA.publicKey, parts[2], "base64url"), true);
});

test("GitHub connector encrypts installation per owner, isolates tenants, caches token, and handles revocation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-conn-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  let tokenFetches = 0;
  let shouldRevoke = false;
  const { fetchFn } = createMemoryFetch({
    installations: [{ id: 12345, app_id: 6361095, repository_selection: "selected", account: { id: 99, login: "octo", type: "User" } }],
    onRequest: (url) => {
      if (url.includes("/access_tokens")) {
        tokenFetches += 1;
        if (shouldRevoke) return jsonResponse({ message: "Not Found" }, 404);
        return jsonResponse({
          token: `ghs_tok_${tokenFetches}`,
          expires_at: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
        });
      }
      return null;
    },
  });

  const connector = createGitHubConnector({ buildJobStore, env: testEnv(), fetchFn, lockDir: dir });
  assert.equal(connector.isConfigured(), true);
  assert.equal(await connector.isConnected("user-a"), false);

  // Rejects victim installation_id (IDOR defense)
  await assert.rejects(
    () => connector.verifyAndConnectFromCode({ ownerId: "user-a", code: "ok-code", requestedInstallationId: "99999" }),
    (err) => errCode(err) === "GITHUB_INSTALLATION_FORBIDDEN" && errStatus(err) === 403
  );

  // Connects valid installation for user-a
  const connected = await connector.verifyAndConnectFromCode({ ownerId: "user-a", code: "ok-code", requestedInstallationId: "12345" });
  assert.equal(connected.connected, true);
  assert.equal(connected.accountLogin, "octo");

  // Status never leaks installationId or tokens; user-b remains isolated
  const statusA = await connector.getStatus("user-a");
  assert.equal(statusA.connected, true);
  assert.equal(statusA.accountLogin, "octo");
  assert.equal("installationId" in statusA, false);
  assert.equal((await connector.getStatus("user-b")).connected, false);

  // Raw durable file must NOT contain plaintext installationId
  const files = await fs.readdir(path.join(dir, "github-connectors")).catch(() => []);
  for (const f of files) {
    const raw = await fs.readFile(path.join(dir, "github-connectors", f), "utf8");
    assert.equal(raw.includes("12345"), false);
  }

  // Token cache avoids duplicate access_token calls
  const tok1 = await connector.getInstallationAccessToken("user-a");
  const tok2 = await connector.getInstallationAccessToken("user-a");
  assert.equal(tok1, tok2);
  assert.equal(tokenFetches, 1);

  // Revocation clears cache and throws GITHUB_INSTALLATION_REVOKED
  await connector.verifyAndConnectFromCode({ ownerId: "user-a", code: "ok-code", requestedInstallationId: "12345" });
  shouldRevoke = true;
  await assert.rejects(
    () => connector.getInstallationAccessToken("user-a"),
    (err) => errCode(err) === "GITHUB_INSTALLATION_REVOKED" && errStatus(err) === 403
  );

  // deleteAllByOwner tombstones record and disconnects
  await connector.deleteAllByOwner("user-a");
  assert.equal(await connector.isConnected("user-a"), false);
});

test("GitHub connector read-only helpers work and enforce strict path/owner/repo/redirect validation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-helpers-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const sampleFileContent = "export const hello = 'world';\n";
  const { fetchFn, calls } = createMemoryFetch({
    installations: [{ id: 777, app_id: 6361095, repository_selection: "all", account: { id: 1, login: "acme", type: "Organization" } }],
    repos: [{
      owner: { login: "acme" },
      name: "demo",
      full_name: "acme/demo",
      private: true,
      default_branch: "main",
      description: "Demo repo",
      language: "JavaScript",
      updated_at: "2026-12-01T00:00:00Z",
      html_url: "https://github.com/acme/demo",
    }],
    onRequest: (url) => {
      if (url === "https://api.github.com/repos/acme/demo") {
        return jsonResponse({ default_branch: "main" });
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/git/trees/main")) {
        return jsonResponse({
          truncated: false,
          tree: [
            { path: "src", type: "tree", size: 0 },
            { path: "src/index.js", type: "blob", size: 42 },
            { path: "README.md", type: "blob", size: 10 },
          ],
        });
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/contents/src/index.js")) {
        return jsonResponse({
          type: "file",
          path: "src/index.js",
          sha: "abc123",
          size: Buffer.byteLength(sampleFileContent),
          encoding: "base64",
          content: Buffer.from(sampleFileContent, "utf8").toString("base64"),
          html_url: "https://github.com/acme/demo/blob/main/src/index.js",
        });
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/contents/bin/img.png")) {
        return jsonResponse({
          type: "file",
          path: "bin/img.png",
          sha: "bin1",
          size: 4,
          encoding: "base64",
          content: Buffer.from([0x89, 0x00, 0x50, 0x4e]).toString("base64"),
        });
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/commits")) {
        return jsonResponse([{
          sha: "1234567890abcdef1234567890abcdef12345678",
          commit: { message: "feat: initial", author: { name: "Dev", date: "2026-12-01T12:00:00Z" } },
          html_url: "https://github.com/acme/demo/commit/1234567",
        }]);
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/issues")) {
        return jsonResponse([
          { number: 1, title: "Bug report", state: "open", user: { login: "alice" }, labels: [{ name: "bug" }], comments: 2, body: "Fix it", html_url: "https://github.com/acme/demo/issues/1" },
          { number: 2, title: "PR disguised as issue", state: "open", pull_request: { url: "x" }, user: { login: "bob" } },
        ]);
      }
      if (url.startsWith("https://api.github.com/repos/acme/demo/pulls")) {
        return jsonResponse([
          { number: 2, title: "Add feature", state: "open", draft: false, user: { login: "bob" }, head: { ref: "feat" }, base: { ref: "main" }, body: "Details", html_url: "https://github.com/acme/demo/pull/2" },
        ]);
      }
      return null;
    },
  });

  const connector = createGitHubConnector({ buildJobStore, env: testEnv(), fetchFn, lockDir: dir });
  await connector.verifyAndConnectFromCode({ ownerId: "u1", code: "c1", requestedInstallationId: "777" });

  const repos = await connector.listRepos("u1", { query: "demo" });
  assert.equal(repos.repositories.length, 1);
  assert.equal(repos.repositories[0].fullName, "acme/demo");

  const tree = await connector.getRepoTree("u1", { owner: "acme", repo: "demo", path: "src" });
  assert.equal(tree.entries.length, 2);
  assert.equal(tree.entries[1].path, "src/index.js");

  const file = await connector.readFile("u1", { owner: "acme", repo: "demo", path: "src/index.js" });
  assert.equal(file.content, sampleFileContent);

  const commits = await connector.listCommits("u1", { owner: "acme", repo: "demo" });
  assert.equal(commits.commits.length, 1);
  assert.equal(commits.commits[0].shortSha, "1234567");

  const issues = await connector.listIssues("u1", { owner: "acme", repo: "demo" });
  assert.equal(issues.issues.length, 1); // PR filtered out
  assert.equal(issues.issues[0].number, 1);

  const prs = await connector.listPullRequests("u1", { owner: "acme", repo: "demo" });
  assert.equal(prs.pullRequests.length, 1);
  assert.equal(prs.pullRequests[0].number, 2);

  // All API calls used redirect: "error"
  for (const call of calls) {
    assert.equal(call.redirect, "error");
    assert.match(call.url, /^https:\/\/(?:api\.)?github\.com\//);
  }

  // Binary & traversal / invalid owner/repo rejected
  await assert.rejects(() => connector.readFile("u1", { owner: "acme", repo: "demo", path: "bin/img.png" }), (e) => errCode(e) === "UNSUPPORTED_FILE_TYPE");
  await assert.rejects(() => connector.readFile("u1", { owner: "acme", repo: "demo", path: "../secret" }), (e) => errCode(e) === "VALIDATION_ERROR");
  await assert.rejects(() => connector.readFile("u1", { owner: "acme/evil", repo: "demo", path: "a" }), (e) => errCode(e) === "VALIDATION_ERROR");
  await assert.rejects(() => connector.getRepoTree("u1", { owner: "acme", repo: "..", ref: "main" }), (e) => errCode(e) === "VALIDATION_ERROR");
});

test("Connectors router enforces state cookie, single-use token, two-hop OAuth, and disconnect", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-router-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const authStore = makeFakeAuthStore();
  const { fetchFn } = createMemoryFetch({
    installations: [{ id: 555, app_id: 6361095, repository_selection: "selected", account: { id: 5, login: "dev-user", type: "User" } }],
  });
  const githubConnector = createGitHubConnector({ buildJobStore, env: testEnv(), fetchFn, lockDir: dir });

  const user = makeTestUser("owner-router");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = user.id;
    req.auth = { sessionId: "sess-1", user };
    next();
  });
  app.use("/api/connectors", createConnectorsRouter({ githubConnector, authStore }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // /connect redirects OAuth-first with explicit redirect_uri and sets HttpOnly state cookie
    const connectRes = await fetch(`${base}/api/connectors/github/connect`, { redirect: "manual" });
    assert.equal(connectRes.status, 302);
    const oauthFirstLoc = new URL(connectRes.headers.get("location"));
    assert.equal(oauthFirstLoc.origin, "https://github.com");
    assert.equal(oauthFirstLoc.pathname, "/login/oauth/authorize");
    assert.equal(oauthFirstLoc.searchParams.get("redirect_uri"), "http://localhost:5050/api/connectors/github/callback");
    const state1 = oauthFirstLoc.searchParams.get("state");
    const setCookie1 = connectRes.headers.get("set-cookie") || "";
    assert.match(setCookie1, new RegExp(`${GITHUB_OAUTH_STATE_COOKIE}=`));
    assert.match(setCookie1, /HttpOnly/i);

    // Mismatched cookie state fails cleanly
    const badRes = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(state1)}&code=x&installation_id=555`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=wrong-state` },
    });
    assert.equal(badRes.status, 302);
    assert.equal(badRes.headers.get("location"), "/agent?connectors=1&github=error");

    // Victim installation_id fails ownership verification
    const connect2 = await fetch(`${base}/api/connectors/github/connect`, { redirect: "manual" });
    const state2 = new URL(connect2.headers.get("location")).searchParams.get("state");
    const victimRes = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(state2)}&code=good-code&installation_id=999`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(state2)}` },
    });
    assert.equal(victimRes.status, 302);
    assert.equal(victimRes.headers.get("location"), "/agent?connectors=1&github=error");

    // Full valid callback connects account directly (including RFC 9207 iss param)
    const connect3 = await fetch(`${base}/api/connectors/github/connect`, { redirect: "manual" });
    const state3 = new URL(connect3.headers.get("location")).searchParams.get("state");
    const okRes = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(state3)}&code=good-code&iss=${encodeURIComponent("https://github.com/login/oauth")}`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(state3)}` },
    });
    assert.equal(okRes.status, 302);
    assert.equal(okRes.headers.get("location"), "/agent?connectors=1&github=connected");

    const statusRes = await fetch(`${base}/api/connectors/github/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.connected, true);
    assert.equal(statusJson.accountLogin, "dev-user");

    // Disconnect rejects unknown body fields (.strict())
    const badDisc = await fetch(`${base}/api/connectors/github/disconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extra: true }),
    });
    assert.equal(badDisc.status, 400);

    // GET /api/connectors/github/repos enforces strict query schema
    const badRepos = await fetch(`${base}/api/connectors/github/repos?extra=1`);
    assert.equal(badRepos.status, 400);
    const reposRes = await fetch(`${base}/api/connectors/github/repos?perPage=10`);
    assert.equal(reposRes.status, 200);
    const reposJson = await reposRes.json();
    assert.ok(Array.isArray(reposJson.repositories));

    // from=chat OAuth connect redirects back to chat without ?connectors=1
    const chatConnect = await fetch(`${base}/api/connectors/github/connect?from=chat`, { redirect: "manual" });
    const chatState = new URL(chatConnect.headers.get("location")).searchParams.get("state");
    const chatCb = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(chatState)}&code=good-code&installation_id=555`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(chatState)}` },
    });
    assert.equal(chatCb.status, 302);
    assert.equal(chatCb.headers.get("location"), "/agent?github=connected");

    const discRes = await fetch(`${base}/api/connectors/github/disconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(discRes.status, 200);
    assert.equal((await discRes.json()).connected, false);
  } finally {
    server.close();
  }

  // Fallback to GitHub App install URL when OAuth succeeds but user has not installed the App yet
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-router-install-"));
  const store2 = new DurableStore(dir2, { cloud: false, scoped: true });
  const authStore2 = makeFakeAuthStore();
  const { fetchFn: emptyFetch } = createMemoryFetch({ installations: [] });
  const ghConnectorNoInstall = createGitHubConnector({ buildJobStore: store2, env: testEnv(), fetchFn: emptyFetch, lockDir: dir2 });
  const app2 = express();
  app2.use(express.json());
  app2.use((req, _res, next) => {
    req.user = user;
    req.ownerId = user.id;
    req.auth = { sessionId: "sess-2", user };
    next();
  });
  app2.use("/api/connectors", createConnectorsRouter({ githubConnector: ghConnectorNoInstall, authStore: authStore2 }));
  const server2 = app2.listen(0, "127.0.0.1");
  await new Promise((r) => server2.once("listening", r));
  const base2 = `http://127.0.0.1:${server2.address().port}`;
  try {
    const cRes = await fetch(`${base2}/api/connectors/github/connect`, { redirect: "manual" });
    const s1 = new URL(cRes.headers.get("location")).searchParams.get("state");
    const fallbackRes = await fetch(`${base2}/api/connectors/github/callback?state=${encodeURIComponent(s1)}&code=good-code`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(s1)}` },
    });
    assert.equal(fallbackRes.status, 302);
    const installLoc = new URL(fallbackRes.headers.get("location"));
    assert.equal(installLoc.origin, "https://github.com");
    assert.equal(installLoc.pathname, "/apps/helmer-connector/installations/new");
    const s2 = installLoc.searchParams.get("state");
    assert.ok(s2);
    // Two-hop OAuth verification after install callback without code still works
    const hopRes = await fetch(`${base2}/api/connectors/github/callback?state=${encodeURIComponent(s2)}&installation_id=555&setup_action=install`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(s2)}` },
    });
    assert.equal(hopRes.status, 302);
    const oauthHop = new URL(hopRes.headers.get("location"));
    assert.equal(oauthHop.origin, "https://github.com");
    assert.equal(oauthHop.pathname, "/login/oauth/authorize");
  } finally {
    server2.close();
  }
});

test("Agent backend executes GitHub tools only when requested, stores usedConnectors, and enforces privacy redaction", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-agent-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();

  const { fetchFn } = createMemoryFetch({
    installations: [{ id: 888, app_id: 6361095, repository_selection: "all", account: { id: 2, login: "octo-dev", type: "User" } }],
    repos: [{
      owner: { login: "octo-dev" },
      name: "api",
      full_name: "octo-dev/api",
      private: true,
      default_branch: "main",
      description: "Private API",
      language: "JavaScript",
      updated_at: "2026-12-01T00:00:00Z",
      html_url: "https://github.com/octo-dev/api",
    }],
  });
  const githubConnector = createGitHubConnector({ buildJobStore, env: testEnv(), fetchFn, lockDir: dir });
  const ownerId = randomUUID();
  const user = makeTestUser(ownerId);

  const recordedInteractions = [];
  const learningLoop = {
    createInteractionId: () => randomUUID(),
    async recordInteraction(entry) {
      recordedInteractions.push(entry);
    },
  };

  let callNum = 0;
  const mockVertex = () => ({
    models: {
      generateContent: async () => {
        callNum += 1;
        if (callNum === 1) {
          return {
            text: JSON.stringify({
              plan: ["List repositories"],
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
            }),
          };
        }
        return {
          text: JSON.stringify({
            plan: ["Summarize"],
            toolCalls: [],
            artifacts: [],
            summary: "You have 1 repository: octo-dev/api.",
            done: true,
          }),
        };
      },
    },
  });

  const agentService = createAgentService({
    buildJobStore,
    chatRepository,
    githubConnector,
    learningLoop,
    getVertexClientFn: mockVertex,
    approvalSecret: "test-approval-secret-1234567890",
  });

  // Rejects when GitHub is not connected
  await assert.rejects(
    () => agentService.startRun({
      ownerId,
      prompt: "List my repos",
      connectors: ["github"],
      idempotencyKey: "gh_disconnected_key_0001",
      user,
    }),
    (err) => errCode(err) === "GITHUB_NOT_CONNECTED" && errStatus(err) === 403
  );

  // Connect GitHub and run via Agent router
  await githubConnector.verifyAndConnectFromCode({ ownerId, code: "ok", requestedInstallationId: "888" });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { sessionId: "sess-a", user };
    next();
  });
  app.use("/api/agent", createAgentRouter({ agentService }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const startRes = await fetch(`${base}/api/agent/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "gh_connected_run_key_0001",
      },
      body: JSON.stringify({
        prompt: "List my repos",
        mode: "auto",
        language: "en",
        connectors: ["github"],
      }),
    });
    assert.equal(startRes.status, 202);
    const { threadId, run } = await startRes.json();

    // Poll until completed
    let current = run;
    for (let i = 0; i < 40 && current.status === "working"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      const r = await fetch(`${base}/api/agent/runs/${run.runId}`);
      current = (await r.json()).run;
    }
    assert.equal(current.status, "completed");
    assert.deepEqual(current.usedConnectors, ["github"]);
    assert.equal(current.summary, "You have 1 repository: octo-dev/api.");

    // Persisted assistant message metadata contains usedConnectors: ['github']
    const threadRes = await fetch(`${base}/api/agent/threads/${threadId}`);
    const threadJson = await threadRes.json();
    const assistantMsg = threadJson.thread.messages.find((m) => m.role === "assistant");
    assert.deepEqual(assistantMsg.usedConnectors, ["github"]);
    assert.deepEqual(assistantMsg.agentRun.usedConnectors, ["github"]);

    // Privacy redaction enforced for GitHub-grounded interactions
    assert.equal(recordedInteractions.length, 1);
    assert.equal(recordedInteractions[0].onlyNecessaryData, true);
    assert.equal(recordedInteractions[0].userPrompt, "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]");

    // Unknown connector rejected by strict Zod schema
    const badRes = await fetch(`${base}/api/agent/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "gh_bad_connector_key_0001",
      },
      body: JSON.stringify({
        prompt: "Hello",
        connectors: ["googleDrive"],
      }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    server.close();
  }
});

test("Agent UI: @ menu keyboard/click flow, Connected N apps minimal logo-only popover, and 5-language parity", async () => {
  // 5-language parity checks for all new keys
  const requiredConnectorKeys = [
    "connectAction",
    "disconnectAction",
    "connected",
    "notConnected",
    "connectHint",
    "githubConnectedToast",
    "githubDisconnectedToast",
    "githubConnectError",
    "githubDisconnectError",
    "mentionMenuLabel",
    "removeConnector",
    "connectedAppsMenuLabel",
  ];
  const requiredTools = [
    "github_list_repos",
    "github_get_repo_tree",
    "github_read_file",
    "github_list_commits",
    "github_list_issues",
    "github_list_pull_requests",
  ];
  for (const lang of LANGUAGES) {
    assert.ok(TRANSLATIONS[lang].agent.statusHints.readingGithub, `${lang} missing readingGithub`);
    for (const key of requiredConnectorKeys) {
      assert.ok(TRANSLATIONS[lang].agent.connectors[key], `${lang} missing connectors.${key}`);
    }
    for (const form of ["one", "few", "many", "other"]) {
      assert.match(TRANSLATIONS[lang].agent.connectors.connectedApps[form], /\{count\}/, `${lang} missing {count} in connectedApps.${form}`);
    }
    for (const tool of requiredTools) {
      assert.ok(TRANSLATIONS[lang].agent.tools[tool], `${lang} missing tools.${tool}`);
    }
  }
  assert.equal(TRANSLATIONS.en.agent.connectors.connectedApps.one, "Connected {count} app");
  assert.equal(TRANSLATIONS.en.agent.connectors.connectedApps.other, "Connected {count} apps");

  // JSDOM UI verification
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLInputElement = globalThis.HTMLInputElement;
  const prevHTMLTextAreaElement = globalThis.HTMLTextAreaElement;
  const prevSession = globalThis.sessionStorage;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Node = dom.window.Node;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.HTMLInputElement = dom.window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
  globalThis.sessionStorage = dom.window.sessionStorage;

  try {
    let ghConnected = false;
    /** @type {any} */
    let lastRunPayload = null;
    const threadId = randomUUID();
    const runId = randomUUID();
    const state = {
      currentUser: makeTestUser("ui-user"),
      identityEpoch: 1,
      plannerTasks: [],
      savedStrategies: [],
      savedChats: [],
    };
    const root = dom.window.document.getElementById("root");
    const ws = createAgentWorkspace({
      api: async (url, init = {}) => {
        if (url === "/api/connectors/github/status") {
          return { configured: true, connected: ghConnected, accountLogin: ghConnected ? "octo" : null };
        }
        if (url === "/api/connectors/google-drive/status") {
          return { configured: true, pickerConfigured: true, status: "disconnected", connected: false, connectedAt: null, accountEmail: null };
        }
        if (url === "/api/agent/connectors") {
          return { connectors: { build: { enabled: true, requireApproval: true }, planner: { enabled: true, requireApproval: true }, ask: { enabled: true, requireApproval: true } } };
        }
        if (url === "/api/agent/runs" && init.method === "POST") {
          lastRunPayload = JSON.parse(init.body);
          return {
            threadId,
            run: {
              runId,
              threadId,
              status: "completed",
              prompt: lastRunPayload.prompt,
              steps: [{ id: randomUUID(), toolName: "github_list_repos", module: "github", status: "done", readOnly: true, count: 1 }],
              approvals: [],
              artifacts: [],
              usedConnectors: lastRunPayload.connectors || [],
              summary: "Normal assistant reply with zero cards.",
            },
          };
        }
        if (url === "/api/agent/threads") return { threads: [] };
        return {};
      },
      t: (key, params = {}) => t(key, params, "en"),
      getLanguage: () => "en",
      formatDate: () => "Today",
      formatTime: () => "12:00",
      showToast: () => {},
      renderRichText: (txt) => {
        const p = dom.window.document.createElement("p");
        p.textContent = txt;
        return p;
      },
      isIdentityStale: () => false,
      getState: () => state,
    });

    ws.render(root);
    const input = root.querySelector("textarea.ask-input");
    assert.ok(input);

    // 1. Typing @ opens dropdown; GitHub active, other 3 disabled Coming soon
    input.value = "@";
    input.selectionStart = 1;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    const menu = root.querySelector(".agent-mention-menu");
    assert.equal(menu.classList.contains("is-open"), true);
    const options = [...menu.querySelectorAll(".agent-mention-item")];
    assert.equal(options.length, 4);
    assert.equal(options[0].disabled, false); // GitHub
    assert.equal(options[1].disabled, false); // Google Drive
    assert.equal(options[2].disabled, true);  // Microsoft Word
    assert.equal(options[3].disabled, true);  // Microsoft Excel

    // Escape closes dropdown
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(menu.classList.contains("is-open"), false);

    // Disconnected GitHub attaches chip in chat without redirecting to Settings; submitting shows compact inline Connect card
    input.value = "@git";
    input.selectionStart = 4;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(root.querySelector(".agent-connectors-view"), null);
    assert.equal(root.querySelectorAll(".agent-composer-connector-chip").length, 1);
    await ws.submitPrompt("Show my repos");
    const inlineConnectCard = root.querySelector(".agent-inline-connector-card.is-kind-connect");
    assert.ok(inlineConnectCard);
    assert.equal(inlineConnectCard.querySelector(".agent-inline-connector-btn").textContent, "Connect GitHub");

    // Return to zero state with connected GitHub
    ghConnected = true;
    ws.startNewThread();
    await ws.loadGithubStatus({ force: true });
    ws.render(root);
    const input2 = root.querySelector("textarea.ask-input");
    input2.value = "@";
    input2.selectionStart = 1;
    input2.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    input2.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    // Chip attached, text stripped
    assert.equal(root.querySelectorAll(".agent-composer-connector-chip").length, 1);
    assert.equal(input2.value, "");

    // Submit message with connectors: ['github']
    input2.value = "Show my repos";
    await ws.submitPrompt("Show my repos");
    assert.ok(lastRunPayload);
    assert.deepEqual(lastRunPayload.connectors, ["github"]);

    // STRICT UI CHECK: Only minimal "Connected 1 app" above message; logo-only popover; zero GitHub cards/steps
    const trigger = root.querySelector(".agent-connected-apps-trigger");
    assert.ok(trigger);
    assert.equal(trigger.textContent, "Connected 1 app");
    assert.equal(root.querySelector(".agent-steps-disclosure"), null);
    assert.equal(root.querySelector(".agent-artifacts-stack"), null);

    const popover = root.querySelector(".agent-connected-apps-popover");
    assert.ok(popover);
    // Strictly zero text, zero links, only GitHub SVG logo
    assert.equal(popover.textContent.trim(), "");
    assert.equal(popover.querySelectorAll("a").length, 0);
    assert.equal(popover.querySelectorAll("svg.agent-brand-github").length, 1);
    assert.equal(popover.children.length, 1);

    trigger.click();
    assert.equal(root.querySelector(".agent-connected-apps-wrap").classList.contains("is-open"), true);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    // clearUserState resets GitHub & mention state cleanly
    ws.clearUserState();
    ws.render(root);
    assert.equal(root.querySelectorAll(".agent-composer-connector-chip").length, 0);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.Node = prevNode;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.HTMLInputElement = prevHTMLInputElement;
    globalThis.HTMLTextAreaElement = prevHTMLTextAreaElement;
    globalThis.sessionStorage = prevSession;
  }
});

test("P0/P1 GitHub hardening: multi-replica disconnect, Node 24 abort, repo allowlist, control-char sanitize, PKCE, malformed cookie, prod https, manage=1, 401 retry/needs_reauth, 0-repo zero-LLM, and Redis caches", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-hardening-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const redisStore = new Map();
  let redisGets = 0;
  const fakeRedis = {
    isReady: true,
    async get(k) { redisGets += 1; return redisStore.has(k) ? redisStore.get(k) : null; },
    async set(k, v) { redisStore.set(k, String(v)); return "OK"; },
    async del(k) { return redisStore.delete(k) ? 1 : 0; },
  };

  let reposCallCount = 0;
  let treeCallCount = 0;
  let tokenCallCount = 0;
  let failOnce401 = false;
  let revokeTokens = false;
  let abortTestMode = false;
  let reposList = [{
    owner: { login: "acme" },
    name: "safe-repo",
    full_name: "acme/safe-repo",
    private: true,
    default_branch: "main",
    description: "Safe\u0007Repo",
    language: "JavaScript",
    updated_at: "2026-12-01T00:00:00Z",
    html_url: "https://github.com/acme/safe-repo",
  }];

  const lastOAuthBody = { value: null };
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    if (abortTestMode && u.includes("/installation/repositories")) {
      return new Promise((_resolve, reject) => {
        const onAbort = () => reject(init.signal.reason || new Error("Aborted"));
        if (init.signal?.aborted) return onAbort();
        init.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (u === "https://github.com/login/oauth/access_token") {
      lastOAuthBody.value = JSON.parse(String(init.body || "{}"));
      if (lastOAuthBody.value.code_verifier === "bad_verifier_1234567890123456789012345678901234") {
        return jsonResponse({ error: "invalid_grant" }, 400);
      }
      return jsonResponse({ access_token: "ghu_temp_user_token" });
    }
    if (u.startsWith("https://api.github.com/user/installations")) {
      return jsonResponse({
        total_count: 1,
        installations: [{ id: 24680, app_id: 6361095, repository_selection: "selected", account: { id: 10, login: "acme", type: "Organization" } }],
      });
    }
    if (/\/app\/installations\/\d+\/access_tokens$/.test(u)) {
      tokenCallCount += 1;
      if (revokeTokens) return jsonResponse({ message: "Not Found" }, 404);
      return jsonResponse({
        token: `ghs_tok_${tokenCallCount}`,
        expires_at: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
      });
    }
    if (u.startsWith("https://api.github.com/installation/repositories")) {
      if (failOnce401) {
        failOnce401 = false;
        return jsonResponse({ message: "Bad credentials" }, 401);
      }
      reposCallCount += 1;
      return jsonResponse({ total_count: reposList.length, repositories: reposList });
    }
    if (u.startsWith("https://api.github.com/repos/acme/safe-repo/git/trees/")) {
      treeCallCount += 1;
      return jsonResponse({ truncated: false, tree: [{ path: "index.js", type: "blob", size: 20 }] });
    }
    if (u.startsWith("https://api.github.com/repos/acme/safe-repo/contents/index.js")) {
      return jsonResponse({
        type: "file",
        path: "index.js",
        sha: "sha1",
        size: 16,
        encoding: "base64",
        content: Buffer.from("hello\u0007world\n!", "utf8").toString("base64"),
      });
    }
    return jsonResponse({ message: "Not Found" }, 404);
  };

  // Production runtime rejects http:// callback URLs (NODE_ENV=production or K_SERVICE)
  const prodHttp = createGitHubConnector({
    buildJobStore,
    env: testEnv({ NODE_ENV: "production", GITHUB_CALLBACK_URL: "http://helmer.example/api/connectors/github/callback" }),
    fetchFn,
    lockDir: dir,
  });
  assert.equal(prodHttp.isConfigured(), false);
  const kServiceHttp = createGitHubConnector({
    buildJobStore,
    env: testEnv({ K_SERVICE: "helmer-prod", GITHUB_CALLBACK_URL: "http://helmer.example/api/connectors/github/callback" }),
    fetchFn,
    lockDir: dir,
  });
  assert.equal(kServiceHttp.isConfigured(), false);

  // Two replicas sharing DurableStore + Redis
  const replicaA = createGitHubConnector({ buildJobStore, redis: fakeRedis, env: testEnv(), fetchFn, lockDir: dir });
  const replicaB = createGitHubConnector({ buildJobStore, redis: fakeRedis, env: testEnv(), fetchFn, lockDir: dir });

  // PKCE S256 sent on token exchange; invalid verifier rejected
  await assert.rejects(
    () => replicaA.verifyAndConnectFromCode({
      ownerId: "u-hard",
      code: "ok",
      codeVerifier: "bad_verifier_1234567890123456789012345678901234",
      requestedInstallationId: "24680",
    }),
    (e) => errCode(e) === "GITHUB_OAUTH_FAILED"
  );
  await replicaA.verifyAndConnectFromCode({
    ownerId: "u-hard",
    code: "ok",
    codeVerifier: "valid_verifier_12345678901234567890123456789012",
    requestedInstallationId: "24680",
  });
  assert.equal(lastOAuthBody.value.code_verifier, "valid_verifier_12345678901234567890123456789012");

  // Allowlist blocks unauthorized public repo BEFORE hitting /contents/
  await assert.rejects(
    () => replicaA.readFile("u-hard", { owner: "attacker", repo: "public-evil", path: "README.md" }),
    (e) => errCode(e) === "GITHUB_REPO_NOT_AUTHORIZED" && errStatus(e) === 403
  );

  // Control-char sanitization on readFile & Redis repos/tree cache hits
  const fileRead = await replicaA.readFile("u-hard", { owner: "acme", repo: "safe-repo", path: "index.js" });
  assert.equal(fileRead.content, "helloworld\n!");
  assert.equal(reposCallCount, 1);

  await replicaA.getRepoTree("u-hard", { owner: "acme", repo: "safe-repo" });
  await replicaA.getRepoTree("u-hard", { owner: "acme", repo: "safe-repo" });
  assert.equal(treeCallCount, 1); // Redis hit!
  assert.ok(redisGets > 0);

  // Transient 401 retries ONCE with fresh token and succeeds (bypass Redis repos cache so /installation/repositories is called)
  for (const k of [...redisStore.keys()]) {
    if (k.startsWith("helmer:gh:repos:v1:")) redisStore.delete(k);
  }
  failOnce401 = true;
  const tokBefore = tokenCallCount;
  await replicaA.listRepos("u-hard");
  assert.equal(tokenCallCount, tokBefore + 1);

  // Node 24 custom-reason abort propagates as AGENT_CANCELLED (NOT 502 GITHUB_API_ERROR)
  for (const k of [...redisStore.keys()]) {
    if (k.startsWith("helmer:gh:repos:v1:")) redisStore.delete(k);
  }
  abortTestMode = true;
  const cancelController = new AbortController();
  setTimeout(() => cancelController.abort(Object.assign(new Error("User stopped"), { code: "AGENT_CANCELLED" })), 20);
  await assert.rejects(
    () => replicaA.listRepos("u-hard", { signal: cancelController.signal }),
    (e) => errCode(e) === "AGENT_CANCELLED"
  );
  abortTestMode = false;

  // Replica B reads connected state -> Replica A disconnects -> Replica B MUST see disconnected (zero resurrection!)
  assert.equal(await replicaB.isConnected("u-hard"), true);
  await replicaA.disconnect("u-hard");
  assert.equal(await replicaB.isConnected("u-hard"), false);
  assert.equal((await replicaB.getStatus("u-hard")).status, "disconnected");
  await assert.rejects(
    () => replicaB.listRepos("u-hard"),
    (e) => errCode(e) === "GITHUB_NOT_CONNECTED"
  );

  // Reconnect & trigger real 404 revocation -> status persists as needs_reauth
  await replicaA.verifyAndConnectFromCode({ ownerId: "u-hard", code: "ok", requestedInstallationId: "24680" });
  revokeTokens = true;
  await assert.rejects(
    () => replicaA.getInstallationAccessToken("u-hard"),
    (e) => errCode(e) === "GITHUB_INSTALLATION_REVOKED"
  );
  const revStatus = await replicaB.getStatus("u-hard");
  assert.equal(revStatus.status, "needs_reauth");
  assert.equal(revStatus.connected, false);

  // Router tests: malformed % cookie returns 302 (never 500), ?manage=1 goes to install URL, PKCE S256 set
  const authStore = makeFakeAuthStore();
  const user = makeTestUser("router-hard-user");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; req.ownerId = user.id; req.auth = { sessionId: "s-h", user }; next(); });
  app.use("/api/connectors", createConnectorsRouter({ githubConnector: replicaA, authStore }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const conn = await fetch(`${base}/api/connectors/github/connect`, { redirect: "manual" });
    const loc = new URL(conn.headers.get("location"));
    assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
    assert.ok(loc.searchParams.get("code_challenge"));

    const manageConn = await fetch(`${base}/api/connectors/github/connect?from=chat&manage=1`, { redirect: "manual" });
    const manageLoc = new URL(manageConn.headers.get("location"));
    assert.equal(manageLoc.origin, "https://github.com");
    assert.equal(manageLoc.pathname, "/apps/helmer-connector/installations/new");

    const malformed = await fetch(`${base}/api/connectors/github/callback?state=12345678901234567890&code=abc`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=%E0%A4%A` },
    });
    assert.equal(malformed.status, 302);
    assert.equal(malformed.headers.get("location"), "/agent?connectors=1&github=error");
  } finally {
    server.close();
  }

  // Zero-LLM pre-check for GitHub 0-repo + mid-run revocation inline reconnect card
  const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-zero-"));
  const agentStore = new DurableStore(agentDir, { cloud: false, scoped: true });
  const chatRepo = new FileChatRepository(path.join(agentDir, "chats.json"), null, { cloud: false });
  await chatRepo.ensure();
  let llmCalls = 0;
  let ghMode = "zero";
  const mockGhForAgent = {
    isConfigured: () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true }),
    isConnected: async () => true,
    listRepos: async () => {
      if (ghMode === "zero") return { totalCount: 0, repositories: [] };
      return { totalCount: 1, repositories: [{ owner: "acme", name: "a", fullName: "acme/a" }] };
    },
    readFile: async () => {
      throw Object.assign(new Error("Revoked"), { code: "GITHUB_INSTALLATION_REVOKED", status: 403 });
    },
  };
  const agentService = createAgentService({
    buildJobStore: agentStore,
    chatRepository: chatRepo,
    githubConnector: mockGhForAgent,
    approvalSecret: "test-gh-zero-secret-1234567890",
    getVertexClientFn: () => ({
      models: {
        generateContent: async () => {
          llmCalls += 1;
          return {
            text: JSON.stringify({
              plan: ["Read file"],
              toolCalls: [{
                name: "github_read_file",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "acme", repoName: "a", repoPath: "README.md", repoRef: null, githubState: null, perPage: null,
              }],
              artifacts: [],
              summary: "",
              done: false,
            }),
          };
        },
      },
    }),
  });
  const ownerId = randomUUID();
  const agentUser = makeTestUser(ownerId);

  const zeroRun = await agentService.startRun({
    ownerId,
    prompt: "Check my repo",
    connectors: ["github"],
    idempotencyKey: "gh_zero_repo_key_0001",
    user: agentUser,
  });
  let snapZero = zeroRun.run;
  for (let i = 0; i < 40 && snapZero.status === "working"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    snapZero = await agentService.getRun(ownerId, zeroRun.run.runId);
  }
  assert.equal(llmCalls, 0);
  assert.equal(snapZero.connectorAction?.connector, "github");
  assert.equal(snapZero.connectorAction?.kind, "select_repo");
  assert.deepEqual(snapZero.connectorAction?.repositories, []);

  // Mid-run revocation triggers inline reconnect card
  ghMode = "revoke_mid_run";
  const revRun = await agentService.startRun({
    ownerId,
    prompt: "Read README.md",
    connectors: ["github"],
    idempotencyKey: "gh_midrun_revoke_0001",
    user: agentUser,
  });
  let snapRev = revRun.run;
  for (let i = 0; i < 40 && snapRev.status === "working"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    snapRev = await agentService.getRun(ownerId, revRun.run.runId);
  }
  assert.equal(snapRev.status, "completed");
  assert.equal(snapRev.connectorAction?.connector, "github");
  assert.equal(snapRev.connectorAction?.kind, "reconnect");
  assert.equal(snapRev.summary, "");
});

test("Audit regression: safeEqualStrings handles multi-byte UTF-8, github/connect returns 401 for Accept: */*, CAS prevents tombstone resurrection, disconnect fails closed on Redis outage, and cacheEpoch invalidates gh:tree/repos", async () => {
  // 1. Router: multi-byte UTF-8 state (same UTF-16 .length as ASCII cookie) never throws 500; Accept: */* returns 401 JSON
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gh-audit-reg-"));
  const cloudObjects = new Map();
  let etagSeq = 0;
  const makeCasStore = () => new DurableStore(dir, {
    cloud: true,
    scoped: true,
    prefix: "gh-audit",
    read: async (key) => {
      const entry = cloudObjects.get(key);
      if (!entry) return { record: null, etag: null, notFound: true };
      return { record: structuredClone(entry.record), etag: entry.etag, notFound: false };
    },
    write: async (key, record, expectedEtag) => {
      const current = cloudObjects.get(key);
      if (expectedEtag !== (current?.etag ?? null)) return false;
      etagSeq += 1;
      cloudObjects.set(key, { record: structuredClone(record), etag: `etag-${etagSeq}` });
      return true;
    },
    remove: async (key) => {
      cloudObjects.delete(key);
      return true;
    },
    list: async () => [],
    listPage: async () => ({ keys: [], cursor: undefined }),
  });

  const redisStore = new Map();
  let redisThrowsOnWrite = false;
  const redis = {
    isReady: true,
    async get(k) { return redisStore.has(k) ? redisStore.get(k) : null; },
    async set(k, v) {
      if (redisThrowsOnWrite) throw new Error("Redis write failed");
      redisStore.set(k, String(v));
      return "OK";
    },
    async del(k) {
      if (redisThrowsOnWrite) throw new Error("Redis del failed");
      return redisStore.delete(k) ? 1 : 0;
    },
  };

  let treeCalls = 0;
  let reposCalls = 0;
  let tokenCalls = 0;
  const { fetchFn } = createMemoryFetch({
    installations: [{ id: 88888, app_id: 6361095, repository_selection: "selected", account: { id: 1, login: "acme", type: "Organization" } }],
    repos: [{
      owner: { login: "acme" },
      name: "audit-repo",
      full_name: "acme/audit-repo",
      private: true,
      default_branch: "main",
      html_url: "https://github.com/acme/audit-repo",
    }],
    onRequest: (url) => {
      if (url.includes("/access_tokens")) {
        tokenCalls += 1;
        return jsonResponse({ token: `ghs_tok_${tokenCalls}`, expires_at: new Date(Date.now() + 50 * 60 * 1000).toISOString() });
      }
      if (url.includes("/installation/repositories")) {
        reposCalls += 1;
        return jsonResponse({
          total_count: 1,
          repositories: [{
            owner: { login: "acme" },
            name: "audit-repo",
            full_name: "acme/audit-repo",
            private: true,
            default_branch: "main",
            html_url: "https://github.com/acme/audit-repo",
          }],
        });
      }
      if (url.includes("/git/trees/")) {
        treeCalls += 1;
        return jsonResponse({ truncated: false, tree: [{ path: `v${treeCalls}.js`, type: "blob", size: 10 }] });
      }
      return null;
    },
  });

  const storeA = makeCasStore();
  const storeB = makeCasStore();
  const ghA = createGitHubConnector({ buildJobStore: storeA, redis, env: testEnv(), fetchFn, lockDir: dir });
  const ghB = createGitHubConnector({ buildJobStore: storeB, redis, env: testEnv(), fetchFn, lockDir: dir });
  const authStore = makeFakeAuthStore();

  let activeUser = null;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (activeUser) {
      req.user = activeUser;
      req.ownerId = activeUser.id;
      req.auth = { sessionId: "sess-audit", user: activeUser };
    }
    next();
  });
  app.use("/api/connectors", createConnectorsRouter({ githubConnector: ghA, authStore }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Unauthenticated Accept: */* returns 401 JSON (never 302 redirect)
    const apiRes = await fetch(`${base}/api/connectors/github/connect`, {
      redirect: "manual",
      headers: { Accept: "*/*" },
    });
    assert.equal(apiRes.status, 401);
    const apiBody = await apiRes.json();
    assert.equal(apiBody.code, "AUTH_REQUIRED");

    // Unauthenticated Accept: text/html redirects to /login?next=/agent
    const htmlRes = await fetch(`${base}/api/connectors/github/connect`, {
      redirect: "manual",
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    assert.equal(htmlRes.status, 302);
    assert.equal(htmlRes.headers.get("location"), "/login?next=/agent");

    // Multi-byte UTF-8 state with identical UTF-16 .length as ASCII cookie returns 302 (never 500 RangeError)
    activeUser = makeTestUser("audit-mb-user");
    const asciiState = "a".repeat(20);
    const multibyteState = "ə".repeat(20); // .length === 20, Buffer.byteLength === 40
    assert.equal(asciiState.length, multibyteState.length);
    const mbRes = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(multibyteState)}&code=abc`, {
      redirect: "manual",
      headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${asciiState}` },
    });
    assert.equal(mbRes.status, 302);
    assert.equal(mbRes.headers.get("location"), "/agent?connectors=1&github=error");

    // Connect user, warm repos + tree caches
    const ownerId = "audit-gh-owner";
    await ghA.verifyAndConnectFromCode({ ownerId, code: "ok", requestedInstallationId: "88888" });
    const t1 = await ghA.getRepoTree(ownerId, { owner: "acme", repo: "audit-repo" });
    assert.equal(t1.entries[0].path, "v1.js");
    assert.equal(treeCalls, 1);
    assert.equal(reposCalls, 1);

    // Second call hits Redis cache
    await ghB.getRepoTree(ownerId, { owner: "acme", repo: "audit-repo" });
    assert.equal(treeCalls, 1);

    // disconnect() fails closed when Redis throws
    redisThrowsOnWrite = true;
    await assert.rejects(
      () => ghA.disconnect(ownerId),
      (err) => errCode(err) === "EXECUTION_UNAVAILABLE" && errStatus(err) === 503
    );

    // disconnect() fails closed when Redis is offline (isReady: false)
    redisThrowsOnWrite = false;
    redis.isReady = false;
    await assert.rejects(
      () => ghA.disconnect(ownerId),
      (err) => errCode(err) === "EXECUTION_UNAVAILABLE" && errStatus(err) === 503
    );
    redis.isReady = true;

    // Reconnect -> invalidates old cacheEpoch (fetches fresh v2.js) -> deleteAllByOwner bumps cacheEpoch and tombstones record
    await ghA.verifyAndConnectFromCode({ ownerId, code: "ok", requestedInstallationId: "88888" });
    const t2 = await ghA.getRepoTree(ownerId, { owner: "acme", repo: "audit-repo" });
    assert.equal(t2.entries[0].path, "v2.js");
    await ghA.deleteAllByOwner(ownerId);
    assert.equal(await ghB.isConnected(ownerId), false);

    // Tombstone blocks resurrection from another replica's saveInstallation call
    await assert.rejects(
      () => ghB.verifyAndConnectFromCode({ ownerId, code: "ok", requestedInstallationId: "88888" }),
      (err) => errCode(err) === "ACCOUNT_DELETED" && errStatus(err) === 403
    );
    assert.equal(await ghA.isConnected(ownerId), false);
    assert.equal(await ghB.isConnected(ownerId), false);

    // Verify cacheEpoch bump caused a fresh fetch on a separate owner after disconnect -> reconnect
    const epochOwner = "audit-gh-epoch-owner";
    await ghA.verifyAndConnectFromCode({ ownerId: epochOwner, code: "ok", requestedInstallationId: "88888" });
    const prevTreeCalls = treeCalls;
    const prevReposCalls = reposCalls;
    const e1 = await ghA.getRepoTree(epochOwner, { owner: "acme", repo: "audit-repo" });
    assert.equal(treeCalls, prevTreeCalls + 1);
    assert.equal(reposCalls, prevReposCalls + 1);
    // Warmed hit
    await ghB.getRepoTree(epochOwner, { owner: "acme", repo: "audit-repo" });
    assert.equal(treeCalls, prevTreeCalls + 1);
    // Disconnect bumps epoch -> reconnect -> MUST miss old Redis tree & repos cache!
    await ghA.disconnect(epochOwner);
    await ghA.verifyAndConnectFromCode({ ownerId: epochOwner, code: "ok", requestedInstallationId: "88888" });
    const e2 = await ghB.getRepoTree(epochOwner, { owner: "acme", repo: "audit-repo" });
    assert.equal(treeCalls, prevTreeCalls + 2);
    assert.equal(reposCalls, prevReposCalls + 2);
    assert.notEqual(e1.entries[0].path, e2.entries[0].path);
  } finally {
    server.close();
  }
});
