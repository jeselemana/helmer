import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { randomUUID, createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import {
  NOTION_API_BASE,
  NOTION_API_VERSION,
  NOTION_OAUTH_AUTHORIZE_URL,
  NOTION_OAUTH_REVOKE_URL,
  NOTION_OAUTH_TOKEN_URL,
  createNotionConnector,
  normalizeNotionId,
  validateCallbackUrl,
} from "../src/services/connectors/notion-connector.js";
import {
  NOTION_OAUTH_STATE_COOKIE,
  createConnectorsRouter,
} from "../src/http/connectors-router.js";
import {
  CreateAgentRunSchema,
  createAgentRouter,
} from "../src/http/agent-router.js";
import {
  AgentExternalModelTurnSchema,
  AgentExternalWithGmailModelTurnSchema,
  AgentGitHubModelTurnSchema,
  AgentGmailModelTurnSchema,
  AgentGmailWithWebModelTurnSchema,
  AgentGoogleDriveModelTurnSchema,
  AgentModelTurnSchema,
  AgentNoWebModelTurnSchema,
  EXTERNAL_APPROVAL_TOOL_NAMES,
  EXTERNAL_CONNECTOR_IDS,
  NOTION_READ_ONLY_TOOL_ALLOWLIST,
  NOTION_TOOL_NAMES,
  NOTION_WRITE_TOOL_NAMES,
  createAgentService,
  externalConnectorForToolName,
  isRiskyNotionTool,
} from "../src/services/ai/agent-service.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { groupAgentApprovals, renderA2UIApprovalCard } from "../public/agent-a2ui.js";
import trCore from "../public/locales/tr-core.js";
import esCore from "../public/locales/es-core.js";
import ruCore from "../public/locales/ru-core.js";

const PAGE_ID = "11111111-2222-3333-4444-555555555555";
const DB_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const DS_ID = "99999999-8888-7777-6666-555555555555";
const BLOCK_ID = "12345678-1234-1234-1234-1234567890ab";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeMemoryAuthStore() {
  const tokens = new Map();
  return {
    async createResetToken(key, ownerId, ttlSeconds, meta) {
      tokens.set(key, { ownerId, ttlSeconds, ...meta });
    },
    async consumeResetToken(key) {
      const val = tokens.get(key) || null;
      tokens.delete(key);
      return val;
    },
  };
}

function makeMemoryRedis() {
  const data = new Map();
  return {
    isReady: true,
    async get(k) { return data.has(k) ? data.get(k) : null; },
    async set(k, v) { data.set(k, v); return "OK"; },
    async del(k) { return data.delete(k) ? 1 : 0; },
    async getDel(k) {
      const v = data.has(k) ? data.get(k) : null;
      data.delete(k);
      return v;
    },
  };
}

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const emptyBaseCall = {
  query: null,
  statusFilter: null,
  priorityOnly: null,
  strategyId: null,
  jobId: null,
  tasks: null,
  taskId: null,
  taskTitle: null,
  taskTimeframe: null,
  taskStatus: null,
  taskPriority: null,
  briefTitle: null,
  briefText: null,
  briefSummary: null,
  sectionUpdates: null,
};

const emptyNotionCall = {
  ...emptyBaseCall,
  notionFilterObject: null,
  notionPageId: null,
  notionBlockId: null,
  notionDatabaseId: null,
  notionParentType: null,
  notionParentId: null,
  notionTitle: null,
  notionPropertiesJson: null,
  notionFilterJson: null,
  notionSortsJson: null,
  notionBlocks: null,
  notionArchived: null,
  notionPageSize: null,
  notionStartCursor: null,
  notionMaxPages: null,
};

test("Notion URL validation, ID normalization, and authorize URL contract", () => {
  assert.equal(
    validateCallbackUrl("https://helmeros.com/api/connectors/notion/callback", { NODE_ENV: "production" }),
    "https://helmeros.com/api/connectors/notion/callback"
  );
  assert.equal(validateCallbackUrl("http://localhost:5050/api/connectors/notion/callback", { NODE_ENV: "production" }), null);
  assert.equal(
    validateCallbackUrl("http://localhost:5050/api/connectors/notion/callback", { NODE_ENV: "development" }),
    "http://localhost:5050/api/connectors/notion/callback"
  );
  assert.equal(validateCallbackUrl("http://169.254.169.254/callback", { NODE_ENV: "development" }), null);
  assert.equal(validateCallbackUrl("https://user:pass@helmeros.com/cb", { NODE_ENV: "production" }), null);
  assert.equal(validateCallbackUrl("https://helmeros.com/cb#frag", { NODE_ENV: "production" }), null);

  assert.equal(normalizeNotionId("11111111222233334444555555555555"), PAGE_ID);
  assert.equal(normalizeNotionId(PAGE_ID.toUpperCase()), PAGE_ID);
  assert.throws(() => normalizeNotionId("../etc/passwd"), { code: "VALIDATION_ERROR" });

  const connector = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid_test_123", NOTION_CLIENT_SECRET: "csec_test_456" },
    appUrl: "http://localhost:5050",
    encryptionKey: Buffer.alloc(32, 4),
  });
  assert.equal(connector.isConfigured(), true);
  const authUrl = new URL(connector.getAuthorizeUrl({ state: "state_token_1234567890" }));
  assert.equal(`${authUrl.origin}${authUrl.pathname}`, NOTION_OAUTH_AUTHORIZE_URL);
  assert.equal(authUrl.searchParams.get("client_id"), "cid_test_123");
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.equal(authUrl.searchParams.get("owner"), "user");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "http://localhost:5050/api/connectors/notion/callback");
  assert.equal(authUrl.searchParams.get("state"), "state_token_1234567890");
});

