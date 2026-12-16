import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { ASK_RESPONSES_MODEL, BUILD_ROUTER_MODEL } from "./responses-config.js";
import { isExpiredGroundedStrategyRecord, isGroundedAssistantMessage, isGroundedStrategyRecord, resolveGroundedStrategyProvenance, resolveGroundedStrategyTimestamp, MAX_GROUNDED_CHAT_RETENTION_MS, stripInternalStrategyMetadata } from "./grounded-chat-retention.js";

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
const MAX_SPLIT_CONTEXT_BYTES = 64_000;
const referenceSize = data => Buffer.byteLength(packReference(data));

function tokenizeQuery(query) {
  return [...new Set(String(query || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter(token => token.length >= 3))].slice(0, 64);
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

// The grounded Ask exception carries synthesized strategy text only. Inline
// source links are unnecessary for interpreting the user's saved result.
function removeReferenceLinks(value) {
  if (typeof value === "string") {
    return value.replace(/!?\[([^\]]*)\]\(https?:\/\/[^)]+\)/giu, "$1")
      .replace(/https?:\/\/[^\s<>"')\]]+/giu, "");
  }
  if (Array.isArray(value)) return value.map(removeReferenceLinks);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, removeReferenceLinks(entry)]));
  }
  return value;
}

export function serializeSplitStrategy(value, { query = "", maxChars = MAX_SPLIT_STRATEGY_CHARS, textOnly = false } = {}) {
  const normalized = normalizeStructuredStrategy(value);
  const full = textOnly ? removeReferenceLinks(normalized) : normalized;
  if (!full || !Object.keys(full).length) return { result: null, coverage: null };
  const sections = full.sections || [];
  const availableViews = [
    ...(sections.length || full.summary ? ["article", "faq"] : []),
    ...(full.actionPlan?.length || full.nextSteps?.length ? ["actionPlan"] : []),
  ];
  const coverage = {
    mode: "full", truncated: false, totalSections: sections.length,
    includedFullSections: sections.length, availableViews,
  };
  if (referenceSize(full) <= maxChars && !sections.some(section => section.omittedBodyForContextBudget)) {
    return { result: full, coverage };
  }

  // Rank intact entries across all fields. Keep a section index and give query
  // matches precedence over the default overview, even in very large results.
  const tokens = tokenizeQuery(query);
  const result = {};
  const included = new Map();
  const selectedSections = new Map();
  const fits = next => referenceSize(next) <= maxChars;
  if (full.title && fits({ title: full.title })) result.title = full.title;
  const indexes = sections.map(({ id, title }) => ({ id, title, omittedBodyForContextBudget: true }));
  if (indexes.length && fits({ ...result, sections: indexes })) {
    indexes.forEach((section, index) => selectedSections.set(index, section));
    result.sections = indexes;
  }

  const candidates = Object.entries(full).flatMap(([field, value]) => {
    if (field === "title") return [];
    return (Array.isArray(value) ? value : [value]).map((entry, index) => ({
      field, entry, index, score: scoreTextRelevance(packReference(entry), tokens) +
        (field === "sections" ? 2 * scoreTextRelevance(entry.title, tokens) : 0),
    }));
  }).sort((a, b) => b.score - a.score ||
    Number(["summary", "context"].includes(b.field)) - Number(["summary", "context"].includes(a.field)));
  const fullSections = new Set();
  for (const { field, entry, index } of candidates) {
    if (field === "sections") {
      const ordered = body => [...new Map([...selectedSections, [index, body]])]
        .sort(([a], [b]) => a - b).map(([, section]) => section);
      const excerpt = indexes[index];
      let body = entry;
      if (entry.omittedBodyForContextBudget || !fits({ ...result, sections: ordered(entry) })) {
        body = entry.summary ? { ...excerpt, summary: entry.summary } : excerpt;
        // A single oversized section can contain the only relevant number or recommendation.
        // Recover original sentences and bullets independently of the section's size.
        const snippets = [...new Set([...(entry.bullets || []), ...entry.content.split(/\n+|(?<=[.!?])\s+/u)])]
          .map(text => text.trim()).filter(Boolean)
          .map(text => ({ text, score: scoreTextRelevance(text, tokens), numeric: /\p{N}/u.test(text) }))
          .sort((a, b) => b.score - a.score || Number(b.numeric) - Number(a.numeric));
        const excerpts = [];
        for (const { text } of snippets) {
          if (referenceSize(text) > 2000) continue;
          const nextBody = { ...excerpt, contentExcerpts: [...excerpts, text] };
          if (!fits({ ...result, sections: ordered(nextBody) })) continue;
          excerpts.push(text);
          body = nextBody;
          if (excerpts.length === 3) break;
        }
        if (excerpts.length && entry.summary) {
          const withSummary = { ...body, summary: entry.summary };
          if (fits({ ...result, sections: ordered(withSummary) })) body = withSummary;
        }
      }
      const next = ordered(body);
      if (fits({ ...result, sections: next })) {
        selectedSections.set(index, body);
        result.sections = next;
        if (body === entry) fullSections.add(index);
      }
    } else if (Array.isArray(full[field])) {
      const selected = [...(included.get(field) || []), { index, entry }].sort((a, b) => a.index - b.index);
      const next = selected.map(item => item.entry);
      if (fits({ ...result, [field]: next })) {
        included.set(field, selected);
        result[field] = next;
      }
    } else if (fits({ ...result, [field]: entry })) result[field] = entry;
  }

  const omittedEntries = Object.fromEntries(Object.entries(full).flatMap(([field, value]) => {
    if (field === "sections") return [];
    const count = Array.isArray(value) ? value.length - (result[field]?.length || 0) : Number(!(field in result));
    return count ? [[field, count]] : [];
  }));
  return {
    result: Object.keys(result).length ? result : null,
    coverage: {
      ...coverage, mode: "retrieved", truncated: true, reason: "context_budget",
      includedFullSections: fullSections.size,
      summarizedSectionIds: sections.filter((_, index) => !fullSections.has(index)).map(section => section.id),
      omittedEntries,
    },
  };
}

