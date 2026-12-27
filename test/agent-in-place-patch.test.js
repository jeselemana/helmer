import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { t } from "../public/i18n.js";
import { createAgentWorkspace } from "../public/agent.js";

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "https://helmer.test/agent",
  });
  const globals = [
    "window",
    "document",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Event",
    "localStorage",
    "sessionStorage",
    "navigator",
    "crypto",
    "requestAnimationFrame",
    "matchMedia",
    "fetch",
  ];
  const prev = globals.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const values = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    navigator: dom.window.navigator,
    crypto: globalThis.crypto,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  for (const k of globals) {
    if (k in values) {
      Object.defineProperty(globalThis, k, { value: values[k], configurable: true, writable: true });
    }
  }
  return {
    dom,
    restore() {
      dom.window.document.getElementById("root")?.replaceChildren();
      globals.forEach((k, i) => {
        if (prev[i][1]) Object.defineProperty(globalThis, k, prev[i][1]);
        else delete globalThis[k];
      });
    },
  };
}

function makeSseStream() {
  const encoder = new TextEncoder();
  let controller = null;
  const stream = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    }),
    push(payload) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
    },
    close() {
      try { controller.close(); } catch {}
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 20));

test("agent workspace patches SSE steps, run completion, and background syncs in place without replacing DOM", async () => {
  const env = installDom();
  const threadId = randomUUID();
  const runId = randomUUID();
  const user = { id: randomUUID(), fullName: "Test", email: "test@example.com", settings: { personalIntelligence: true } };
  const sse = makeSseStream();
  let fetchCalls = 0;

  try {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: async (url) => {
        if (String(url).includes(`/api/agent/runs/${runId}/stream`)) {
          fetchCalls += 1;
          return sse.response;
        }
        return new Response("{}", { status: 404 });
      },
    });

    const threadsPayload = [
      {
        id: threadId,
        title: "Test task",
        status: "working",
        activeRunId: runId,
        pendingApprovalCount: 0,
        updatedAt: new Date().toISOString(),
      },
    ];
    let currentRun = {
      runId,
      threadId,
      prompt: "Analyze my plan",
      status: "working",
      statusHintKey: "agent.statusHints.responding",
      workingNote: "Mərhələ 1: Plan oxunur",
      steps: [],
      approvals: [],
      artifacts: [],
      ui: [],
      usedConnectors: [],
      blockedConnectors: [],
      summary: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };

    const api = async (url, opts = {}) => {
      if (url === "/api/agent/runs" && opts.method === "POST") {
        return { threadId, run: currentRun };
      }
      if (url === "/api/agent/threads") {
        return { threads: threadsPayload };
      }
      if (url === "/api/agent/runs/active") {
        return { runs: currentRun.status === "working" ? [currentRun] : [] };
      }
      if (url === "/api/agent/connectors") {
        return {
          connectors: {
            planner: { enabled: true, requireApproval: true },
            build: { enabled: true, requireApproval: true },
            ask: { enabled: true, requireApproval: false },
          },
        };
      }
      if (url === `/api/agent/runs/${runId}`) {
        return { run: currentRun };
      }
      return {};
    };

    const root = env.dom.window.document.getElementById("root");
    const ws = createAgentWorkspace({
      api,
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = env.dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user }),
    });

    ws.render(root);

    // Start task from zero state (single initial transition to thread view).
    await ws.submitPrompt("Analyze my plan");
    await flush();
    assert.equal(fetchCalls, 1);

    // Snapshot DOM references right after task start.
    const shell = root.querySelector(".agent-shell");
    const topbar = root.querySelector(".agent-topbar");
    const topbarLogo = root.querySelector(".agent-topbar-logo");
    const sidebar = root.querySelector(".agent-adaptive-sidebar");
    const sidebarLogo = root.querySelector(".agent-sb-brand-logo");
    const scroll = root.querySelector(".agent-scroll");
    const threadWrap = root.querySelector(".agent-thread");
    const runCard = root.querySelector(".agent-run-card");
    const liveStatus = root.querySelector(".agent-live-status");
    const liveDot = root.querySelector(".agent-live-status .agent-status-dot");
    const liveText = root.querySelector(".agent-live-status-text");
    const form = root.querySelector(".agent-ask-composer");
    const textarea = root.querySelector("textarea.ask-input");
    const submitBtn = root.querySelector(".agent-ask-composer .ask-submit");
    const activityPanel = root.querySelector(".agent-activity-panel");

    assert.ok(shell && topbar && topbarLogo && sidebar && sidebarLogo && scroll && threadWrap && runCard);
    assert.ok(liveStatus && liveDot && liveText && form && textarea && submitBtn && activityPanel);
    assert.equal(runCard.getAttribute("data-agent-run-id"), runId);
    assert.equal(liveText.textContent, "Mərhələ 1: Plan oxunur");
    assert.equal(submitBtn.classList.contains("is-stop"), true);

    // User types a follow-up draft, focuses textarea, and scrolls up.
    textarea.value = "Növbəti addım";
    textarea.dispatchEvent(new env.dom.window.Event("input", { bubbles: true }));
    textarea.focus();
    textarea.setSelectionRange(2, 7);
    Object.defineProperty(scroll, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });
    scroll.scrollTop = 180;

    let focusCalls = 0;
    const origFocus = textarea.focus.bind(textarea);
    textarea.focus = (...args) => {
      focusCalls += 1;
      return origFocus(...args);
    };

    // Push SSE step 2 with an inline A2UI block and streaming text.
    const inlineA2ui = '```a2ui\n{"type":"status","state":"success","label":"Ready","progress":100}\n```';
    currentRun = {
      ...currentRun,
      workingNote: "Mərhələ 2: Tapşırıqlar yoxlanılır",
      steps: [{ id: "step-1", module: "planner", toolName: "planner_list_tasks", status: "done", count: 3 }],
      summary: `${inlineA2ui}\n\nYarımçıq mətn`,
    };
    sse.push({ type: "update", run: currentRun });
    await flush();

    // Every outer node and live-status node must be the exact same DOM instance.
    assert.equal(root.querySelector(".agent-shell"), shell);
    assert.equal(root.querySelector(".agent-topbar"), topbar);
    assert.equal(root.querySelector(".agent-topbar-logo"), topbarLogo);
    assert.equal(root.querySelector(".agent-adaptive-sidebar"), sidebar);
    assert.equal(root.querySelector(".agent-sb-brand-logo"), sidebarLogo);
    assert.equal(root.querySelector(".agent-scroll"), scroll);
    assert.equal(root.querySelector(".agent-thread"), threadWrap);
    assert.equal(root.querySelector(".agent-run-card"), runCard);
    assert.equal(root.querySelector(".agent-live-status"), liveStatus);
    assert.equal(root.querySelector(".agent-live-status .agent-status-dot"), liveDot);
    assert.equal(root.querySelector(".agent-live-status-text"), liveText);
    assert.equal(root.querySelector(".agent-ask-composer"), form);
    assert.equal(root.querySelector("textarea.ask-input"), textarea);
    assert.equal(root.querySelector(".agent-ask-composer .ask-submit"), submitBtn);
    assert.equal(root.querySelector(".agent-activity-panel"), activityPanel);

    assert.equal(liveText.textContent, "Mərhələ 2: Tapşırıqlar yoxlanılır");
    assert.equal(scroll.scrollTop, 180, "manual scrollTop must remain untouched");
    assert.equal(env.dom.window.document.activeElement, textarea, "textarea must keep focus");
    assert.equal(focusCalls, 0, "must not destroy/re-focus textarea during live updates");
    assert.equal(textarea.selectionStart, 2);
    assert.equal(textarea.selectionEnd, 7);

    const a2uiNode = runCard.querySelector(".agent-a2ui-stack");
    assert.ok(a2uiNode, "inline A2UI block should render during streaming");

    // Push background syncs (loadThreads, syncActiveRuns, loadConnectors) — still zero full re-render.
    await ws.syncActiveRuns();
    await ws.loadThreads();
    await flush();
    assert.equal(root.querySelector(".agent-shell"), shell);
    assert.equal(root.querySelector(".agent-run-card"), runCard);
    assert.equal(root.querySelector(".agent-live-status"), liveStatus);
    assert.equal(root.querySelector(".agent-a2ui-stack"), a2uiNode);
    assert.equal(focusCalls, 0);

    // Push completion SSE frame.
    currentRun = {
      ...currentRun,
      status: "completed",
      workingNote: "",
      summary: `${inlineA2ui}\n\nHazır yekun cavab`,
      ui: [{ type: "actions", title: "Davam", actions: [{ actionType: "follow_up", label: "Qısalt", style: "primary", prompt: "Qısalt" }] }],
    };
    threadsPayload[0] = { ...threadsPayload[0], status: "completed", activeRunId: null };
    sse.push({ type: "done", run: currentRun });
    sse.close();
    await flush();

    // Same workspace, composer, textarea, submit button, run card, and unchanged A2UI block.
    assert.equal(root.querySelector(".agent-shell"), shell);
    assert.equal(root.querySelector(".agent-topbar-logo"), topbarLogo);
    assert.equal(root.querySelector(".agent-adaptive-sidebar"), sidebar);
    assert.equal(root.querySelector(".agent-ask-composer"), form);
    assert.equal(root.querySelector("textarea.ask-input"), textarea);
    assert.equal(root.querySelector(".agent-ask-composer .ask-submit"), submitBtn);
    assert.equal(root.querySelector(".agent-run-card"), runCard);
    assert.equal(root.querySelector(".agent-a2ui-stack"), a2uiNode, "unchanged inline A2UI block must not remount on completion");
    assert.equal(submitBtn.classList.contains("is-stop"), false, "submit button should switch back to send mode in place");
    assert.equal(submitBtn.type, "submit");
    assert.equal(submitBtn.disabled, false, "send button should be enabled because draft is non-empty");
    assert.equal(focusCalls, 0);
    assert.equal(scroll.scrollTop, 180);

    // Flat direct-child ordering preserved for CSS combinators.
    const children = [...runCard.children];
    const actionsIdx = children.findIndex((el) => el.classList.contains("agent-a2ui-actions-region"));
    const reactionsIdx = children.findIndex((el) => el.classList.contains("ask-message-actions"));
    assert.ok(actionsIdx >= 0, "actions region must be a direct child of .agent-run-card");
    assert.equal(reactionsIdx, actionsIdx + 1, "response actions must directly follow actions region");
    ws.clearUserState();
  } finally {
    sse.close();
    env.restore();
  }
});

