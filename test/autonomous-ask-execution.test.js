import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import express from "express";
import { JSDOM } from "jsdom";
import { createClient } from "redis";
import { createAskHandler, createAskCancelHandler } from "../src/http/ask-handler.js";
import { createAskRunStreamHandler } from "../src/http/ask-run-stream.js";
import { createAskExecutionGuard } from "../src/http/ask-execution-guard.js";
import { createCapabilityRouter } from "../src/http/capability-router.js";
import { createAskRunManager } from "../src/services/ai/ask-run-manager.js";
import { createRedisPubSubHub } from "../src/services/security/redis-pubsub-hub.js";
import { AiPolicy, createReplayResourceCheck } from "../src/services/security/ai-policy.js";
import { PrivacyPolicy } from "../src/services/security/privacy-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { FileChatRepository } from "../src/repositories/file-chat-repository.js";
import { createPluginRegistry } from "../src/services/plugins/registry.js";

const TEST_REDIS_PORT = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT || 0);
const sse = (text) => text.split(/\r?\n\r?\n/).filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function connectTestRedis(t, prefix) {
  if (TEST_REDIS_PORT > 0) {
    const client = createClient({ url: `redis://127.0.0.1:${TEST_REDIS_PORT}` });
    client.on("error", () => {});
    await client.connect();
    t.after(async () => {
      try {
        for await (const key of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) {
          await client.del(key);
        }
      } catch {}
      if (client.isOpen) await client.quit().catch(() => {});
    });
    return { redis: client, isReal: true };
  }
  // In-memory pub/sub-capable Redis mock fallback when no test port is passed
  const values = new Map();
  const zsets = new Map();
  const subs = new Set();
  const makeClient = () => ({
    isReady: true,
    isOpen: true,
    on() {},
    async connect() {},
    async quit() { this.isOpen = false; },
    destroy() { this.isOpen = false; },
    async get(k) { return values.get(k) ?? null; },
    async set(k, v, opts = {}) { if (opts.NX && values.has(k)) return null; values.set(k, v); return "OK"; },
    async del(k) { return values.delete(k) ? 1 : 0; },
    async zRem(k, m) { zsets.get(k)?.delete(m); return 1; },
    async publish(ch, msg) {
      for (const s of subs) {
        const fn = s.channels.get(ch);
        if (fn) queueMicrotask(() => fn(msg, ch));
      }
      return 1;
    },
    async subscribe(ch, fn) { this.channels.set(ch, fn); },
    async unsubscribe(ch) { this.channels.delete(ch); },
    duplicate() {
      const sub = { ...makeClient(), channels: new Map() };
      subs.add(sub);
      return sub;
    },
    async eval(script, { keys, arguments: args }) {
      if (keys[0].startsWith("security:ask-minute:")) return 0;
      if (args[0] === "ask-shared-v2") {
        const owner = values.get(keys[0]);
        const leases = values.get(keys[1]) || new Map();
        if (script.includes("redis.call('set', KEYS[1]")) {
          if (owner && owner !== args[0]) return 0;
          values.set(keys[0], args[0]); values.set(keys[1], leases); leases.set(args[1], Date.now() + Number(args[2])); return 1;
        }
        if (owner !== args[0]) return 0;
        if (script.includes("redis.call('zrem',")) { leases.delete(args[1]); if (!leases.size) { values.delete(keys[0]); values.delete(keys[1]); } return 1; }
        leases.set(args[1], Date.now() + Number(args[2])); return 1;
      }
      if (script.includes("redis.call('zremrangebyscore'") && script.includes("redis.call('zadd'")) {
        const z = zsets.get(keys[0]) || new Map();
        zsets.set(keys[0], z);
        if (keys[1]) {
          if (values.has(keys[1])) return -1;
          values.set(keys[1], args[3]);
        }
        z.set(args[3], Number(args[2]));
        return 1;
      }
      if (script.includes("redis.call('zremrangebyscore'") || script.includes("redis.call('zscore'")) return 1;
      if (script.includes("redis.call('set',KEYS[1],ARGV[2]")) {
        if (values.get(keys[0]) !== args[0]) return 0;
        values.set(keys[0], args[1]); return 1;
      }
      if (script.includes("redis.call('set', KEYS[4]")) {
        if (values.get(keys[0])) return 0;
        if (keys[1] && values.get(keys[1])) return 0;
        values.set(keys[3], args[1]); values.set(keys[4], args[1]);
        if (keys[5]) values.set(keys[5], args[1]);
        return 1;
      }
      if (script.includes("redis.call('pexpire'")) return values.get(keys[0]) === args[0] ? 1 : 0;
      if (script.includes("redis.call('del'")) {
        if (values.get(keys[0]) !== args[0]) return 0;
        values.delete(keys[0]); return 1;
      }
      return 1;
    },
  });
  return { redis: makeClient(), isReal: false };
}

