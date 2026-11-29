import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { ASK_RESPONSES_MODEL, BUILD_ROUTER_MODEL } from "./responses-config.js";
import { isGroundedAssistantMessage, isGroundedStrategyRecord, resolveGroundedStrategyProvenance, stripInternalStrategyMetadata } from "./grounded-chat-retention.js";

const uuid = z.uuid();
export const splitReferenceSchema = z.object({ workspaceId: uuid, linkId: uuid }).strict();
export const splitLinkSchema = z.object({
  ...splitReferenceSchema.shape,
  sequence: z.number().int().positive().max(1_000_000),
  buildId: uuid,
  savedId: uuid.nullable(),
  chatId: uuid.nullable(),
}).strict();

const TTL = 60 * 60;
const ACTIVE_WINDOW_MS = 15 * 60_000;
const MAX_MONITORS = 4;
const MAX_TOTAL_MONITORS = 128;
const BUILD_PHASES = new Set(["provider_started", "search_started", "validating_output", "retrying"]);
const CHANNEL = "helmer:split:changed:";
const CAS = `
local current = redis.call('GET', KEYS[1])
if (current or '') ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1])
else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return 1
`;
const ACQUIRE_MONITOR = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
for i, key in ipairs(KEYS) do
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  if redis.call('ZCARD', key) >= tonumber(ARGV[i + 2]) then return 0 end
end
for _, key in ipairs(KEYS) do
  redis.call('ZADD', key, now + tonumber(ARGV[2]), ARGV[1])
  redis.call('PEXPIRE', key, ARGV[2])