function clarificationExcerpt(answers) {
  return list(answers, 10).map(entry => ({
    questionId: clip(entry?.questionId, 80), question: clip(entry?.question, 3000), answer: clip(entry?.answer, 1500),
  }));
}

async function buildReference(result, lifecycle, query, loadVersion, groundedAt) {
  const { build, saved, origin } = result;
  const assessment = build?.assessment || origin?.assessment;
  const grounded = isRestrictedBuild(result);
  const versions = saved?.versions || [...(build?.versions || []), ...(build?.currentVersion ? [{
    ...build.currentVersion, data: build.result,
  }] : [])];
  const currentVersion = versions.find(version => saved?.currentVersionId && version.id === saved.currentVersionId) || versions.at(-1);
  const unquotedQuery = String(query).replace(/^\s*>[^\n]*|```[\s\S]*?(?:```|$)/gm, "");
  const requestedNumbers = [...new Set([...unquotedQuery.matchAll(
    /(?:\bversion\s*#?\s*(\d{1,3})|\b(\d{1,3})[.-]?(?:ci|cı|cu|cü)?\s+versiya\b|\bversiya\s*(\d{1,3}))/giu,
  )].map(match => Number(match.slice(1).find(Boolean))).filter(Boolean))].slice(0, 2);
  const requestedNumber = requestedNumbers[0];
  const requestedVersion = versions.find(version => version.versionNumber === requestedNumber);
  const comparisonNumber = requestedNumbers[1];
  const comparisonVersion = versions.find(version => version.versionNumber === comparisonNumber);
  const [requestedData, comparisonData] = grounded ? [] : await Promise.all([
    loadVersion(requestedVersion), loadVersion(comparisonVersion),
  ]);
  const currentStrategy = saved?.strategy ?? build?.result ?? null;
  const rawStrategy = requestedData ?? currentStrategy;
  const data = {
    ...lifecycle,
    request: {
      source: "build_request",
      initialTask: clip(saved?.brief || build?.brief, 8000),
      clarifications: saved ? clarificationExcerpt(saved.clarification?.answers || saved.answers) : build?.answers,
      assumptions: grounded ? undefined : saved?.clarification?.assumptions || build?.assumptions || origin?.assumptions,
      refinement: grounded ? undefined : build?.refinement,
    },
    assessment: !grounded && assessment ? { source: "validated_assessment", ...assessment } : undefined,
    output: {
      source: "validated_build_output",
      completeness: {
        buildStatus: lifecycle.status,
        isComplete: Boolean(currentStrategy || grounded && lifecycle.status === "completed"),
        updateInProgress: ["assessing", "generating", "refining", ...BUILD_PHASES].includes(lifecycle.status),
        isSaved: Boolean(saved),
        coverage: grounded && !groundedAt ? { mode: "omitted_by_policy", reason: "grounded_strategy_isolation" } : null,
      },
      ...(grounded ? {} : {
        currentVersion: currentVersion?.versionNumber ?? (currentStrategy ? 1 : null),
        resultVersion: requestedData ? requestedVersion.versionNumber : (currentVersion?.versionNumber ?? (currentStrategy ? 1 : null)),
        ...(requestedNumber ? { requestedVersion: requestedNumber, requestedVersionAvailable: Boolean(requestedData) } : {}),
        ...(comparisonNumber ? { comparison: { version: comparisonNumber, available: Boolean(comparisonData) } } : {}),
        versions: versions.slice(-3).map(version => ({
          version: version.versionNumber, title: clip(version.data?.title || version.title, 300),
          summary: clip(version.data?.summary || version.summary, 500), changeRequest: clip(version.changeRequest, 2000),
        })),
        result: null,
      }),
    },
  };
  // Reserve space for the current output. Oversized, valid request fields are
  // included whole when possible and every omission is signaled in the JSON.
  const omitted = [];
  const queryTokens = tokenizeQuery(query);
  const rankedAnswers = (data.request.clarifications || []).map((entry, index) => ({
    index, score: scoreTextRelevance(packReference(entry), queryTokens),
  })).sort((a, b) => a.score - b.score || a.index - b.index);
  while (referenceSize(data) > 28_000) {
    if (data.output.versions?.length) { data.output.versions.shift(); omitted.push("version_details"); }
    else if (data.assessment) { delete data.assessment; omitted.push("assessment"); }
    else if (data.request.assumptions?.length) { delete data.request.assumptions; omitted.push("assumptions"); }
    else if (rankedAnswers.length) {
      const { index } = rankedAnswers.shift();
      data.request.clarifications[index] = null;
      omitted.push("clarification_answers");
    } else if (data.request.refinement) { delete data.request.refinement; omitted.push("refinement"); }
    else if (data.request.initialTask) {
      data.request.initialTask = Array.from(data.request.initialTask).slice(0, Math.floor(data.request.initialTask.length / 2)).join("");
      omitted.push("brief_tail");
    } else break;
  }
  if (omitted.length) {
    data.request.clarifications = data.request.clarifications?.filter(Boolean);
    data.request.omittedForContextBudget = [...new Set(omitted)];
  }
  if ((!grounded || groundedAt) && rawStrategy) {
    const resultBudget = Math.min(MAX_SPLIT_STRATEGY_CHARS, MAX_SPLIT_CONTEXT_BYTES - referenceSize(data) - 5000);
    const comparisonBudget = comparisonData ? Math.floor(resultBudget / 2) : 0;
    const serialized = serializeSplitStrategy(rawStrategy, {
      query: unquotedQuery, maxChars: resultBudget - comparisonBudget, textOnly: Boolean(groundedAt),
    });
    if (groundedAt && serialized.result) data.output.groundedBuildReferenceAt = new Date(groundedAt).toISOString();
    if (comparisonBudget) Object.assign(data.output.comparison, serializeSplitStrategy(comparisonData, {
      query: unquotedQuery, maxChars: comparisonBudget,
    }));
    data.output.result = serialized.result;
    const earlierCoverage = !saved && !requestedData && build?.resultCoverage;
    data.output.completeness.coverage = earlierCoverage?.truncated
      ? { ...serialized.coverage, mode: "retrieved", truncated: true, reason: "previous_snapshot_budget" }
      : serialized.coverage;
  }
  return packReference(data);
}