test("agent workspace preserves focus on controls without data-agent-focus and migrates optimistic run card in place", async () => {
  const env = installDom();
  const threadId = randomUUID();
  const runId = randomUUID();
  const user = { id: randomUUID(), fullName: "Test", email: "test@example.com", settings: { personalIntelligence: true } };
  let resolvePost = null;

  try {
    const api = async (url, opts = {}) => {
      if (url === "/api/agent/runs" && opts.method === "POST") {
        return new Promise((resolve) => { resolvePost = resolve; });
      }
      if (url === "/api/agent/threads") return { threads: [] };
      if (url === "/api/agent/runs/active") return { runs: [] };
      if (url === "/api/agent/connectors") return { connectors: {} };
      return {};
    };
    const sse = makeSseStream();
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: async () => sse.response,
    });

    const root = env.dom.window.document.getElementById("root");
    const ws = createAgentWorkspace({
      api,
      t: (key, params = {}) => t(key, params, "az"),
      getLanguage: () => "az",
      formatDate: (d) => String(d),
      formatTime: (d) => String(d),
      showToast: () => {},
      renderRichText: (text) => {
        const div = env.dom.window.document.createElement("div");
        div.textContent = text;
        return div;
      },
      isIdentityStale: () => false,
      getState: () => ({ identityEpoch: 1, currentUser: user }),
    });

    ws.render(root);
    const submitPromise = ws.submitPrompt("Test optimistic card");
    await flush();

    // Optimistic card is mounted.
    const optimisticCard = root.querySelector(".agent-run-card");
    const liveStatus = root.querySelector(".agent-live-status");
    const activityToggle = root.querySelector("[data-agent-activity-toggle]");
    assert.ok(optimisticCard && liveStatus && activityToggle);
    assert.match(optimisticCard.getAttribute("data-agent-run-id") || "", /^optimistic-/);

    // Focus a button that has NO data-agent-focus attribute.
    activityToggle.focus();
    assert.equal(env.dom.window.document.activeElement, activityToggle);

    // Server responds with real threadId and runId.
    resolvePost?.({
      threadId,
      run: {
        runId,
        threadId,
        prompt: "Test optimistic card",
        status: "working",
        workingNote: "Başlayır...",
        steps: [],
        approvals: [],
        artifacts: [],
        ui: [],
        summary: "",
        startedAt: Date.now(),
        updatedAt: Date.now(),
      },
    });
    await submitPromise;
    await flush();

    // Exact same card, live-status node, and focused button survive optimistic -> real ID swap.
    assert.equal(root.querySelector(".agent-run-card"), optimisticCard);
    assert.equal(optimisticCard.getAttribute("data-agent-run-id"), runId);
    assert.equal(root.querySelector(".agent-live-status"), liveStatus);
    assert.equal(root.querySelector(".agent-live-status-text")?.textContent, "Başlayır...");
    assert.equal(env.dom.window.document.activeElement, activityToggle);

    ws.clearUserState();
    sse.close();
  } finally {
    env.restore();
  }
});
