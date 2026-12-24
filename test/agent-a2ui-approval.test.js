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
  A2UI_ICON_NAMES,
  A2UI_MAX_CHILDREN_PER_LAYOUT,
  A2UI_MAX_LAYOUT_DEPTH,
  A2UI_MODEL_COMPONENT_TYPES,
  adaptLegacyArtifactsToA2UI,
  closeActiveA2UIModals,
  formatA2UIBlocksAsText,
  groupAgentApprovals,
  parseA2UIContent,
  renderA2UIBlocks,
  sanitizeA2UIBlocks,
  sanitizeA2UIUrl,
  splitA2UIActionsBlocks,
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

function makeUiBlock(overrides = {}) {
  return {
    id: null,
    type: "summary",
    eyebrow: null,
    title: null,
    subtitle: null,
    body: null,
    badge: null,
    tone: null,
    variant: null,
    state: null,
    label: null,
    detail: null,
    progress: null,
    fields: null,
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
    columns: null,
    rows: null,
    tabs: null,
    defaultTab: null,
    selectionMode: null,
    options: null,
    min: null,
    max: null,
    step: null,
    defaultNumber: null,
    defaultDate: null,
    minDate: null,
    maxDate: null,
    submitLabel: null,
    promptTemplate: null,
    prompt: null,
    description: null,
    copyLabel: null,
    children: null,
    gap: null,
    align: null,
    justify: null,
    wrap: null,
    inset: null,
    spacing: null,
    name: null,
    size: null,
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
                ui: [makeUiBlock({
                  type: "info_card",
                  title: "src/auth.js",
                  subtitle: "acme/helmer",
                  badge: "OK",
                  body: "Fayl təhlükəsizdir.",
                  tone: "success",
                  fields: [{ label: "Status", value: "Təmiz" }],
                })],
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
  assert.deepEqual(A2UI_MODEL_COMPONENT_TYPES, [
    "summary",
    "info_card",
    "list",
    "status",
    "actions",
    "chart",
    "table",
    "tabs",
    "timeline",
    "modal",
    "choice_picker",
    "slider",
    "date_picker",
    "prompt_card",
    "row",
    "column",
    "divider",
    "icon",
  ]);
  assert.deepEqual(A2UI_CHART_TYPES, ["bar", "line", "area", "donut", "sparkline", "kpi"]);
  // Verify OpenAI zodTextFormat & Gemini schema conversion succeed with expanded A2UI schema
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
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.copyPrompt?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.copiedPrompt?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.promptLabel?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.openDetails?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.closeModal?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.sortBy?.includes("{column}"), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.submitSelection?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.selectionSent?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.selectionReply?.includes("{value}"), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.selectDate?.trim(), lang);
    assert.ok(TRANSLATIONS[lang].agent.a2ui?.fallbackNote?.trim(), lang);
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
      makeUiBlock({ type: "chart", title: "Gemini App MAU", subtitle: "2026", chartType: "kpi", value: "650M+", delta: "+120%" }),
      makeUiBlock({
        type: "chart",
        title: "MAU Trend",
        subtitle: "2024–2026",
        chartType: "area",
        unit: "M",
        seriesLabel: "MAU",
        data: [
          { label: "2024", value: 180, secondaryValue: null, meta: null },
          { label: "2025", value: 420, secondaryValue: null, meta: null },
          { label: "2026", value: 650, secondaryValue: null, meta: null },
        ],
      }),
      makeUiBlock({
        type: "chart",
        title: "Usage Share",
        chartType: "bar",
        orientation: "vertical",
        unit: "%",
        data: [
          { label: "Coding", value: 38, secondaryValue: null, meta: null },
          { label: "Research", value: 34, secondaryValue: null, meta: null },
          { label: "Writing", value: 28, secondaryValue: null, meta: null },
        ],
      }),
      makeUiBlock({
        type: "actions",
        title: "Növbəti addım",
        actions: [
          { actionType: "follow_up", label: "Mənbələri aç", style: "primary", prompt: "Əsas mənbələri göstər", copyText: null, url: null },
        ],
      }),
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
  const makeKpi = (title, value) => makeUiBlock({
    type: "chart",
    title,
    chartType: "kpi",
    value,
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
                makeUiBlock({
                  type: "summary",
                  title: "Xülasə",
                  body: "Artım sabitdir.",
                  tone: "neutral",
                }),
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

test("Extended A2UI catalog: table, tabs, timeline, modal, choice_picker, slider, date_picker, prompt_card, and checklist/progress sync", async () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "KeyboardEvent", "CustomEvent"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const k of globals) {
      Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
    }
    const azT = (key, params = {}) => t(key, params, "az");
    const followUps = [];
    const copied = [];

    // 1. Checklist / Progress sync: "Tamamlanıb" in status or meta => checked: true & progress 20% (not 0%)
    const sanitizedChecklist = sanitizeA2UIBlocks([
      { type: "status", state: "pending", label: "İcra gedişatı", detail: "0/5 tamamlandı", progress: 0 },
      {
        type: "list",
        variant: "checklist",
        title: "Mərhələlər",
        items: [
          { title: "Bazar araşdırması", meta: "Tamamlanıb", status: "todo" },
          { title: "Məhsul tələbləri", status: "Tamamlanmayıb" },
          { title: "Dizayn sistemi", status: "in_progress" },
          { title: "Backend API", status: "todo" },
          { title: "Test və buraxılış", status: "pending" },
        ],
      },
    ]);
    assert.equal(sanitizedChecklist[0].progress, 20, "Status progress must auto-sync to 20% for 1/5 completed");
    assert.equal(sanitizedChecklist[0].detail, "1/5 tamamlandı");
    assert.equal(sanitizedChecklist[1].items[0].checked, true);
    assert.equal(sanitizedChecklist[1].items[0].status, "done");
    assert.equal(sanitizedChecklist[1].items[1].checked, false, "Negated status 'Tamamlanmayıb' must NOT be checked");

    // 2. Render full extended catalog
    const blocksEl = renderA2UIBlocks([
      { type: "status", state: "pending", label: "İcra gedişatı", detail: "0/5 tamamlandı", progress: 0 },
      {
        type: "list",
        variant: "checklist",
        title: "Mərhələlər",
        items: [
          { title: "Tələblərin təsdiqi", meta: "Tamamlanıb" },
          { title: "Tamamlanmayıb nümunə", status: "Tamamlanmayıb" },
          { title: "Prototip", status: "in_progress" },
          { title: "QA yoxlaması", status: "todo" },
          { title: "Yayımlama", status: "todo" },
        ],
      },
      {
        type: "table",
        title: "Plan müqayisəsi",
        columns: [
          { key: "plan", label: "Plan", align: "left", sortable: true },
          { key: "price", label: "Qiymət", align: "right", sortable: true },
        ],
        rows: [
          ["Pro", "₼45"],
          ["Starter", "₼12"],
          ["<script>alert(1)</script> Enterprise", "₼120"],
        ],
      },
      {
        type: "table",
        title: "Natamam cədvəl",
        columns: [],
        rows: [["A", "B"]],
      },
      {
        type: "tabs",
        title: "Bölmələr",
        defaultTab: "tab-2",
        tabs: [
          { id: "tab-1", label: "Xülasə", body: "Birinci bölmə" },
          { id: "tab-2", label: "Detallar", badge: "2", body: "<script>xss()</script> İkinci bölmə", fields: [{ label: "Müddət", value: "2 həftə" }] },
          { id: "tab-3", label: "Risklər", items: [{ title: "Vaxt sıxlığı" }] },
        ],
      },
      {
        type: "timeline",
        title: "Yol xəritəsi",
        items: [
          { title: "Başlanğıc", meta: "Yanvar", status: "Tamamlanıb", description: "Plan hazırlandı", url: "javascript:alert(1)" },
          { title: "İcra", meta: "Fevral", status: "in_progress", description: "Komanda işləyir", url: "https://example.com/plan" },
          { title: "Buraxılış", meta: "Mart", status: "todo" },
        ],
      },
      {
        type: "modal",
        title: "Ətraflı spesifikasiya",
        subtitle: "Sənəd xülasəsi",
        badge: "v1.0",
        label: "Sənədi aç",
        body: "Modal daxilində tam detal <script>alert(2)</script>.",
        fields: [{ label: "Müəllif", value: "Helmer" }],
        actions: [{ actionType: "follow_up", label: "Təsdiqlə", style: "primary", prompt: "Spesifikasiyanı təsdiqlə" }],
      },
      {
        type: "choice_picker",
        title: "Prioritet seçin",
        selectionMode: "multiple",
        options: [
          { value: "speed", label: "Sürət", selected: true },
          { value: "cost", label: "Xərc" },
          { value: "quality", label: "Keyfiyyət" },
        ],
      },
      {
        type: "slider",
        title: "Aylıq büdcə",
        label: "Məbləğ",
        unit: "₼",
        min: 1000,
        max: 5000,
        step: 500,
        defaultNumber: 2500,
      },
      {
        type: "date_picker",
        title: "Son tarix",
        label: "Tarix",
        defaultDate: "2026-12-30",
        minDate: "2026-01-01",
        maxDate: "2027-12-31",
      },
      {
        type: "prompt_card",
        title: "Hazır brief promptu",
        description: "Başqa söhbətdə birbaşa istifadə edə bilərsiniz.",
        prompt: "Məhsul strategiyası yaz.\n<script>alert(3)</script> Qısa və konkret olsun.",
      },
    ], {
      t: azT,
      onFollowUp: (p) => followUps.push(p),
      onCopy: async (text) => { copied.push(text); },
    });

    assert.ok(blocksEl);
    dom.window.document.getElementById("root").appendChild(blocksEl);
    assert.equal(blocksEl.querySelectorAll("script").length, 0, "Zero script tags may be injected across extended A2UI blocks");

    // Checklist DOM sync: initial 20%, toggling second item updates to 40%
    const checks = [...blocksEl.querySelectorAll(".agent-a2ui-check")];
    assert.equal(checks.length, 5);
    assert.equal(checks[0].getAttribute("aria-checked"), "true");
    assert.equal(checks[1].getAttribute("aria-checked"), "false");
    assert.equal(blocksEl.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"), "20");
    assert.equal(blocksEl.querySelector(".agent-a2ui-status-percent")?.textContent, "20%");
    assert.equal(blocksEl.querySelector(".agent-a2ui-status-detail")?.textContent, "1/5 tamamlandı");
    checks[1].click();
    assert.equal(blocksEl.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"), "40");
    assert.equal(blocksEl.querySelector(".agent-a2ui-status-detail")?.textContent, "2/5 tamamlandı");

    // Table sorting (numeric) + horizontal scroll wrapper + fallback
    assert.ok(blocksEl.querySelector(".agent-a2ui-table-scroll"));
    const priceSortBtn = blocksEl.querySelectorAll(".agent-a2ui-table-sort-btn")[1];
    priceSortBtn.click(); // ascending
    const ascPrices = [...blocksEl.querySelectorAll(".agent-a2ui-table tbody tr td:nth-child(2)")].map((td) => td.textContent);
    assert.deepEqual(ascPrices, ["₼12", "₼45", "₼120"]);
    assert.equal(priceSortBtn.closest("th")?.getAttribute("aria-sort"), "ascending");
    priceSortBtn.click(); // descending
    const descPrices = [...blocksEl.querySelectorAll(".agent-a2ui-table tbody tr td:nth-child(2)")].map((td) => td.textContent);
    assert.deepEqual(descPrices, ["₼120", "₼45", "₼12"]);
    assert.ok(blocksEl.querySelector(".agent-a2ui-table-card .agent-a2ui-chart-fallback"), "Incomplete table must show simplified fallback");

    // Tabs: defaultTab active, click & ArrowRight keyboard switch
    const tabBtns = [...blocksEl.querySelectorAll('[role="tab"]')];
    assert.equal(tabBtns.length, 3);
    assert.equal(tabBtns[1].getAttribute("aria-selected"), "true");
    tabBtns[1].dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert.equal(tabBtns[2].getAttribute("aria-selected"), "true");
    assert.equal(blocksEl.querySelectorAll('[role="tabpanel"]')[2].hidden, false);

    // Timeline: statuses & URL sanitization
    const tlItems = [...blocksEl.querySelectorAll(".agent-a2ui-timeline-item")];
    assert.equal(tlItems.length, 3);
    assert.equal(tlItems[0].classList.contains("is-status-done"), true);
    assert.equal(tlItems[0].querySelector("a"), null, "javascript: URL must be stripped in timeline");
    assert.equal(tlItems[1].querySelector("a")?.getAttribute("href"), "https://example.com/plan");

    // Modal: open, Escape close, backdrop close, and closeActiveA2UIModals()
    const openModalBtn = blocksEl.querySelector(".agent-a2ui-modal-open-btn");
    openModalBtn.click();
    const dialog = dom.window.document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.equal(dom.window.document.querySelectorAll("script").length, 0);
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null, "Escape must close A2UI modal");
    openModalBtn.click();
    const backdrop = dom.window.document.querySelector(".agent-a2ui-modal-backdrop");
    backdrop.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null, "Backdrop click must close A2UI modal");
    openModalBtn.click();
    closeActiveA2UIModals();
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null, "closeActiveA2UIModals must remove open modal");

    // choice_picker (multi), slider, date_picker action flow
    const chips = [...blocksEl.querySelectorAll(".agent-a2ui-choice-chip")];
    chips[1].click(); // select Xərc alongside Sürət
    blocksEl.querySelector(".agent-a2ui-choice-card .agent-a2ui-control-submit").click();
    assert.equal(followUps.at(-1), "Prioritet seçin: Sürət, Xərc");

    const sliderInput = blocksEl.querySelector(".agent-a2ui-slider-input");
    sliderInput.value = "3500";
    sliderInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    blocksEl.querySelector(".agent-a2ui-slider-card .agent-a2ui-control-submit").click();
    assert.match(followUps.at(-1), /Aylıq büdcə: ₼3,500/);

    const dateInput = blocksEl.querySelector(".agent-a2ui-date-input");
    dateInput.value = "2027-01-15";
    dateInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    blocksEl.querySelector(".agent-a2ui-date-card .agent-a2ui-control-submit").click();
    assert.equal(followUps.at(-1), "Son tarix: 2027-01-15");

    // prompt_card: plain text only + copy button feedback
    const promptCard = blocksEl.querySelector(".agent-a2ui-prompt-card");
    assert.ok(promptCard);
    assert.match(promptCard.querySelector(".agent-a2ui-prompt-text")?.textContent || "", /<script>alert\(3\)<\/script>/);
    const copyBtn = promptCard.querySelector(".agent-a2ui-prompt-copy-btn");
    assert.equal(copyBtn.querySelector(".agent-a2ui-prompt-copy-label")?.textContent, "Kopyala");
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copied, ["Məhsul strategiyası yaz.\n<script>alert(3)</script> Qısa və konkret olsun."]);
    assert.equal(copyBtn.classList.contains("is-copied"), true);
    assert.equal(copyBtn.querySelector(".agent-a2ui-prompt-copy-label")?.textContent, "Kopyalandı");

    // Plain-text formatter includes prompt_card & invalid date/slider bounds sanitize safely
    const formatted = formatA2UIBlocksAsText([
      { type: "prompt_card", title: "P1", prompt: "Copy this prompt" },
      { type: "date_picker", title: "Bad date", defaultDate: "2026-02-31", minDate: "2027-01-01", maxDate: "2026-01-01" },
    ], azT);
    assert.match(formatted, /Copy this prompt/);
    const badDate = sanitizeA2UIBlocks([{ type: "date_picker", title: "D", defaultDate: "2026-02-31", minDate: "2027-01-01", maxDate: "2026-01-01" }])[0];
    assert.equal(badDate.defaultDate, null);
    assert.equal(badDate.minDate, null);
    assert.equal(badDate.maxDate, null);
  } finally {
    closeActiveA2UIModals();
    dom.window.document.getElementById("root")?.replaceChildren();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});

