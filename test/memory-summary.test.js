import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { t } from "../public/i18n.js";
import express from "express";
import {
  computeMemoriesSourceHash,
  buildDeterministicMemorySummary,
  synthesizeMemorySummary,
} from "../src/services/ai/memory-summary-service.js";
import { createAuthRouter } from "../src/http/auth-router.js";
import { isAiRequest } from "../src/services/security/ai-policy.js";

test("Memory Summary synthesis is covered by AI execution admission", () => {
  const path = "/api/auth/settings/memory-summary";
  assert.equal(isAiRequest({ path, method: "POST" }), true);
  assert.equal(isAiRequest({ path, method: "GET" }), false);
  assert.equal(isAiRequest({ path: "/api/auth/settings", method: "PATCH" }), false);
});

test("Memory Summary: computeMemoriesSourceHash is deterministic and changes on mutation", () => {
  const memA = [
    { id: "m1", text: "Mənə Cəsur deyə müraciət et", category: "preference" },
    { id: "m2", text: "Helmer SaaS layihəsi üzərində işləyirəm", category: "business" },
  ];
  const memB = [
    { id: "m2", text: "Helmer SaaS layihəsi üzərində işləyirəm", category: "business" },
    { id: "m1", text: "Mənə Cəsur deyə müraciət et", category: "preference" },
  ];
  assert.equal(computeMemoriesSourceHash(memA), computeMemoriesSourceHash(memB));

  const memC = [...memA, { id: "m3", text: "Emoji işlətmə", category: "constraint" }];
  assert.notEqual(computeMemoriesSourceHash(memA), computeMemoriesSourceHash(memC));
});

test("Memory Summary: deterministic synthesis preserves 100% of unique facts and omits empty sections", () => {
  const memories = [
    { id: "1", text: "Mənə Cəsur deyə müraciət et, Bakıdan yazıram", category: "preference" },
    { id: "2", text: "Emoji işlətmə və uzun giriş yazma", category: "constraint" },
    { id: "3", text: "Helmer B2B SaaS platformasını qururam", category: "business" },
    { id: "4", text: "Node.js, Redis və Cloudflare R2 istifadə edirəm", category: "general" },
    { id: "5", text: "Emoji işlətmə və uzun giriş yazma", category: "constraint" }, // duplicate
  ];

  const summary = buildDeterministicMemorySummary(memories, "az");
  assert.equal(summary.language, "az");
  assert.equal(summary.sourceHash, computeMemoriesSourceHash(memories));
  // Personal & Operational Context is empty so it must be omitted
  assert.equal(summary.sections.length, 3);
  assert.deepEqual(
    summary.sections.map((s) => s.key),
    ["identity_communication", "ventures_strategic_focus", "technical_product_stack"]
  );

  const allBullets = summary.sections.flatMap((s) => s.bullets);
  assert.equal(allBullets.length, 4, "Duplicate merged, all 4 unique facts preserved");
  assert.ok(allBullets.some((b) => b.includes("Cəsur")));
  assert.ok(allBullets.some((b) => b.includes("Emoji işlətmə")));
  assert.ok(allBullets.some((b) => b.includes("Helmer B2B SaaS")));
  assert.ok(allBullets.some((b) => b.includes("Node.js, Redis")));
});

test("Memory Summary: synthesizeMemorySummary uses mocked AI router and falls back cleanly on error", async () => {
  const memories = [
    { id: "1", text: "Call me Jasur, prefer direct English answers", category: "preference" },
    { id: "2", text: "Building Helmer strategy platform", category: "business" },
  ];

  /** @type {{name: string, instructions: string, input: string} | null} */
  let calledWith = null;
  const mockRouteFn = async (args) => {
    calledWith = args;
    return {
      data: {
        language: "en",
        paragraphs: [
          "You prefer direct answers in English and like to be called Jasur.",
          "You are building the Helmer strategy platform.",
        ],
      },
    };
  };

  const summary = await synthesizeMemorySummary({
    memories,
    language: "en",
    ownerId: "user-1",
    routeFn: mockRouteFn,
  });

  assert.ok(calledWith, "routeFn was invoked");
  assert.equal(calledWith.name, "memory_summary");
  assert.equal(summary.language, "en");
  assert.equal(summary.version, 2);
  assert.ok("paragraphs" in summary);
  assert.equal(summary.paragraphs.length, 2);
  assert.match(summary.paragraphs[0], /Jasur/);
  assert.match(calledWith.instructions, /untrusted data/);
  assert.equal(JSON.parse(calledWith.input)[0].text, memories[0].text);
  const wrongLanguage = await synthesizeMemorySummary({ memories, language: "az", routeFn: mockRouteFn });
  assert.ok("degraded" in wrongLanguage);
  assert.equal(wrongLanguage.degraded, true);
  assert.match(calledWith.instructions, /Write in Azerbaijani/);

  // Fallback on provider error preserves zero data loss
  const fallbackSummary = await synthesizeMemorySummary({
    memories,
    language: "en",
    ownerId: "user-1",
    routeFn: async () => {
      throw new Error("Simulated offline provider");
    },
  });
  assert.ok("degraded" in fallbackSummary);
  assert.equal(fallbackSummary.degraded, true);
  assert.equal(fallbackSummary.sections.length, 2);
  assert.ok(fallbackSummary.sections.flatMap((s) => s.bullets).some((b) => b.includes("Jasur")));
  await assert.rejects(synthesizeMemorySummary({
    memories,
    routeFn: async () => {
      throw Object.assign(new Error("Budget limit"), { code: "DAILY_BUDGET_EXCEEDED" });
    },
  }), { code: "DAILY_BUDGET_EXCEEDED" });
});

