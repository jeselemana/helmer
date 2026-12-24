import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { JSDOM } from "jsdom";
import { zodTextFormat } from "openai/helpers/zod";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { AgentModelTurnSchema, createAgentService, planLocalAgentContext } from "../src/services/ai/agent-service.js";
import { FileStrategyRepository } from "../src/repositories/file-strategy-repository.js";
import { formatGeminiResponseSchema } from "../src/services/ai/llm-router.js";
import { createAgentRouter } from "../src/http/agent-router.js";
import { createAgentWorkspace } from "../public/agent.js";
import {
  A2UI_CHART_TYPES,
  A2UI_MODEL_COMPONENT_TYPES,
  adaptLegacyArtifactsToA2UI,
  formatA2UIBlocksAsText,
  parseA2UIContent,
  renderA2UIBlocks,
  sanitizeA2UIBlocks,
  sanitizeA2UIUrl,
} from "../public/agent-a2ui.js";
import { LANGUAGES, TRANSLATIONS, t } from "../public/i18n.js";

function makeTestUser(id, language = "az") {
  return {
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: {
      personalIntelligence: true,
      modelImprovement: false,
      language,
    },
  };
}

function makeTurn(overrides = {}) {
  return {
    plan: [],
    toolCalls: [],
    artifacts: [],
    ui: null,
    summary: "",
    done: true,
    ...overrides,
  };
}

async function waitForStatus(service, ownerId, runId, targets, timeoutMs = 4000) {
  const wanted = new Set(Array.isArray(targets) ? targets : [targets]);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await service.getRun(ownerId, runId);
    if (run && wanted.has(run.status)) return run;
    await new Promise((r) => setTimeout(r, 15));
  }
  const last = await service.getRun(ownerId, runId);
  throw new Error(`Timed out waiting for ${[...wanted].join("|")}; last=${last?.status}`);
}

function createHashRedisFixture() {
  const strings = new Map();
  const hashes = new Map();
  return {
    isReady: true,
    async get(k) { return strings.has(k) ? strings.get(k) : null; },
    async set(k, v, opts = {}) {
      if (opts?.NX && strings.has(k)) return null;
      strings.set(k, String(v));
      return "OK";
    },
    async del(k) { return (strings.delete(k) ? 1 : 0) + (hashes.delete(k) ? 1 : 0); },
    async eval(script, { keys, arguments: args }) {
      if (script.includes("redis.call('get', KEYS[1]) == ARGV[1]")) {
        if (strings.get(keys[0]) === args[0]) { strings.delete(keys[0]); return 1; }
        return 0;
      }
      return 0;
    },
    async hSet(k, f, v) {
      let m = hashes.get(k);
      if (!m) { m = new Map(); hashes.set(k, m); }
      m.set(f, String(v));
      return 1;
    },
    async hGet(k, f) { return hashes.get(k)?.get(f) ?? null; },
    async hGetAll(k) { return Object.fromEntries(hashes.get(k)?.entries() || []); },
    async hDel(k, fields) {
      const m = hashes.get(k);
      if (!m) return 0;
      let c = 0;
      for (const f of Array.isArray(fields) ? fields : [fields]) if (m.delete(f)) c += 1;
      return c;
    },
    async expire() { return 1; },
    async publish() { return 0; },
  };
}