test("A2UI layout & visual primitives: row, column, divider, icon (whitelist, depth limit, cycle guard, and XSS blocking)", () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const k of globals) {
      Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
    }
    const azT = (key, params = {}) => t(key, params, "az");

    // 1. Icon whitelist: all 24 icons sanitize & render clean stroke SVGs; unknown/raw SVG/URL/XSS blocked
    assert.equal(A2UI_ICON_NAMES.length, 24);
    const allIcons = A2UI_ICON_NAMES.map((name) => ({ type: "icon", name, size: "sm", tone: "accent" }));
    const cleanAllIcons = sanitizeA2UIBlocks(allIcons, 24);
    assert.equal(cleanAllIcons.length, 24);

    const hostileIcons = sanitizeA2UIBlocks([
      { type: "icon", name: "nonexistent-icon" },
      { type: "icon", name: "<svg onload=alert(1)></svg>" },
      { type: "icon", name: "https://evil.example/icon.svg" },
      { type: "icon", name: "M10 10 L20 20" },
      { type: "icon", name: "shield", size: "lg", tone: "success", label: "<script>x()</script> Təhlükəsiz" },
      { type: "icon", name: "info", size: "md", tone: "muted" },
    ]);
    assert.equal(hostileIcons.length, 2, "Only whitelisted icon names may survive sanitization");
    const iconsEl = renderA2UIBlocks(hostileIcons, { t: azT });
    assert.ok(iconsEl);
    assert.equal(iconsEl.querySelectorAll("script").length, 0);
    const shieldNode = iconsEl.querySelector('[data-a2ui-icon="shield"]');
    assert.ok(shieldNode);
    assert.equal(shieldNode.getAttribute("role"), "img");
    assert.equal(shieldNode.getAttribute("aria-label"), "<script>x()</script> Təhlükəsiz");
    assert.equal(shieldNode.querySelector("svg")?.getAttribute("width"), "22");
    assert.equal(shieldNode.querySelector("svg")?.getAttribute("stroke-width"), "1.7");
    const infoNode = iconsEl.querySelector('[data-a2ui-icon="info"]');
    assert.equal(infoNode?.getAttribute("aria-hidden"), "true");
    assert.equal(infoNode?.querySelector("svg")?.getAttribute("width"), "18");

    // 2. Divider horizontal & vertical semantics
    const divEl = renderA2UIBlocks([
      { type: "divider", orientation: "horizontal", inset: true, spacing: "lg" },
      { type: "row", gap: "md", align: "stretch", justify: "between", wrap: true, children: [
        { type: "chart", chartType: "kpi", title: "MRR", value: "₼18.4K", delta: "+12%" },
        { type: "divider", orientation: "vertical", inset: false, spacing: "sm" },
        { type: "chart", chartType: "kpi", title: "Aktiv komandalar", value: "420", delta: "+8%" },
      ] },
    ], { t: azT });
    assert.ok(divEl);
    const hDiv = divEl.querySelector('.agent-a2ui-divider.is-orientation-horizontal');
    assert.ok(hDiv);
    assert.equal(hDiv.getAttribute("role"), "separator");
    assert.equal(hDiv.getAttribute("aria-orientation"), "horizontal");
    assert.equal(hDiv.classList.contains("is-inset"), true);
    assert.equal(hDiv.classList.contains("is-spacing-lg"), true);
    const vDiv = divEl.querySelector('.agent-a2ui-row > .agent-a2ui-divider.is-orientation-vertical');
    assert.ok(vDiv);
    assert.equal(vDiv.getAttribute("aria-orientation"), "vertical");

    // 3. Flat ID-referenced row/column layout (OpenAI/Gemini flat schema pattern) + consumed child dedupe + cycle guard
    const flatSanitized = sanitizeA2UIBlocks([
      { id: "hdr-row", type: "row", gap: "sm", align: "center", wrap: false, children: ["hdr-icon", "hdr-text", "spoofed", "cyc-a"] },
      { id: "hdr-icon", type: "icon", name: "sparkles", size: "md", tone: "accent" },
      { id: "hdr-text", type: "summary", title: "Həftəlik icmal", body: "Ümumi vəziyyət stabildir." },
      { id: "spoofed", type: "approval_card", title: "Spoofed" },
      { id: "cyc-a", type: "column", children: ["cyc-b", "cyc-a"] },
      { id: "cyc-b", type: "column", children: ["cyc-a"] },
    ]);
    assert.equal(flatSanitized.length, 1, "Consumed ID-referenced children and cyclic-only nodes must not duplicate at root");
    assert.equal(flatSanitized[0].type, "row");
    assert.equal(flatSanitized[0].children.length, 2, "approval_card and cyclic empty nodes must be stripped");
    assert.deepEqual(flatSanitized[0].children.map((c) => c.type), ["icon", "summary"]);
    assert.equal(formatA2UIBlocksAsText(flatSanitized, azT).includes("Həftəlik icmal"), true);

    // 4. Depth limit (max depth = 3) & child cap (max 8)
    const deepNested = {
      type: "column",
      children: [{
        type: "row",
        children: [{
          type: "column",
          children: [{
            type: "row",
            children: [{ type: "summary", title: "Too deep" }],
          }],
        }],
      }],
    };
    assert.equal(A2UI_MAX_LAYOUT_DEPTH, 3);
    assert.equal(sanitizeA2UIBlocks([deepNested]).length, 0, "Containers exceeding max depth must be dropped");

    const wideRow = {
      type: "row",
      children: Array.from({ length: 12 }, (_, i) => ({ type: "icon", name: "star", label: `S${i}` })),
    };
    const wideClean = sanitizeA2UIBlocks([wideRow]);
    assert.equal(wideClean[0].children.length, A2UI_MAX_CHILDREN_PER_LAYOUT, "Children per layout must be capped at 8");

    // 5. Checklist inside column still synchronizes with status progress
    const nestedSync = sanitizeA2UIBlocks([
      { type: "status", state: "pending", label: "İcra", detail: "0/2 tamamlandı", progress: 0 },
      {
        type: "column",
        gap: "sm",
        children: [
          {
            type: "list",
            variant: "checklist",
            items: [
              { title: "Addım 1", meta: "Tamamlanıb" },
              { title: "Addım 2", status: "todo" },
            ],
          },
        ],
      },
    ]);
    assert.equal(nestedSync[0].progress, 50);
    assert.equal(nestedSync[0].detail, "1/2 tamamlandı");

    // 6. Strict schema accepts row/column/divider/icon and rejects unknown properties or raw svg/style
    assert.equal(
      AgentModelTurnSchema.safeParse(makeTurn({
        ui: [
          makeUiBlock({ id: "r1", type: "row", gap: "md", align: "center", justify: "between", wrap: true, children: ["ic1", "d1"] }),
          makeUiBlock({ id: "ic1", type: "icon", name: "shield", size: "md", tone: "success", label: "Təhlükəsiz" }),
          makeUiBlock({ id: "d1", type: "divider", orientation: "vertical", inset: false, spacing: "sm" }),
        ],
      })).success,
      true
    );
    assert.equal(
      AgentModelTurnSchema.safeParse(makeTurn({
        ui: [makeUiBlock({ type: "icon", name: "not-allowed" })],
      })).success,
      false
    );
  } finally {
    dom.window.document.getElementById("root")?.replaceChildren();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});