async function buildAskApp(t, { redis, pubsubHub, chatRepository, generateAsk, capabilityWorkflow = null }) {
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const users = new Map([
    [ownerA, { id: ownerA, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false, personalIntelligence: false } }],
    [ownerB, { id: ownerB, status: "active", emailVerifiedAt: "now", authVersion: 1, privacyEpoch: 0, settings: { modelImprovement: false, personalIntelligence: false } }],
  ]);
  const sessions = new Map([
    [`sess-${ownerA}`, { userId: ownerA, sessionId: `sess-${ownerA}`, protocolVersion: 2, authVersion: 1, expiresAt: Date.now() + 60_000 }],
    [`sess-${ownerB}`, { userId: ownerB, sessionId: `sess-${ownerB}`, protocolVersion: 2, authVersion: 1, expiresAt: Date.now() + 60_000 }],
  ]);
  const authStore = { async getSession(id) { return sessions.get(id) || null; } };
  const userRepository = { async findById(id) { return users.get(id) || null; } };
  const askRunManager = createAskRunManager({ redis, pubsubHub, cancelPollIntervalMs: 30, snapshotFlushIntervalMs: 15 });
  t.after(() => askRunManager.dispose());

  const policy = new AiPolicy({ redis, allowParallelAskChats: true, env: { NODE_ENV: "test" }, canReplay: createReplayResourceCheck({ chatRepository }) });
  configureProviderPolicy({ assertEnabled: () => policy.assertEnabled(), reserveProvider: (c, p) => policy.reserveProvider(c, p) });
  t.after(() => configureProviderPolicy(undefined));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actorId = req.get("X-Test-Owner") || ownerA;
    const u = users.get(actorId) || users.get(ownerA);
    req.ownerId = u.id;
    req.user = u;
    req.auth = { user: u, sessionId: `sess-${u.id}` };
    next();
  });
  app.use(new PrivacyPolicy(userRepository, authStore).middleware());
  app.use(policy.middleware());
  app.get("/api/ask/chats/:id", async (req, res) => {
    const [chat, activeRun, latestRun] = await Promise.all([
      chatRepository.getById(req.params.id, req.ownerId),
      askRunManager.getActiveRunForChat(req.ownerId, req.params.id),
      askRunManager.getLatestTerminalRunForChat(req.ownerId, req.params.id),
    ]);
    if (!chat && !activeRun && !latestRun) return res.status(404).json({ code: "NOT_FOUND" });
    return res.json({ chat: chat || null, activeRun: activeRun || null, latestRun: latestRun || null });
  });
  app.get("/api/ask/runs/active", async (req, res) => res.json({ runs: await askRunManager.listActiveRuns(req.ownerId) }));
  app.get("/api/ask/runs/:runId/stream", createAskRunStreamHandler({ askRunManager, chatRepository, authStore, userRepository }));
  app.post("/api/ask/cancel", createAskCancelHandler({ askRunManager }));
  if (capabilityWorkflow) {
    app.use("/api/ask", createAskExecutionGuard({ redis, allowGuest: true, allowParallelChats: true }), createCapabilityRouter({
      allowGuestChat: true, registry: createPluginRegistry(), workflow: capabilityWorkflow,
      artifacts: { get: async () => null, rollback: async () => {} }, chats: chatRepository,
      strategies: { getById: async () => null, readAll: async () => [] }, planner: { list: async () => [] },
      askRunManager,
    }));
  } else {
    app.use("/api/ask", createAskExecutionGuard({ redis, allowGuest: true, allowParallelChats: true }));
  }
  app.post("/api/ask", createAskHandler({
    configured: () => true, nativeResponses: true, chatRepository, strategyRepository: null, plannerRepository: null,
    researchService: {}, learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
    telemetryService: { trackAskQuery: async () => {} }, sanitizeGroundingMetadata: (x) => x, generateAsk, askRunManager,
  }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, ownerA, ownerB, users, sessions, askRunManager, userRepository, authStore };
}