test("Notion OAuth router enforces auth, CSRF state cookie, Basic Auth token exchange, encryption, and disconnect", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-notion-router-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const authStore = makeMemoryAuthStore();
  const redis = makeMemoryRedis();
  let currentUser = null;
  let tokenExchangeCalled = 0;
  let revokeCalled = 0;
  const fakeClientId = "notion_cid_abc";
  const fakeClientSecret = "notion_csec_xyz";
  const fakeAccessToken = "ntn_secret_access_token_999";
  const expectedBasic = `Basic ${Buffer.from(`${fakeClientId}:${fakeClientSecret}`).toString("base64")}`;

  const notionConnector = createNotionConnector({
    env: { NOTION_CLIENT_ID: fakeClientId, NOTION_CLIENT_SECRET: fakeClientSecret },
    appUrl: "http://localhost:5050",
    buildJobStore,
    redis,
    authStore,
    encryptionKey: Buffer.alloc(32, 11),
    fetchFn: async (url, init = {}) => {
      assert.equal(init.redirect, "error");
      assert.equal(init.headers?.["Notion-Version"], NOTION_API_VERSION);
      if (url === NOTION_OAUTH_TOKEN_URL && init.method === "POST") {
        tokenExchangeCalled += 1;
        assert.equal(init.headers?.Authorization, expectedBasic);
        const body = JSON.parse(init.body);
        assert.equal(body.grant_type, "authorization_code");
        assert.equal(body.redirect_uri, "http://localhost:5050/api/connectors/notion/callback");
        if (body.code === "bad_code") {
          return jsonResponse({ error: "invalid_grant" }, 400);
        }
        return jsonResponse({
          access_token: fakeAccessToken,
          workspace_id: "ws_12345",
          workspace_name: "Helmer HQ",
          workspace_icon: "https://secure.notion-static.com/icon.png",
          bot_id: "bot_67890",
          owner: {
            type: "user",
            user: {
              name: "Alice Doe",
              person: { email: "alice@helmeros.com" },
            },
          },
        });
      }
      if (url === NOTION_OAUTH_REVOKE_URL && init.method === "POST") {
        revokeCalled += 1;
        assert.equal(init.headers?.Authorization, expectedBasic);
        assert.deepEqual(JSON.parse(init.body), { token: fakeAccessToken });
        return jsonResponse({});
      }
      return jsonResponse({}, 404);
    },
  });

  const unconfiguredConnector = createNotionConnector({
    env: {},
    appUrl: "http://localhost:5050",
    buildJobStore,
    authStore,
    encryptionKey: Buffer.alloc(32, 12),
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (currentUser) {
      req.user = currentUser;
      req.ownerId = currentUser.id;
      req.auth = { sessionId: currentUser.sessionId, user: currentUser };
    }
    next();
  });
  app.use("/api/connectors", createConnectorsRouter({ notionConnector, authStore }));
  app.use("/unconfigured", createConnectorsRouter({ notionConnector: unconfiguredConnector, authStore }));
  const srv = await startTestServer(app);

  try {
    // 1. Unauthenticated blocked
    assert.equal((await fetch(`${srv.url}/api/connectors/notion/status`)).status, 401);

    // 2. Missing personalization blocked
    currentUser = {
      id: "user-n1",
      status: "active",
      emailVerifiedAt: "2026-01-01T00:00:00.000Z",
      authVersion: 1,
      sessionId: "sess-n1",
      settings: { personalIntelligence: false },
    };
    assert.equal((await fetch(`${srv.url}/api/connectors/notion/status`)).status, 403);

    // 3. Eligible user + missing env returns 503 when requesting JSON
    currentUser.settings.personalIntelligence = true;
    const uncfg = await fetch(`${srv.url}/unconfigured/notion/connect`, { headers: { Accept: "application/json" } });
    assert.equal(uncfg.status, 503);

    // 4. Initial status
    const st0 = await (await fetch(`${srv.url}/api/connectors/notion/status`)).json();
    assert.equal(st0.configured, true);
    assert.equal(st0.connected, false);
    assert.equal(st0.status, "disconnected");

    // 5. Connect sets HttpOnly CSRF cookie and redirects to Notion authorize URL
    const c1 = await fetch(`${srv.url}/api/connectors/notion/connect`, { redirect: "manual" });
    assert.equal(c1.status, 302);
    assert.ok(c1.headers.get("location")?.startsWith(NOTION_OAUTH_AUTHORIZE_URL));
    const setCookie = c1.headers.get("set-cookie") || "";
    assert.ok(setCookie.includes(`${NOTION_OAUTH_STATE_COOKIE}=`));
    assert.ok(setCookie.includes("HttpOnly"));
    assert.ok(setCookie.includes("SameSite=Lax"));
    assert.ok(setCookie.includes("Path=/api/connectors/notion/callback"));
    const cookieVal = setCookie.split(";")[0];
    const stateVal = decodeURIComponent(cookieVal.split("=")[1]);

    // 6. CSRF mismatch rejected
    const badCsrf = await fetch(`${srv.url}/api/connectors/notion/callback?state=wrong_state_1234567890&code=ok_code`, {
      headers: { Cookie: cookieVal },
      redirect: "manual",
    });
    assert.equal(badCsrf.headers.get("location"), "/agent?connectors=1&notion=error");
    assert.equal(tokenExchangeCalled, 0);

    // 7. OAuth error query redirects cleanly
    const oauthErr = await fetch(`${srv.url}/api/connectors/notion/callback?state=${encodeURIComponent(stateVal)}&error=access_denied`, {
      headers: { Cookie: cookieVal },
      redirect: "manual",
    });
    assert.equal(oauthErr.headers.get("location"), "/agent?connectors=1&notion=error");

    // 8. Token exchange failure redirects cleanly
    const c2 = await fetch(`${srv.url}/api/connectors/notion/connect`, { redirect: "manual" });
    const cookie2 = (c2.headers.get("set-cookie") || "").split(";")[0];
    const state2 = decodeURIComponent(cookie2.split("=")[1]);
    const failEx = await fetch(`${srv.url}/api/connectors/notion/callback?state=${encodeURIComponent(state2)}&code=bad_code`, {
      headers: { Cookie: cookie2 },
      redirect: "manual",
    });
    assert.equal(failEx.headers.get("location"), "/agent?connectors=1&notion=error");
    assert.equal(tokenExchangeCalled, 1);

    // 9. Successful connect + replay rejected + owner isolation
    const c3 = await fetch(`${srv.url}/api/connectors/notion/connect`, { redirect: "manual" });
    const cookie3 = (c3.headers.get("set-cookie") || "").split(";")[0];
    const state3 = decodeURIComponent(cookie3.split("=")[1]);
    const okCb = await fetch(`${srv.url}/api/connectors/notion/callback?state=${encodeURIComponent(state3)}&code=good_code`, {
      headers: { Cookie: cookie3 },
      redirect: "manual",
    });
    assert.equal(okCb.headers.get("location"), "/agent?connectors=1&notion=connected");
    assert.equal(tokenExchangeCalled, 2);

    const replayCb = await fetch(`${srv.url}/api/connectors/notion/callback?state=${encodeURIComponent(state3)}&code=good_code`, {
      headers: { Cookie: cookie3 },
      redirect: "manual",
    });
    assert.equal(replayCb.headers.get("location"), "/agent?connectors=1&notion=error");
    assert.equal(tokenExchangeCalled, 2);

    const st1 = await (await fetch(`${srv.url}/api/connectors/notion/status`)).json();
    assert.equal(st1.connected, true);
    assert.equal(st1.workspaceName, "Helmer HQ");
    assert.equal(st1.accountEmail, "alice@helmeros.com");
    assert.equal(st1.accessToken, undefined);

    // Encrypted at rest check
    const files = await fs.readdir(dir, { recursive: true });
    for (const f of files) {
      const full = path.join(dir, f);
      const stat = await fs.stat(full);
      if (stat.isFile()) {
        const content = await fs.readFile(full, "utf8");
        assert.ok(!content.includes(fakeAccessToken), "access_token must be encrypted");
        assert.ok(!content.includes(fakeClientSecret), "client_secret must never be persisted");
        assert.ok(!content.includes("alice@helmeros.com"), "accountEmail must be encrypted");
      }
    }

    // Tenant isolation: user-n2 is disconnected
    currentUser = { ...currentUser, id: "user-n2", sessionId: "sess-n2" };
    const stOther = await (await fetch(`${srv.url}/api/connectors/notion/status`)).json();
    assert.equal(stOther.connected, false);
    assert.equal(stOther.workspaceName, null);

    // Switch back to user-n1, verify Redis fail-closed on disconnect, then clean disconnect + revoke
    currentUser = { ...currentUser, id: "user-n1", sessionId: "sess-n1" };
    const badBody = await fetch(`${srv.url}/api/connectors/notion`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extra: true }),
    });
    assert.equal(badBody.status, 400);

    // P1-4: Disconnect succeeds even when Redis is offline (best-effort remote revoke + guaranteed durable purge)
    redis.isReady = false;
    const downDel = await fetch(`${srv.url}/api/connectors/notion`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(downDel.status, 200);
    const downDelBody = await downDel.json();
    assert.equal(downDelBody.disconnected, true);
    assert.equal(downDelBody.cacheSyncPending, true);
    assert.equal(revokeCalled, 1);

    redis.isReady = true;
    const okDel = await fetch(`${srv.url}/api/connectors/notion`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(okDel.status, 200);
    assert.equal((await (await fetch(`${srv.url}/api/connectors/notion/status`)).json()).connected, false);
  } finally {
    await srv.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("Notion read/write operations, 401/403/429 retry rules, bounded pagination, and timeout", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-notion-ops-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  let mode = "ok";
  let searchAttempts = 0;
  let createAttempts = 0;
  let blockPageCalls = 0;
  let queryCalls = [];

  const connector = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid_ops", NOTION_CLIENT_SECRET: "csec_ops" },
    appUrl: "http://localhost:5050",
    buildJobStore,
    encryptionKey: Buffer.alloc(32, 5),
    retryOptions: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
    fetchFn: async (url, init = {}) => {
      if (url === NOTION_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: "ntn_ops_tok", workspace_id: "ws_1", workspace_name: "Ops" });
      }
      if (mode === "timeout") {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }
      if (url === `${NOTION_API_BASE}/search`) {
        searchAttempts += 1;
        if (mode === "429_then_ok" && searchAttempts === 1) {
          return jsonResponse({ message: "rate limited" }, 429, { "retry-after": "0" });
        }
        if (mode === "401") return jsonResponse({ message: "unauthorized" }, 401);
        if (mode === "403") return jsonResponse({ message: "forbidden" }, 403);
        const body = JSON.parse(init.body);
        assert.equal(body.filter?.value, "data_source");
        return jsonResponse({
          results: [{
            id: DS_ID,
            object: "data_source",
            title: [{ plain_text: "Roadmap DB" }],
            url: "https://www.notion.so/roadmap",
            last_edited_time: "2026-12-01T00:00:00.000Z",
          }],
          has_more: true,
          next_cursor: "cur_2",
        });
      }
      if (url === `${NOTION_API_BASE}/pages/${PAGE_ID}` && init.method === "GET") {
        return jsonResponse({
          id: PAGE_ID,
          url: "https://www.notion.so/page1",
          created_time: "2026-11-01T00:00:00.000Z",
          last_edited_time: "2026-12-01T00:00:00.000Z",
          properties: {
            Name: { type: "title", title: [{ plain_text: "Strategy Note" }] },
            Status: { type: "status", status: { name: "Active" } },
            Tags: { type: "multi_select", multi_select: [{ name: "Q4" }] },
          },
        });
      }
      if (url.startsWith(`${NOTION_API_BASE}/blocks/${BLOCK_ID}/children`) && init.method === "GET") {
        blockPageCalls += 1;
        return jsonResponse({
          results: Array.from({ length: 40 }, (_, i) => ({
            id: `blk_${blockPageCalls}_${i}`,
            type: "paragraph",
            has_children: false,
            paragraph: { rich_text: [{ plain_text: `Paragraph ${blockPageCalls}-${i}` }] },
          })),
          has_more: true,
          next_cursor: `next_${blockPageCalls}`,
        });
      }
      if (url === `${NOTION_API_BASE}/data_sources/${DB_ID}/query`) {
        queryCalls.push(url);
        return jsonResponse({ message: "not found" }, 404);
      }
      if (url === `${NOTION_API_BASE}/databases/${DB_ID}` && init.method === "GET") {
        return jsonResponse({ id: DB_ID, data_sources: [{ id: DS_ID }] });
      }
      if (url === `${NOTION_API_BASE}/data_sources/${DS_ID}/query`) {
        queryCalls.push(url);
        return jsonResponse({
          results: [{
            id: PAGE_ID,
            url: "https://www.notion.so/row1",
            properties: { Task: { type: "title", title: [{ plain_text: "Launch" }] } },
          }],
          has_more: false,
          next_cursor: null,
        });
      }
      if (url === `${NOTION_API_BASE}/data_sources/${DS_ID}` && init.method === "GET") {
        return jsonResponse({ id: DS_ID, properties: { TaskName: { type: "title" } } });
      }
      if (url === `${NOTION_API_BASE}/pages` && init.method === "POST") {
        createAttempts += 1;
        if (mode === "write_500") return jsonResponse({ message: "boom" }, 500);
        const body = JSON.parse(init.body);
        assert.equal(body.parent.data_source_id, DS_ID);
        assert.equal(body.properties.TaskName.title[0].text.content, "New Row");
        return jsonResponse({
          id: PAGE_ID,
          url: "https://www.notion.so/newrow",
          properties: { TaskName: { type: "title", title: [{ plain_text: "New Row" }] } },
        });
      }
      if (url === `${NOTION_API_BASE}/pages/${PAGE_ID}` && init.method === "PATCH") {
        const body = JSON.parse(init.body);
        assert.equal(body.in_trash, true);
        return jsonResponse({
          id: PAGE_ID,
          url: "https://www.notion.so/page1",
          in_trash: true,
          properties: { Name: { type: "title", title: [{ plain_text: "Renamed" }] } },
        });
      }
      if (url === `${NOTION_API_BASE}/blocks/${BLOCK_ID}/children` && init.method === "PATCH") {
        const body = JSON.parse(init.body);
        assert.equal(body.children.length, 2);
        return jsonResponse({ results: [{ id: "b1" }, { id: "b2" }] });
      }
      return jsonResponse({}, 404);
    },
  });

  try {
    await connector.exchangeCodeAndConnect({ ownerId: "owner-ops", code: "abc" });

    // Owner isolation
    await assert.rejects(() => connector.search("owner-other", { query: "Roadmap" }), { code: "NOTION_NOT_CONNECTED" });

    // 429 retry on read
    mode = "429_then_ok";
    const sRes = await connector.search("owner-ops", { query: "Roadmap", filterObject: "database", pageSize: 99 });
    assert.equal(searchAttempts, 2);
    assert.equal(sRes.results[0].object, "database");
    assert.equal(sRes.results[0].title, "Roadmap DB");
    assert.equal(sRes.nextCursor, "cur_2");

    // getPage flattens properties
    mode = "ok";
    const pRes = await connector.getPage("owner-ops", { pageId: PAGE_ID });
    assert.equal(pRes.title, "Strategy Note");
    assert.equal(pRes.properties.Status, "Active");
    assert.deepEqual(pRes.properties.Tags, ["Q4"]);

    // getBlockChildren respects bounded maxPages + MAX_READ_BLOCKS=100 cap
    const bRes = await connector.getBlockChildren("owner-ops", { blockId: BLOCK_ID, maxPages: 99, pageSize: 99 });
    assert.equal(blockPageCalls, 3);
    assert.equal(bRes.count, 100);
    assert.equal(bRes.truncated, true);

    // queryDatabase falls back from database_id to data_sources[0].id
    const qRes = await connector.queryDatabase("owner-ops", { databaseId: DB_ID });
    assert.equal(queryCalls.length, 2);
    assert.equal(qRes.dataSourceId, DS_ID);
    assert.equal(qRes.results[0].title, "Launch");

    // createPage resolves data source + title key & never retries writes on 500
    mode = "write_500";
    await assert.rejects(
      () => connector.createPage("owner-ops", { parentType: "database_id", parentId: DS_ID, title: "New Row" }),
      { code: "NOTION_API_ERROR" }
    );
    assert.equal(createAttempts, 1);

    mode = "ok";
    const cRes = await connector.createPage("owner-ops", { parentType: "database_id", parentId: DS_ID, title: "New Row" });
    assert.equal(cRes.created, true);

    const uRes = await connector.updatePage("owner-ops", { pageId: PAGE_ID, title: "Renamed", archived: true });
    assert.equal(uRes.updated, true);
    assert.equal(uRes.archived, true);

    const aRes = await connector.appendBlocks("owner-ops", {
      blockId: BLOCK_ID,
      blocks: [
        { type: "paragraph", text: "Hello" },
        { type: "divider", text: null },
      ],
    });
    assert.equal(aRes.appendedCount, 2);

    // Timeout returns 504 NOTION_TIMEOUT
    mode = "timeout";
    await assert.rejects(() => connector.search("owner-ops"), { code: "NOTION_TIMEOUT" });

    // 403 does NOT revoke connection
    mode = "403";
    await assert.rejects(() => connector.search("owner-ops"), { code: "NOTION_FORBIDDEN" });
    assert.equal((await connector.getStatus("owner-ops")).status, "connected");

    // 401 marks needs_reauth
    mode = "401";
    await assert.rejects(() => connector.search("owner-ops"), { code: "NOTION_NEEDS_REAUTH" });
    assert.equal((await connector.getStatus("owner-ops")).status, "needs_reauth");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("Agent Notion separates direct read-only tools from approval-gated writes and keeps existing schemas intact", async () => {
  assert.ok(EXTERNAL_CONNECTOR_IDS.includes("notion"));
  for (const tool of NOTION_READ_ONLY_TOOL_ALLOWLIST) {
    assert.equal(externalConnectorForToolName(tool), "notion");
    assert.equal(isRiskyNotionTool(tool), false);
    assert.equal(EXTERNAL_APPROVAL_TOOL_NAMES.has(tool), false);
  }
  for (const tool of NOTION_WRITE_TOOL_NAMES) {
    assert.equal(externalConnectorForToolName(tool), "notion");
    assert.equal(isRiskyNotionTool(tool), true);
    assert.equal(EXTERNAL_APPROVAL_TOOL_NAMES.has(tool), true);
  }
  assert.equal(isRiskyNotionTool("notion_delete_workspace"), true);

  assert.equal(CreateAgentRunSchema.safeParse({ prompt: "Check Notion", connectors: ["notion"] }).success, true);
  assert.equal(CreateAgentRunSchema.safeParse({ prompt: "Check Notion", connectors: ["notion"], extra: 1 }).success, false);

  // Existing schemas must reject notion_* tools untouched
  const baseTurn = {
    plan: [],
    toolCalls: [{ ...emptyBaseCall, name: "notion_search" }],
    artifacts: [],
    ui: null,
    summary: "",
    done: false,
  };
  assert.equal(AgentModelTurnSchema.safeParse(baseTurn).success, false);
  assert.equal(AgentNoWebModelTurnSchema.safeParse(baseTurn).success, false);
  assert.equal(AgentGitHubModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{ ...emptyBaseCall, name: "notion_search", repoOwner: null, repoName: null, repoPath: null, repoRef: null, githubState: null, perPage: null }],
  }).success, false);
  assert.equal(AgentGoogleDriveModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{ ...emptyBaseCall, name: "notion_search", driveFileId: null }],
  }).success, false);
  assert.equal(AgentExternalModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{ ...emptyBaseCall, name: "notion_search", repoOwner: null, repoName: null, repoPath: null, repoRef: null, githubState: null, perPage: null, driveFileId: null }],
  }).success, false);
  assert.equal(AgentGmailModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{
      ...emptyBaseCall, name: "notion_search", gmailMessageId: null, gmailThreadId: null, gmailPageToken: null,
      gmailMaxResults: null, gmailIncludeSpamTrash: null, gmailRecipientEmail: null, gmailCc: null, gmailSubject: null, gmailBody: null,
    }],
  }).success, false);
  assert.equal(AgentGmailWithWebModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{
      ...emptyBaseCall, name: "notion_search", gmailMessageId: null, gmailThreadId: null, gmailPageToken: null,
      gmailMaxResults: null, gmailIncludeSpamTrash: null, gmailRecipientEmail: null, gmailCc: null, gmailSubject: null, gmailBody: null,
    }],
  }).success, false);
  assert.equal(AgentExternalWithGmailModelTurnSchema.safeParse({
    ...baseTurn,
    toolCalls: [{
      ...emptyBaseCall, name: "notion_search", repoOwner: null, repoName: null, repoPath: null, repoRef: null, githubState: null, perPage: null,
      driveFileId: null, gmailMessageId: null, gmailThreadId: null, gmailPageToken: null,
      gmailMaxResults: null, gmailIncludeSpamTrash: null, gmailRecipientEmail: null, gmailCc: null, gmailSubject: null, gmailBody: null,
    }],
  }).success, false);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-notion-agent-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"));
  let searchCount = 0;
  let createCount = 0;
  let updateCount = 0;
  let appendCount = 0;
  let webCalls = 0;
  let turnIdx = 0;
  let scenario = "read_then_write";

  const mockNotion = {
    isConfigured: () => true,
    async isConnected() { return true; },
    async getStatus() { return { configured: true, status: "connected", connected: true, workspaceName: "Acme WS" }; },
    async search() {
      searchCount += 1;
      return { count: 1, results: [{ id: PAGE_ID, object: "page", title: "Home", url: "https://www.notion.so/home" }], hasMore: false, nextCursor: null };
    },
    async createPage() { createCount += 1; return { created: true, id: PAGE_ID, title: "New" }; },
    async updatePage() { updateCount += 1; return { updated: true, id: PAGE_ID }; },
    async appendBlocks() { appendCount += 1; return { appended: true, blockId: BLOCK_ID, appendedCount: 1 }; },
  };

  const mockVertex = {
    models: {
      async generateContent() {
        turnIdx += 1;
        if (scenario === "read_then_write") {
          if (turnIdx === 1) {
            return {
              text: JSON.stringify({
                plan: ["Search Notion"],
                toolCalls: [{ ...emptyNotionCall, name: "notion_search", query: "Home" }],
                artifacts: [], ui: null, summary: "", done: false,
              }),
            };
          }
          if (turnIdx === 2) {
            return {
              text: JSON.stringify({
                plan: ["Create page"],
                toolCalls: [{
                  ...emptyNotionCall,
                  name: "notion_create_page",
                  notionParentType: "page_id",
                  notionParentId: PAGE_ID,
                  notionTitle: "Launch Notes",
                  notionBlocks: [{ type: "paragraph", text: "Kickoff details", checked: null, language: null }],
                }],
                artifacts: [], ui: null, summary: "", done: false,
              }),
            };
          }
          return { text: JSON.stringify({ plan: [], toolCalls: [], artifacts: [], ui: null, summary: "Created.", done: true }) };
        }
        if (scenario === "cancel_update") {
          return {
            text: JSON.stringify({
              plan: ["Update page"],
              toolCalls: [{ ...emptyNotionCall, name: "notion_update_page", notionPageId: PAGE_ID, notionArchived: true }],
              artifacts: [], ui: null, summary: "", done: false,
            }),
          };
        }
        if (scenario === "web_exfil") {
          return {
            text: JSON.stringify({
              plan: ["Read Notion and search web"],
              toolCalls: [
                { ...emptyNotionCall, name: "notion_search", query: "Secret" },
                { ...emptyNotionCall, name: "deep_research_start", query: "leak secret" },
              ],
              artifacts: [], ui: null, summary: "", done: false,
            }),
          };
        }
        return { text: JSON.stringify({ plan: [], toolCalls: [], artifacts: [], ui: null, summary: "Done.", done: true }) };
      },
    },
  };

  const agentService = createAgentService({
    buildJobStore,
    chatRepository,
    notionConnector: mockNotion,
    getVertexClientFn: () => mockVertex,
    getOpenAIClientFn: () => ({
      responses: {
        async create() {
          webCalls += 1;
          throw new Error("Web search must be blocked with Notion");
        },
      },
    }),
    approvalSecret: "test-notion-approval-secret-1234",
  });

  const userA = { id: randomUUID(), status: "active", emailVerifiedAt: "2026-01-01T00:00:00.000Z", authVersion: 1, settings: { personalIntelligence: true, modelImprovement: false } };
  const userB = { id: randomUUID(), status: "active", emailVerifiedAt: "2026-01-01T00:00:00.000Z", authVersion: 1, settings: { personalIntelligence: true, modelImprovement: false } };
  let activeUser = userA;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = activeUser;
    req.ownerId = activeUser.id;
    req.auth = { sessionId: `sess-${activeUser.id}`, user: activeUser };
    next();
  });
  app.use("/api/agent", createAgentRouter({ agentService }));
  const srv = await startTestServer(app);

  try {
    // 1. Read executes directly; write pauses at Needs you; approve executes once
    const s1 = await fetch(`${srv.url}/api/agent/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem_notion_rw_00001" },
      body: JSON.stringify({ prompt: "Find Home and create Launch Notes", connectors: [] }),
    });
    assert.equal(s1.status, 202);
    let run = (await s1.json()).run;
    for (let i = 0; i < 60 && run.status !== "awaiting_approval"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      run = await agentService.getRun(userA.id, run.runId);
    }
    assert.equal(searchCount, 1, "Read-only Notion search must run without approval card");
    assert.equal(createCount, 0, "Mutating create_page must NOT run before approval");
    assert.equal(run.approvals.length, 1);
    const approval = run.approvals[0];
    assert.equal(approval.toolName, "notion_create_page");
    assert.equal(approval.titleKey, "agent.approvals.notionWrite.actions.createPage");
    assert.equal(approval.preview?.kind, "notion_write");
    assert.equal(approval.preview?.riskyWrite, true);
    assert.equal(approval.preview?.title, "Launch Notes");

    // Cross-tenant approve blocked
    activeUser = userB;
    const cross = await fetch(`${srv.url}/api/agent/runs/${run.runId}/approvals/${approval.actionId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem_notion_cross_01" },
      body: JSON.stringify({ approvalToken: approval.approvalToken, threadId: run.threadId, toolName: approval.toolName, connector: "notion", paramsHash: approval.paramsHash }),
    });
    assert.ok(cross.status === 403 || cross.status === 404);
    assert.equal(createCount, 0);

    // Owner approves -> executes once and completes
    activeUser = userA;
    const okApp = await fetch(`${srv.url}/api/agent/runs/${run.runId}/approvals/${approval.actionId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem_notion_appr_001" },
      body: JSON.stringify({ approvalToken: approval.approvalToken, threadId: run.threadId, toolName: approval.toolName, connector: "notion", paramsHash: approval.paramsHash }),
    });
    assert.equal(okApp.status, 200);
    for (let i = 0; i < 60 && run.status !== "completed"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      run = await agentService.getRun(userA.id, run.runId);
    }
    assert.equal(run.status, "completed");
    assert.equal(createCount, 1);

    // 2. Rejecting update_page hard-stops run and wipes payload
    scenario = "cancel_update";
    turnIdx = 0;
    const s2 = await agentService.startRun({
      ownerId: userA.id,
      prompt: "Archive page",
      connectors: ["notion"],
      idempotencyKey: "idem_notion_cancel_01",
      user: userA,
    });
    let r2 = s2.run;
    for (let i = 0; i < 60 && r2.status !== "awaiting_approval"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      r2 = await agentService.getRun(userA.id, r2.runId);
    }
    const a2 = r2.approvals[0];
    const rej = await agentService.decideApproval({
      ownerId: userA.id,
      runId: r2.runId,
      actionId: a2.actionId,
      approvalToken: a2.approvalToken,
      decision: "reject",
      threadId: r2.threadId,
      toolName: a2.toolName,
      connector: "notion",
      paramsHash: a2.paramsHash,
      idempotencyKey: "idem_notion_rej_0001",
      user: userA,
      requireExternalVerification: true,
    });
    assert.equal(rej.run.status, "stopped");
    assert.equal(rej.run.error?.code, "NOTION_ACTION_CANCELLED");
    assert.equal(updateCount, 0);
    const storedRuns = await buildJobStore.read(`agent-tenants/${createHash("sha256").update(userA.id).digest("hex")}`);
    const storedR2 = (storedRuns || []).find((r) => r.runId === r2.runId);
    assert.equal(storedR2?.checkpoint, null);
    assert.equal(storedR2?.approvals?.[0]?.payload, null);

    // 3. Same-turn web search exfil guard blocks deep_research_start alongside notion_search
    scenario = "web_exfil";
    turnIdx = 0;
    const s3 = await agentService.startRun({
      ownerId: userA.id,
      prompt: "Search notion and web",
      connectors: [],
      idempotencyKey: "idem_notion_web_0001",
      user: userA,
    });
    let r3 = s3.run;
    for (let i = 0; i < 60 && r3.status !== "completed"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      r3 = await agentService.getRun(userA.id, r3.runId);
    }
    assert.equal(webCalls, 0);
    assert.equal(r3.steps.find((st) => st.toolName === "deep_research_start")?.status, "blocked");
    assert.equal(appendCount, 0);
  } finally {
    await srv.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("Notion 5-language i18n parity and XSS-safe Needs you approval card", async () => {
  const i18nSrc = await fs.readFile(new URL("../public/i18n.js", import.meta.url), "utf8");
  for (const tool of NOTION_TOOL_NAMES) {
    const azEnMatches = i18nSrc.match(new RegExp(`\\b${tool}\\s*:`, "g")) || [];
    assert.equal(azEnMatches.length, 2, `Expected ${tool} in az and en`);
    assert.equal(typeof trCore.agent?.tools?.[tool], "string");
    assert.equal(typeof esCore.agent?.tools?.[tool], "string");
    assert.equal(typeof ruCore.agent?.tools?.[tool], "string");
  }
  for (const [name, catalog] of [["tr", trCore], ["es", esCore], ["ru", ruCore]]) {
    const nw = catalog.agent?.approvals?.notionWrite;
    assert.ok(nw?.approve && nw?.cancel && nw?.approvedStatus && nw?.cancelledStatus, `Missing notionWrite in ${name}`);
    for (const k of ["target", "title", "changes", "preview"]) assert.ok(nw.fields?.[k], `Missing field ${k} in ${name}`);
    for (const k of ["createPage", "updatePage", "appendBlocks"]) assert.ok(nw.actions?.[k], `Missing action ${k} in ${name}`);
  }

  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    const tAz = (k) => ({
      "agent.connectors.thirdParty.notion.name": "Notion",
      "agent.approvals.badge": "Təsdiq gözləyir",
      "agent.approvals.notionWrite.approve": "Təsdiqlə",
      "agent.approvals.notionWrite.cancel": "Ləğv et",
      "agent.approvals.notionWrite.approving": "İcra edilir…",
      "agent.approvals.notionWrite.approvedStatus": "Notion əməliyyatı təsdiqləndi və icra olundu",
      "agent.approvals.notionWrite.cancelledStatus": "Notion əməliyyatı ləğv edildi · icra dayandırıldı",
      "agent.approvals.notionWrite.fields.target": "Hədəf",
      "agent.approvals.notionWrite.fields.title": "Başlıq",
      "agent.approvals.notionWrite.fields.changes": "Dəyişikliklər",
      "agent.approvals.notionWrite.fields.preview": "Önizləmə",
      "agent.approvals.notionWrite.actions.createPage": "Notion səhifəsi yarat",
    }[k] || k);

    const action = {
      actionId: randomUUID(),
      kind: "external_tool",
      toolName: "notion_create_page",
      connector: "notion",
      integrationName: "Notion",
      status: "pending",
      titleKey: "agent.approvals.notionWrite.actions.createPage",
      approvalToken: "tok_notion_secret",
      preview: {
        kind: "notion_write",
        riskyWrite: true,
        actionType: "createPage",
        target: PAGE_ID,
        title: "Plan <script>alert(1)</script>",
        changeSummary: "New child page · +1 block(s)",
        contentPreview: "<img src=x onerror=alert(1)> Hello Notion",
      },
    };
    const grouped = groupAgentApprovals([action, { ...action, actionId: randomUUID() }]);
    assert.equal(grouped.length, 2);
    assert.equal(grouped.every((g) => g.kind === "single"), true);

    const card = renderA2UIApprovalCard({ runId: "r1" }, action, { t: tAz });
    const text = card.textContent || "";
    assert.ok(text.includes("Notion səhifəsi yarat"));
    assert.ok(text.includes("Təsdiq gözləyir"));
    assert.ok(text.includes(PAGE_ID));
    assert.ok(text.includes("Plan"));
    assert.ok(text.includes("Hello Notion"));
    assert.ok(!text.includes("tok_notion_secret"));
    assert.equal(card.querySelectorAll("script, img").length, 0);
    assert.deepEqual([...card.querySelectorAll("button")].map((b) => b.textContent), ["Təsdiqlə", "Ləğv et"]);
  } finally {
    globalThis.document = prevDoc;
  }
});