function isRestrictedBuild({ build, saved, provenanceGrounded }) {
  return Boolean(build?.grounded || isGroundedStrategyRecord(saved) || provenanceGrounded);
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

export function createSplitView({ enabled = false, redis = null, pubsubHub = null, chats = undefined, strategies = undefined, recoverGeneration = undefined, now = Date.now, requireRedis = false, linkedGroundedAsk = false } = {}) {
  const local = new Map();
  const monitors = new Map();
  const activeHubUnsubscribes = new Set();
  const activeFallbackSubs = new Set();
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
  const buildKey = (req, buildId) => key("build", req, buildId);
  const versionKey = (req, buildId, versionId) => key("version", req, buildId, versionId);
  const readVersion = async (req, buildId, version) =>
    version?.data ?? (version?.checkpointId ? await read(versionKey(req, buildId, version.checkpointId)) : null);
  const legacyBuildKey = (req, workspaceId, buildId) => key("build", req, workspaceId, buildId);
  const readBuild = async (req, workspaceId, buildId) =>
    await read(buildKey(req, buildId)) ?? await read(legacyBuildKey(req, workspaceId, buildId));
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
  async function active(req, ref, expectedChatId, { skipAuthCheck = false, includeContext = true, includeOrigin = false } = {}) {
    assertIdentity(req);
    const id = linkKey(req, ref.workspaceId);
    for (let attempt = 0; attempt < 5; attempt++) {
      const link = await read(id);
      if (!link || link.closed || link.linkId !== ref.linkId || (expectedChatId !== undefined && link.chatId !== expectedChatId)) throw missing();
      const observed = await readBuild(req, ref.workspaceId, link.buildId);
      const resources = await ownedResources(req, link, observed);
      let build = observed;
      if (includeContext && recoverGeneration && !resources.saved &&
          (!observed || observed.operation === "generating" && !observed.finishedAt)) {
        const execution = await recoverGeneration(req.ownerId, link.buildId);
        const strategy = execution.result?.tracked?.result;
        const completed = strategy && !isExpiredGroundedStrategyRecord(strategy);
        if (completed || !observed && execution.running) {
          const request = execution.result?.buildRequest;
          const provenance = completed && typeof strategies.resolveProvenance === "function"
            ? await strategies.resolveProvenance(req.ownerId, { clientSaveId: link.buildId, strategy }, []) : null;
          if (provenance?.expired) throw missing();
          const timestamp = now();
          const version = observed?.version ?? 0;
          build = {
            ...observed, version, updatedAt: timestamp, operation: "generating",
            events: [...(observed?.events || []), { version, stage: completed ? "completed" : "generating", at: timestamp }],
            ...(completed && observed ? { finishedAt: timestamp } : {}),
            brief: observed?.brief || request?.brief, answers: observed?.answers || clarificationExcerpt(request?.answers),
            assumptions: observed?.assumptions || request?.assumptions,
            result: completed ? strategy : null,
            grounded: completed && Boolean(provenance?.grounded || isGroundedStrategyRecord(strategy)),
          };
        }
      }
      if (!skipAuthCheck) await req.securityContext?.assertAuthorized?.();
      const [latest, latestBuild] = await Promise.all([read(id), readBuild(req, ref.workspaceId, link.buildId)]);
      if (!latest || latest.closed || latest.linkId !== ref.linkId) throw missing();
      if (latest.sequence !== link.sequence) continue;
      if (latestBuild?.revision !== observed?.revision || latestBuild?.version !== observed?.version) continue;
      const originId = resources.saved?.clientSaveId;
      const origin = includeOrigin && uuid.safeParse(originId).success && originId !== link.buildId
        ? await readBuild(req, ref.workspaceId, originId) : null;
      if (origin) {
        const currentLink = await read(id);
        if (currentLink?.linkId !== link.linkId || currentLink.closed) throw missing();
        if (currentLink.sequence !== link.sequence) continue;
      }
      const provenanceGrounded = Boolean(resources.saved && resolveGroundedStrategyProvenance(req.ownerId, resources.saved)?.grounded);
      return { link, build, origin, ...resources, provenanceGrounded };
    }
    throw unavailable();
  }
  function groundedAskDate(result) {
    if (!linkedGroundedAsk || !isRestrictedBuild(result)) return null;
    const { saved, build } = result;
    const strategy = saved?.strategy ?? build?.result;
    if (!strategy || (saved && isExpiredGroundedStrategyRecord(saved, now()))) return null;
    const at = saved ? resolveGroundedStrategyTimestamp(saved)
      : resolveGroundedStrategyTimestamp(strategy) ?? build?.groundedAt;
    return Number.isFinite(at) && at > 0 && at <= now() && now() - at < MAX_GROUNDED_CHAT_RETENTION_MS ? at : null;
  }
  function view(result) {
    const { link, build, saved } = result;
    const recent = build && now() - build.updatedAt <= ACTIVE_WINDOW_MS;
    const stage = build?.events.at(-1)?.stage || (saved ? "completed" : "draft");
    const status = !recent && ["assessing", "generating", "refining", ...BUILD_PHASES].includes(stage) ? "unknown" : stage;
    const startedAt = build?.startedAt ?? null;
    const hasContext = Boolean(saved?.brief || saved?.strategy || build?.brief || build?.result || build?.assessment);
    const context = isRestrictedBuild(result) && !groundedAskDate(result) ? "restricted" : hasContext ? "ready" : status === "draft" ? "pending" : "missing";
    return {
      source: "build_lifecycle", buildId: link.buildId, executionId: build?.executionId ?? null,
      version: build?.version ?? 0, operation: build?.operation ?? null,
      savedId: saved?.id ?? null, savedRevision: saved?.updatedAt ?? null, context,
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
    const ids = [linkKey(req, link.workspaceId), buildKey(req, link.buildId), legacyBuildKey(req, link.workspaceId, link.buildId)];
    if (!redis) {
      ids.forEach(id => signals.on(id, wake));
      return () => ids.forEach(id => signals.off(id, wake));
    }
    if (pubsubHub?.isSupported?.()) {
      const channels = ids.map(id => CHANNEL + id);
      const unsub = await pubsubHub.subscribe(channels, wake);
      activeHubUnsubscribes.add(unsub);
      return () => {
        activeHubUnsubscribes.delete(unsub);
        unsub();
      };
    }
    const sub = redis.duplicate({ socket: { connectTimeout: 5000, reconnectStrategy: false } });
    activeFallbackSubs.add(sub);
    const close = () => {
      activeFallbackSubs.delete(sub);
      if (sub.isOpen) sub.destroy();
    };
    sub.on("error", (err) => failed?.(err));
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
      const build = await readBuild(req, link.workspaceId, link.buildId);
      if (link.savedId && build?.savedId && link.savedId !== build.savedId) throw missing();
      await ownedResources(req, link, build);
      await req.securityContext?.assertAuthorized?.();
      const stored = await change(linkKey(req, link.workspaceId), current => {
        if (current && current.sequence >= link.sequence) return;
        if (current?.linkId === link.linkId && (current.closed || current.buildId !== link.buildId ||
            current.chatId !== link.chatId || current.savedId && current.savedId !== link.savedId)) return;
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
      await active(req, ref, chatId, { ...options, includeContext: false });
      return true;
    },
    async forAsk(req, ref, chatId, { query = "", allowGroundedResult = false } = {}) {
      const result = await active(req, ref, chatId, { includeOrigin: true });
      const groundedAt = allowGroundedResult ? groundedAskDate(result) : null;
      const lifecycle = view(result);
      if (isRestrictedBuild(result) && !groundedAt) lifecycle.context = "restricted";
      return buildReference(result, lifecycle, query, version => readVersion(req, result.link.buildId, version), groundedAt);
    },
    async restore(req, ref) {
      const result = await active(req, ref);
      const { build, saved, link } = result;
      const snapshot = view(result);
      if (saved || !build) return { snapshot, build: null };
      const previous = await Promise.all((build.versions || []).map(async version => {
        const data = await readVersion(req, link.buildId, version);
        return data ? { versionNumber: version.versionNumber, changeRequest: version.changeRequest, createdAt: version.createdAt, data } : null;
      }));
      await req.securityContext?.assertAuthorized?.();
      const latest = await read(linkKey(req, link.workspaceId));
      if (latest?.linkId !== link.linkId || latest.closed || latest.sequence !== link.sequence) throw missing();
      const versions = previous.filter(Boolean);
      const current = build.currentVersion;
      if (current && build.result) versions.push({
        versionNumber: current.versionNumber, changeRequest: current.changeRequest, createdAt: current.createdAt, data: build.result,
      });
      return {
        snapshot,
        build: {
          brief: build.brief, answers: build.answers, assumptions: build.assumptions,
          assessment: build.assessment, round: build.round,
          strategy: build.displayResult ?? (build.resultCoverage?.truncated ? null : build.result),
          versions,
        },
      };
    },
    acquireMonitor,
    subscribe,
    shutdown() {
      for (const unsub of [...activeHubUnsubscribes]) {
        try { unsub(); } catch {}
      }
      activeHubUnsubscribes.clear();
      for (const sub of [...activeFallbackSubs]) {
        try { if (sub.isOpen) sub.destroy(); } catch {}
      }
      activeFallbackSubs.clear();
    },
    observe(req, operation, payload, signal, savedId = null) {
      const identity = splitReferenceSchema.safeParse({
        workspaceId: req.get("X-Helmer-Workspace-Id"), linkId: req.get("X-Helmer-Build-Id"),
      });
      if (!enabled || !identity.success || !req.user || !req.auth?.sessionId || req.ownerId !== req.user.id) return null;
      const { workspaceId, linkId: buildId } = identity.data;
      const linkOptOut = req.get("X-Helmer-Split-Linked") === "false";
      const id = buildKey(req, buildId);
      const executionId = randomUUID();
      const startedAt = now();
      let queue = Promise.resolve();
      let lastStage;
      let contextUsed = false;
      const stage = (name, final = null) => {
        if (lastStage === name) return;
        lastStage = name;
        queue = queue.then(async () => {
          if (final?.result && operation === "refining") {
            const current = await read(id);
            if (current?.executionId !== executionId || current.finishedAt) return;
            if (current.currentVersion?.checkpointId && current.result) {
              // Archive the previous revision before publishing the replacement.
              await change(versionKey(req, buildId, current.currentVersion.checkpointId), () => current.result);
            }
          }
          return change(id, current => {
            if (name === operation) {
              if (current && current.startedAt > startedAt) return;
            } else if (current?.executionId !== executionId || current.finishedAt) return;
            const sameRun = current?.executionId === executionId;
            const version = (current?.version || 0) + 1;
            const timestamp = now();
            const base = sameRun ? current : {
              executionId, operation, startedAt, savedId: savedId || current?.savedId || null,
              brief: clip(payload.brief, 8000) || current?.brief || "",
              answers: Array.isArray(payload.answers) ? clarificationExcerpt(payload.answers) : current?.answers,
              assumptions: Array.isArray(payload.assumptions) ? payload.assumptions : current?.assumptions,
              round: payload.round ?? current?.round,
              assessment: !payload.brief || payload.brief === current?.brief ? current?.assessment : undefined,
              ...(operation === "refining" ? {
                refinement: { action: payload.action, request: payload.request, scope: payload.scope },
                result: current?.result,
                resultCoverage: current?.resultCoverage,
                grounded: Boolean(current?.grounded || isGroundedStrategyRecord(payload.strategy)),
                groundedAt: current?.groundedAt,
                displayResult: current?.displayResult, versions: current?.versions, currentVersion: current?.currentVersion,
              } : {}),
              events: [],
            };
            return {
              ...base, version, revision: executionId, updatedAt: timestamp,
              events: [...base.events.slice(-15), { version, stage: name, at: timestamp }],
              ...(final ? {
                ...final, finishedAt: timestamp,
                ...(final.grounded !== undefined ? {
                  grounded: Boolean(base.grounded || final.grounded),
                  groundedAt: base.groundedAt ?? (final.grounded && operation === "generating" ? timestamp : undefined),
                } : {}),
                ...(final.result ? {
                  versions: base.currentVersion && base.result
                    ? [...(base.versions || []).slice(-98), base.currentVersion]
                    : (base.versions || []).slice(-99),
                  currentVersion: {
                    checkpointId: executionId, title: clip(final.result.title, 300), summary: clip(final.result.summary, 500),
                    versionNumber: (base.currentVersion?.versionNumber || (base.versions || []).at(-1)?.versionNumber || 0) + 1,
                    changeRequest: base.refinement?.request || base.refinement?.action || "",
                    createdAt: new Date(timestamp).toISOString(),
                  },
                } : {}),
              } : {}),
            };
          });
        }).catch(() => {});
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
            const { chat } = await active(req, link, undefined, { includeContext: false });
            signal?.throwIfAborted();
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
        finish(result, committedId = savedId, { forceGrounded = false } = {}) {
          if (operation === "assessing") {
            stage(result.status === "needs_clarification" ? "clarification_required" : result.status === "ready" ? "assessment_ready" : "assessment_incomplete", {
              assessment: { understanding: result.understanding, questions: result.questions, assumptions: result.assumptions },
            });
          } else {
            const grounded = forceGrounded || isGroundedStrategyRecord(result) || isGroundedStrategyRecord(payload.strategy);
            stage("completed", {
              ...(committedId ? { savedId: committedId } : {}),
              grounded,
              // Preserve the validated Build result for the renderer. Build-to-Ask
              // retrieval applies its allowlist and grounding policy per request.
              result: committedId ? null : result,
              resultCoverage: null,
              displayResult: null,
              ...(committedId ? { versions: [], currentVersion: null } : {}),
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
