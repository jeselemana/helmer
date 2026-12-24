import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { randomUUID } from "node:crypto";
import { LANGUAGES, TRANSLATIONS, t } from "../public/i18n.js";

function createTestEnv({ userId = "user-a", threads = [], runById = {}, apiCalls = [], localStorageData = null } = {}) {
  const dom = new JSDOM("<!doctype html><html data-theme='light'><body><div id='root'></div></body></html>", {
    url: "http://localhost:3000/agent",
  });
  const storageMap = new Map(localStorageData ? Object.entries(localStorageData) : []);
  const mockLocalStorage = {
    get length() { return storageMap.size; },
    key: (i) => [...storageMap.keys()][i] ?? null,
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };
  const sessionMap = new Map();
  const mockSessionStorage = {
    getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
    setItem: (k, v) => { sessionMap.set(k, String(v)); },
    removeItem: (k) => { sessionMap.delete(k); },
    clear: () => { sessionMap.clear(); },
  };

  Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: dom.window.Node, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: dom.window.HTMLElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLButtonElement", { value: dom.window.HTMLButtonElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLInputElement", { value: dom.window.HTMLInputElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLTextAreaElement", { value: dom.window.HTMLTextAreaElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLImageElement", { value: dom.window.HTMLImageElement, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: mockLocalStorage, configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: mockSessionStorage, configurable: true });
  Object.defineProperty(globalThis, "matchMedia", {
    value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    configurable: true,
  });
  Object.defineProperty(dom.window, "matchMedia", {
    value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    configurable: true,
  });
  Object.defineProperty(dom.window, "localStorage", { value: mockLocalStorage, configurable: true });
  Object.defineProperty(dom.window, "sessionStorage", { value: mockSessionStorage, configurable: true });

  const state = {
    identityEpoch: 1,
    currentUser: {
      id: userId,
      name: "Test User",
      email: "test@example.com",
      settings: { personalIntelligence: true, language: "az" },
    },
    plannerTasks: [],
    savedStrategies: [],
    savedChats: [],
  };

  const toasts = [];
  const api = async (url, init = {}) => {
    apiCalls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url === "/api/agent/threads") {
      return { threads };
    }
    if (url.startsWith("/api/agent/runs/") && (init.method || "GET") === "GET") {
      const id = decodeURIComponent(url.replace("/api/agent/runs/", ""));
      if (runById[id]) return { run: runById[id] };
      throw Object.assign(new Error("Not found"), { status: 404, code: "NOT_FOUND" });
    }
    if (url === "/api/agent/runs" && init.method === "POST") {
      const parsed = JSON.parse(init.body);
      const newRunId = randomUUID();
      const newThreadId = randomUUID();
      return {
        threadId: newThreadId,
        status: "working",
        run: {
          runId: newRunId,
          threadId: newThreadId,
          status: "completed",
          prompt: parsed.prompt,
          steps: [],
          approvals: [],
          artifacts: [],
          requestedConnectors: parsed.connectors || [],
          usedConnectors: [],
          summary: "Tamamlandı",
          startedAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
    }
    if (url.includes("/connectors/")) {
      return { connected: false, status: "disconnected", configured: false };
    }
    return {};
  };

  return { dom, state, api, toasts, storageMap, mockLocalStorage };
}

test("Agent failed task recovery notice shows once above input bar, persists across reload, and supports Retry & Close", async () => {
  const { createAgentWorkspace } = await import("../public/agent.js");

  const failedRunId = randomUUID();
  const failedThreadId = randomUUID();
  const failedThread = {
    id: failedThreadId,
    title: "Test task",
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:05:00.000Z",
    status: "failed",
    activeRunId: failedRunId,
  };
  const failedRun = {
    runId: failedRunId,
    threadId: failedThreadId,
    status: "failed",
    prompt: "Bazar araşdırmasını davam etdir",
    requestedConnectors: [],
    error: { code: "RUN_FAILED", messageKey: "agent.errors.runFailed", retryable: true },
  };

  // 1) First visit to /agent with a failed latest task
  const apiCalls1 = [];
  const env1 = createTestEnv({
    userId: "user-alpha",
    threads: [failedThread],
    runById: { [failedRunId]: failedRun },
    apiCalls: apiCalls1,
  });
  const root1 = env1.dom.window.document.getElementById("root");
  const ws1 = createAgentWorkspace({
    api: env1.api,
    t: (k, params = {}) => t(k, params, "az"),
    getLanguage: () => "az",
    formatDate: (v) => String(v),
    formatTime: (v) => String(v),
    showToast: (msg, type) => env1.toasts.push({ msg, type }),
    renderRichText: (s) => env1.dom.window.document.createTextNode(String(s)),
    isIdentityStale: (epoch, uid) => epoch !== env1.state.identityEpoch || uid !== env1.state.currentUser?.id,
    getState: () => env1.state,
  });

  ws1.render(root1);
  await ws1.loadThreads();

  const banner1 = root1.querySelector(".agent-recovery-banner");
  assert.ok(banner1, "Recovery banner should appear on first visit for failed runId");
  assert.equal(banner1.dataset.runId, failedRunId);
  assert.equal(
    banner1.querySelector(".agent-recovery-banner-text")?.textContent,
    "Sonuncu tapşırıq uğursuz oldu. Yenidən cəhd edək?"
  );
  assert.equal(banner1.querySelector(".agent-recovery-banner-retry")?.textContent, "Davam et");
  assert.equal(banner1.querySelector(".agent-recovery-banner-close")?.getAttribute("aria-label"), "Bağla");

  // Placed inside composer dock above the composer input bar
  const dockInner = root1.querySelector(".agent-composer-dock-inner");
  const composerEl = dockInner?.querySelector(".agent-ask-composer");
  assert.ok(dockInner && composerEl);
  assert.equal(banner1.parentElement, dockInner);
  assert.ok(Boolean(banner1.compareDocumentPosition(composerEl) & env1.dom.window.Node.DOCUMENT_POSITION_FOLLOWING));

  // Recorded immediately in tenant-isolated localStorage key
  const savedKey = `helmer_agent_recovery_seen_v1:${encodeURIComponent("user-alpha")}`;
  assert.ok(env1.storageMap.has(savedKey), "Should persist seen runId under user-isolated localStorage key");

  // 2) Simulate F5 reload / returning to /agent again for the SAME failed runId
  const persisted = Object.fromEntries(env1.storageMap.entries());
  const env2 = createTestEnv({
    userId: "user-alpha",
    threads: [failedThread],
    runById: { [failedRunId]: failedRun },
    localStorageData: persisted,
  });
  const root2 = env2.dom.window.document.getElementById("root");
  const ws2 = createAgentWorkspace({
    api: env2.api,
    t: (k) => k,
    getLanguage: () => "az",
    formatDate: (v) => String(v),
    formatTime: (v) => String(v),
    showToast: (msg, type) => env2.toasts.push({ msg, type }),
    renderRichText: (s) => env2.dom.window.document.createTextNode(String(s)),
    isIdentityStale: (epoch, uid) => epoch !== env2.state.identityEpoch || uid !== env2.state.currentUser?.id,
    getState: () => env2.state,
  });
  ws2.render(root2);
  await ws2.loadThreads();
  assert.equal(root2.querySelector(".agent-recovery-banner"), null, "Must NOT appear again after reload for same runId");

  // 3) User B (different tenant/user) is NOT blocked by User A's seen key
  const envB = createTestEnv({
    userId: "user-beta",
    threads: [failedThread],
    runById: { [failedRunId]: failedRun },
    localStorageData: persisted,
  });
  const rootB = envB.dom.window.document.getElementById("root");
  const wsB = createAgentWorkspace({
    api: envB.api,
    t: (k) => k,
    getLanguage: () => "az",
    formatDate: (v) => String(v),
    formatTime: (v) => String(v),
    showToast: (msg, type) => envB.toasts.push({ msg, type }),
    renderRichText: (s) => envB.dom.window.document.createTextNode(String(s)),
    isIdentityStale: (epoch, uid) => epoch !== envB.state.identityEpoch || uid !== envB.state.currentUser?.id,
    getState: () => envB.state,
  });
  wsB.render(rootB);
  await wsB.loadThreads();
  assert.ok(rootB.querySelector(".agent-recovery-banner"), "Different user should have isolated seen state");

  // 4) Clicking X closes the banner and records 'dismissed'
  rootB.querySelector(".agent-recovery-banner-close").click();
  assert.equal(rootB.querySelector(".agent-recovery-banner"), null, "Banner should close immediately under reduced motion");
  const savedB = JSON.parse(envB.storageMap.get(`helmer_agent_recovery_seen_v1:${encodeURIComponent("user-beta")}`));
  assert.equal(savedB.entries[0].state, "dismissed");

  // 5) New failed task with a NEW runId shows once again, and clicking 'Davam et' triggers retry
  const newFailedRunId = randomUUID();
  const newFailedThread = {
    id: randomUUID(),
    title: "Second failed task",
    createdAt: "2026-12-24T00:10:00.000Z",
    updatedAt: "2026-12-24T00:15:00.000Z",
    status: "failed",
    activeRunId: newFailedRunId,
  };
  const newFailedRun = {
    runId: newFailedRunId,
    threadId: newFailedThread.id,
    status: "failed",
    prompt: "Yeni strategiya planı hazırla",
    requestedConnectors: [],
    error: { code: "RUN_FAILED", messageKey: "agent.errors.runFailed", retryable: true },
  };
  const apiCallsRetry = [];
  const envRetry = createTestEnv({
    userId: "user-alpha",
    threads: [failedThread, newFailedThread],
    runById: { [newFailedRunId]: newFailedRun },
    apiCalls: apiCallsRetry,
    localStorageData: persisted,
  });
  const rootRetry = envRetry.dom.window.document.getElementById("root");
  const wsRetry = createAgentWorkspace({
    api: envRetry.api,
    t: (k) => k,
    getLanguage: () => "az",
    formatDate: (v) => String(v),
    formatTime: (v) => String(v),
    showToast: (msg, type) => envRetry.toasts.push({ msg, type }),
    renderRichText: (s) => envRetry.dom.window.document.createTextNode(String(s)),
    isIdentityStale: (epoch, uid) => epoch !== envRetry.state.identityEpoch || uid !== envRetry.state.currentUser?.id,
    getState: () => envRetry.state,
  });
  wsRetry.render(rootRetry);
  await wsRetry.loadThreads();

  const retryBanner = rootRetry.querySelector(".agent-recovery-banner");
  assert.ok(retryBanner, "Should appear once for a new failed runId");
  assert.equal(retryBanner.dataset.runId, newFailedRunId);

  retryBanner.querySelector(".agent-recovery-banner-retry").click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(rootRetry.querySelector(".agent-recovery-banner"), null, "Banner should close immediately on Davam et");
  const postRun = apiCallsRetry.find((c) => c.url === "/api/agent/runs" && c.method === "POST");
  assert.ok(postRun, "Should invoke POST /api/agent/runs with failed task prompt");
  assert.equal(postRun.body.prompt, "Yeni strategiya planı hazırla");
  const savedAlpha = JSON.parse(envRetry.storageMap.get(savedKey));
  const retryEntry = savedAlpha.entries.find((e) => e.runId === newFailedRunId);
  assert.equal(retryEntry?.state, "retried");

  // 6) Cancelled/stopped tasks must NOT trigger the recovery notice
  const stoppedRunId = randomUUID();
  const stoppedThread = {
    id: randomUUID(),
    title: "Stopped task",
    createdAt: "2026-12-24T01:00:00.000Z",
    updatedAt: "2026-12-24T01:05:00.000Z",
    status: "stopped",
    activeRunId: stoppedRunId,
  };
  const envStopped = createTestEnv({
    userId: "user-gamma",
    threads: [stoppedThread],
  });
  const rootStopped = envStopped.dom.window.document.getElementById("root");
  const wsStopped = createAgentWorkspace({
    api: envStopped.api,
    t: (k) => k,
    getLanguage: () => "az",
    formatDate: (v) => String(v),
    formatTime: (v) => String(v),
    showToast: () => {},
    renderRichText: (s) => envStopped.dom.window.document.createTextNode(String(s)),
    isIdentityStale: (epoch, uid) => epoch !== envStopped.state.identityEpoch || uid !== envStopped.state.currentUser?.id,
    getState: () => envStopped.state,
  });
  wsStopped.render(rootStopped);
  await wsStopped.loadThreads();
  assert.equal(rootStopped.querySelector(".agent-recovery-banner"), null, "Stopped/cancelled task must NOT show recovery notice");

  // 7) 5-language parity for agent.recoveryBanner and logout clearUserState() cleanup
  for (const lang of LANGUAGES) {
    const rb = TRANSLATIONS[lang]?.agent?.recoveryBanner;
    assert.ok(rb?.lead?.trim(), `${lang} missing lead`);
    assert.ok(rb?.prompt?.trim(), `${lang} missing prompt`);
    assert.ok(rb?.retry?.trim(), `${lang} missing retry`);
    assert.ok(rb?.closeLabel?.trim(), `${lang} missing closeLabel`);
  }
  assert.ok(env1.storageMap.size > 0);
  Object.defineProperty(globalThis, "localStorage", { value: env1.mockLocalStorage, configurable: true });
  ws1.clearUserState();
  assert.equal(
    [...env1.storageMap.keys()].some((k) => k.startsWith("helmer_agent_recovery_seen_v1:")),
    false,
    "clearUserState() must clear recovery seen keys from localStorage on logout/account switch"
  );
});
