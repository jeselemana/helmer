import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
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

  let calledWith = null;
  const mockRouteFn = async (args) => {
    calledWith = args;
    return {
      data: {
        language: "en",
        sections: [
          {
            key: "identity_communication",
            title: "Identity & Communication",
            lead: "Your name and direct communication style.",
            bullets: ["Address you as **Jasur** and keep answers **direct** in **English**."],
          },
          {
            key: "ventures_strategic_focus",
            title: "Ventures & Strategic Focus",
            lead: "Your core product focus.",
            bullets: ["You are building the **Helmer** strategy platform."],
          },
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
  assert.equal(summary.sections.length, 2);
  assert.ok(summary.sections[0].bullets[0].includes("**Jasur**"));

  // Fallback on provider error preserves zero data loss
  const fallbackSummary = await synthesizeMemorySummary({
    memories,
    language: "en",
    ownerId: "user-1",
    routeFn: async () => {
      throw new Error("Simulated offline provider");
    },
  });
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
  const router = createAuthRouter({
    userRepository,
    authStore,
    synthesizeMemorySummaryFn: async ({ memories, language }) => {
      synthCalls += 1;
      return buildDeterministicMemorySummary(memories, language);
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
    assert.equal(firstBody.summary.sections.length, 1);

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
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Memory Summary UI: script.js and style.css implement neutral card, 1.5s loading dots, staggered reveal, and session cache", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(script.includes("memory-summary-card is-collapsed"), "Memory Summary starts collapsed by default");
  assert.ok(script.includes("memory-summary-toggle-btn"), "Toggle arrow button present");
  assert.ok(script.includes("memory-summary-panel is-collapsed"), "Expandable panel starts collapsed");
  assert.ok(script.includes("memory-loading-dots"), "3-dot loading animation rendered");
  assert.ok(script.includes("Synthesizing context..."), "Calm loading status text present");
  assert.ok(script.includes("1500"), "1.5s minimum loading delay enforced");
  assert.ok(script.includes("memorySummarySessionCache"), "Session cache prevents redundant waits");
  assert.ok(script.includes("Add or remove details..."), "Inline action bar input present");
  assert.ok(script.includes("Manage raw memories"), "Manage raw memories toggle present");

  assert.ok(css.includes("@keyframes memory-dot-pulse"), "Pulse keyframes defined");
  assert.ok(css.includes("@keyframes memory-section-reveal"), "Staggered reveal keyframes defined");
  assert.ok(css.includes(".memory-summary-loading.is-fading-out"), "Fade-out transition defined");
  assert.ok(!css.includes(".tag-preference {"), "Colored category tags removed");
  assert.ok(!css.includes(".tag-constraint {"), "Colored constraint tags removed");
});