test("Third-party approval gate: pause, survive restart, verify params/token, approve via SSE, and decline without tool execution", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ext-gate-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const redis = createHashRedisFixture();

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userA = makeTestUser(ownerA, "az");
  const userB = makeTestUser(ownerB, "az");

  let ghReadCalls = 0;
  let driveReadCalls = 0;
  const githubConnector = {
    isConfigured: () => true,
    isConnected: async () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "octo" }),
    readFile: async (_owner, { owner, repo, path: filePath }) => {
      ghReadCalls += 1;
      return { owner, repo, path: filePath, type: "file", content: "export const ok = true;" };
    },
  };
  const googleDriveConnector = {
    isConfigured: () => true,
    isConnected: async () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountEmail: "u@example.com" }),
    listAuthorizedFiles: async () => ({
      count: 1,
      files: [{ fileId: "drv_brief_12345", name: "Brief.docx", mimeType: "application/vnd.google-apps.document" }],
    }),
    readDriveFileContent: async () => {
      driveReadCalls += 1;
      return { fileId: "drv_brief_12345", name: "Brief.docx", content: "Drive brief text" };
    },
  };

  let mode = "github_approve";
  let vertexCalls = 0;
  const mockVertex = () => ({
    models: {
      generateContent: async (req) => {
        vertexCalls += 1;
        const lastPrompt = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
        if (mode === "github_approve") {
          if (lastPrompt.includes("export const ok = true;")) {
            return {
              text: JSON.stringify(makeTurn({
                ui: [{
                  type: "info_card",
                  eyebrow: null,
                  title: "src/auth.js",
                  subtitle: "acme/helmer",
                  badge: "OK",
                  body: "Fayl təhlükəsizdir.",
                  tone: "success",
                  variant: null,
                  state: null,
                  label: null,
                  detail: null,
                  progress: null,
                  fields: [{ label: "Status", value: "Təmiz" }],
                  items: null,
                  actions: null,
                  chartType: null,
                  orientation: null,
                  unit: null,
                  value: null,
                  delta: null,
                  seriesLabel: null,
                  secondarySeriesLabel: null,
                  data: null,
                }],
                summary: "Yoxlama tamamlandı.",
                done: true,
                codingPromptSuggested: false,
                codingPromptSummary: null,
              })),
            };
          }
          return {
            text: JSON.stringify(makeTurn({
              toolCalls: [{
                name: "github_read_file",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "acme", repoName: "helmer", repoPath: "src/auth.js", repoRef: null, githubState: null, perPage: null,
              }],
              done: false,
              codingPromptSuggested: false,
              codingPromptSummary: null,
            })),
          };
        }
        if (lastPrompt.includes("declinedByUser")) {
          return {
            text: JSON.stringify(makeTurn({
              summary: "Aydındır — Google Drive faylını oxumadım. İstəsəniz onsuz davam edə bilərəm.",
              done: true,
            })),
          };
        }
        return {
          text: JSON.stringify(makeTurn({
            toolCalls: [{
              name: "google_drive_read_file",
              statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
              tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
              briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
              driveFileId: "drv_brief_12345",
            }],
            done: false,
          })),
        };
      },
    },
  });

  // Instance 1 starts the GitHub run and pauses at awaiting_approval
  const service1 = createAgentService({
    buildJobStore,
    chatRepository,
    githubConnector,
    googleDriveConnector,
    redis,
    approvalSecret: "test-ext-gate-secret-123456",
    getVertexClientFn: mockVertex,
  });
  t.after(() => service1.shutdown());

  const started = await service1.startRun({
    ownerId: ownerA,
    prompt: "Check src/auth.js in GitHub",
    connectors: ["github"],
    idempotencyKey: "idem-ext-gate-gh-0001",
    language: "az",
    user: userA,
  });
  const awaiting = await waitForStatus(service1, ownerA, started.run.runId, "awaiting_approval");
  assert.equal(ghReadCalls, 0, "GitHub MUST NOT be called before approval");
  assert.equal(awaiting.approvals.length, 1);
  const action = awaiting.approvals[0];
  assert.equal(action.kind, "external_tool");
  assert.equal(action.connector, "github");
  assert.equal(action.toolName, "github_read_file");
  assert.equal(action.titleKey, "agent.approvals.externalTitle");
  assert.equal(action.titleParams.integration, "GitHub");
  assert.equal(action.detailKey, "agent.approvals.externalDetails.githubReadFile");
  assert.ok(/^[a-f0-9]{64}$/.test(action.paramsHash));
  assert.equal("checkpoint" in awaiting, false, "checkpoint must never leak to client");
  assert.equal("payload" in action, false, "raw action payload must never leak to client");

  // Simulate server restart / page reload on fresh replica instance (service2)
  await service1.shutdown();
  const service2 = createAgentService({
    buildJobStore,
    chatRepository,
    githubConnector,
    googleDriveConnector,
    redis,
    approvalSecret: "test-ext-gate-secret-123456",
    getVertexClientFn: mockVertex,
  });
  t.after(() => service2.shutdown());

  const reloaded = await service2.getRun(ownerA, started.run.runId);
  assert.equal(reloaded.status, "awaiting_approval");
  assert.equal(reloaded.approvals[0].actionId, action.actionId);
  assert.ok(reloaded.approvals[0].approvalToken);

  // Subscribe to SSE events BEFORE approval (no PubSub required!)
  const events = [];
  const unsub = service2.subscribe(started.run.runId, ownerA, (ev) => events.push(ev));
  t.after(() => unsub());

  // Mount HTTP router to verify strict backend parameter & token validation
  let activeUser = userA;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = activeUser;
    req.ownerId = activeUser.id;
    req.auth = { sessionId: "sess-a", user: activeUser };
    next();
  });
  app.use("/api/agent", createAgentRouter({ agentService: service2 }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const approveUrl = `${base}/api/agent/runs/${started.run.runId}/approvals/${action.actionId}/approve`;

  // Missing toolName/connector/paramsHash on HTTP approve -> 409 APPROVAL_PARAMS_MISMATCH
  const missingMeta = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-missing-meta-001" },
    body: JSON.stringify({ approvalToken: action.approvalToken }),
  });
  assert.equal(missingMeta.status, 409);
  assert.equal((await missingMeta.json()).code, "APPROVAL_PARAMS_MISMATCH");

  // Tampered paramsHash -> 409
  const badHash = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-bad-hash-000001" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: "0".repeat(64),
    }),
  });
  assert.equal(badHash.status, 409);

  // Tampered toolName -> 409
  const badTool = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-bad-tool-000001" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: "github_list_repos",
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(badTool.status, 409);

  // Wrong tenant -> 403
  activeUser = userB;
  const crossTenant = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-cross-owner-001" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(crossTenant.status, 403);
  assert.equal(ghReadCalls, 0);

  // Forged approvalToken -> 403
  activeUser = userA;
  const forged = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-forged-tok-0001" },
    body: JSON.stringify({
      approvalToken: "forged-token-value-123456",
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(forged.status, 403);
  assert.equal(ghReadCalls, 0);

  // Valid approve executes tool once and finishes with A2UI info_card
  const okRes = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-valid-appr-0001" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(okRes.status, 200);

  // Idempotent replay with same key succeeds without double execution
  const replayRes = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-valid-appr-0001" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).replayed, true);

  // Second approve with new key -> 409
  const dupRes = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-dup-appr-000002" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(dupRes.status, 409);

  const completed = await waitForStatus(service2, ownerA, started.run.runId, "completed");
  assert.equal(ghReadCalls, 1);
  assert.deepEqual(completed.usedConnectors, ["github"]);
  assert.equal(completed.approvals[0].status, "executed");
  assert.equal(completed.ui.length, 1);
  assert.equal(completed.ui[0].type, "info_card");
  assert.equal(completed.ui[0].title, "src/auth.js");
  assert.ok(events.some((e) => e.type === "approval_updated"), "SSE must deliver approval_updated");
  assert.ok(events.some((e) => e.type === "done"), "SSE must deliver done after pause/resume");

  // Decline flow for Google Drive: 0 Drive calls, calm reply respecting decision
  mode = "drive_decline";
  vertexCalls = 0;
  const drvStart = await service2.startRun({
    ownerId: ownerA,
    prompt: "Read Brief.docx",
    connectors: ["google-drive"],
    connectorContext: { driveFileIds: ["drv_brief_12345"] },
    idempotencyKey: "idem-drv-decline-001",
    language: "az",
    user: userA,
  });
  const drvAwait = await waitForStatus(service2, ownerA, drvStart.run.runId, "awaiting_approval");
  assert.equal(driveReadCalls, 0);
  const drvAction = drvAwait.approvals[0];
  assert.equal(drvAction.connector, "google-drive");
  assert.equal(drvAction.detailParams.name, "Brief.docx");

  const rejectRes = await fetch(`${base}/api/agent/runs/${drvStart.run.runId}/approvals/${drvAction.actionId}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-drv-reject-0001" },
    body: JSON.stringify({
      approvalToken: drvAction.approvalToken,
      toolName: drvAction.toolName,
      connector: drvAction.connector,
      paramsHash: drvAction.paramsHash,
    }),
  });
  assert.equal(rejectRes.status, 200);

  const drvDone = await waitForStatus(service2, ownerA, drvStart.run.runId, "completed");
  assert.equal(driveReadCalls, 0, "Declined Drive tool MUST NEVER execute");
  assert.equal(drvDone.approvals[0].status, "rejected");
  assert.deepEqual(drvDone.usedConnectors, []);
  assert.match(drvDone.summary, /Google Drive/);
});

test("Minimalist approval card UI, A2UI locked catalog, streaming fallback, XSS safety, and CSS reduced motion", async () => {
  // 1. Catalog & sanitization security invariants
  assert.deepEqual(A2UI_MODEL_COMPONENT_TYPES, ["summary", "info_card", "list", "status", "actions", "chart"]);
  assert.deepEqual(A2UI_CHART_TYPES, ["bar", "line", "area", "donut", "sparkline", "kpi"]);
  // Verify OpenAI zodTextFormat & Gemini schema conversion succeed with new chart fields
  assert.ok(zodTextFormat(AgentModelTurnSchema, "agent_turn_test"));
  assert.ok(formatGeminiResponseSchema(AgentModelTurnSchema, "agent_turn_test"));
  const unsafe = sanitizeA2UIBlocks([
    { type: "approval_card", title: "Spoofed", integrationName: "GitHub" },
    { type: "script", body: "alert(1)" },
    { type: "html", body: "<img src=x onerror=alert(1)>" },
    {
      type: "list",
      variant: "sources",
      title: "Sources",
      items: [
        { title: "Bad JS", url: "javascript:alert(1)" },
        { title: "Bad Data", url: "data:text/html,evil" },
        { title: "Good", url: "https://example.com/docs" },
      ],
    },
    {
      type: "actions",
      actions: [
        { actionType: "open_url", label: "Evil", url: "javascript:alert(1)" },
        { actionType: "open_url", label: "Docs", url: "https://example.com/guide" },
        { actionType: "follow_up", label: "Continue", prompt: "Next step" },
      ],
    },
  ]);
  assert.equal(unsafe.length, 2, "approval_card, script, and html blocks must be stripped");
  assert.equal(unsafe[0].type, "list");
  assert.equal(unsafe[0].items.length, 1);
  assert.equal(unsafe[0].items[0].url, "https://example.com/docs");
  assert.equal(unsafe[1].type, "actions");
  assert.equal(unsafe[1].actions.length, 2);
  assert.equal(sanitizeA2UIUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeA2UIUrl("data:text/html,hi"), null);
  assert.equal(sanitizeA2UIUrl("https://user:pass@example.com"), null);

  // 2. Streaming & malformed JSON graceful fallback
  const unclosed = parseA2UIContent("Intro text\n\n```a2ui\n{\"type\":\"summary\",\"tit", { isStreaming: true });
  assert.deepEqual(unclosed.map((s) => s.kind), ["text", "streaming_placeholder"]);

  const malformed = parseA2UIContent("Before\n```a2ui\n{not valid json}\n```\nAfter", { isStreaming: false });
  assert.deepEqual(malformed.map((s) => s.kind), ["text", "text", "text"]);
  assert.equal(malformed[1].kind === "text" ? malformed[1].text : "", "{not valid json}");

  const validInline = parseA2UIContent(
    "Hello\n```a2ui\n{\"type\":\"status\",\"state\":\"success\",\"label\":\"Ready\",\"progress\":100}\n```",
    { isStreaming: false }
  );
  assert.equal(validInline.length, 2);
  assert.equal(validInline[1].kind, "blocks");
  assert.equal(validInline[1].blocks[0].progress, 100);

  // 3. Zero innerHTML/outerHTML/insertAdjacentHTML/dangerouslySetInnerHTML in agent.js & agent-a2ui.js
  const [agentJs, a2uiJs, agentCss] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/agent-a2ui.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/agent.css"), "utf8"),
  ]);
  for (const [name, src] of [["agent.js", agentJs], ["agent-a2ui.js", a2uiJs]]) {
    assert.equal(/innerHTML|insertAdjacentHTML|outerHTML|dangerouslySetInnerHTML/.test(src), false, `${name} must not inject HTML`);
  }
  assert.doesNotMatch(agentJs, /function buildArtifactCard|function formatArtifactAsText/);

  // 4. CSS animation, reduced-motion, mobile tap target, centered actions, chart styles, and token invariants
  assert.match(agentCss, /agent-a2ui-reveal\s+220ms\s+cubic-bezier/);
  assert.match(agentCss, /agent-a2ui-settle\s+200ms\s+cubic-bezier/);
  assert.match(agentCss, /@keyframes\s+agent-a2ui-bar-grow-y/);
  assert.match(agentCss, /@keyframes\s+agent-a2ui-line-draw/);
  assert.match(agentCss, /\.agent-a2ui-actions-block\s*\{[\s\S]*align-items:\s*center;[\s\S]*text-align:\s*center;/);
  assert.match(agentCss, /\.agent-a2ui-actions\s*\{[\s\S]*justify-content:\s*center;/);
  assert.match(agentCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.agent-ext-approval-card\.is-entering/);
  assert.match(agentCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.agent-a2ui-chart-bar-v[\s\S]*\.agent-a2ui-chart-line-path/);
  assert.match(agentCss, /\.agent-ext-approval-btn,\s*\.agent-a2ui-action-btn\s*\{\s*min-height:\s*44px;/);
  assert.equal(agentCss.includes("#050505"), false);
  assert.equal(agentCss.includes("#07152D"), false);
  assert.equal(agentCss.includes("#122C69"), false);
  assert.doesNotMatch(agentCss, /\.agent-artifacts-stack|\.agent-result-block|\.agent-roadmap/);

  // 5. 5-language exact parity for new keys & zero clichés
  const forbidden = /(?<![\p{L}\p{N}])(?:OS|Strategy OS|Core system|All-in-one|Super agent|AI-powered workspace|Magic|Next-gen)(?![\p{L}\p{N}])/iu;
  for (const lang of LANGUAGES) {
    assert.ok(TRANSLATIONS[lang].agent.approvals.externalTitle?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.approvals.externalApprove?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.approvals.externalReject?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.approvals.externalApprovedStatus?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.approvals.externalRejectedStatus?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.progressAria?.includes("{percent}"), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.chartTotal?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.chartFallbackNote?.trim(), lang);
    assert.doesNotMatch(JSON.stringify(TRANSLATIONS[lang].agent.approvals), forbidden, lang);
    assert.doesNotMatch(JSON.stringify(TRANSLATIONS[lang].agent.a2ui), forbidden, lang);
  }
  assert.equal(TRANSLATIONS.az.agent.approvals.externalTitle, "Bu cavabda {integration} istifadə edim?");
  assert.equal(TRANSLATIONS.az.agent.approvals.externalApprove, "İcazə ver");
  assert.equal(TRANSLATIONS.az.agent.approvals.externalReject, "İmtina et");
  assert.equal(TRANSLATIONS.az.agent.approvals.externalApprovedStatus, "{integration} istifadəsinə icazə verildi");
  assert.equal(TRANSLATIONS.az.agent.approvals.externalRejectedStatus, "İmtina edildi");

  // 6. JSDOM full workspace verification: approve card -> settled status, reject card -> settled status, A2UI follow_up & XSS safety
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent", "sessionStorage", "localStorage"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  let ws = null;
  try {
    for (const k of globals) {
      Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
    }
    const threadId = randomUUID();
    const runId = randomUUID();
    const actionId = randomUUID();
    const paramsHash = "a".repeat(64);
    const driveThreadId = randomUUID();
    const driveRunId = randomUUID();
    const driveActionId = randomUUID();
    const driveParamsHash = "b".repeat(64);
    const approvePosts = [];
    const rejectPosts = [];
    const runPosts = [];
    const pendingAction = {
      actionId,
      kind: "external_tool",
      toolName: "github_read_file",
      connector: "github",
      integrationName: "GitHub",
      paramsHash,
      status: "pending",
      titleKey: "agent.approvals.externalTitle",
      titleParams: { integration: "GitHub" },
      detailKey: "agent.approvals.externalDetails.githubReadFile",
      detailParams: { repo: "acme/helmer", path: "src/auth.js" },
      approvalToken: "tok_test_approval_token_123456",
    };
    const pendingDriveAction = {
      actionId: driveActionId,
      kind: "external_tool",
      toolName: "google_drive_read_file",
      connector: "google-drive",
      integrationName: "Google Drive",
      paramsHash: driveParamsHash,
      status: "pending",
      titleKey: "agent.approvals.externalTitle",
      titleParams: { integration: "Google Drive" },
      detailKey: "agent.approvals.externalDetails.driveReadFile",
      detailParams: { name: "Brief.docx" },
      approvalToken: "tok_test_drive_token_123456789",
    };

    const user = makeTestUser(randomUUID(), "az");
    const mockApi = async (url, init = {}) => {
      if (url.endsWith("/approve") && init.method === "POST") {
        const body = JSON.parse(String(init.body || "{}"));
        approvePosts.push(body);
        return {
          run: {
            runId,
            threadId,
            status: "completed",
            prompt: "Check src/auth.js",
            steps: [],
            approvals: [{ ...pendingAction, status: "executed", approvalToken: undefined }],
            ui: [
              { type: "summary", title: "<script>alert(1)</script> Xülasə", body: "Hər şey qaydasındadır.", tone: "success" },
              { type: "status", state: "success", label: "Hazırdır", progress: 100 },
              { type: "actions", actions: [{ actionType: "follow_up", label: "Növbəti addım", style: "primary", prompt: "Testləri də yoxla" }] },
            ],
            artifacts: [],
            summary: "",
          },
        };
      }
      if (url === "/api/agent/runs" && init.method === "POST") {
        const body = JSON.parse(String(init.body || "{}"));
        runPosts.push(body);
        return {
          threadId,
          run: { runId: randomUUID(), threadId, status: "completed", prompt: body.prompt, steps: [], approvals: [], ui: [], artifacts: [], summary: "OK" },
        };
      }
      if (url.endsWith("/reject") && init.method === "POST") {
        const body = JSON.parse(String(init.body || "{}"));
        rejectPosts.push(body);
        return {
          run: {
            runId: driveRunId,
            threadId: driveThreadId,
            status: "completed",
            prompt: "Read Brief.docx",
            steps: [],
            approvals: [{ ...pendingDriveAction, status: "rejected", approvalToken: undefined }],
            ui: [],
            artifacts: [],
            summary: "Aydındır — Google Drive faylını oxumadım.",
          },
        };
      }
      if (url === `/api/agent/threads/${driveThreadId}`) {
        return {
          thread: {
            id: driveThreadId,
            title: "Drive check",
            status: "awaiting_approval",
            messages: [
              { role: "user", content: "Read Brief.docx", createdAt: new Date().toISOString() },
              {
                role: "assistant",
                type: "agent_run",
                agentRunId: driveRunId,
                content: "",
                agentRun: {
                  runId: driveRunId,
                  threadId: driveThreadId,
                  status: "awaiting_approval",
                  prompt: "Read Brief.docx",
                  steps: [],
                  approvals: [pendingDriveAction],
                  ui: [],
                  artifacts: [],
                  summary: "",
                },
              },
            ],
          },
        };
      }
      if (url === `/api/agent/threads/${threadId}`) {
        return {
          thread: {
            id: threadId,
            title: "GitHub check",
            status: "awaiting_approval",
            messages: [
              { role: "user", content: "Check src/auth.js", createdAt: new Date().toISOString() },
              {
                role: "assistant",
                type: "agent_run",
                agentRunId: runId,
                content: "",
                agentRun: {
                  runId,
                  threadId,
                  status: "awaiting_approval",
                  prompt: "Check src/auth.js",
                  steps: [],
                  approvals: [pendingAction],
                  ui: [],
                  artifacts: [],
                  summary: "",
                },
              },
            ],
          },
        };
      }
      if (url === "/api/agent/threads") return { threads: [] };
      if (url === "/api/agent/runs/active") return { runs: [] };
      if (url === "/api/agent/connectors") return { connectors: {} };
      return {};
    };

    ws = createAgentWorkspace({
      api: mockApi,
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (txt) => {
        const p = dom.window.document.createElement("p");
        p.textContent = txt;
        return p;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user, plannerTasks: [], savedStrategies: [], savedChats: [] }),
    });

    const root = dom.window.document.getElementById("root");
    ws.render(root);
    await workspaceOpen(ws, threadId);

    // Pending minimalist approval card renders exact AZ copy & 2 buttons
    const card = root.querySelector(".agent-ext-approval-card");
    assert.ok(card);
    assert.equal(card.querySelector(".agent-ext-approval-question")?.textContent, "Bu cavabda GitHub istifadə edim?");
    assert.equal(card.querySelector(".agent-ext-approval-detail")?.textContent, "Fayl oxuma · acme/helmer · src/auth.js");
    const buttons = [...card.querySelectorAll("button")];
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].textContent, "İcazə ver");
    assert.equal(buttons[1].textContent, "İmtina et");

    // Clicking "İcazə ver" sends verified payload and settles to compact status line + A2UI output
    buttons[0].click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(approvePosts.length, 1);
    assert.deepEqual(approvePosts[0], {
      approvalToken: "tok_test_approval_token_123456",
      toolName: "github_read_file",
      connector: "github",
      paramsHash,
    });
    assert.equal(root.querySelector(".agent-ext-approval-card"), null);
    assert.equal(root.querySelector(".agent-ext-approval-status.is-approved")?.textContent, "GitHub istifadəsinə icazə verildi");
    assert.equal(root.querySelectorAll("script").length, 0, "XSS script must not be injected");
    assert.equal(root.querySelector(".agent-a2ui-title")?.textContent, "<script>alert(1)</script> Xülasə");
    assert.equal(root.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"), "100");

    // Clicking A2UI follow_up action submits follow-up prompt in active thread & keeps Enter SVG icon
    const followBtn = root.querySelector(".agent-a2ui-action-btn");
    assert.equal(followBtn?.textContent, "Növbəti addım");
    assert.ok(followBtn?.querySelector(".agent-a2ui-action-icon svg"), "action button must include Enter SVG icon");
    followBtn?.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(runPosts.length, 1);
    assert.equal(runPosts[0].prompt, "Testləri də yoxla");
    assert.equal(runPosts[0].threadId, threadId);

    // A2UI declarative charts (bar vertical & horizontal, line/area, donut, kpi/sparkline), hover tooltip, XSS safety, and fallback
    const copiedPayloads = [];
    const chartNode = renderA2UIBlocks([
      {
        type: "chart",
        chartType: "bar",
        orientation: "vertical",
        title: "<script>alert(1)</script> Aylıq gəlir",
        unit: "₼",
        seriesLabel: "Cari",
        secondarySeriesLabel: "Plan",
        data: [
          { label: "Yan", value: 12000, secondaryValue: 10000, meta: "İlk ay" },
          { label: "Fev", value: 15500, secondaryValue: 13000, meta: null },
        ],
      },
      {
        type: "chart",
        chartType: "bar",
        orientation: "horizontal",
        title: "Kanallar",
        unit: "%",
        data: [
          { label: "Üzvi", value: 58, secondaryValue: null, meta: null },
          { label: "Tərəfdaş", value: 42, secondaryValue: null, meta: null },
        ],
      },
      {
        type: "chart",
        chartType: "area",
        title: "İstifadəçi artımı",
        data: [
          { label: "Q1", value: 400, secondaryValue: 350, meta: null },
          { label: "Q2", value: 650, secondaryValue: 520, meta: null },
          { label: "Q3", value: 920, secondaryValue: 740, meta: null },
        ],
      },
      {
        type: "chart",
        chartType: "donut",
        title: "Büdcə bölgüsü",
        unit: "%",
        data: [
          { label: "Məhsul", value: 50, secondaryValue: null, meta: null },
          { label: "Marketinq", value: 30, secondaryValue: null, meta: null },
          { label: "Əməliyyat", value: 20, secondaryValue: null, meta: null },
        ],
      },
      {
        type: "chart",
        chartType: "sparkline",
        title: "MRR",
        value: "₼24.8K",
        delta: "+18%",
        unit: "₼",
        data: [
          { label: "H1", value: 18000, secondaryValue: null, meta: null },
          { label: "H2", value: 21000, secondaryValue: null, meta: null },
          { label: "H3", value: 24800, secondaryValue: null, meta: null },
        ],
      },
      {
        type: "chart",
        chartType: "line",
        title: "Natamam data",
        data: [{ label: "Yalnız 1 nöqtə", value: 12, secondaryValue: null, meta: null }],
      },
      {
        type: "actions",
        title: "Növbəti addım",
        actions: [{ actionType: "copy", label: "Kopyala", style: "secondary", copyText: "Sample copy" }],
      },
    ], {
      t: (k) => t(k, {}, "az"),
      onCopy: async (text) => { copiedPayloads.push(text); },
    });
    assert.ok(chartNode);
    assert.equal(chartNode.querySelectorAll("script").length, 0, "chart XSS script must not execute");
    assert.ok(chartNode.querySelector(".agent-a2ui-chart-bar-v"), "vertical bar chart renders");
    assert.ok(chartNode.querySelector(".agent-a2ui-hbar-fill"), "horizontal bar chart renders");
    assert.ok(chartNode.querySelector(".agent-a2ui-chart-area-fill"), "area chart fill renders");
    assert.ok(chartNode.querySelector(".agent-a2ui-chart-line-path"), "line/area path renders");
    assert.equal(chartNode.querySelectorAll(".agent-a2ui-donut-segment").length, 3, "donut segments render");
    assert.ok(chartNode.querySelector(".agent-a2ui-kpi-value")?.textContent?.includes("24.8K"));
    assert.ok(chartNode.querySelector(".agent-a2ui-sparkline-svg"), "sparkline SVG renders");
    assert.ok(chartNode.querySelector(".agent-a2ui-chart-fallback"), "incomplete line chart falls back to table");

    // Hovering a bar reveals tooltip with exact value & meta
    const firstBarGroup = chartNode.querySelector(".agent-a2ui-chart-bar-group");
    const firstTooltip = chartNode.querySelector(".is-chart-bar .agent-a2ui-chart-tooltip");
    assert.equal(firstTooltip?.getAttribute("role"), "tooltip");
    assert.equal(firstTooltip?.hidden, true);
    firstBarGroup?.dispatchEvent(new dom.window.Event("mouseenter", { bubbles: false }));
    assert.equal(firstTooltip?.hidden, false);
    assert.match(firstTooltip?.textContent || "", /Yan/);
    assert.match(firstTooltip?.textContent || "", /12K|12,000/);
    assert.match(firstTooltip?.textContent || "", /İlk ay/);
    firstBarGroup?.dispatchEvent(new dom.window.Event("mouseleave", { bubbles: false }));
    assert.equal(firstTooltip?.hidden, true);

    // Copy action preserves Enter SVG icon while swapping label text
    const copyBtn = chartNode.querySelector(".agent-a2ui-action-btn");
    assert.ok(copyBtn?.querySelector(".agent-a2ui-action-icon svg"));
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copiedPayloads, ["Sample copy"]);
    assert.ok(copyBtn?.querySelector(".agent-a2ui-action-icon svg"), "Enter SVG icon must persist after copy");

    // Plain-text formatter includes chart values
    const chartText = formatA2UIBlocksAsText([
      { type: "chart", chartType: "kpi", title: "MRR", value: "₼24.8K", delta: "+18%", data: [] },
    ], (k) => t(k, {}, "az"));
    assert.match(chartText, /MRR/);
    assert.match(chartText, /24\.8K/);

    // Google Drive pending approval card -> clicking "İmtina et" sends /reject and settles cleanly
    await workspaceOpen(ws, driveThreadId);
    const driveCard = root.querySelector(".agent-ext-approval-card");
    assert.ok(driveCard);
    assert.equal(driveCard.querySelector(".agent-ext-approval-question")?.textContent, "Bu cavabda Google Drive istifadə edim?");
    assert.equal(driveCard.querySelector(".agent-ext-approval-detail")?.textContent, "Fayl oxuma · Brief.docx");
    const driveButtons = [...driveCard.querySelectorAll("button")];
    assert.equal(driveButtons.length, 2);
    assert.equal(driveButtons[0].textContent, "İcazə ver");
    assert.equal(driveButtons[1].textContent, "İmtina et");
    driveButtons[1].click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(rejectPosts.length, 1);
    assert.deepEqual(rejectPosts[0], {
      approvalToken: "tok_test_drive_token_123456789",
      toolName: "google_drive_read_file",
      connector: "google-drive",
      paramsHash: driveParamsHash,
    });
    assert.equal(root.querySelector(".agent-ext-approval-card"), null);
    assert.equal(root.querySelector(".agent-ext-approval-status.is-rejected")?.textContent, "İmtina edildi");

    // Direct legacy artifact adapter check
    const adapted = adaptLegacyArtifactsToA2UI([
      { id: "art-1", type: "roadmap", title: "Plan", phases: [{ phase: "P1", items: [{ title: "Step 1", priority: "high" }] }] },
    ], (k) => t(k, {}, "az"));
    const legacyNode = renderA2UIBlocks(adapted, { t: (k) => t(k, {}, "az") });
    assert.ok(legacyNode?.querySelector(".agent-a2ui-list.is-variant-numbered"));
    ws.clearUserState();
  } finally {
    ws?.clearUserState?.();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});