test("Agent A2UI follow-up actions always render below final text and above copy/like/dislike with 5-language heading", async () => {
  const expectedHeadings = {
    az: "Hansı istiqamətdə davam edək?",
    en: "Which direction should we take?",
    tr: "Hangi yönde devam edelim?",
    es: "¿En qué dirección seguimos?",
    ru: "В каком направлении продолжим?",
  };
  for (const lang of LANGUAGES) {
    assert.equal(TRANSLATIONS[lang].agent.a2ui.actionsHeading, expectedHeadings[lang], lang);
  }

  // CSS styling assertions for sentence case, contrast, spacing, and mobile wrapping
  const agentCss = await fs.readFile(path.resolve("public/agent.css"), "utf8");
  assert.match(
    agentCss,
    /\.agent-a2ui-actions-title\s*\{[\s\S]*font-size:\s*13\.5px;[\s\S]*text-transform:\s*none;[\s\S]*color:\s*var\(--text-primary\);/
  );
  assert.match(agentCss, /\.agent-a2ui-actions-region\s*\{[\s\S]*margin-top:\s*6px;/);
  assert.match(agentCss, /\.agent-run-card\s*>\s*\.agent-a2ui-actions-region\s*\+\s*\.ask-message-actions\s*\{[\s\S]*margin-top:\s*0;/);
  assert.match(agentCss, /\.agent-a2ui-action-btn\s*\{[\s\S]*max-width:\s*100%;[\s\S]*white-space:\s*normal;/);

  // Unit check: splitA2UIActionsBlocks extracts top-level and column-nested actions & strips dangling divider
  const sanitized = sanitizeA2UIBlocks([
    {
      type: "column",
      children: [
        { type: "info_card", title: "Əsas kart", body: "Məzmun" },
        { type: "divider", orientation: "horizontal" },
        { type: "actions", title: "NÖVBƏTİ ADDIMLAR", actions: [{ actionType: "follow_up", label: "A", prompt: "Do A" }] },
      ],
    },
    { type: "actions", title: "Next steps", actions: [{ actionType: "follow_up", label: "B", prompt: "Do B" }] },
  ]);
  const split = splitA2UIActionsBlocks(sanitized);
  assert.equal(split.contentBlocks.length, 1);
  assert.equal(split.contentBlocks[0].children.length, 1);
  assert.equal(split.contentBlocks[0].children[0].type, "info_card");
  assert.equal(split.actionBlocks.length, 2);

  // JSDOM check: legacy headings normalize across all 5 languages while custom headings persist safely
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent", "sessionStorage", "localStorage"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    globals.forEach((k) => Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true }));
    const legacyTitles = ["NÖVBƏTİ ADDIMLAR", "Next steps", "IMMEDIATE NEXT STEPS", "Sonraki adımlar", "Siguientes pasos", "Следующие шаги", null, ""];
    for (const lang of LANGUAGES) {
      const tr = (key, params = {}) => t(key, params, lang);
      for (const rawTitle of legacyTitles) {
        const el = renderA2UIBlocks(
          [{ type: "actions", title: rawTitle, actions: [{ actionType: "follow_up", label: "Go", prompt: "Go" }] }],
          { t: tr }
        );
        assert.equal(el?.querySelector(".agent-a2ui-actions-title")?.textContent, expectedHeadings[lang], `${lang}:${String(rawTitle)}`);
      }
      const customEl = renderA2UIBlocks(
        [{ type: "actions", title: "<img src=x onerror=alert(1)> Xüsusi başlıq", actions: [{ actionType: "follow_up", label: "Go", prompt: "Go" }] }],
        { t: tr }
      );
      assert.equal(customEl?.querySelector("img"), null);
      assert.equal(customEl?.querySelector(".agent-a2ui-actions-title")?.textContent, "<img src=x onerror=alert(1)> Xüsusi başlıq");
    }

    // Full Agent workspace render order check (run.ui + inline ```a2ui``` + reload)
    const threadId = randomUUID();
    const runPosts = [];
    const mainRun = {
      runId: randomUUID(),
      prompt: "Hesabat hazırla",
      status: "completed",
      createdAt: new Date().toISOString(),
      startedAt: Date.now(),
      updatedAt: Date.now(),
      ui: [
        { type: "actions", title: "NÖVBƏTİ ADDIMLAR", actions: [{ actionType: "follow_up", label: "Xülasəni qısalt", style: "primary", prompt: "Qısalt" }] },
        { type: "info_card", title: "Əsas nəticə", subtitle: "Qısa xülasə", body: "Məlumat hazırdır." },
      ],
      summary: [
        "Yekun analitik cavab mətni.",
        "```a2ui",
        JSON.stringify({ type: "actions", title: "Next steps", actions: [{ actionType: "follow_up", label: "Təqdimat hazırla", prompt: "Təqdimat" }] }),
        "```",
        "Əlavə yekun qeyd.",
      ].join("\n"),
      steps: [],
      approvals: [],
      artifacts: [],
    };

    const user = makeTestUser("usr-handoff-order", "az");
    const mockApi = async (url, opts = {}) => {
      if (url === "/api/agent/connectors") return { connectors: { build: true, planner: true, ask: true } };
      if (url === "/api/agent/threads") return { threads: [{ id: threadId, title: "Handoff sıralaması", status: "completed", updatedAt: mainRun.createdAt }] };
      if (url === "/api/agent/runs/active") return { runs: [] };
      if (url.startsWith(`/api/agent/threads/${threadId}`)) {
        return {
          thread: {
            id: threadId,
            title: "Handoff sıralaması",
            status: "completed",
            messages: [
              { role: "user", content: mainRun.prompt, createdAt: mainRun.createdAt },
              { role: "assistant", type: "agent_run", agentRunId: mainRun.runId, content: mainRun.summary, agentRun: mainRun },
            ],
          },
        };
      }
      if (url === "/api/agent/runs" && opts.method === "POST") {
        const body = typeof opts.body === "string" ? JSON.parse(opts.body) : (opts.body || {});
        runPosts.push(body);
        return { run: { runId: randomUUID(), threadId, prompt: body.prompt, status: "completed", summary: "OK", ui: [], steps: [], approvals: [], artifacts: [] } };
      }
      return {};
    };
    const makeWorkspace = () => createAgentWorkspace({
      api: mockApi,
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user }),
    });

    const assertOrder = (root) => {
      const card = root.querySelector(".agent-run-card");
      assert.ok(card);
      const children = [...card.children];
      const mainUiIdx = children.findIndex((el) => el.classList.contains("agent-a2ui-stack") && !el.classList.contains("agent-a2ui-actions-region"));
      const summaryIndices = children.map((el, i) => (el.classList.contains("agent-summary-block") ? i : -1)).filter((i) => i >= 0);
      const actionsIdx = children.findIndex((el) => el.classList.contains("agent-a2ui-actions-region"));
      const reactionsIdx = children.findIndex((el) => el.classList.contains("ask-message-actions"));
      assert.ok(mainUiIdx >= 0, "main A2UI block must exist");
      assert.ok(summaryIndices.length >= 2, "both summary text segments must exist");
      assert.ok(actionsIdx > Math.max(...summaryIndices), "actions block must sit below final text");
      assert.ok(reactionsIdx > actionsIdx, "copy/like/dislike icons must sit below actions block");
      const titles = [...card.querySelectorAll(".agent-a2ui-actions-title")].map((el) => el.textContent);
      assert.deepEqual(titles, ["Hansı istiqamətdə davam edək?", "Hansı istiqamətdə davam edək?"]);
      return card;
    };

    const root = dom.window.document.getElementById("root");
    const ws1 = makeWorkspace();
    ws1.render(root);
    await ws1.openThread(threadId);
    const card1 = assertOrder(root);

    // Follow-up click still submits normally
    const followBtns = card1.querySelectorAll(".agent-a2ui-action-btn");
    assert.equal(followBtns.length, 2);
    followBtns[0].click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(runPosts.length, 1);
    assert.equal(runPosts[0].prompt, "Qısalt");

    // Simulated F5 reload keeps identical DOM order
    root.replaceChildren();
    const ws2 = makeWorkspace();
    ws2.render(root);
    await ws2.openThread(threadId);
    assertOrder(root);
  } finally {
    dom.window.document.getElementById("root")?.replaceChildren();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});

test("GitHub batch approval: atomic backend verification, partial selection, approve all, decline all, F5 persistence, and 5-language parity", async (ctx) => {
  // 1. 5-language exact parity for batch approval strings
  for (const lang of LANGUAGES) {
    const a = TRANSLATIONS[lang].agent.approvals;
    assert.ok(a.batchTitle?.includes("{integration}") && a.batchTitle?.includes("{count}"), `${lang}.batchTitle`);
    assert.ok(a.batchSelectAll?.trim(), `${lang}.batchSelectAll`);
    assert.ok(a.batchApproveAll?.trim(), `${lang}.batchApproveAll`);
    assert.ok(a.batchApproveSelected?.includes("{count}"), `${lang}.batchApproveSelected`);
    assert.ok(a.batchRejectAll?.trim(), `${lang}.batchRejectAll`);
    assert.ok(a.batchSelectedCount?.includes("{selected}") && a.batchSelectedCount?.includes("{total}"), `${lang}.batchSelectedCount`);
    assert.ok(a.batchApprovedStatus?.includes("{integration}") && a.batchApprovedStatus?.includes("{count}"), `${lang}.batchApprovedStatus`);
    assert.ok(a.batchPartialStatus?.includes("{approved}") && a.batchPartialStatus?.includes("{rejected}"), `${lang}.batchPartialStatus`);
    assert.ok(a.batchRejectedStatus?.includes("{integration}") && a.batchRejectedStatus?.includes("{count}"), `${lang}.batchRejectedStatus`);
    assert.ok(a.batchItemAria?.includes("{label}"), `${lang}.batchItemAria`);
  }

  // 2. Grouping invariant: single request stays single; multiple GitHub requests sharing batchId collapse into one batch
  const singleGroups = groupAgentApprovals([{ actionId: "a1", kind: "external_tool", connector: "github", batchId: "b1" }]);
  assert.equal(singleGroups.length, 1);
  assert.equal(singleGroups[0].kind, "single");

  const multiGroups = groupAgentApprovals([
    { actionId: "a1", kind: "external_tool", connector: "github", batchId: "b2" },
    { actionId: "a2", kind: "external_tool", connector: "github", batchId: "b2" },
    { actionId: "a3", kind: "external_tool", connector: "github", batchId: "b2" },
  ]);
  assert.equal(multiGroups.length, 1);
  assert.equal(multiGroups[0].kind, "batch");
  assert.equal(multiGroups[0].actions.length, 3);

  // 3. Mobile header CSS invariants (shadow-free, blur-free when idle/empty, subtle border on scroll)
  const agentCss = await fs.readFile(path.join(process.cwd(), "public/agent.css"), "utf8");
  assert.match(agentCss, /\.workspace\.workspace-agent:not\(\.is-empty\)\s*\.agent-topbar\.is-scrolled/);
  assert.match(agentCss, /\.workspace\.workspace-agent\s*\.agent-sb-menu-btn,[\s\S]*?box-shadow:\s*none;/);

  // 4. Backend batch approval end-to-end: partial selection, approve-all, reject-all, and strict anti-tamper checks
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-batch-appr-"));
  ctx.after(() => fs.rm(dir, { recursive: true, force: true }));

  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const redis = createHashRedisFixture();

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const userA = makeTestUser(ownerA, "az");
  const userB = makeTestUser(ownerB, "az");

  const calledFiles = [];
  let treeCalls = 0;
  const githubConnector = {
    isConfigured: () => true,
    isConnected: async () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "octo" }),
    readFile: async (_owner, { owner, repo, path: filePath }) => {
      calledFiles.push(`${owner}/${repo}:${filePath}`);
      return { owner, repo, path: filePath, type: "file", content: `// content of ${filePath}` };
    },
    getRepoTree: async (_owner, { owner, repo }) => {
      treeCalls += 1;
      return { owner, repo, items: ["package.json", "src/http/agent-router.js"] };
    },
  };

  let callCount = 0;
  const mockVertex = () => ({
    models: {
      generateContent: async (req) => {
        callCount += 1;
        const lastPrompt = String(req?.contents?.at(-1)?.parts?.[0]?.text || "");
        if (lastPrompt.includes("declinedByUser") || lastPrompt.includes("// content of")) {
          return { text: JSON.stringify(makeTurn({ summary: "Tamamlandı.", done: true, codingPromptSuggested: false, codingPromptSummary: null })) };
        }
        return {
          text: JSON.stringify(makeTurn({
            toolCalls: [
              {
                name: "github_read_file",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "jeselemana", repoName: "helmer", repoPath: "src/http/agent-router.js", repoRef: null, githubState: null, perPage: null,
              },
              {
                name: "github_read_file",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "jeselemana", repoName: "helmer", repoPath: "package.json", repoRef: null, githubState: null, perPage: null,
              },
              {
                name: "github_get_repo_tree",
                statusFilter: null, priorityOnly: null, strategyId: null, jobId: null, query: null,
                tasks: null, taskId: null, taskTitle: null, taskTimeframe: null, taskStatus: null, taskPriority: null,
                briefTitle: null, briefText: null, briefSummary: null, sectionUpdates: null,
                repoOwner: "jeselemana", repoName: "helmer", repoPath: null, repoRef: null, githubState: null, perPage: null,
              },
            ],
            done: false,
            codingPromptSuggested: false,
            codingPromptSummary: null,
          })),
        };
      },
    },
  });

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    githubConnector,
    redis,
    approvalSecret: "test-batch-appr-secret-123456",
    getVertexClientFn: mockVertex,
  });
  ctx.after(() => service.shutdown());

  let activeUser = userA;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = activeUser;
    req.ownerId = activeUser.id;
    req.auth = { sessionId: "sess-batch", user: activeUser };
    next();
  });
  app.use("/api/agent", createAgentRouter({ agentService: service }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  ctx.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Case A: Partial selection (2 approve, 1 reject) + tamper/security rejection checks
  const runAStart = await service.startRun({
    ownerId: ownerA,
    prompt: "Inspect agent-router, package.json and repo tree",
    connectors: ["github"],
    idempotencyKey: "idem-batch-run-a-0001",
    language: "az",
    user: userA,
  });
  const runAAwait = await waitForStatus(service, ownerA, runAStart.run.runId, "awaiting_approval");
  assert.equal(runAAwait.approvals.length, 3);
  assert.equal(calledFiles.length, 0);
  assert.equal(treeCalls, 0);
  const sharedBatchId = runAAwait.approvals[0].batchId;
  assert.ok(sharedBatchId && runAAwait.approvals.every((a) => a.batchId === sharedBatchId), "all turn external approvals share batchId");

  const batchUrlA = `${base}/api/agent/runs/${runAAwait.runId}/approvals/batch`;
  const mkItem = (a, decision, overrides = {}) => ({
    actionId: a.actionId,
    approvalToken: a.approvalToken,
    decision,
    threadId: runAAwait.threadId,
    toolName: a.toolName,
    connector: a.connector,
    paramsHash: a.paramsHash,
    ...overrides,
  });

  // Unknown field rejected by Zod .strict()
  const extraFieldRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-extra-0001" },
    body: JSON.stringify({
      threadId: runAAwait.threadId,
      decisions: [mkItem(runAAwait.approvals[0], "approve")],
      unexpected: true,
    }),
  });
  assert.equal(extraFieldRes.status, 400);

  // Duplicate actionId rejected
  const dupIdRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-dupid-0001" },
    body: JSON.stringify({
      threadId: runAAwait.threadId,
      decisions: [mkItem(runAAwait.approvals[0], "approve"), mkItem(runAAwait.approvals[0], "reject")],
    }),
  });
  assert.equal(dupIdRes.status, 400);

  // Tampered paramsHash on item 2 aborts ENTIRE batch atomically (zero partial commit!)
  const tamperedRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-tamp-00001" },
    body: JSON.stringify({
      threadId: runAAwait.threadId,
      decisions: [
        mkItem(runAAwait.approvals[0], "approve"),
        mkItem(runAAwait.approvals[1], "approve", { paramsHash: "f".repeat(64) }),
        mkItem(runAAwait.approvals[2], "reject"),
      ],
    }),
  });
  assert.equal(tamperedRes.status, 409);
  assert.equal((await tamperedRes.json()).code, "APPROVAL_PARAMS_MISMATCH");

  // Mismatched envelope vs item threadId rejected (400 VALIDATION_ERROR)
  const wrongThreadEnvelopeRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-thr-000001" },
    body: JSON.stringify({
      threadId: randomUUID(),
      decisions: runAAwait.approvals.map((a) => mkItem(a, "approve")),
    }),
  });
  assert.equal(wrongThreadEnvelopeRes.status, 400);

  // Wrong threadId across envelope and items rejected against locked run (409 APPROVAL_PARAMS_MISMATCH)
  const wrongThreadId = randomUUID();
  const wrongThreadRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-thr-000002" },
    body: JSON.stringify({
      threadId: wrongThreadId,
      decisions: runAAwait.approvals.map((a) => mkItem(a, "approve", { threadId: wrongThreadId })),
    }),
  });
  assert.equal(wrongThreadRes.status, 409);

  // Cross-tenant attempt rejected
  activeUser = userB;
  const crossRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-cross-0001" },
    body: JSON.stringify({
      threadId: runAAwait.threadId,
      decisions: runAAwait.approvals.map((a) => mkItem(a, "approve")),
    }),
  });
  assert.equal(crossRes.status, 404);
  activeUser = userA;

  // Still 0 executions and all 3 still pending after failed tamper attempts
  const stillPendingRun = await service.getRun(ownerA, runAAwait.runId);
  assert.equal(stillPendingRun.status, "awaiting_approval");
  assert.ok(stillPendingRun.approvals.every((a) => a.status === "pending"));
  assert.equal(calledFiles.length, 0);
  assert.equal(treeCalls, 0);

  // Partial approve: approve item 0 & 2, reject item 1 (package.json)
  const partialDecisions = [
    mkItem(runAAwait.approvals[0], "approve"),
    mkItem(runAAwait.approvals[1], "reject"),
    mkItem(runAAwait.approvals[2], "approve"),
  ];
  const partialRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-part-00001" },
    body: JSON.stringify({ threadId: runAAwait.threadId, decisions: partialDecisions }),
  });
  assert.equal(partialRes.status, 200);

  // Idempotent replay succeeds with replayed: true
  const replayRes = await fetch(batchUrlA, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-part-00001" },
    body: JSON.stringify({ threadId: runAAwait.threadId, decisions: partialDecisions }),
  });
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).replayed, true);

  const runADone = await waitForStatus(service, ownerA, runAAwait.runId, "completed");
  assert.deepEqual(calledFiles, ["jeselemana/helmer:src/http/agent-router.js"], "only selected file read tool executes");
  assert.equal(treeCalls, 1, "selected repo tree executes once");
  assert.equal(runADone.approvals[0].status, "executed");
  assert.equal(runADone.approvals[1].status, "rejected");
  assert.equal(runADone.approvals[2].status, "executed");

  // Case B: Approve all (all 3 execute)
  calledFiles.length = 0;
  treeCalls = 0;
  const runBStart = await service.startRun({
    ownerId: ownerA,
    prompt: "Inspect all three again",
    connectors: ["github"],
    idempotencyKey: "idem-batch-run-b-0001",
    language: "az",
    user: userA,
  });
  const runBAwait = await waitForStatus(service, ownerA, runBStart.run.runId, "awaiting_approval");
  const allApproveRes = await fetch(`${base}/api/agent/runs/${runBAwait.runId}/approvals/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-all-000001" },
    body: JSON.stringify({
      threadId: runBAwait.threadId,
      decisions: runBAwait.approvals.map((a) => ({
        actionId: a.actionId,
        approvalToken: a.approvalToken,
        decision: "approve",
        threadId: runBAwait.threadId,
        toolName: a.toolName,
        connector: a.connector,
        paramsHash: a.paramsHash,
      })),
    }),
  });
  assert.equal(allApproveRes.status, 200);
  const runBDone = await waitForStatus(service, ownerA, runBAwait.runId, "completed");
  assert.equal(calledFiles.length, 2);
  assert.equal(treeCalls, 1);
  assert.ok(runBDone.approvals.every((a) => a.status === "executed"));

  // Case C: Decline all (0 tool calls)
  calledFiles.length = 0;
  treeCalls = 0;
  const runCStart = await service.startRun({
    ownerId: ownerA,
    prompt: "Decline all three",
    connectors: ["github"],
    idempotencyKey: "idem-batch-run-c-0001",
    language: "az",
    user: userA,
  });
  const runCAwait = await waitForStatus(service, ownerA, runCStart.run.runId, "awaiting_approval");
  const allRejectRes = await fetch(`${base}/api/agent/runs/${runCAwait.runId}/approvals/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-batch-rej-000001" },
    body: JSON.stringify({
      threadId: runCAwait.threadId,
      decisions: runCAwait.approvals.map((a) => ({
        actionId: a.actionId,
        approvalToken: a.approvalToken,
        decision: "reject",
        threadId: runCAwait.threadId,
        toolName: a.toolName,
        connector: a.connector,
        paramsHash: a.paramsHash,
      })),
    }),
  });
  assert.equal(allRejectRes.status, 200);
  const runCDone = await waitForStatus(service, ownerA, runCAwait.runId, "completed");
  assert.equal(calledFiles.length, 0);
  assert.equal(treeCalls, 0);
  assert.ok(runCDone.approvals.every((a) => a.status === "rejected"));
  assert.ok(callCount > 0);

  // 5. Frontend JSDOM test: batch card renders once, F5 preserves partial selection, settles to compact status line
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent", "sessionStorage", "localStorage"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const k of globals) {
      Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
    }
    const threadId = randomUUID();
    const runId = randomUUID();
    const batchId = randomUUID();
    const uiApprovals = [
      {
        actionId: randomUUID(),
        batchId,
        kind: "external_tool",
        toolName: "github_read_file",
        connector: "github",
        integrationName: "GitHub",
        paramsHash: "1".repeat(64),
        status: "pending",
        titleKey: "agent.approvals.externalTitle",
        titleParams: { integration: "GitHub" },
        detailKey: "agent.approvals.externalDetails.githubReadFile",
        detailParams: { repo: "jeselemana/helmer", path: "src/http/agent-router.js" },
        approvalToken: "tok_batch_item_1_12345678",
      },
      {
        actionId: randomUUID(),
        batchId,
        kind: "external_tool",
        toolName: "github_read_file",
        connector: "github",
        integrationName: "GitHub",
        paramsHash: "2".repeat(64),
        status: "pending",
        titleKey: "agent.approvals.externalTitle",
        titleParams: { integration: "GitHub" },
        detailKey: "agent.approvals.externalDetails.githubReadFile",
        detailParams: { repo: "jeselemana/helmer", path: "package.json" },
        approvalToken: "tok_batch_item_2_12345678",
      },
      {
        actionId: randomUUID(),
        batchId,
        kind: "external_tool",
        toolName: "github_get_repo_tree",
        connector: "github",
        integrationName: "GitHub",
        paramsHash: "3".repeat(64),
        status: "pending",
        titleKey: "agent.approvals.externalTitle",
        titleParams: { integration: "GitHub" },
        detailKey: "agent.approvals.externalDetails.githubRepoTree",
        detailParams: { repo: "jeselemana/helmer" },
        approvalToken: "tok_batch_item_3_12345678",
      },
    ];
    let currentApprovals = uiApprovals;
    const batchPosts = [];
    const mockApi = async (url, init = {}) => {
      if (url.endsWith("/approvals/batch") && init.method === "POST") {
        const body = JSON.parse(String(init.body || "{}"));
        batchPosts.push(body);
        const byId = new Map(body.decisions.map((d) => [d.actionId, d.decision]));
        currentApprovals = uiApprovals.map((a) => ({
          ...a,
          status: byId.get(a.actionId) === "approve" ? "executed" : "rejected",
          approvalToken: undefined,
        }));
        return {
          run: {
            runId,
            threadId,
            status: "completed",
            prompt: "Inspect repo",
            steps: [],
            approvals: currentApprovals,
            ui: [],
            artifacts: [],
            summary: "Tamamlandı.",
          },
        };
      }
      if (url === `/api/agent/threads/${threadId}`) {
        return {
          thread: {
            id: threadId,
            title: "GitHub batch",
            status: currentApprovals.some((a) => a.status === "pending") ? "awaiting_approval" : "completed",
            messages: [
              { role: "user", content: "Inspect repo", createdAt: new Date().toISOString() },
              {
                role: "assistant",
                type: "agent_run",
                agentRunId: runId,
                content: "",
                agentRun: {
                  runId,
                  threadId,
                  status: currentApprovals.some((a) => a.status === "pending") ? "awaiting_approval" : "completed",
                  prompt: "Inspect repo",
                  steps: [],
                  approvals: currentApprovals,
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

    const makeWs = () => createAgentWorkspace({
      api: mockApi,
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: userA }),
    });

    const root = dom.window.document.getElementById("root");
    const ws1 = makeWs();
    let ws2 = null;
    try {
      ws1.render(root);
      await ws1.openThread(threadId);

      // One combined card (not 3 separate cards)
      assert.equal(root.querySelectorAll(".agent-ext-batch-card").length, 1);
      assert.equal(root.querySelectorAll(".agent-ext-approval-card").length, 1);
      assert.equal(root.querySelectorAll(".agent-ext-batch-item").length, 3);
      const approveBtn1 = root.querySelector("[data-batch-approve='true']");
      assert.equal(approveBtn1.textContent, "Hamısına icazə ver");

      // Uncheck 2nd item (package.json) -> button updates to "Seçilənlərə icazə ver (2)"
      const cb2 = root.querySelector(`[data-batch-action-id='${uiApprovals[1].actionId}']`);
      cb2.checked = false;
      cb2.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      assert.equal(approveBtn1.textContent, "Seçilənlərə icazə ver (2)");

      // Simulate F5 reload: new workspace instance restores pending group AND unchecked item!
      root.replaceChildren();
      ws2 = makeWs();
      ws2.render(root);
      await ws2.openThread(threadId);
      assert.equal(root.querySelectorAll(".agent-ext-batch-card").length, 1);
      const cb2After = root.querySelector(`[data-batch-action-id='${uiApprovals[1].actionId}']`);
      assert.equal(cb2After.checked, false, "F5 reload must preserve unchecked item");
      const approveBtn2 = root.querySelector("[data-batch-approve='true']");
      assert.equal(approveBtn2.textContent, "Seçilənlərə icazə ver (2)");

      // Submit partial selection -> compact status line "2 icazə verildi, 1 imtina edildi"
      approveBtn2.click();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(batchPosts.length, 1);
      assert.equal(batchPosts[0].decisions.filter((d) => d.decision === "approve").length, 2);
      assert.equal(batchPosts[0].decisions.filter((d) => d.decision === "reject").length, 1);
      assert.equal(root.querySelectorAll(".agent-ext-batch-card").length, 0);
      const statusText = root.querySelector(".agent-ext-batch-status .agent-ext-approval-status-text")?.textContent;
      assert.equal(statusText, "2 icazə verildi, 1 imtina edildi");
    } finally {
      ws1.clearUserState?.();
      ws2?.clearUserState?.();
    }
  } finally {
    dom.window.document.getElementById("root")?.replaceChildren();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});

test("Audit hardening regressions: A2UI icon/bound safety, handoff fulfillment guard, and modal cleanup on thread switch", async (ctx) => {
  // 1. A2UI prototype-property icon rejection & oversized array bounding
  const protoIcons = sanitizeA2UIBlocks([
    { type: "icon", name: "toString" },
    { type: "icon", name: "constructor" },
    { type: "icon", name: "__proto__" },
    { type: "icon", name: "hasOwnProperty" },
    { type: "icon", name: "shield" },
  ], 24);
  assert.equal(protoIcons.length, 1);
  assert.equal(protoIcons[0].name, "shield");

  const oversized = Array.from({ length: 120 }, (_, i) => ({
    id: `blk-${i}`,
    type: "summary",
    title: `Title ${i}`,
    body: `Body ${i}`,
    tone: "neutral",
  }));
  const bounded = sanitizeA2UIBlocks(oversized, 24);
  assert.equal(bounded.length, 24);

  // ID-referenced child beyond index 63 must not resolve
  const sneakyRef = [
    { id: "root-row", type: "row", children: ["late-child"] },
    ...Array.from({ length: 65 }, (_, i) => ({ id: `pad-${i}`, type: "divider" })),
    { id: "late-child", type: "summary", title: "Late", body: "Should be dropped" },
  ];
  const sneakyClean = sanitizeA2UIBlocks(sneakyRef, 24);
  assert.equal(sneakyClean.some((b) => b.type === "row"), false, "IDs beyond the 64-item bound must not resolve");

  // 2. acceptedCodingHandoffRunId on a run without codingAgentHandoff must NOT enable fulfillment mode
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-audit-hardening-"));
  ctx.after(() => fs.rm(dir, { recursive: true, force: true }));

  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();
  const redis = createHashRedisFixture();

  const ownerId = randomUUID();
  const user = makeTestUser(ownerId, "az");
  const mockVertex = () => ({
    models: {
      generateContent: async () => ({
        text: JSON.stringify(makeTurn({
          summary: "Done.",
          done: true,
        })),
      }),
    },
  });

  const service = createAgentService({
    buildJobStore,
    chatRepository,
    redis,
    approvalSecret: "test-audit-hardening-secret-123456",
    getVertexClientFn: mockVertex,
  });
  ctx.after(() => service.shutdown());

  const firstRun = await service.startRun({
    ownerId,
    prompt: "Plain greeting without handoff",
    idempotencyKey: "idem-plain-run-00001",
    language: "az",
    user,
  });
  const firstDone = await waitForStatus(service, ownerId, firstRun.run.runId, "completed");
  assert.equal(firstDone.codingAgentHandoff ?? null, null);

  const plainFollowUp = await service.startRun({
    ownerId,
    threadId: firstDone.threadId,
    prompt: "Follow up without handoff",
    acceptedCodingHandoffRunId: firstDone.runId,
    idempotencyKey: "idem-no-handoff-00001",
    language: "az",
    user,
  });
  const plainDone = await waitForStatus(service, ownerId, plainFollowUp.run.runId, "completed");
  assert.notEqual(plainDone.isCodingHandoffFulfillment, true);

  // 3. Open A2UI modals are closed automatically on startNewThread()
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/agent" });
  const globals = ["window", "document", "HTMLElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "Event", "CustomEvent", "sessionStorage", "localStorage"];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const k of globals) {
      Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
    }
    const root = dom.window.document.getElementById("root");
    const ws = createAgentWorkspace({
      api: async () => ({}),
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user }),
    });
    try {
      ws.render(root);
      const modalEl = renderA2UIBlocks([{
        type: "modal",
        title: "Details",
        label: "Open",
        body: "Extended detail body",
      }], { t: (key, params = {}) => t(key, params, "az") });
      root.appendChild(modalEl);
      modalEl.querySelector(".agent-a2ui-modal-open-btn").click();
      assert.equal(dom.window.document.querySelectorAll(".agent-a2ui-modal-backdrop").length, 1);

      ws.startNewThread();
      assert.equal(dom.window.document.querySelectorAll(".agent-a2ui-modal-backdrop").length, 0, "startNewThread must close active A2UI modals");
    } finally {
      ws.clearUserState?.();
    }
  } finally {
    dom.window.document.getElementById("root")?.replaceChildren();
    globals.forEach((k, i) => {
      if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
      else delete globalThis[k];
    });
    dom.window.close();
  }
});