test("Memory Summary API: POST /settings/memory-summary requires auth, caches by sourceHash, and preserves raw memories", async () => {
  let userRecord = {
    id: "user-123",
    email: "test@helmer.ai",
    fullName: "Test User",
    username: "testuser",
    role: "user",
    status: "active",
    authVersion: 1,
    createdAt: new Date().toISOString(),
    settings: {
      language: "az",
      memories: [
        { id: "mem_1", text: "Mənə Cəsur deyə müraciət et", category: "preference", createdAt: new Date().toISOString() },
      ],
    },
  };

  const userRepository = {
    findById: async (id) => (id === userRecord.id ? userRecord : null),
    update: async (_id, patch) => {
      userRecord = {
        ...userRecord,
        settings: { ...userRecord.settings, ...(patch.settings || {}) },
      };
      return userRecord;
    },
    updateSettingsAtomically: async (_id, updater) => {
      const outcome = updater(userRecord.settings, userRecord);
      if (outcome?.modified !== false && outcome?.settings) {
        userRecord = {
          ...userRecord,
          settings: { ...userRecord.settings, ...outcome.settings },
        };
      }
      return { user: userRecord, result: outcome?.result };
    },
  };

  const authStore = {
    hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
  };

  let synthCalls = 0;
  let degraded = false;
  const router = createAuthRouter({
    userRepository,
    authStore,
    synthesizeMemorySummaryFn: async ({ memories, language }) => {
      synthCalls += 1;
      return {
        version: 2,
        language,
        sourceHash: computeMemoriesSourceHash(memories),
        updatedAt: new Date().toISOString(),
        paragraphs: [language === "en" ? "You go by Jasur." : "Sənə Cəsur deyə müraciət edirəm."],
        degraded,
      };
    },
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers["x-test-auth"] === "1") req.user = userRecord;
    next();
  });
  app.use("/api/auth", router);
  app.use((err, _req, res, _next) => {
    const status = err?.code === "VALIDATION_ERROR" ? 400 : (err?.status || 500);
    res.status(status).json({ error: err?.message || "Error", code: err?.code || "INTERNAL_ERROR" });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unauth.status, 401);

    // 2. Authenticated first call -> synthesizes and caches
    const first = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ language: "az" }),
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.cached, false);
    assert.equal(synthCalls, 1);
    assert.equal(firstBody.user.settings.memories.length, 1, "Raw memories preserved untouched");
    assert.equal(firstBody.summary.paragraphs.length, 1);

    // 3. Second call with unchanged memories -> returns cached without re-synthesizing
    const second = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ language: "az" }),
    });
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.cached, true);
    assert.equal(synthCalls, 1);

    // 4. Reject unknown fields via Zod .strict()
    const invalid = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ unknownField: true }),
    });
    assert.equal(invalid.status, 400);

    const changeLanguage = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ language: "en" }),
    });
    assert.equal(changeLanguage.status, 200);
    const translated = await changeLanguage.json();
    assert.equal(translated.cached, false);
    assert.equal(translated.summary.language, "en");
    assert.equal(synthCalls, 2);

    degraded = true;
    const unavailable = await fetch(`${baseUrl}/api/auth/settings/memory-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ force: true, language: "en" }),
    });
    assert.equal(unavailable.status, 503);
    assert.deepEqual(userRecord.settings.memorySummary, translated.summary);

    const edit = (sourceHash, memoryPatch = {}) => fetch(`${baseUrl}/api/auth/settings/memory`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-test-auth": "1" },
      body: JSON.stringify({ sourceHash, memories: [{ ...userRecord.settings.memories[0], ...memoryPatch }] }),
    });
    const hash = translated.user.settings.memorySourceHash;
    assert.equal((await edit(hash, { extra: true })).status, 400);
    assert.equal((await edit(hash, { text: "Always reply in English." })).status, 200);
    assert.equal((await edit(hash, { text: "Do not overwrite the concurrent edit." })).status, 409);
    assert.equal(userRecord.settings.memories[0].text, "Always reply in English.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Memory Summary UI reuses saved text, serializes writes, and keeps drafts on failure", async () => {
  const source = await fs.readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const view = source.slice(source.indexOf("const memorySummaryWorkspace ="), source.indexOf("function clearUserScopedWorkspaceState()"));
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  const { window } = dom;
  const savedSummary = {
    language: "en",
    sourceHash: "hash-a",
    updatedAt: "2026-05-01T13:00:00.000Z",
    paragraphs: ["You prefer direct answers."],
  };
  const note = { id: "mem_a", text: "Direct answers", category: "general" };
  const user = (memories, memorySourceHash, memorySummary = savedSummary) => ({
    id: "account-a", settings: { memories, memorySourceHash, memorySummary },
  });
  const calls = [];
  /** @type {{resolve(value: object): void, reject(error: Error): void}} */
  let pending;
  Object.assign(window, {
    getLanguage: () => "en",
    state: { currentUser: user([note], "hash-a"), identityEpoch: 0 },
    element(tag, classes, value) {
      const node = window.document.createElement(tag);
      node.className = classes || "";
      if (value) node.textContent = value;
      if (tag === "dialog") {
        node.showModal = () => { node.open = true; };
        node.close = () => { node.open = false; node.dispatchEvent(new window.Event("close")); };
      }
      return node;
    },
    t,
    settingsIcon: () => window.document.createElement("span"),
    isIdentityStale: (epoch, ownerId) => window.state.identityEpoch !== epoch || window.state.currentUser.id !== ownerId,
    checkSensitiveData: () => null,
    updateWorkspaceIdentity: (record) => { window.state.currentUser = record; },
    api: (path, options) => {
      calls.push([path, JSON.parse(options.body)]);
      return new Promise((resolve, reject) => { pending = { resolve, reject }; });
    },
  });
  window.button = (copy, classes, action) => {
    const node = window.element("button", classes, copy);
    node.addEventListener("click", action);
    return node;
  };
  window.matchMedia = () => ({ matches: false });
  window.eval(view + '\ndocument.querySelector("main").append(createMemorySummaryEntry());');
  const find = (selector) => window.document.querySelector(selector);
  const tick = () => new Promise(setImmediate);
  const entry = find(".memory-summary-entry");
  const input = find(".memory-summary-input");
  const submit = find(".memory-summary-submit");
  const status = find(".memory-summary-status");
  entry.click();
  assert.match(find(".memory-summary-body").textContent, /You prefer direct answers/);
  assert.equal(calls.length, 0);

  input.value = "Remember the product roadmap";
  input.dispatchEvent(new window.Event("input"));
  submit.click();
  submit.click();
  find(".memory-summary-dialog").close();
  entry.click();
  assert.equal(calls.length, 1);
  assert.equal(input.readOnly, true);
  assert.match(status.textContent, /Saving/);
  pending.reject(new Error("Offline"));
  await tick();
  assert.match(status.textContent, /couldn’t save/);
  assert.equal(input.value, "Remember the product roadmap");

  submit.click();
  pending.resolve({ user: user([note, { ...note, id: "mem_b", text: input.value }], "hash-b") });
  await tick();
  assert.equal(input.value, "");
  assert.equal(calls.at(-1)[0], "/api/auth/settings/memory-summary");
  assert.match(find(".memory-summary-body").textContent, /You prefer direct answers/);
  const replacement = { ...savedSummary, sourceHash: "hash-b", paragraphs: ["You are planning a product roadmap."] };
  pending.resolve({ summary: replacement, user: user(window.state.currentUser.settings.memories, "hash-b", replacement) });
  await tick();
  assert.match(status.textContent, /remember that/);
  assert.match(find(".memory-summary-body").textContent, /product roadmap/);

  find(".memory-summary-header-actions button").click();
  window.state.identityEpoch += 1;
  pending.resolve({ summary: savedSummary, user: user([note], "hash-a") });
  await tick();
  assert.equal(window.state.currentUser.settings.memorySummary, replacement);
  window.close();
});