end
return 1
`;

const unavailable = () => Object.assign(new Error("Split-view unavailable"), { code: "SPLIT_UNAVAILABLE", status: 503 });
const missing = () => Object.assign(new Error("Split-view not found"), { code: "SPLIT_NOT_FOUND", status: 404 });
const clip = (value, limit) => typeof value === "string" ? value.slice(0, limit) : "";
const list = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];

function packReference(data) {
  return JSON.stringify(data).replace(/[<>]/g, (char) => char === "<" ? "\\u003c" : "\\u003e");
}

const MAX_SPLIT_STRATEGY_CHARS = 48_000;

function tokenizeQuery(query) {
  return String(query || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter(token => token.length >= 3);
}

function scoreTextRelevance(text, tokens) {
  if (!tokens.length || !text) return 0;
  const hay = String(text).normalize("NFKC").toLowerCase();
  let hits = 0;
  for (const token of tokens) {
    if (hay.includes(token)) hits++;
  }
  return hits;
}

function normalizeStructuredStrategy(value) {
  if (!value || typeof value !== "object") return null;
  const clean = stripInternalStrategyMetadata(value);
  if (!clean || typeof clean !== "object") return null;
  const context = clean.context && typeof clean.context === "object"
    ? {
      ...(typeof clean.context.business === "string" ? { business: clean.context.business } : {}),
      ...(typeof clean.context.objective === "string" ? { objective: clean.context.objective } : {}),
      ...(typeof clean.context.market === "string" ? { market: clean.context.market } : {}),
      ...(typeof clean.context.targetAudience === "string" ? { targetAudience: clean.context.targetAudience } : {}),
    }
    : undefined;
  const sections = Array.isArray(clean.sections)
    ? clean.sections.filter(Boolean).map((section, idx) => ({
      id: typeof section.id === "string" && section.id ? section.id : `section_${idx + 1}`,
      title: typeof section.title === "string" ? section.title : "",
      ...(typeof section.summary === "string" && section.summary ? { summary: section.summary } : {}),
      content: typeof section.content === "string" ? section.content : "",
      ...(Array.isArray(section.bullets) && section.bullets.length ? { bullets: section.bullets.filter(b => typeof b === "string") } : {}),
      ...(section.omittedBodyForContextBudget === true ? { omittedBodyForContextBudget: true } : {}),
    }))
    : [];
  const priorities = Array.isArray(clean.priorities)
    ? clean.priorities.filter(Boolean).map(p => ({
      title: typeof p.title === "string" ? p.title : "",
      description: typeof p.description === "string" ? p.description : "",
      ...(typeof p.priority === "string" ? { priority: p.priority } : {}),
    }))
    : [];
  const actionPlan = Array.isArray(clean.actionPlan)
    ? clean.actionPlan.filter(Boolean).map(phase => ({
      phase: typeof phase.phase === "string" ? phase.phase : "",
      actions: Array.isArray(phase.actions) ? phase.actions.filter(a => typeof a === "string") : [],
      ...(typeof phase.expectedOutcome === "string" && phase.expectedOutcome ? { expectedOutcome: phase.expectedOutcome } : {}),
    }))
    : [];
  const kpis = Array.isArray(clean.kpis)
    ? clean.kpis.filter(Boolean).map(k => ({
      name: typeof k.name === "string" ? k.name : "",
      reason: typeof k.reason === "string" ? k.reason : "",
      ...(typeof k.target === "string" && k.target ? { target: k.target } : {}),
    }))
    : [];
  const risks = Array.isArray(clean.risks)
    ? clean.risks.filter(Boolean).map(r => ({
      risk: typeof r.risk === "string" ? r.risk : "",
      mitigation: typeof r.mitigation === "string" ? r.mitigation : "",
    }))
    : [];
  const assumptions = Array.isArray(clean.assumptions) ? clean.assumptions.filter(a => typeof a === "string") : [];
  const nextSteps = Array.isArray(clean.nextSteps) ? clean.nextSteps.filter(s => typeof s === "string") : [];
  const faq = Array.isArray(clean.faq)
    ? clean.faq.filter(Boolean).map(item => ({
      question: typeof item.question === "string" ? item.question : "",
      answer: typeof item.answer === "string" ? item.answer : "",
    }))
    : [];
  return {
    ...(typeof clean.title === "string" ? { title: clean.title } : {}),
    ...(typeof clean.summary === "string" ? { summary: clean.summary } : {}),
    ...(context && Object.keys(context).length ? { context } : {}),
    ...(sections.length ? { sections } : {}),
    ...(priorities.length ? { priorities } : {}),
    ...(actionPlan.length ? { actionPlan } : {}),
    ...(kpis.length ? { kpis } : {}),
    ...(risks.length ? { risks } : {}),
    ...(assumptions.length ? { assumptions } : {}),
    ...(nextSteps.length ? { nextSteps } : {}),
    ...(faq.length ? { faq } : {}),
  };
}

export function serializeSplitStrategy(value, { query = "", maxChars = MAX_SPLIT_STRATEGY_CHARS } = {}) {
  const full = normalizeStructuredStrategy(value);
  if (!full) return { result: null, coverage: null };
  const totalSections = full.sections?.length || 0;
  const availableViews = [
    ...(totalSections || full.summary ? ["article", "faq"] : []),
    ...(full.actionPlan?.length || full.nextSteps?.length ? ["actionPlan"] : []),
  ];
  const hadOmittedBodies = (full.sections || []).some(section => section.omittedBodyForContextBudget === true);
  if (JSON.stringify(full).length <= maxChars && !hadOmittedBodies) {
    return {
      result: full,
      coverage: {
        mode: "full",
        truncated: false,
        totalSections,
        includedFullSections: totalSections,
        availableViews,
      },
    };
  }
  // Smart query-aware retrieval when full strategy exceeds context budget.
  // Never silently cut section prose mid-sentence; summarize non-selected sections explicitly.
  const tokens = tokenizeQuery(query);
  const base = { ...full, sections: [] };
  const ranked = (full.sections || []).map((section, index) => ({
    index,
    section,
    score: scoreTextRelevance(`${section.title} ${section.summary || ""} ${section.content} ${(section.bullets || []).join(" ")}`, tokens),
  })).sort((a, b) => b.score - a.score || a.index - b.index);

  const selectedFullIndices = new Set();
  const skeletonSections = (full.sections || []).map(section => ({
    id: section.id,
    title: section.title,
    ...(section.summary ? { summary: section.summary } : {}),
    omittedBodyForContextBudget: true,
  }));
  let baseTrimmed = false;
  let currentSize = JSON.stringify({ ...base, sections: skeletonSections }).length;
  if (currentSize > maxChars) {
    // Bound oversized non-section arrays/fields cleanly while signaling explicit truncation.
    const trimOrder = ["faq", "assumptions", "risks", "kpis", "nextSteps", "priorities", "actionPlan"];
    for (const field of trimOrder) {
      if (currentSize <= maxChars) break;
      if (Array.isArray(base[field]) && base[field].length > 3) {
        base[field] = base[field].slice(0, 3);
        baseTrimmed = true;
        currentSize = JSON.stringify({ ...base, sections: skeletonSections }).length;
      }
    }
    if (currentSize > maxChars && typeof base.summary === "string" && base.summary.length > 1500) {
      base.summary = clip(base.summary, 1500);
      baseTrimmed = true;
      currentSize = JSON.stringify({ ...base, sections: skeletonSections }).length;
    }
  }
  for (const entry of ranked) {
    if (entry.section.omittedBodyForContextBudget) continue;
    const delta = JSON.stringify(entry.section).length - JSON.stringify(skeletonSections[entry.index]).length;
    if (currentSize + delta <= maxChars) {
      selectedFullIndices.add(entry.index);
      currentSize += delta;
    }
  }
  const sections = (full.sections || []).map((section, index) =>
    selectedFullIndices.has(index) ? section : skeletonSections[index],
  );
  const summarizedSectionIds = (full.sections || [])
    .filter((_section, index) => !selectedFullIndices.has(index))
    .map(section => section.id);
  return {
    result: { ...base, sections },
    coverage: {
      mode: "retrieved",
      truncated: summarizedSectionIds.length > 0 || baseTrimmed,
      reason: "context_budget",
      totalSections,
      includedFullSections: selectedFullIndices.size,
      summarizedSectionIds,
      availableViews,
    },
  };
}

function strategyExcerpt(value) {
  return serializeSplitStrategy(value).result;
}

function clarificationExcerpt(answers) {
  return list(answers, 12).map(entry => ({
    question: clip(entry?.question, 250), answer: clip(entry?.answer, 500),
  }));
}

// Route on the requested analytical operation and decision, never on prompt size.
// Ignore quoted source material and formatting-only or autonomous requests.
export function resolveSplitAskRoute(prompt, requested = "low") {
  const directive = String(prompt).replace(/```[\s\S]*?(?:```|$)|^\s*>.*$/gm, "")
    .split(/\n\s*\n/u, 1)[0].normalize("NFKC").toLowerCase().replace(/\u0307/g, "");
  const simple = /^(?:please\s+)?(?:format\b|reformat\b|translate\b|summari[sz]e\b|rewrite\b|convert\b|xülasə|tərcümə|formatla)/u.test(directive);
  const autonomous = /(?:background|autonomous|deep research|monitor\b|keep watching|arxa fon|avtonom|dərin araşdırma|mərhələləri izlə)/iu.test(directive);
  const judgment = /(?:evaluat|compar|prioriti|recommend|trade.off|most dangerous|which|should|hansı|qiymətləndir|müqayisə|seçməli|tövsiyə|prioritet)/iu.test(directive);
  const decision = /(?:risk|assumption|uncertaint|invest|strateg|capital|funding|cost|market entry|acquisition|pricing|dependenc|critical|fərziyyə|investisiya|qərar|büdcə|biznes model|asılılıq|kritik)/iu.test(directive);
  const modeling = /(?:sensitivity analysis|scenario analysis|unit economics|discounted cash flow|expected value|həssaslıq analizi|ssenari təhlili)/iu.test(directive);
  const terra = !simple && !autonomous && ((judgment && decision) || modeling);
  return { model: terra ? ASK_RESPONSES_MODEL : BUILD_ROUTER_MODEL, effort: terra && ["none", "low"].includes(requested) ? "medium" : requested };
}

export function createSplitView({ enabled = false, redis = null, chats, strategies, now = Date.now, requireRedis = false } = {}) {
  const local = new Map();
  const monitors = new Map();
  let totalMonitors = 0;
  const signals = new EventEmitter();
  signals.setMaxListeners(0);
  const key = (kind, req, ...ids) => `helmer:split:${kind}:${createHash("sha256")
    .update(JSON.stringify([req.ownerId, req.auth.sessionId, ...ids])).digest("hex")}`;
  const assertIdentity = (req) => {
    if (!enabled || !req.auth?.sessionId || !req.user || req.ownerId !== req.user.id) throw missing();
    if ((redis || requireRedis) && !redis?.isReady) throw unavailable();
  };
  async function readRaw(id) {
    if (redis) {
      if (!redis.isReady) throw unavailable();
      return (await redis.withAbortSignal(AbortSignal.timeout(1500)).get(id)) || "";
    }
    const entry = local.get(id);
    if (entry && entry.expiresAt <= now()) local.delete(id);
    return local.get(id)?.value || "";
  }
  async function change(id, update) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const previous = await readRaw(id);
      const next = update(previous ? JSON.parse(previous) : null);
      if (next === undefined) return;
      const raw = next ? JSON.stringify(next) : "";
      if (redis) {
        const client = redis.withAbortSignal(AbortSignal.timeout(1500));
        if (Number(await client.eval(CAS, { keys: [id], arguments: [previous, raw, String(TTL)] })) !== 1) continue;
        // A notification is only a wakeup. Consumers re-read authorized state.
        void redis.withAbortSignal(AbortSignal.timeout(1500)).publish(CHANNEL + id, "").catch(() => {});
      } else {
        const current = local.get(id);
        if ((current?.value || "") !== previous) continue;
        if (raw) {
          if (local.size >= 4096) {
            for (const [storedKey, entry] of local) if (entry.expiresAt <= now()) local.delete(storedKey);
            if (local.size >= 4096 && !local.has(id)) throw unavailable();
          }
          local.set(id, { value: raw, expiresAt: now() + TTL * 1000 });
        } else local.delete(id);
      }
      signals.emit(id);
      return next;
    }
    throw unavailable();
  }
  async function read(id) {
    const raw = await readRaw(id);
    return raw ? JSON.parse(raw) : null;
  }
  const linkKey = (req, workspaceId) => key("link", req, workspaceId);
  const buildKey = (req, workspaceId, buildId) => key("build", req, workspaceId, buildId);
  const own = (record, req, id) => Boolean(record && record.ownerId === req.ownerId && record.id === id);
  async function ownedResources(req, link, build) {
    const savedId = link.savedId || build?.savedId;
    const [chat, saved] = await Promise.all([
      link.chatId && chats.getById(link.chatId, req.ownerId, { coalesce: false }),
      savedId && strategies.getById(savedId, req.ownerId, { coalesce: false }),
    ]);
    if ((link.chatId && !own(chat, req, link.chatId)) || (savedId && !own(saved, req, savedId))) throw missing();
    if (savedId && savedId !== link.buildId && savedId !== build?.savedId && saved.clientSaveId !== link.buildId) throw missing();
    return { chat, saved };
  }
  async function active(req, ref, expectedChatId, { skipAuthCheck = false } = {}) {
    assertIdentity(req);
    const id = linkKey(req, ref.workspaceId);
    const link = await read(id);
    if (!link || link.closed || link.linkId !== ref.linkId || (expectedChatId !== undefined && link.chatId !== expectedChatId)) throw missing();
    const build = await read(buildKey(req, ref.workspaceId, link.buildId));
    const resources = await ownedResources(req, link, build);
    if (!skipAuthCheck) await req.securityContext?.assertAuthorized?.();
    const latest = await read(id);
    if (!latest || latest.closed || latest.linkId !== ref.linkId) throw missing();
    return { link, build, ...resources };
  }
  function view({ link, build, saved }) {
    const recent = build && now() - build.updatedAt <= ACTIVE_WINDOW_MS;
    const stage = build?.events.at(-1)?.stage || (saved ? "completed" : "draft");
    const status = !recent && ["assessing", "generating", "refining", ...BUILD_PHASES].includes(stage) ? "unknown" : stage;
    const startedAt = build?.startedAt ?? null;
    return {
      source: "build_lifecycle", buildId: link.buildId, executionId: build?.executionId ?? null,
      version: build?.version ?? 0, operation: build?.operation ?? null,
      status, startedAt, elapsedMs: startedAt === null ? null : Math.max(0, (build.finishedAt || now()) - startedAt),
      estimatedRemainingMs: null, events: build?.events || [],
    };
  }
  async function acquireMonitor(req, holdMs) {
    assertIdentity(req);
    const id = `helmer:split:{monitors}:${createHash("sha256").update(req.ownerId).digest("hex")}`;
    const token = randomUUID();
    if (redis) {
      const keys = [id, "helmer:split:{monitors}:global"];
      const acquired = await redis.withAbortSignal(AbortSignal.timeout(1500)).eval(ACQUIRE_MONITOR, {
        keys, arguments: [token, String(holdMs), String(MAX_MONITORS), String(MAX_TOTAL_MONITORS)],
      });
      return Number(acquired) ? () => {
        void Promise.allSettled(keys.map(key => redis.withAbortSignal(AbortSignal.timeout(1500)).zRem(key, token)));
      } : null;
    }
    const count = monitors.get(id) || 0;
    if (count >= MAX_MONITORS || totalMonitors >= MAX_TOTAL_MONITORS) return null;
    monitors.set(id, count + 1);
    totalMonitors++;
    return () => {
      totalMonitors--;
      const current = monitors.get(id) || 1;
      if (current <= 1) monitors.delete(id); else monitors.set(id, current - 1);
    };
  }
  async function subscribe(req, link, wake, failed) {
    const ids = [linkKey(req, link.workspaceId), buildKey(req, link.workspaceId, link.buildId)];
    if (!redis) {
      ids.forEach(id => signals.on(id, wake));
      return () => ids.forEach(id => signals.off(id, wake));
    }
    const sub = redis.duplicate({ socket: { connectTimeout: 5000, reconnectStrategy: false } });
    const close = () => { if (sub.isOpen) sub.destroy(); };
    sub.on("error", failed);
    try {
      await sub.connect();
      await sub.subscribe(ids.map(id => CHANNEL + id), wake);
      return close;
    } catch (error) {
      close();
      throw error;
    }
  }
  return {
    enabled,
    async link(req, link) {
      assertIdentity(req);
      const build = await read(buildKey(req, link.workspaceId, link.buildId));
      if (link.savedId && build?.savedId && link.savedId !== build.savedId) throw missing();
      await ownedResources(req, link, build);
      await req.securityContext?.assertAuthorized?.();
      const stored = await change(linkKey(req, link.workspaceId), current => {
        if (current && current.sequence >= link.sequence) return;
        return link;
      });
      if (!stored) throw missing();
    },
    async unlink(req, ref) {
      assertIdentity(req);
      await req.securityContext?.assertAuthorized?.();
      await change(linkKey(req, ref.workspaceId), link => {
        if (link && (link.sequence > ref.sequence || (link.sequence === ref.sequence && link.linkId !== ref.linkId))) return;
        return { linkId: ref.linkId, sequence: ref.sequence, closed: true };
      });
    },
    async snapshot(req, ref) {
      const result = await active(req, ref);
      return { link: result.link, status: view(result) };
    },
    async authorizeAsk(req, ref, chatId, options = {}) {
      await active(req, ref, chatId, options);
      return true;
    },
    async forAsk(req, ref, chatId, { query = "" } = {}) {
      const result = await active(req, ref, chatId);
      const { build, saved } = result;
      const lifecycle = view(result);
      const rawStrategy = saved?.strategy ?? build?.result ?? null;
      const provenanceGrounded = Boolean(saved && resolveGroundedStrategyProvenance(req.ownerId, saved)?.grounded);
      const grounded = Boolean(build?.grounded) || isGroundedStrategyRecord(saved || build?.result) || provenanceGrounded;
      const isComplete = lifecycle.status === "completed" || Boolean(saved?.strategy);
      const serialized = !grounded && rawStrategy ? serializeSplitStrategy(rawStrategy, { query }) : { result: null, coverage: null };
      const effectiveCoverage = !saved && build?.resultCoverage && serialized.coverage?.mode === "full" && build.resultCoverage.truncated
        ? build.resultCoverage
        : serialized.coverage;
      const data = {
        ...lifecycle,
        request: {
          source: "build_request",
          initialTask: clip(saved?.brief ?? build?.brief, 4000),
          clarifications: saved ? clarificationExcerpt(saved.clarification?.answers) : build?.answers,
        },
        assessment: build?.assessment && { source: "validated_assessment", ...build.assessment },
        output: grounded
          ? {
            source: "validated_build_output",
            completeness: {
              buildStatus: lifecycle.status,
              isComplete,
              isSaved: Boolean(saved),
              coverage: { mode: "omitted_by_policy", truncated: false, reason: "grounded_strategy_isolation" },
            },
          }
          : {
            source: "validated_build_output",
            completeness: {
              buildStatus: lifecycle.status,
              isComplete,
              isSaved: Boolean(saved),
              coverage: effectiveCoverage,
            },
            result: serialized.result,
            versions: list(saved?.versions?.slice(-3), 3).map(version => ({
              version: version.versionNumber, title: clip(version.data?.title, 250), summary: clip(version.data?.summary, 300),
            })),
          },
      };
      return packReference(data);
    },
    acquireMonitor,
    subscribe,
    observe(req, operation, payload, signal, savedId = null) {
      const identity = splitReferenceSchema.safeParse({
        workspaceId: req.get("X-Helmer-Workspace-Id"), linkId: req.get("X-Helmer-Build-Id"),
      });
      if (!enabled || !identity.success || !req.user || !req.auth?.sessionId || req.ownerId !== req.user.id) return null;
      const { workspaceId, linkId: buildId } = identity.data;
      const linkOptOut = req.get("X-Helmer-Split-Linked") === "false";
      const id = buildKey(req, workspaceId, buildId);
      const executionId = randomUUID();
      const startedAt = now();
      let queue = Promise.resolve();
      let lastStage;
      let contextUsed = false;
      const stage = (name, final = null) => {
        if (lastStage === name) return;
        lastStage = name;
        queue = queue.then(() => change(id, current => {
          if (name === operation) {
            if (current && current.startedAt > startedAt) return;
          } else if (current?.executionId !== executionId || current.finishedAt) return;
          const sameRun = current?.executionId === executionId;
          const version = (current?.version || 0) + 1;
          const timestamp = now();
          const base = sameRun ? current : {
            executionId, operation, startedAt, savedId: savedId || current?.savedId || null,
            brief: clip(payload.brief, 4000) || current?.brief || "", answers: clarificationExcerpt(payload.answers),
            assessment: !payload.brief || payload.brief === current?.brief ? current?.assessment : undefined, events: [],
          };
          return {
            ...base, version, updatedAt: timestamp,
            events: [...base.events.slice(-15), { version, stage: name, at: timestamp }],
            ...(final ? { ...final, finishedAt: timestamp } : {}),
          };
        })).catch(() => {});
      };
      stage(operation);
      return {
        stage(name) { if (BUILD_PHASES.has(name)) stage(name); },
        get contextUsed() { return contextUsed; },
        async askContext() {
          if (linkOptOut) return "";
          let timer;
          const load = async () => {
            signal?.throwIfAborted();
            const link = await read(linkKey(req, workspaceId));
            if (!link?.chatId || link.buildId !== buildId || (link.savedId && savedId && link.savedId !== savedId)) return "";
            const { chat } = await active(req, link);
            const recent = chat.messages.slice(-10);
            const turns = recent.flatMap((message, index) => {
              if (!["user", "assistant"].includes(message.role) || message.file || message.type === "research" ||
                  message.artifacts?.length || isGroundedAssistantMessage(message) ||
                  (message.role === "user" && isGroundedAssistantMessage(recent[index + 1]))) return [];
              return [{ role: message.role, content: clip(message.content, 850) }];
            });
            return turns.length ? packReference({ source: "ask_chat", chatId: chat.id, version: chat.revision, turns }) : "";
          };
          try {
            const context = await Promise.race([load(), new Promise(resolve => { timer = setTimeout(resolve, 1200, ""); })]);
            contextUsed ||= Boolean(context);
            return context;
          } catch { return ""; }
          finally { clearTimeout(timer); }
        },
        finish(result, committedId = savedId) {
          if (operation === "assessing") {
            stage(result.status === "needs_clarification" ? "clarification_required" : result.status === "ready" ? "assessment_ready" : "assessment_incomplete", {
              assessment: { understanding: clip(result.understanding, 1000),
                questions: list(result.questions, 8).map(question => clip(question?.question, 300)),
                assumptions: list(result.assumptions, 6).map(value => clip(value, 400)) },
            });
          } else {
            const grounded = isGroundedStrategyRecord(result);
            const serialized = !committedId && !grounded ? serializeSplitStrategy(result) : { result: null, coverage: null };
            stage("completed", {
              ...(committedId ? { savedId: committedId } : {}),
              grounded,
              result: serialized.result,
              ...(serialized.coverage ? { resultCoverage: serialized.coverage } : {}),
            });
          }
        },
        fail() { stage(signal?.aborted ? "cancelled" : "failed", {}); },
        async flush() {
          let timer;
          try { await Promise.race([queue, new Promise(resolve => { timer = setTimeout(resolve, 200); })]); }
          finally { clearTimeout(timer); }
        },
      };
    },
  };
}
