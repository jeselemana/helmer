import "dotenv/config";
import { startPaidApiTest } from "../src/services/security/paid-api-tests.js";
import { createBuildOrchestrator } from "../src/services/ai/build-orchestrator.js";
import { buildBenchmarkResponsesRequest, createBuildDecisionRouter, parseBenchmarkResponsesRoute, validateBuildDecision } from "../src/services/ai/build-decision-router.js";
import { getOpenAIClient, getOpenAIBuildDecisionsClient } from "../src/services/ai/client.js";
import { assertResponsesComplete, responsesText } from "../src/services/ai/responses-output.js";
import { BUILD_DECISIONS_PRICING, RESPONSES_STANDARD_PRICING } from "../src/services/ai/responses-config.js";
import { generateStrategy, refineStrategy } from "../src/services/ai/strategy-service.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";
import { buildExecutionHoldout } from "./build-execution-holdout.js";

startPaidApiTest("benchmark");

const ownerId = "synthetic-build-execution-benchmark";
configureProviderPolicy(new AiPolicy({ env: { NODE_ENV: "development", AI_USER_DAILY_USD: "5", AI_PLATFORM_DAILY_USD: "5" } }));
const seed = {
  title: "Plan", summary: "A pilot for a new service.",
  context: { business: "IT training", objective: "Recruit learners", market: "Hypothetical city", targetAudience: "Teams" },
  sections: [
    { id: "pilot", title: "Pilot", summary: "Run a session", content: "Offer one session in March.", bullets: [] },
    { id: "scope", title: "Scope", summary: "Offer an introduction", content: "Cover three essential IT skills.", bullets: [] },
    { id: "survey", title: "Evaluation", summary: "Gather feedback", content: "Share a short survey after the session.", bullets: [] },
  ],
  priorities: [{ title: "Validate", description: "Confirm attendance", priority: "high" }],
  actionPlan: [{ phase: "Pilot", actions: ["Invite teams"], expectedOutcome: "Two attendees" }],
  kpis: [{ name: "Attendees", reason: "Demand", target: "Two" }],
  risks: [], assumptions: [], nextSteps: ["Prepare the invitation"],
};
const contains = (value, ...patterns) => patterns.every(pattern => pattern.test(JSON.stringify(value)));
const cases = [
  { id: "local-title", request: "Change only the strategy title from Plan to Launch Roadmap. Preserve all other fields exactly as supplied.",
    check: value => value.title === "Launch Roadmap" && Object.keys(seed).filter(key => key !== "title").every(key => JSON.stringify(seed[key]) === JSON.stringify(value[key])) },
  { id: "limited-rewrite", scope: { mode: "fields", fields: [{ field: "section", id: "pilot", key: "content" }] }, request: "Change the pilot section to include these three constraints: in April, Leah owns it, and the spending cap is EUR 950. Keep the project title.",
    check: value => value.title === seed.title && contains(value.sections, /April/i, /Leah/, /950/) },
  { id: "business-plan", brief: "Build a hypothetical six-month launch strategy for a local meal-kit business. The marketing budget is fixed at EUR 12,000. Cover positioning, paid and organic channels, pilot milestones and retention. Use the supplied assumptions only, and do not search the web.",
    check: value => value.kpis.length > 1 && contains(value, /\b12[,.\s]?000\b/, /retention/i, /pilot/i, /organic/i) },
  { id: "complex-architecture", brief: "Plan a multi-region ledger migration that preserves exactly-once account effects during partial deploys, stale replicas and asynchronous failover. Include a replay safety invariant, fencing for writes, rollback preconditions and measurable failure-injection tests. Use a hypothetical system with no web search.",
    check: value => contains(value.sections, /fenc/i, /roll\s?back/i, /replay/i) && contains(value, /fail(?:over|ure)/i, /stale/i) },
  { id: "live-source", scope: { mode: "fields", fields: [{ field: "section", id: "pilot", key: "content" }] }, request: "Search the web for IANA's official example domains page. In the pilot section add only its stated policy on using example domains. Cite the official IANA page.",
    check: value => value.orchestration.sources.some(source => new URL(source.url).hostname === "www.iana.org" || new URL(source.url).hostname === "iana.org") &&
      contains(value.sections, /example/i, /domain/i) },
];

const decisions = createBuildDecisionRouter({
  decide: (params, options) => getOpenAIBuildDecisionsClient().decide(params, options),
});

async function responsesNone(context, { signal }, recordUsage) {
  const started = performance.now();
  const response = await getOpenAIClient().responses.create(buildBenchmarkResponsesRequest(context), { signal, timeout: 25000, maxRetries: 0 });
  recordUsage(response.usage?.input_tokens_details);
  assertResponsesComplete(response);
  const raw = parseBenchmarkResponsesRoute(responsesText(response));
  return {
    ...validateBuildDecision({ profile: raw.execution_profile, search: raw.web_search === "SEARCH_REQUIRED" ? "required" : "off" }, context),
    routerSource: "responses_none", routingLatencyMs: performance.now() - started,
  };
}

