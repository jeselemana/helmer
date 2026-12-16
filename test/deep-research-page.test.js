import { responseEvents } from './helpers/responses-fixture.js';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import express from "express";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { TRANSLATIONS } from "../public/i18n.js";

const rootDir = process.cwd();

async function requestRouter(app, method, urlPath) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}${urlPath}`, { method });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}



test("Sidebar and rail HTML include #deepResearchNav and #railDeepResearchButton with matching icon", async () => {
  const html = await fs.readFile(path.join(rootDir, "public/index.html"), "utf8");
  const railIdx = html.indexOf('id="railPlannerButton"');
  const railDeepIdx = html.indexOf('id="railDeepResearchButton"');
  const navIdx = html.indexOf('id="plannerNav"');
  const navDeepIdx = html.indexOf('id="deepResearchNav"');
  const moreIdx = html.indexOf('id="navMoreGroup"');

  assert.ok(railDeepIdx > railIdx, "#railDeepResearchButton must appear after #railPlannerButton");
  assert.ok(navDeepIdx > navIdx && navDeepIdx < moreIdx, "#deepResearchNav must appear in primary nav after #plannerNav");
});

test("i18n.js provides complete AZ and EN translations for Deep Research navigation and page welcome", () => {
  assert.ok(TRANSLATIONS.az.nav.deepResearch, "az.nav.deepResearch defined");
  assert.ok(TRANSLATIONS.en.nav.deepResearch, "en.nav.deepResearch defined");

  for (const key of [
    "badge",
    "welcomeTitle",
    "welcomeSubtitle",
    "placeholder",
    "newResearch",
    "exitThread",
    "historyTitle",
    "historyShowAll",
    "historyShowLess",
    "historyEmpty",
    "statusCompleted",
    "statusRunning",
    "statusFailed",
    "guestRequiredNotice",
    "sendLabel",
  ]) {
    assert.ok(typeof TRANSLATIONS.az.deepResearch[key] === "string" && TRANSLATIONS.az.deepResearch[key].length > 0, `az.deepResearch.${key} non-empty`);
    assert.ok(typeof TRANSLATIONS.en.deepResearch[key] === "string" && TRANSLATIONS.en.deepResearch[key].length > 0, `en.deepResearch.${key} non-empty`);
  }
});

test("script.js wires /deep-research route, exit action, in-page Tarixçə (first 3), and logout isolation", async () => {
  const script = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  const style = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");

  for (const id of ["deepResearchNav", "railDeepResearchButton"]) {
    assert.ok(script.includes(`document.querySelector("#${id}")`));
    const handler = script.split(`${id}?.addEventListener("click", () => {`)[1]?.split("\n});")[0];
    assert.ok(handler?.includes("navigateToDeepResearch()") && handler.includes("startNewDeepResearch()"), id);
  }
  assert.match(script, /if\s*\(state\.view === "deep-research"\)\s*return renderDeepResearch\(\);/, "render() dispatches to renderDeepResearch()");
  assert.match(script, /window\.location\.pathname === DEEP_RESEARCH_ROUTE_PATH/, "Direct /deep-research startup route handled");
  assert.match(script, /window\.addEventListener\("popstate"/, "popstate listener handles Back/Forward route transitions");
  assert.match(script, /state\.deepResearchMessages\s*=\s*\[\];/, "clearUserScopedWorkspaceState clears deepResearchMessages");
  assert.match(script, /isDeepResearch\)\s*\{\s*const introIcon = element\("div", "deep-research-intro-icon"\)/, "Dedicated Deep Research intro renders icon & welcome text");
  assert.match(script, /ask-top-exit-btn[\s\S]*?startNewDeepResearch\(\)/, "Active Deep Research thread provides exit button to return to Deep Research page");
  assert.match(script, /function renderDeepResearchHistorySection[\s\S]*?researchChats\.slice\(0,\s*3\)/, "Deep Research page renders Tarixçə section showing first 3 items by default");

  assert.match(style, /\.deep-research-intro-icon\s*\{/, "style.css styles .deep-research-intro-icon");
  assert.match(style, /\.deep-research-intro-subtitle\s*\{/, "style.css styles .deep-research-intro-subtitle");
  assert.match(style, /\.ask-top-exit-btn\s*\{/, "style.css styles .ask-top-exit-btn");
  assert.match(style, /\.deep-research-history\s*\{/, "style.css styles .deep-research-history");
  assert.doesNotMatch(script, /deep-research-composer-pill/, "Deep Research input bar must not render a composer chip");
  assert.doesNotMatch(style, /\.deep-research-composer-pill/, "Removed composer chip styles should not remain");
});

test("FileChatRepository.list classifies research chats with isResearch, isResearchOnly, and researchStatus", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-dr-history-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = new FileChatRepository(path.join(dir, "chats.json"));

  await repo.saveChat({
    ownerId: "user-1",
    title: "Market Research",
    messages: [
      { role: "user", content: "Analyze AI market" },
      { role: "assistant", type: "research", status: "completed", content: "Report" },
    ],
  });
  await repo.saveChat({
    ownerId: "user-1",
    title: "Normal Ask Chat",
    messages: [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi!" },
    ],
  });

  const chats = await repo.list("user-1");
  assert.equal(chats.length, 2);
  const research = chats.find((c) => c.title === "Market Research");
  const ask = chats.find((c) => c.title === "Normal Ask Chat");
  assert.equal(research.isResearch, true);
  assert.equal(research.isResearchOnly, true);
  assert.equal(research.researchStatus, "completed");
  assert.equal(ask.isResearch, false);
  assert.equal(ask.isResearchOnly, false);
  assert.equal(ask.researchStatus, null);
});

test("Deep Research Customizations: i18n, frontend toggle, CSS, and schema/backend search prohibition", async () => {
  for (const key of ["customizationsTitle", "googleSearchLabel", "googleSearchDesc"]) {
    assert.ok(TRANSLATIONS.az.deepResearch[key], `Missing az.deepResearch.${key}`);
    assert.ok(TRANSLATIONS.en.deepResearch[key], `Missing en.deepResearch.${key}`);
  }

  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /deepResearchGoogleSearchEnabled:\s*true/);
  assert.match(scriptSrc, /function createDeepResearchGoogleSearchToggle/);
  assert.match(scriptSrc, /if\s*\(handlers\.isDeepResearch\)\s*\{\s*title\.textContent\s*=\s*t\("deepResearch\.customizationsTitle"\)/);
  assert.match(scriptSrc, /if\s*\(isDeepResearch\)\s*\{\s*const customHeader\s*=\s*element\("div",\s*"dr-customizations-header"\)/);
  assert.match(scriptSrc, /googleSearchEnabled:\s*false/);

  const cssSrc = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");
  assert.match(cssSrc, /\.dr-customizations-header\b/);
  assert.match(cssSrc, /\.dr-customization-toggle-row\b/);
  assert.match(cssSrc, /\.dr-toggle-switch\b/);

  const {
    CreateResearchJobSchema,
    ResearchService,
    buildResearchPrompt,
  } = await import("../src/services/ai/research-service.js");

  assert.equal(
    CreateResearchJobSchema.safeParse({ prompt: "Test topic", googleSearchEnabled: false }).success,
    true,
  );
  assert.equal(
    CreateResearchJobSchema.safeParse({ prompt: "Test topic", unknownField: 123 }).success,
    false,
  );

  const disabledPrompt = buildResearchPrompt({
    prompt: "SaaS unit economics",
    language: "en",
    enableSearch: false,
    gatheredEvidence: "",
  });
  assert.match(disabledPrompt.systemInstruction, /Live web search is disabled/i);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-dr-nosearch-"));
  const chatRepository = new FileChatRepository(path.join(tempDir, "chats.json"));
  const generateCalls = [];
  const mockClient = {
    responses: {
      create: async (req) => {
        generateCalls.push(req);
        return responseEvents(req, [{ text: "# Direct Strategic Synthesis\n\nNo web search used." }]);
      },
    },
  };

  const service = new ResearchService({
    chatRepository,
    openAIClient: mockClient,
  });

  const { jobId, chatId } = await service.createResearchJob({
    ownerId: "user-nosearch",
    prompt: "Analyze SaaS unit economics",
    language: "en",
    googleSearchEnabled: false,
  });

  const job = service.activeJobs.get(jobId);
  await job.executionPromise;

  const savedChat = await chatRepository.getById(chatId, "user-nosearch");
  const assistantMsg = savedChat.messages.find((m) => m.jobId === jobId);
  assert.equal(job.status, "completed");
  assert.equal(assistantMsg.status, "completed");
  assert.equal(assistantMsg.sources.length, 0);
  assert.equal(assistantMsg.groundingMetadata, undefined);
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0]?.tools, undefined);
});

test("Apple-inspired Deep Research progress card: i18n, accessible progress bar, expand/collapse state, and CSS", async () => {
  const requiredKeys = [
    "progressStatusRunning",
    "progressStatusCompleted",
    "progressStatusFailed",
    "progressTitleRunning",
    "progressTitleCompleted",
    "progressTitleFailed",
    "progressSubtitleRunning",
    "progressSubtitleCompleted",
    "progressStagesCaption",
    "progressSourcesCollected",
    "progressSourcesCollecting",
    "progressShowDetails",
    "progressHideDetails",
  ];
  for (const key of requiredKeys) {
    assert.ok(TRANSLATIONS.az.deepResearch[key], `Missing az.deepResearch.${key}`);
    assert.ok(TRANSLATIONS.en.deepResearch[key], `Missing en.deepResearch.${key}`);
  }

  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /expandedResearchDetails:\s*new Set\(\)/);
  assert.match(scriptSrc, /ask-research-card dr-apple-card/);
  assert.match(scriptSrc, /track\.setAttribute\("role",\s*"progressbar"\)/);
  assert.match(scriptSrc, /dr-progress-details-toggle/);
  assert.match(scriptSrc, /detailsToggle\.setAttribute\("aria-expanded"/);

  const cssSrc = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");
  for (const selector of [
    ".ask-research-card.dr-apple-card",
    ".dr-progress-badge",
    ".dr-progress-track",
    ".dr-progress-fill",
    ".dr-progress-details-toggle",
    ".dr-progress-details-panel",
  ]) {
    assert.ok(cssSrc.includes(selector), `Missing CSS selector ${selector}`);
  }
  assert.match(cssSrc, /@media \(prefers-reduced-motion: reduce\)/);
});

test("Deep Research nav badge (Yeni/New) and permanently dismissible model upgrade info card", async () => {
  assert.equal(TRANSLATIONS.az.deepResearch.navNewBadge, "Yeni");
  assert.equal(TRANSLATIONS.en.deepResearch.navNewBadge, "New");
  assert.equal(
    TRANSLATIONS.az.deepResearch.modelUpgradeNotice,
    "Dərin Araşdırma artıq GPT-6.2 Sol ilə işləyir.",
  );
  assert.ok(TRANSLATIONS.en.deepResearch.modelUpgradeNotice);

  const htmlSrc = await fs.readFile(path.join(rootDir, "public/index.html"), "utf8");
  assert.match(htmlSrc, /id="deepResearchNewBadge"/);

  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /DEEP_RESEARCH_MODEL_NOTICE_STORAGE_KEY\s*=\s*"helmer_deep_research_model_notice_dismissed"/);
  assert.match(scriptSrc, /localStorage\.getItem\(DEEP_RESEARCH_MODEL_NOTICE_STORAGE_KEY\)/);
  assert.match(scriptSrc, /localStorage\.setItem\(DEEP_RESEARCH_MODEL_NOTICE_STORAGE_KEY,\s*"1"\)/);
  assert.match(scriptSrc, /function createDeepResearchModelNoticeCard/);

  const cssSrc = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");
  assert.ok(cssSrc.includes(".nav-new-badge"));
  assert.ok(cssSrc.includes(".dr-model-notice-card"));
});

test("Deep Research continues in background on Back/exit and updates History live", async () => {
  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /function detachActiveResearchStreams\(\)/);
  assert.match(scriptSrc, /function syncDeepResearchHistoryPolling\(\)/);
  assert.match(scriptSrc, /deepResearchThreadEpoch:\s*0/);
  assert.match(scriptSrc, /export function startNewDeepResearch[\s\S]*?detachActiveResearchStreams\(\)/);
  assert.match(scriptSrc, /if\s*\(drEpoch !== state\.deepResearchThreadEpoch \|\| state\.view !== "deep-research"\)\s*\{\s*if\s*\(state\.currentUser\)\s*loadSavedChats\(\);\s*return;\s*\}/);
  assert.match(scriptSrc, /syncDeepResearchHistoryPolling\(\)/);
  assert.match(scriptSrc, /fetch\("\/api\/ask\/research"[\s\S]*?"Idempotency-Key":\s*researchIdempotencyKey/);
});

test("Deep Research Stop button cancels UI state and aborts in-flight model request", async () => {
  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /function syncResearchConversationLoading\(message\)/);
  assert.match(scriptSrc, /async function cancelResearchJob\(message,/);
  assert.match(scriptSrc, /element\("button",\s*"dr-stop-btn"\)/);
  assert.match(scriptSrc, /fetch\(`\/api\/ask\/research\/jobs\/\$\{jobId\}\/cancel`,\s*\{/);

  const cssSrc = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");
  assert.ok(cssSrc.includes(".dr-stop-btn"));
  assert.ok(cssSrc.includes(".dr-progress-top-actions"));

  const { ResearchService } = await import("../src/services/ai/research-service.js");
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-dr-cancel-"));
  const chatRepository = new FileChatRepository(path.join(tempDir, "chats.json"));

  let modelAborted = false;
  let notifyModelStarted;
  const modelStarted = new Promise((resolve) => {
    notifyModelStarted = resolve;
  });

  const mockClient = {
    responses: {
      create: (req, opts) => new Promise((_resolve, reject) => {
        const signal = opts?.signal;
        notifyModelStarted();
        if (signal?.aborted) {
          modelAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
          return;
        }
        signal?.addEventListener("abort", () => {
          modelAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      }),
    },
  };

  const service = new ResearchService({
    chatRepository,
    openAIClient: mockClient,
  });

  const { jobId, chatId } = await service.createResearchJob({
    ownerId: "user-cancel",
    prompt: "Analyze competitive landscape",
    language: "en",
    googleSearchEnabled: false,
  });

  await modelStarted;
  const cancelled = await service.cancelJob(jobId, "user-cancel");
  assert.equal(cancelled, true);
  assert.equal(modelAborted, true);

  const job = service.activeJobs.get(jobId);
  await job.executionPromise;
  assert.equal(job.status, "cancelled");

  const savedChat = await chatRepository.getById(chatId, "user-cancel");
  const assistantMsg = savedChat.messages.find((m) => m.jobId === jobId);
  assert.equal(assistantMsg.status, "cancelled");
});

test("DistributedResearchService preserves briefId and googleSearchEnabled in snapshots and revokes deleted briefId", async () => {
  const { DistributedResearchService } = await import("../src/services/ai/distributed-research.js");
  const distSrc = await fs.readFile(path.join(rootDir, "src/services/ai/distributed-research.js"), "utf8");
  assert.match(distSrc, /if\s*\(job\.briefId\s*&&\s*!\s*await\s*this\.strategyRepository\?\.getById\(job\.briefId,\s*job\.ownerId(?:,\s*\{[^}]*\})?\)\)\s*throw revoked\(\)/);
  assert.match(distSrc, /'googleSearchEnabled',\s*'strategyId',\s*'briefId'/);

  const askHandlerSrc = await fs.readFile(path.join(rootDir, "src/http/ask-handler.js"), "utf8");
  const assertIdx = askHandlerSrc.indexOf("req.securityContext.assertResources");
  const researchModeIdx = askHandlerSrc.indexOf('req.body.mode === "research"');
  assert.ok(assertIdx !== -1 && researchModeIdx !== -1 && assertIdx < researchModeIdx);
  assert.equal(typeof DistributedResearchService, "function");
});

test("Deep Research hero chip includes Beta badge and mobile CSS rules cover Deep Research UI", async () => {
  const scriptSrc = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  assert.match(scriptSrc, /element\("span",\s*"deep-research-intro-beta",\s*"Beta"\)/);

  const cssSrc = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");
  assert.ok(cssSrc.includes(".deep-research-intro-beta"));
  const mobileBlockStart = cssSrc.indexOf(".deep-research-intro-badge {\n    padding: 3.5px");
  assert.ok(mobileBlockStart !== -1, "Mobile media query covers Deep Research visual updates");
  const mobileSlice = cssSrc.slice(mobileBlockStart);
  for (const selector of [
    ".dr-stop-btn",
    ".dr-model-notice-card",
    ".dr-customization-toggle-row",
    ".deep-research-history-delete",
    ".ask-research-card.dr-apple-card",
  ]) {
    assert.ok(mobileSlice.includes(selector), `Missing mobile responsive rule for ${selector}`);
  }
});