test("Web research prompt skips Build briefs preload, completes with KPI/charts/actions A2UI, and guards aborted/empty research streams", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-gemini-growth-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const geminiPrompt = [
    "Veb axtarışı edərək Google Gemini-nin 2024–2026 illəri arasındakı böyüməsini araşdır. Nəticəni aşağıdakı kimi interaktiv A2UI formatında göstər:",
    "1. Əsas göstəricilər üçün yığcam KPI kartları (Gemini App MAU, AI Mode, AI Overviews, aylıq token dövriyyəsi və aktiv proqramçı sayı).",
    "2. 2024-dən noyabr 2026-ya qədər Gemini tətbiqinin aylıq aktiv istifadəçi artımını line/area qrafiki ilə göstər.",
    "3. Əsas istifadə sahələri və ya bazar payı üzrə bar/donut qrafiki əlavə et.",
    "4. Sonda qısa analitik xülasə və növbəti addım düymələri ver.",
  ].join("\n");

  // 1. Preload router must NOT include "build" for external web research asking for KPI/charts/sections.
  const webPlan = planLocalAgentContext(geminiPrompt);
  assert.equal(webPlan.modules.includes("build"), false, "Web research prompt must not preload Build briefs");
  assert.equal(planLocalAgentContext("Son Build briefimi yoxla").modules.includes("build"), true);
  assert.equal(planLocalAgentContext("Mənim strategiyamı yenilə").modules.includes("build"), true);
  assert.equal(planLocalAgentContext("Veb axtarışı edib mənim strategiyamla müqayisə et").modules.includes("build"), true);

  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const strategyRepository = new FileStrategyRepository(path.join(dir, "strategies.json"), null, { cloud: false });
  await chatRepository.ensure();
  await strategyRepository.ensure();

  const ownerId = randomUUID();
  const user = makeTestUser(ownerId, "az");
  await strategyRepository.create({
    title: "Unrelated Saved Strategy",
    brief: "Local cafe launch plan",
    strategy: { sections: [] },
  }, ownerId);

  let strategyListCalls = 0;
  const origList = strategyRepository.list.bind(strategyRepository);
  strategyRepository.list = async (...args) => {
    strategyListCalls += 1;
    return origList(...args);
  };

  let researchMode = "normal";
  let turnIndex = 0;
  let openAIResearchCalls = 0;
  let vertexResearchFallbackCalls = 0;
  const researchCallTurn = () => makeTurn({
    toolCalls: [{
      name: "deep_research_start",
      statusFilter: null, priorityOnly: null, strategyId: null, jobId: null,
      query: "comprehensive market research Google Gemini growth 2024 2026 MAU tokens developers",
      tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
      briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
    }],
    done: false,
  });
  const finalChartTurn = () => makeTurn({
    ui: [
      {
        type: "chart", eyebrow: null, title: "Gemini App MAU", subtitle: "2026", body: null, badge: null,
        tone: null, variant: null, state: null, label: null, detail: null, progress: null,
        fields: null, items: null, actions: null,
        chartType: "kpi", orientation: null, unit: null, value: "650M+", delta: "+120%",
        seriesLabel: null, secondarySeriesLabel: null, data: null,
      },
      {
        type: "chart", eyebrow: null, title: "MAU Trend", subtitle: "2024–2026", body: null, badge: null,
        tone: null, variant: null, state: null, label: null, detail: null, progress: null,
        fields: null, items: null, actions: null,
        chartType: "area", orientation: null, unit: "M", value: null, delta: null,
        seriesLabel: "MAU", secondarySeriesLabel: null,
        data: [
          { label: "2024", value: 180, secondaryValue: null, meta: null },
          { label: "2025", value: 420, secondaryValue: null, meta: null },
          { label: "2026", value: 650, secondaryValue: null, meta: null },
        ],
      },
      {
        type: "chart", eyebrow: null, title: "Usage Share", subtitle: null, body: null, badge: null,
        tone: null, variant: null, state: null, label: null, detail: null, progress: null,
        fields: null, items: null, actions: null,
        chartType: "bar", orientation: "vertical", unit: "%", value: null, delta: null,
        seriesLabel: null, secondarySeriesLabel: null,
        data: [
          { label: "Coding", value: 38, secondaryValue: null, meta: null },
          { label: "Research", value: 34, secondaryValue: null, meta: null },
          { label: "Writing", value: 28, secondaryValue: null, meta: null },
        ],
      },
      {
        type: "actions", eyebrow: null, title: "Növbəti addım", subtitle: null, body: null, badge: null,
        tone: null, variant: null, state: null, label: null, detail: null, progress: null,
        fields: null, items: null,
        actions: [
          { actionType: "follow_up", label: "Mənbələri aç", style: "primary", prompt: "Əsas mənbələri göstər", copyText: null, url: null },
        ],
        chartType: null, orientation: null, unit: null, value: null, delta: null,
        seriesLabel: null, secondarySeriesLabel: null, data: null,
      },
    ],
    summary: "Qısa analitik xülasə hazırdır.",
    done: true,
  });

  const mockOpenAI = () => ({
    responses: {
      create: async (params, opts) => {
        if (opts?.helmerStage === "agent_research") {
          openAIResearchCalls += 1;
          return (async function* () {
            if (researchMode === "empty") {
              yield { type: "response.completed", response: { status: "completed", output: [], output_text: "" } };
              return;
            }
            if (researchMode === "abort") {
              // Simulate a shutdown/abort mid-stream without emitting output text.
              opts?.signal?.throwIfAborted?.();
              const err = new Error("Aborted");
              err.name = "AbortError";
              throw err;
            }
            yield {
              type: "response.completed",
              response: {
                status: "completed",
                output_text: "Google Gemini growth briefing (2024–2026) with verified dates.",
                output: [{
                  type: "message",
                  content: [{
                    type: "output_text",
                    text: "Google Gemini growth briefing (2024–2026) with verified dates.",
                    annotations: [{ type: "url_citation", url: "https://blog.google/technology/ai/", title: "Google Blog" }],
                  }],
                }],
              },
            };
          })();
        }
        turnIndex += 1;
        return {
          output_text: JSON.stringify(turnIndex === 1 ? researchCallTurn() : finalChartTurn()),
        };
      },
    },
  });

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    strategyRepository,
    approvalSecret: "test-gemini-growth-secret-1234",
    getOpenAIClientFn: mockOpenAI,
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.some((tl) => tl.googleSearch)) {
            vertexResearchFallbackCalls += 1;
            return {
              text: "Vertex fallback research result for Google Gemini growth.",
              candidates: [{
                groundingMetadata: {
                  groundingChunks: [{ web: { uri: "https://abc.xyz/investor/", title: "Alphabet IR" } }],
                },
              }],
            };
          }
          turnIndex += 1;
          return {
            text: JSON.stringify(turnIndex === 1 ? researchCallTurn() : finalChartTurn()),
          };
        },
      },
    }),
  });
  t.after(() => service.shutdown());

  // 2. Normal run: 0 Build brief checks, completes with KPI + area + bar + actions A2UI blocks
  const started = await service.startRun({
    ownerId,
    prompt: geminiPrompt,
    idempotencyKey: "idem-gemini-growth-0001",
    language: "az",
    user,
  });
  const completed = await waitForStatus(service, ownerId, started.run.runId, "completed");
  assert.equal(strategyListCalls, 0, "Build briefs MUST NOT be listed for web research prompt");
  assert.equal(completed.steps.some((s) => s.toolName === "build_list_briefs"), false);
  assert.equal(completed.steps.some((s) => s.toolName === "deep_research_start" && s.status === "done"), true);
  assert.deepEqual(completed.ui.map((b) => b.type), ["chart", "chart", "chart", "actions"]);
  assert.deepEqual(completed.ui.slice(0, 3).map((b) => b.chartType), ["kpi", "area", "bar"]);

  // 3. Empty OpenAI research stream falls back cleanly to Vertex Google Search instead of returning empty text
  researchMode = "empty";
  turnIndex = 0;
  openAIResearchCalls = 0;
  vertexResearchFallbackCalls = 0;
  const fallbackStart = await service.startRun({
    ownerId,
    prompt: geminiPrompt,
    idempotencyKey: "idem-gemini-fallback-01",
    language: "az",
    user,
  });
  const fallbackDone = await waitForStatus(service, ownerId, fallbackStart.run.runId, "completed");
  assert.equal(openAIResearchCalls, 1, "Empty test must hit OpenAI research stream first");
  assert.equal(vertexResearchFallbackCalls, 1, "Empty OpenAI research stream must fall back to Vertex Google Search");
  assert.equal(fallbackDone.steps.some((s) => s.toolName === "build_list_briefs"), false);
  assert.equal(fallbackDone.steps.some((s) => s.toolName === "deep_research_start" && s.count === 1), true);

  // 4. Aborted OpenAI research stream must transition to stopped (never falsely mark deep_research_start as done)
  researchMode = "abort";
  turnIndex = 0;
  openAIResearchCalls = 0;
  const abortStart = await service.startRun({
    ownerId,
    prompt: geminiPrompt,
    idempotencyKey: "idem-gemini-abort-00001",
    language: "az",
    user,
  });
  const abortStopped = await waitForStatus(service, ownerId, abortStart.run.runId, "stopped");
  assert.equal(openAIResearchCalls, 1, "Abort test must hit OpenAI research stream");
  assert.equal(abortStopped.error?.code, "AGENT_CANCELLED");
  assert.equal(abortStopped.steps.some((s) => s.toolName === "deep_research_start" && s.status === "done"), false);

  // 5. Vertex locked synthesis retries once with thinkingLevel=LOW and >=24576 maxOutputTokens on truncated JSON
  const retrySeen = [];
  let retrySynthCount = 0;
  const makeKpi = (title, value) => ({
    type: "chart", eyebrow: null, title, subtitle: null, body: null, badge: null,
    tone: null, variant: null, state: null, label: null, detail: null, progress: null,
    fields: null, items: null, actions: null,
    chartType: "kpi", orientation: null, unit: null, value, delta: null,
    seriesLabel: null, secondarySeriesLabel: null, data: null,
  });
  const retryService = createAgentService({
    buildJobStore,
    chatRepository,
    strategyRepository,
    approvalSecret: "test-gemini-retry-secret-1234",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          if (req?.config?.tools?.some((tl) => tl.googleSearch)) {
            return {
              text: "Grounded Vertex briefing",
              candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: "https://blog.google/ai/", title: "Google" } }] } }],
            };
          }
          retrySeen.push({
            maxOutputTokens: req?.config?.maxOutputTokens,
            thinkingLevel: req?.config?.thinkingConfig?.thinkingLevel,
          });
          if (retrySeen.length === 1) {
            return { text: JSON.stringify(researchCallTurn()) };
          }
          retrySynthCount += 1;
          if (retrySynthCount === 1) {
            // Simulate truncated JSON hitting output limit on first synthesis attempt
            return {
              text: '{"plan":[],"toolCalls":[],"artifacts":[],"ui":[{"type":"chart","title":"MAU',
              candidates: [{ finishReason: "MAX_TOKENS" }],
            };
          }
          // Return 9 UI blocks (5 KPI + area + bar + summary + actions) — exceeds old max(8)
          return {
            text: JSON.stringify(makeTurn({
              ui: [
                makeKpi("MAU", "650M+"),
                makeKpi("AI Mode", "100M+"),
                makeKpi("AI Overviews", "1.5B+"),
                makeKpi("Tokens/mo", "480T"),
                makeKpi("Developers", "7M+"),
                ...finalChartTurn().ui.slice(1),
                {
                  type: "summary", eyebrow: null, title: "Xülasə", subtitle: null, body: "Artım sabitdir.", badge: null,
                  tone: "neutral", variant: null, state: null, label: null, detail: null, progress: null,
                  fields: null, items: null, actions: null,
                  chartType: null, orientation: null, unit: null, value: null, delta: null,
                  seriesLabel: null, secondarySeriesLabel: null, data: null,
                },
              ],
              summary: "",
              done: true,
            })),
          };
        },
      },
    }),
  });
  t.after(() => retryService.shutdown());
  const retryStart = await retryService.startRun({
    ownerId,
    prompt: geminiPrompt,
    idempotencyKey: "idem-vertex-retry-0001",
    language: "az",
    user,
  });
  const retryDone = await waitForStatus(retryService, ownerId, retryStart.run.runId, "completed");
  assert.equal(retrySynthCount, 2, "Must retry once on Vertex after truncated JSON");
  assert.equal(retrySeen[1].maxOutputTokens >= 24576, true, "Vertex maxOutputTokens must be >= 24576");
  assert.equal(retrySeen[2].thinkingLevel, "LOW", "Vertex retry must lower thinkingLevel to LOW");
  assert.equal(retryDone.ui.length, 9, "Must accept 9 A2UI blocks (above old max 8)");
});