function listCost(entry) {
  const prices = entry.model === "gpt-6-luna"
    ? { ...BUILD_DECISIONS_PRICING, output: entry.provider === "openai-decisions" ? 0 : 0.50 }
    : RESPONSES_STANDARD_PRICING[entry.model];
  const { inputTokens, outputTokens, cacheWriteTokens, cachedInputTokens, searchCalls } = entry;
  if (!prices || entry.estimated || ![cacheWriteTokens, cachedInputTokens].every(Number.isSafeInteger) ||
      cacheWriteTokens + cachedInputTokens > inputTokens) return null;
  return ((inputTokens - cachedInputTokens - cacheWriteTokens) * prices.input + cachedInputTokens * prices.cachedInput +
    cacheWriteTokens * prices.cacheWrite30m + outputTokens * prices.output) / 1_000_000 + searchCalls * prices.search;
}

async function benchmark(variant, entry) {
  const started = performance.now();
  const providerUsage = [];
  const telem = [];
  const signal = AbortSignal.timeout(180000);
  let responsesRouterTokens;
  const route = variant === "decisions" ? decisions :
    (context, options) => responsesNone(context, options, details => { responsesRouterTokens = details; });
  const orchestrate = createBuildOrchestrator({
    responses: getOpenAIClient, adaptiveRouter: route, adaptiveRoutingEnabled: () => variant !== "static_sol_medium",
    onStage: record => telem.push(record), logger: () => {},
  });
  const result = { variant, case: entry.id };
  try {
    const strategy = await executionContext.run({
      ownerId, signal,
      onProviderUsage: data => { providerUsage.push(data); },
    }, () => entry.request
      ? refineStrategy({ brief: "Plan a small pilot for an IT training service.", answers: [], action: "custom",
        request: entry.request, strategy: entry.seed || seed, language: "en", scope: entry.scope, webSearch: entry.webSearch }, ownerId, signal, "", undefined, undefined, orchestrate)
      : generateStrategy({ brief: entry.brief, language: "en", ownerId, signal }, orchestrate));
    result.accepted = entry.check(strategy);
    result.profile = `${strategy.orchestration.generatorModel}:${strategy.orchestration.thinkingLevel}`;
    result.grounded = strategy.orchestration.searchGrounded;
    if (entry.scopeIntact) result.scopeIntact = entry.scopeIntact(strategy);
  } catch (error) {
    result.error = error.code || error.name;
  }
  const usageEvent = telem.find(row => row.event === "execution_usage");
  const routeEvent = telem.find(row => row.event === "routing");
  const costs = providerUsage.map(entry => {
    const tokens = entry.model !== "gpt-6-luna" ? usageEvent?.tokens : null;
    return listCost(tokens ? { ...entry, cachedInputTokens: tokens.cached_input_tokens, cacheWriteTokens: tokens.cache_write_tokens }
      : entry.model === "gpt-6-luna" && responsesRouterTokens ? { ...entry, cachedInputTokens: responsesRouterTokens.cached_tokens, cacheWriteTokens: responsesRouterTokens.cache_write_tokens }
        : entry);
  });
  return {
    ...result,
    critical: Boolean(entry.critical),
    ...(entry.webSearch === false ? { searchAllowed: false } : {}),
    ...(entry.expectsSearch ? { expectedSearch: true } : {}),
    elapsedMs: Math.round(performance.now() - started),
    apiCallsWithUsage: providerUsage.length,
    fallback: routeEvent?.fallbackReason,
    searchCalls: usageEvent?.completedSearches ?? null,
    costUsd: costs.length && costs.every(Number.isFinite) ? costs.reduce((a, b) => a + b, 0) : null,
    executionUsd: usageEvent?.estimatedUsdMicros != null ? usageEvent.estimatedUsdMicros / 1_000_000 : null,
  };
}

const useHoldout = process.argv.includes("--holdout");
const variants = useHoldout ? ["static_sol_medium", "decisions"] : ["static_sol_medium", "decisions", "responses_none"];
const holdoutSeed = { ...seed, assumptions: ["The venue is available at no cost."] };
const evaluation = useHoldout ? buildExecutionHoldout(holdoutSeed).map(entry => ({ ...entry, seed: holdoutSeed })) : cases;
const tasks = evaluation.flatMap(entry => variants.map(variant => ({ entry, variant })));
if (useHoldout && tasks.length !== 60) throw new Error("Expected 30 holdout cases in both routing modes");
const results = [];
let cursor = 0;
async function runWorker() {
  while (cursor < tasks.length) {
    const index = cursor++;
    const { entry, variant } = tasks[index];
    results[index] = await benchmark(variant, entry);
  }
}
await Promise.all(Array.from({ length: 8 }, runWorker));
console.log(JSON.stringify(results, null, 2));