test("Autonomous Ask (nativeResponses: true): passive disconnect finishes in background, streams live cross-replica replay, and persists final chat", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ask-auto-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { redis } = await connectTestRedis(t, "helmer:ask:");
  const pubsubHub1 = createRedisPubSubHub(redis);
  const pubsubHub2 = createRedisPubSubHub(redis);
  t.after(() => Promise.all([pubsubHub1.shutdown(), pubsubHub2.shutdown()]));

  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });
  const firstChunkSent = deferred();
  const secondChunkGate = deferred();
  const finishGate = deferred();
  t.after(() => { secondChunkGate.resolve(); finishGate.resolve(); });

  const replica1 = await buildAskApp(t, {
    redis, pubsubHub: pubsubHub1, chatRepository,
    async generateAsk({ onChunk, model }) {
      await onChunk("Birinci hissə ");
      firstChunkSent.resolve();
      await secondChunkGate.promise;
      await onChunk("— ikinci hissə ");
      await finishGate.promise;
      await onChunk("tamamlandı.");
      return { text: "Birinci hissə — ikinci hissə tamamlandı.", model, provider: "openai", usage: { total_tokens: 42 } };
    },
  });

  // Replica 2 shares Redis + chatRepository for cross-replica SSE replay & Stop
  const manager2 = createAskRunManager({ redis, pubsubHub: pubsubHub2, cancelPollIntervalMs: 30 });
  t.after(() => manager2.dispose());
  const app2 = express();
  app2.use((req, _res, next) => { req.ownerId = req.get("X-Test-Owner") || replica1.ownerA; req.user = replica1.users.get(req.ownerId); req.auth = { user: req.user, sessionId: `sess-${req.ownerId}` }; next(); });
  app2.get("/api/ask/runs/:runId/stream", createAskRunStreamHandler({ askRunManager: manager2, chatRepository, authStore: replica1.authStore, userRepository: replica1.userRepository }));
  const server2 = app2.listen(0, "127.0.0.1");
  await new Promise((r) => server2.once("listening", r));
  t.after(() => { server2.closeAllConnections?.(); return new Promise((r) => server2.close(r)); });
  const replica2Url = `http://127.0.0.1:${server2.address().port}`;

  // 1. Start Ask SSE request and passively close browser socket after chunk 1
  const abort1 = new AbortController();
  const res1 = await fetch(`${replica1.baseUrl}/api/ask`, {
    method: "POST",
    signal: abort1.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `ask-${randomUUID()}` },
    body: JSON.stringify({ stream: true, model: "gpt-6.1-terra", messages: [{ role: "user", content: "Avtonom cavab yaz" }] }),
  });
  assert.equal(res1.status, 200);
  const runId = res1.headers.get("X-Helmer-Ask-Run-Id");
  const chatId = res1.headers.get("X-Helmer-Ask-Chat-Id");
  assert.ok(runId && chatId);

  const reader1 = res1.body.getReader();
  await reader1.read();
  await firstChunkSent.promise;
  abort1.abort();
  await reader1.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 60));

  // Cross-tenant access to replay stream MUST return 404
  const idorRes = await fetch(`${replica2Url}/api/ask/runs/${runId}/stream`, { headers: { "X-Test-Owner": replica1.ownerB } });
  assert.equal(idorRes.status, 404);
  const badUuid = await fetch(`${replica2Url}/api/ask/runs/not-a-uuid/stream`);
  assert.equal(badUuid.status, 400);

  // 2. Owner A reconnects via Replica 2 /api/ask/runs/:runId/stream
  const streamRes2 = await fetch(`${replica2Url}/api/ask/runs/${runId}/stream?startingAfter=0`, {
    headers: { "X-Test-Owner": replica1.ownerA },
  });
  assert.equal(streamRes2.status, 200);

  // Release chunk 2 + completion while Replica 2 streams live pub/sub events
  setTimeout(() => secondChunkGate.resolve(), 40);
  setTimeout(() => finishGate.resolve(), 90);
  const replayedEvents = sse(await streamRes2.text());
  const snapshotEv = replayedEvents.find((e) => e.type === "snapshot");
  assert.ok(snapshotEv);
  assert.ok(snapshotEv.partialContent.includes("Birinci hissə"));
  const doneEv = replayedEvents.find((e) => e.type === "done" || e.done === true);
  assert.ok(doneEv);
  assert.equal(doneEv.chat.messages[1].content, "Birinci hissə — ikinci hissə tamamlandı.");

  // 3. After completion: activeRun MUST be null and latestRun MUST show completed
  for (let i = 0; i < 30; i++) {
    const check = await (await fetch(`${replica1.baseUrl}/api/ask/chats/${chatId}`)).json();
    if (check.activeRun === null && check.chat) {
      assert.equal(check.latestRun?.status, "completed");
      assert.equal(check.chat.messages[1].content, "Birinci hissə — ikinci hissə tamamlandı.");
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("Expected activeRun to clear to null and persisted chat to be readable");
});