async function workspaceOpen(ws, threadId) {
  await ws.openThread(threadId);
  await new Promise((r) => setTimeout(r, 15));
}

test("Audit regressions: cross-decision idempotency, threadId binding, reject param check, Build preload routing, and mobile drawer CSS", async (tCtx) => {
  // 1. Build preload routing skips external web research / pricing / generic brief prompts
  assert.equal(planLocalAgentContext("Google Gemini-nin 2024–2026 böyümə strategiyası və qiymət müqayisəsi").modules.includes("build"), false);
  assert.equal(planLocalAgentContext("OpenAI vs Anthropic pricing strategy 2025").modules.includes("build"), false);
  assert.equal(planLocalAgentContext("Give me a brief overview of Tesla's growth").modules.includes("build"), false);
  assert.equal(planLocalAgentContext("How to build a React app").modules.includes("build"), false);
  assert.equal(planLocalAgentContext("Build-dəki ən birinci briefim hansıdır?").modules.includes("build"), true);
  assert.equal(planLocalAgentContext("Mənim strategiyamı yenilə").modules.includes("build"), true);

  // 2. Approval gate: missing params on HTTP /reject -> 409, tampered threadId -> 409, cross-decision idempotency -> 409
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-audit-gate-"));
  tCtx.after(() => fs.rm(dir, { recursive: true, force: true }));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const ownerId = randomUUID();
  const user = makeTestUser(ownerId, "az");
  let ghCalls = 0;

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    githubConnector: {
      isConfigured: () => true,
      isConnected: async () => true,
      getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "octo" }),
      readFile: async () => { ghCalls += 1; return { content: "ok" }; },
    },
    redis: createHashRedisFixture(),
    approvalSecret: "test-audit-gate-secret-123456",
    getVertexClientFn: () => ({
      models: {
        generateContent: async (req) => {
          const last = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
          if (last.includes("declinedByUser")) {
            return { text: JSON.stringify(makeTurn({ summary: "OK, skipped.", done: true })) };
          }
          return {
            text: JSON.stringify(makeTurn({
              toolCalls: [{
                name: "github_read_file",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "acme", repoName: "helmer", repoPath: "README.md", repoRef: null, githubState: null, perPage: null,
              }],
              done: false,
              codingPromptSuggested: false,
              codingPromptSummary: null,
            })),
          };
        },
      },
    }),
  });
  tCtx.after(() => service.shutdown());

  const started = await service.startRun({
    ownerId,
    prompt: "Check README.md in GitHub",
    connectors: ["github"],
    idempotencyKey: "idem-audit-gate-start-1",
    language: "az",
    user,
  });
  const awaiting = await waitForStatus(service, ownerId, started.run.runId, "awaiting_approval");
  const action = awaiting.approvals[0];

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    req.ownerId = ownerId;
    req.auth = { sessionId: "sess-audit", user };
    next();
  });
  app.use("/api/agent", createAgentRouter({ agentService: service }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  tCtx.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const rejectUrl = `${base}/api/agent/runs/${started.run.runId}/approvals/${action.actionId}/reject`;
  const approveUrl = `${base}/api/agent/runs/${started.run.runId}/approvals/${action.actionId}/approve`;

  // Missing external metadata on /reject -> 409 APPROVAL_PARAMS_MISMATCH
  const missingRejectMeta = await fetch(rejectUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-audit-rej-missing1" },
    body: JSON.stringify({ approvalToken: action.approvalToken }),
  });
  assert.equal(missingRejectMeta.status, 409);
  assert.equal((await missingRejectMeta.json()).code, "APPROVAL_PARAMS_MISMATCH");

  // Tampered threadId -> 409 APPROVAL_PARAMS_MISMATCH
  const badThread = await fetch(rejectUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-audit-rej-thread01" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      threadId: randomUUID(),
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(badThread.status, 409);
  assert.equal((await badThread.json()).code, "APPROVAL_PARAMS_MISMATCH");

  // Valid /reject with key K
  const okReject = await fetch(rejectUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-audit-shared-key-1" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      threadId: started.threadId,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(okReject.status, 200);

  // Replaying /approve with the same idempotency key K -> 409 IDEMPOTENCY_CONFLICT
  const crossDecision = await fetch(approveUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-audit-shared-key-1" },
    body: JSON.stringify({
      approvalToken: action.approvalToken,
      threadId: started.threadId,
      toolName: action.toolName,
      connector: action.connector,
      paramsHash: action.paramsHash,
    }),
  });
  assert.equal(crossDecision.status, 409);
  assert.equal((await crossDecision.json()).code, "IDEMPOTENCY_CONFLICT");
  assert.equal(ghCalls, 0);
  const finished = await waitForStatus(service, ownerId, started.run.runId, "completed");
  assert.equal(finished.approvals[0].status, "rejected");

  // 3. Mobile drawer flex-column layout, collapsed-override safety, circular white/dark menu button CSS, and View all activity placement
  const [agentCss, agentJs] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/agent.css"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/agent.js"), "utf8"),
  ]);
  assert.match(agentCss, /\.agent-sb-menu-btn\s*\{[\s\S]*border-radius:\s*9999px;[\s\S]*background:\s*rgba\(var\(--theme-surface-rgb,\s*255,\s*255,\s*255\),\s*0\.9\);/);
  assert.match(agentCss, /:where\(\[data-theme="dark"\],\s*html\.dark\)\s*\.agent-sb-menu-btn\s*\{[\s\S]*background:\s*rgba\(18,\s*18,\s*20,\s*0\.88\);/);
  assert.match(agentCss, /\.agent-adaptive-sidebar\.is-collapsed\s+\.agent-sb-runs\s*\{[\s\S]*display:\s*flex;[\s\S]*flex-direction:\s*column;[\s\S]*min-height:\s*0;[\s\S]*overflow:\s*hidden;/);
  assert.match(agentCss, /\.agent-adaptive-sidebar\.is-collapsed\s+\.agent-sb-profile-text\s*\{[\s\S]*display:\s*flex;[\s\S]*flex-direction:\s*column;[\s\S]*min-width:\s*0;[\s\S]*overflow:\s*hidden;/);
  assert.match(agentCss, /\.agent-sb-runs-list\s*\{[\s\S]*flex:\s*1\s+1\s+auto;[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto;[\s\S]*-webkit-overflow-scrolling:\s*touch;/);
  assert.match(agentCss, /\.agent-sb-footer\s*\{[\s\S]*padding:\s*10px\s+0\s+max\(12px,\s*env\(safe-area-inset-bottom,\s*0px\)\);[\s\S]*border-top:\s*1px\s+solid\s+var\(--agent-sb-border\);[\s\S]*flex-shrink:\s*0;/);
  assert.match(agentJs, /runsSection\.appendChild\(runsList\);\s*if\s*\(!isGuest && !personalizationOff && threads\.length > 8\)/);
});
