import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  detectConnectorIntent,
  resolveConnectorRouting,
} from "../src/services/ai/connector-router.js";
import { createAgentService } from "../src/services/ai/agent-service.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";

test("detectConnectorIntent: 5-language positive corpus (GitHub & Google Drive) without @", () => {
  const both = ["github", "google-drive"];

  const ghPrompts = [
    // AZ
    "GitHub-dakı son commit-lərə bax",
    "Açıq pull request-ləri göstər",
    "Helmer repozitoriyasında src/server.js faylını yoxla",
    // EN
    "Check the latest commits on GitHub",
    "List open PR #42 and recent issues",
    "Inspect src/http/connectors-router.js and explain the bug",
    // TR
    "GitHub deposundaki son commitleri incele",
    "Açık pull request listesini göster",
    // ES
    "Revisa los últimos commits en mi repositorio de GitHub",
    "Muestra los PR #12 abiertos",
    // RU
    "Покажи последние коммиты в GitHub репозитории",
    "Проверь открытые pull request и ветки",
  ];
  for (const prompt of ghPrompts) {
    const res = detectConnectorIntent({ prompt, connectedConnectors: both });
    assert.deepEqual(res.connectors, ["github"], `Expected ONLY github for: ${prompt}`);
    assert.equal(res.confidence.github, "high");
  }

  const drivePrompts = [
    // AZ
    "Google Drive-dakı sənədlərimi göstər",
    "https://docs.google.com/document/d/abc123/edit sənədini xülasə et",
    // EN
    "Summarize my Google Sheets budget from Google Drive",
    "Open https://drive.google.com/file/d/xyz987/view",
    // TR
    "Google Drive'daki raporları kontrol et",
    // ES
    "Resume los archivos de Google Docs en mi drive",
    // RU
    "Проверь таблицы на гугл диске",
  ];
  for (const prompt of drivePrompts) {
    const res = detectConnectorIntent({ prompt, connectedConnectors: both });
    assert.deepEqual(res.connectors, ["google-drive"], `Expected ONLY google-drive for: ${prompt}`);
    assert.equal(res.confidence["google-drive"], "high");
  }

  // Dual match when prompt explicitly references BOTH
  const dual = detectConnectorIntent({
    prompt: "Compare my GitHub commits with the Q1 roadmap in Google Drive",
    connectedConnectors: both,
  });
  assert.deepEqual(dual.connectors.sort(), ["github", "google-drive"]);
});

test("detectConnectorIntent: false-positive shields block smalltalk, conceptual questions, and generic words", () => {
  const both = ["github", "google-drive"];
  const negativePrompts = [
    "",
    "Salam",
    "Hello!",
    "Təşəkkürlər",
    "GitHub nədir?",
    "git rebase necə işləyir?",
    "What is a pull request?",
    "How to use Google Sheets pivot tables?",
    "Google Docs nedir?",
    "¿Qué es GitHub?",
    "Что такое commit?",
    "Yeni bir plan və brief hazırla",
    "Bu sənəd haqqında ümumi məsləhət ver",
    "Mənə bir cədvəl şablonu yaz",
    "Fayl formatları hansılardır?",
    "Kod yazmağı öyrənmək istəyirəm",
  ];
  for (const prompt of negativePrompts) {
    const res = detectConnectorIntent({ prompt, connectedConnectors: both });
    assert.deepEqual(res.connectors, [], `Expected NO connector for: ${prompt}`);
  }

  // Unconnected connectors are NEVER auto-activated
  const disconnected = detectConnectorIntent({
    prompt: "Check my GitHub pull requests and Google Drive docs",
    connectedConnectors: [],
  });
  assert.deepEqual(disconnected.connectors, []);
});