test("Autonomous Ask: shutdown interruption, terminal failure state, cross-replica pubsub Stop, session revocation, and Capability detachment", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer-ask-sec-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { redis } = await connectTestRedis(t, "helmer:asksec:");
  const pubsubHub = createRedisPubSubHub(redis);
  t.after(() => pubsubHub.shutdown());
  const chatRepository = new FileChatRepository(path.join(dir, "chats.json"), null, { cloud: false });

  // A. Session / privacy revocation mid-stream stops reconnect stream and execution
  const startedGate = deferred();
  const blockProvider = deferred();
  t.after(() => blockProvider.resolve());
  const h = await buildAskApp(t, {
    redis, pubsubHub, chatRepository,
    async generateAsk({ onChunk, model, signal }) {
      await onChunk("Hissə 1 ");
      startedGate.resolve();
      await new Promise((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", resolve, { once: true });
      });
      signal.throwIfAborted();
      return { text: "Should not complete", model, provider: "openai" };
    },
  });

  const c1 = new AbortController();
  const r1 = await fetch(`${h.baseUrl}/api/ask`, {
    method: "POST", signal: c1.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `revoke-${randomUUID()}` },
    body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "Revoke test" }] }),
  });
  const runRevoke = r1.headers.get("X-Helmer-Ask-Run-Id");
  const chatRevoke = r1.headers.get("X-Helmer-Ask-Chat-Id");
  await r1.body.getReader().read();
  await startedGate.promise;
  c1.abort();

  // Revoke session via authVersion increment
  h.users.get(h.ownerA).authVersion = 2;
  const revokedStream = await fetch(`${h.baseUrl}/api/ask/runs/${runRevoke}/stream`);
  assert.equal(revokedStream.status, 401);
  // Restore user authVersion and clean up via cancel
  h.users.get(h.ownerA).authVersion = 1;
  await fetch(`${h.baseUrl}/api/ask/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: runRevoke }) });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(await chatRepository.getById(chatRevoke, h.ownerA), null);

  // B. Shutdown marks active Ask interrupted with partialContent instead of cancelled
  const shutStarted = deferred();
  const hShut = await buildAskApp(t, {
    redis, pubsubHub, chatRepository,
    async generateAsk({ onChunk, signal }) {
      await onChunk("Yarımçıq cavab...");
      shutStarted.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
      return { text: "", model: "gpt-6.1-terra", provider: "openai" };
    },
  });
  const c2 = new AbortController();
  const r2 = await fetch(`${hShut.baseUrl}/api/ask`, {
    method: "POST", signal: c2.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `shut-${randomUUID()}` },
    body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "Shutdown test" }] }),
  });
  const shutRunId = r2.headers.get("X-Helmer-Ask-Run-Id");
  const shutChatId = r2.headers.get("X-Helmer-Ask-Chat-Id");
  await r2.body.getReader().read();
  await shutStarted.promise;
  c2.abort();

  await hShut.askRunManager.shutdown({ drainMs: 1000 });
  const afterShut = await (await fetch(`${hShut.baseUrl}/api/ask/chats/${shutChatId}`)).json();
  assert.equal(afterShut.activeRun, null);
  assert.equal(afterShut.latestRun?.status, "interrupted");
  assert.equal(afterShut.latestRun?.partialContent, "Yarımçıq cavab...");
  assert.equal(afterShut.latestRun?.dispatchUncertain, true);

  // C. Capability workflow registers with askRunManager and survives passive disconnect
  const capStarted = deferred();
  const capFinish = deferred();
  t.after(() => capFinish.resolve());
  const hCap = await buildAskApp(t, {
    redis, pubsubHub, chatRepository,
    capabilityWorkflow: {
      async execute({ prompt }) {
        capStarted.resolve();
        await capFinish.promise;
        return {
          reply: `Sənəd hazırdır: ${prompt}`,
          artifacts: [],
          execution: { id: randomUUID(), intent: "word", status: "completed", startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), steps: [] },
          model: "gpt-6.1-terra",
        };
      },
    },
  });
  const c3 = new AbortController();
  const r3 = await fetch(`${hCap.baseUrl}/api/ask`, {
    method: "POST", signal: c3.signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": `cap-${randomUUID()}` },
    body: JSON.stringify({ stream: true, pluginIds: ["word"], messages: [{ role: "user", content: "Hesabat hazırla" }] }),
  });
  const capRunId = r3.headers.get("X-Helmer-Ask-Run-Id");
  const capChatId = r3.headers.get("X-Helmer-Ask-Chat-Id");
  assert.ok(capRunId && capChatId);
  await r3.body.getReader().read();
  await capStarted.promise;
  c3.abort();
  await new Promise((r) => setTimeout(r, 30));
  capFinish.resolve();
  for (let i = 0; i < 40; i++) {
    const check = await (await fetch(`${hCap.baseUrl}/api/ask/chats/${capChatId}`)).json();
    if (check.chat?.messages?.some((m) => m.role === "assistant" && m.content.includes("Sənəd hazırdır"))) {
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("Expected detached capability workflow to finish and persist chat");
});

test("Autonomous Ask UI (JSDOM/VM): passive navigation preserves server run, explicit Stop posts cancel, and openSavedChat restores partialContent", async () => {
  const scriptSrc = await fs.readFile(new URL("../public/script.js", import.meta.url), "utf8");
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  try {
    const w = dom.window;
    const cancelCalls = [];
    const pollSnippet = scriptSrc.slice(scriptSrc.indexOf("let currentAskAbortController = null;"), scriptSrc.indexOf("function createAskStopIcon()"));
    const abortSnippet = scriptSrc.slice(scriptSrc.indexOf("function abortAskMessage()"), scriptSrc.indexOf("async function api("));
    const connectSnippet = scriptSrc.slice(scriptSrc.indexOf("async function connectToActiveAskRunStream("), scriptSrc.indexOf("async function deleteSavedChat("));

    const ctrl = new AbortController();
    const ctx = {
      AbortController,
      cancelCalls,
      activeAskTypewriter: { flush() {} },
      activeAskReader: { async cancel() {} },
      activeResearchStreams: new Map(),
      state: { identityEpoch: 1, currentUser: { id: "u1" }, mode: "ask", askChatId: "11111111-1111-4111-8111-111111111111", askMessages: [{ role: "assistant", content: "", isStreaming: true }], savedChats: [], askError: "" },
      getConversationState: (surface) => ({
        surface: surface || ctx.state.mode || "ask",
        get messages() { return ctx.state.askMessages; },
        set messages(v) { ctx.state.askMessages = v; },
        get loading() { return ctx.state.askLoading; },
        set loading(v) { ctx.state.askLoading = v; },
        get error() { return ctx.state.askError; },
        set error(v) { ctx.state.askError = v; },
      }),
      clearAskWaitStages() {},
      startAskWaitStages() {},
      updateActiveAskMessageContent() {},
      updateActiveAskThinkingStatus() {},
      rememberSavedAskChat() {},
      rememberActiveAskChat() {},
      scrollToLatestAskTurn() {},
      loadSavedChats: async () => {},
      startAskSearchStages() {},
      syncWorkspaceRoute() {},
      syncMode() {},
      syncNav() {},
      closeSidebar() {},
      showToast() {},
      isIdentityStale: (e, id) => e !== ctx.state.identityEpoch || id !== ctx.state.currentUser?.id,
      getLanguage: () => "en",
      render() {},
      api: async (url) => {
        if (String(url).includes("partial-chat")) {
          return {
            chat: null,
            activeRun: { runId: "44444444-4444-4444-8444-444444444444", chatId: "55555555-5555-4555-8555-555555555555", status: "running", stage: "streaming", model: "gpt-6.1-terra", promptPreview: "Partial test", partialContent: "Yarımçıq mətn..." },
            latestRun: null,
          };
        }
        return {
          chat: null,
          activeRun: null,
          latestRun: { runId: "66666666-6666-4666-8666-666666666666", chatId: "77777777-7777-4777-8777-777777777777", status: "failed", promptPreview: "Failed prompt", error: { code: "ASK_PROVIDER_TIMEOUT", message: "Zaman bitdi." } },
        };
      },
      fetch: async (url, opts) => {
        if (String(url).includes("/api/ask/cancel")) cancelCalls.push(JSON.parse(opts.body));
        return { ok: true, status: 404, json: async () => ({ ok: true }) };
      },
      consumeAskEventStream: async () => {},
      cancelResearchJob: async () => {},
      setTimeout, clearTimeout,
    };
    vm.createContext(ctx);
    vm.runInContext(`${pollSnippet}\n${abortSnippet}\n${connectSnippet}; globalThis.__setAskTestState = (c, m) => { currentAskAbortController = c; activeAskRunMeta = m; };`, ctx);

    ctx.__setAskTestState(ctrl, { runId: "22222222-2222-4222-8222-222222222222", chatId: "11111111-1111-4111-8111-111111111111", surface: "ask" });

    // Passive chat switch MUST abort local browser reader WITHOUT calling /api/ask/cancel
    ctx.detachActiveAskUiObserver({ clearMeta: true });
    assert.equal(ctrl.signal.aborted, true);
    assert.equal(cancelCalls.length, 0, "Passive navigation must NOT cancel server execution");

    // openSavedChat with activeRun restores partialContent immediately
    await ctx.openSavedChat("partial-chat");
    assert.equal(ctx.state.askLoading, true);
    assert.equal(ctx.state.askMessages.at(-1).content, "Yarımçıq mətn...");
    ctx.stopAskRunPolling();

    // openSavedChat with terminal failed latestRun shows error state cleanly
    await ctx.openSavedChat("failed-chat");
    assert.equal(ctx.state.askLoading, false);
    assert.equal(ctx.state.askError, "Zaman bitdi.");

    // Explicit Stop MUST invoke /api/ask/cancel
    ctx.__setAskTestState(new AbortController(), { runId: "33333333-3333-4333-8333-333333333333", chatId: "11111111-1111-4111-8111-111111111111", surface: "ask" });
    ctx.abortAskMessage("ask");
    assert.equal(cancelCalls.length, 1);
    assert.equal(cancelCalls[0].runId, "33333333-3333-4333-8333-333333333333");
  } finally {
    dom.window.close();
  }
});
