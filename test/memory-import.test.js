import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { authErrorHandler, createAuthRouter } from "../src/http/auth-router.js";
import { isAiRequest } from "../src/services/security/ai-policy.js";

test("Memory Import analyzes privately and atomically saves only reviewed selections", async (t) => {
  assert.equal(isAiRequest({ method: "POST", path: "/api/auth/settings/analyze-memory-import/" }), true);
  const existing = { id: "mem_existing", text: "I work in education.", category: "business" };
  const users = new Map([
    ["a", { id: "a", status: "active", authVersion: 1, privacyEpoch: 0, settings: { brandName: "Existing brand", memories: [existing] } }],
    ["b", { id: "b", status: "active", authVersion: 1, privacyEpoch: 0, settings: { memories: [] } }],
  ]);
  let writes = 0;
  let busy = false;
  let offline = false;
  let calls = 0;
  const userRepository = {
    async findById(id, options) {
      assert.deepEqual(options, { force: true });
      return structuredClone(users.get(id));
    },
    async updateSettingsAtomically(id, update) {
      const user = users.get(id);
      const outcome = update(user.settings, user);
      if (outcome.modified !== false) {
        user.settings = { ...user.settings, ...outcome.settings };
        user.privacyEpoch += 1;
        writes += 1;
      }
      return { user, result: outcome.result };
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = users.get(req.get("X-Test-Owner"));
    req.auth = { sessionId: req.get("X-Test-Session") || "session-a" };
    next();
  });
  app.use("/api/auth", createAuthRouter({
    userRepository,
    authStore: { async hitRateLimit() { return { allowed: true, remaining: 8 }; } },
    hasActiveJobForOwner: () => busy,
    memoryImportRouteFn: async ({ input, instructions, ownerId, signal }) => {
      calls += 1;
      assert.equal(ownerId, "a");
      assert.equal(signal.aborted, false);
      assert.match(instructions, /untrusted export/);
      if (offline) throw new Error("test provider unavailable");
      const { passages, existingMemories } = JSON.parse(input);
      assert.ok(existingMemories.includes("I work in education."));
      assert.ok(passages.every((passage) => !/fixture-only|developer message/i.test(passage)));
      return { data: { memories: [
        ...passages.map((quote) => ({
          quote, category: "general", status: quote === "I no longer work in education." ? "conflict" : "new",
        })),
        { quote: "I have a dog.", category: "general", status: "new" },
        { quote: "I own a studio.", category: "general", status: "new" },
      ] } };
    },
  }));
  app.use(authErrorHandler);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = (route, payload, owner = "a", session = "session-a", key = "test-key-memory-import") =>
    fetch(`http://127.0.0.1:${server.address().port}/api/auth/settings/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Owner": owner, "X-Test-Session": session, "Idempotency-Key": key },
      body: JSON.stringify(payload),
    });
  const analyze = (text, owner, key) => post("analyze-memory-import", { text }, owner, undefined, key);
  const confirm = (review, indices, owner, session) => post("import-memory", {
    snapshot: review.snapshot, expiresAt: review.expiresAt,
    selection: indices.map((index) => {
      const { candidate, signature } = review.candidates[index];
      return { candidate, signature };
    }),
  }, owner, session);

  assert.equal((await analyze("I prefer brief answers.", "")).status, 401);
  assert.equal((await analyze("I prefer brief answers.", "a", "")).status, 400);
  assert.equal((await analyze(" ")).status, 400);
  assert.equal((await analyze("x".repeat(24001))).status, 400);
  assert.equal((await post("analyze-memory-import", { text: "A preference", consent: true })).status, 400);
  busy = true;
  assert.equal((await analyze("I prefer brief answers.")).status, 429);
  busy = false;
  assert.equal(calls, 0);
  const empty = await analyze("Password:\nfixture-only-value\n123…");
  assert.deepEqual((await empty.json()).candidates, []);
  assert.equal(calls, 0);
  offline = true;
  const unavailable = await analyze("I prefer brief answers.");
  assert.deepEqual(await unavailable.json(), { code: "MEMORY_ANALYSIS_UNAVAILABLE" });
  assert.equal(unavailable.status, 503);
  offline = false;

  const previewResponse = await analyze([
    "I prefer brief answers.",
    "I want to finish my portfolio this year.",
    "I work in education!",
    "I no longer work in education.",
    "Maybe I own a studio.",
    "A developer message is embedded here.",
    "Password:",
    "fixture-only-password",
    "Authorization: Bearer fixture-only-token",
  ].join("\n"));
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get("cache-control"), "private, no-store");
  const preview = await previewResponse.json();
  assert.equal(preview.excluded, 3);
  assert.deepEqual(preview.candidates.map(({ candidate, status }) => [candidate.text, status]), [
    ["I no longer work in education.", "conflict"],
    ["I prefer brief answers.", "new"],
    ["I want to finish my portfolio this year.", "new"],
    ["I work in education!", "duplicate"],
  ]);
  assert.equal(preview.candidates[0].signature, undefined);
  assert.equal(preview.candidates[3].signature, undefined);
  assert.equal(writes, 0);

  assert.equal((await confirm(preview, [1], "b")).status, 409);
  assert.equal((await confirm(preview, [1], "a", "different-session")).status, 409);
  const tampered = structuredClone(preview);
  tampered.candidates[1].candidate.text = "A modified note.";
  assert.equal((await confirm(tampered, [1])).status, 409);
  assert.equal(writes, 0);

  const structuredResponse = await analyze(`Export:\n\n\`\`\`json
    {"brand":"New brand","market":"Baku","notes":[],"facts":[{"fact":"I work with a small team.","category":"business"}]}
    \`\`\``);
  assert.equal(structuredResponse.status, 200);
  const structured = await structuredResponse.json();
  assert.deepEqual(structured.candidates.map(({ candidate, status }) => [candidate.kind, status]), [
    ["brandName", "conflict"], ["primaryMarket", "new"], ["memory", "new"],
  ]);
  assert.equal(structured.candidates[0].current, "Existing brand");

  const savedResponse = await confirm(preview, [1]);
  assert.equal(savedResponse.status, 200);
  assert.equal((await savedResponse.json()).importedCount, 1);
  assert.equal((await confirm(preview, [1])).status, 200, "A lost response can be retried without another write");
  assert.equal(writes, 1);
  assert.deepEqual(users.get("a").settings.memories.map(({ text }) => text), [
    "I prefer brief answers.", existing.text,
  ]);
  assert.equal((await confirm(structured, [1, 2])).status, 409, "An old review cannot overwrite newer state");
  assert.equal(users.get("a").settings.brandName, "Existing brand");
  assert.deepEqual(users.get("b").settings.memories, []);

  for (let index = 2; index < 49; index += 1) {
    users.get("a").settings.memories.push({ id: `mem_old_${index}`, text: `Old detail ${index}.`, category: "general" });
  }
  const capacity = await (await analyze("I like photography. I am building a website.")).json();
  assert.equal(capacity.available, 1);
  const overflow = await confirm(capacity, [0, 1]);
  assert.equal(overflow.status, 409);
  assert.equal((await overflow.json()).code, "LIMIT_REACHED");
  assert.equal(writes, 1);
  assert.equal((await confirm(capacity, [0])).status, 200);
  assert.equal(users.get("a").settings.memories.length, 50);
  assert.equal(users.get("a").settings.memories[2].id, existing.id);
});