test("detectConnectorIntent: cached repo names, authorized Drive file names, and thread stickiness", () => {
  const both = ["github", "google-drive"];

  const repoMatch = detectConnectorIntent({
    prompt: "marketify-api layihəsində son dəyişikliklər nədir?",
    connectedConnectors: both,
    cachedRepoNames: [{ owner: "acme", name: "marketify-api", fullName: "acme/marketify-api" }],
  });
  assert.deepEqual(repoMatch.connectors, ["github"]);
  assert.equal(repoMatch.reasons.github, "cached_repo_match");

  const driveMatch = detectConnectorIntent({
    prompt: "Q4 Revenue Model faylını analiz et",
    connectedConnectors: both,
    cachedDriveFileNames: [{ name: "Q4 Revenue Model.xlsx" }],
  });
  assert.deepEqual(driveMatch.connectors, ["google-drive"]);
  assert.equal(driveMatch.reasons["google-drive"], "cached_drive_file_match");

  // Generic stopword filenames do NOT false-positive
  const stopwordNoMatch = detectConnectorIntent({
    prompt: "Mənim üçün bir report və plan hazırla",
    connectedConnectors: both,
    cachedDriveFileNames: [{ name: "report.pdf" }, { name: "plan.txt" }],
  });
  assert.deepEqual(stopwordNoMatch.connectors, []);

  // Thread stickiness inherits ONLY the previously used connector with medium confidence
  const stickyDrive = detectConnectorIntent({
    prompt: "Bəs ikinci vərəqdə nə var?",
    connectedConnectors: both,
    threadMessages: [
      { role: "user", content: "Summarize my Google Drive sheet" },
      { role: "assistant", content: "Here is page 1.", usedConnectors: ["google-drive"] },
    ],
  });
  assert.deepEqual(stickyDrive.connectors, ["google-drive"]);
  assert.equal(stickyDrive.confidence["google-drive"], "medium");
  assert.equal(stickyDrive.reasons["google-drive"], "thread_stickiness");

  const stickyGithub = detectConnectorIntent({
    prompt: "Also check those changes",
    connectedConnectors: both,
    threadMessages: [
      { role: "assistant", content: "Checked repo.", agentRun: { usedConnectors: ["github"] } },
    ],
  });
  assert.deepEqual(stickyGithub.connectors, ["github"]);
  assert.equal(stickyGithub.confidence.github, "medium");

  // Conceptual follow-up does NOT stick
  const noStickyConceptual = detectConnectorIntent({
    prompt: "What about git rebase, how does it work?",
    connectedConnectors: both,
    threadMessages: [
      { role: "assistant", content: "Checked repo.", usedConnectors: ["github"] },
    ],
  });
  assert.deepEqual(noStickyConceptual.connectors, []);
});

test("resolveConnectorRouting: smalltalk skips all connector reads; explicit @ overrides cleanly", async () => {
  let calls = 0;
  const mockGh = {
    async getStatus() { calls += 1; return { configured: true, status: "connected", connected: true }; },
    async getCachedRepos() { calls += 1; return []; },
  };
  const mockDrive = {
    async getStatus() { calls += 1; return { configured: true, status: "connected", connected: true }; },
    async listAuthorizedFiles() { calls += 1; return { count: 0, files: [] }; },
  };

  const smalltalkResult = await resolveConnectorRouting({
    prompt: "Salam",
    ownerId: "u1",
    githubConnector: mockGh,
    googleDriveConnector: mockDrive,
    smalltalk: true,
  });
  assert.deepEqual(smalltalkResult.connectors, []);
  assert.equal(calls, 0);

  // Explicit @github activates github even on a generic prompt without loading google-drive
  const explicit = await resolveConnectorRouting({
    prompt: "Help me review this",
    explicitConnectors: ["github"],
    ownerId: "u1",
    githubConnector: mockGh,
    googleDriveConnector: mockDrive,
    smalltalk: false,
  });
  assert.deepEqual(explicit.connectors, ["github"]);
  assert.deepEqual(explicit.explicitConnectors, ["github"]);
  assert.deepEqual(explicit.autoConnectors, []);
});

test("Agent end-to-end auto-routing: executes GitHub without @, isolates Drive schema, records usedConnectors, and redacts", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-auto-router-e2e-"));
  const buildJobStore = new DurableStore(dir, { cloud: false, scoped: true });
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  await chatRepository.ensure();

  let driveReadCalls = 0;
  const githubConnector = {
    isConfigured: () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountLogin: "octo" }),
    isConnected: async () => true,
    getCachedRepos: async () => [{ owner: "octo", name: "helmer-core", fullName: "octo/helmer-core" }],
    listRepos: async () => ({
      totalCount: 1,
      repositories: [{ owner: "octo", name: "helmer-core", fullName: "octo/helmer-core", private: true, defaultBranch: "main" }],
    }),
  };
  const googleDriveConnector = {
    isConfigured: () => true,
    getStatus: async () => ({ configured: true, status: "connected", connected: true, accountEmail: "u@example.com" }),
    listAuthorizedFiles: async () => ({ count: 1, files: [{ fileId: "doc_1234567890", name: "Budget.xlsx", mimeType: "application/vnd.google-apps.spreadsheet" }] }),
    readDriveFileContent: async () => { driveReadCalls += 1; return { content: "secret" }; },
  };

  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    email: "u@example.com",
    emailVerifiedAt: new Date().toISOString(),
    status: "active",
    authVersion: 1,
    privacyEpoch: 0,
    settings: { personalIntelligence: true, modelImprovement: true, language: "en" },
  };
  const recorded = [];
  const learningLoop = {
    createInteractionId: () => randomUUID(),
    async recordInteraction(entry) { recorded.push(entry); },
  };

  let turnNum = 0;
  let sawDrivePrompt = false;
  let sawGithubPrompt = false;
  const mockVertex = () => ({
    models: {
      generateContent: async (req) => {
        const sys = String(req?.config?.systemInstruction || "");
        if (sys.includes("Google Drive Connector")) sawDrivePrompt = true;
        if (sys.includes("GitHub Connector")) sawGithubPrompt = true;
        turnNum += 1;
        if (turnNum === 1) {
          return {
            text: JSON.stringify({
              plan: ["List repos"],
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
            plan: ["Answer"],
            toolCalls: [],
            artifacts: [],
            summary: "Found octo/helmer-core.",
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
    googleDriveConnector,
    learningLoop,
    getVertexClientFn: mockVertex,
    approvalSecret: "test-auto-router-secret-1234567890",
  });

  // NO explicit connectors array — auto-router should select ONLY github, and pause for approval!
  const started = await agentService.startRun({
    ownerId,
    prompt: "List my repositories in GitHub",
    connectors: [],
    idempotencyKey: "auto_route_gh_only_0001",
    user,
  });
  let snap = started.run;
  for (let i = 0; i < 40 && snap.status === "working"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    snap = await agentService.getRun(ownerId, started.run.runId);
  }
  assert.equal(snap.status, "awaiting_approval");
  assert.equal(snap.approvals[0]?.toolName, "github_list_repos");
  const pendingAction = snap.approvals[0];
  await agentService.decideApproval({
    ownerId,
    runId: started.run.runId,
    actionId: pendingAction.actionId,
    approvalToken: pendingAction.approvalToken,
    decision: "approve",
    idempotencyKey: "auto_route_gh_appr_0001",
    toolName: pendingAction.toolName,
    connector: pendingAction.connector,
    paramsHash: pendingAction.paramsHash,
    user,
    requireExternalVerification: true,
  });
  snap = await agentService.getRun(ownerId, started.run.runId);
  for (let i = 0; i < 40 && snap.status === "working"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    snap = await agentService.getRun(ownerId, started.run.runId);
  }
  assert.equal(snap.status, "completed");
  assert.equal(sawGithubPrompt, true);
  assert.equal(sawDrivePrompt, false);
  assert.equal(driveReadCalls, 0);
  assert.deepEqual(snap.usedConnectors, ["github"]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].onlyNecessaryData, true);
  assert.equal(recorded[0].userPrompt, "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]");
});

test("detectConnectorIntent: Azerbaijani suffixed GitHub queries and refined conceptual guard", () => {
  const both = ["github", "google-drive"];
  const positiveAz = [
    "Son commit-lərə bax",
    "Son commit nədir?",
    "Git tarixçəsini yoxla",
    "Repodakı son dəyişiklikləri göstər",
    "Repoda son dəyişikliklər nədir?",
    "Repoda nə var?",
    "commitlərə bax",
    "commitləri göstər",
    "kommitlərə bax",
    "branch-ləri göstər",
    "pull request-lərə bax",
  ];
  for (const prompt of positiveAz) {
    const res = detectConnectorIntent({ prompt, connectedConnectors: both });
    assert.deepEqual(res.connectors, ["github"], `Expected ONLY github for: ${prompt}`);
    assert.equal(res.confidence.github, "high");
  }

  const negativeConceptual = [
    "GitHub nədir?",
    "git commit nə işə yarayır?",
    "git rebase necə işləyir?",
    "Google Sheets pivot table necə qurulur?",
    "What is git history?",
    "commitment to quality",
  ];
  for (const prompt of negativeConceptual) {
    const res = detectConnectorIntent({ prompt, connectedConnectors: both });
    assert.deepEqual(res.connectors, [], `Expected NO connector for: ${prompt}`);
  }
});
