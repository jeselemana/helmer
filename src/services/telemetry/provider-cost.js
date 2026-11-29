import { randomUUID } from "node:crypto";
import { paidApiOrigin } from "../security/paid-api-tests.js";

const started = new WeakMap();

function operation(context, type, stage) {
  if (context.isBackgroundJob || stage === "research_synthesis") return ["research", "run"];
  const route = context.route || "";
  if (stage === "capability_research" || stage === "artifact_specification") return ["capability", stage];
  if (route.startsWith("/api/strategy/")) return ["build", route.endsWith("/refine") ? "refine" :
    route.endsWith("/assess") ? "assess" : "generate"];
  if (route === "/api/planner/summarize" || route === "/api/planner/prioritize") return ["planner", route.split("/").at(-1)];
  if (route === "/api/ask") return ["ask", "answer"];
  if (stage === "assessment" || stage === "generation" || stage === "refinement" || type === "openai-decisions") {
    return ["build", stage === "routing" ? "route" : stage || "route"];
  }
  return ["diagnostic", "request"];
}

const log = event => console.info(JSON.stringify(event));

export function beginProviderCost(context, { params, type, kind, stage, attempt }, sink = log) {
  const [module, operationName] = operation(context, type, stage);
  const operationId = context.providerCostOperationId ||= randomUUID();
  const attemptId = randomUUID();
  const effort = String(params.reasoning?.effort ?? params.reasoning_effort ?? params.config?.thinkingConfig?.thinkingLevel ?? "").toLowerCase();
  const tags = {
    operationId, attemptId, origin: paidApiOrigin(), provider: kind, endpoint: type,
    model: typeof params.model === "string" && /^(gpt|gemini|claude)-[a-z0-9.-]{1,60}$/.test(params.model) ? params.model : "custom",
    effort: ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(effort) ? effort :
      type === "chat" && params.model === "gpt-6-luna" ? "medium" : null,
    module, operation: operationName, stage: stage || (type.includes("decisions") ? "routing" : operationName),
    attempt, retryCount: attempt - 1,
  };
  const emit = (event, details) => {
    try { sink({ event, timestamp: new Date().toISOString(), ...tags, ...details }); } catch { /* Metrics cannot change execution. */ }
  };
  started.set(context, { operationId, sink, milestones: started.get(context)?.milestones || new Set() });
  emit("ai_provider_dispatched");
  let first = false;
  return {
    firstEvent() {
      if (first) return;
      first = true;
      emit("ai_provider_first_event");
    },
    finish(status, usage, estimatedUsdMicros, estimatedWebSearchUsdMicros, observedSearchCalls) {
      emit("ai_provider_terminal", {
        status, usageStatus: usage ? "measured" : "unavailable",
        inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null,
        cachedInputTokens: usage?.cachedInputTokens ?? null, cacheWriteTokens: usage?.cacheWriteTokens ?? null,
        reasoningTokens: usage?.reasoningTokens ?? null,
        searchCalls: usage?.searchUsageKnown ? usage.searchCalls : null,
        webToolCalls: usage?.webToolCalls ?? (usage?.searchUsageKnown ? observedSearchCalls : null),
        unknownWebToolCalls: usage?.unknownWebToolCalls ?? null,
        observedWebToolCalls: observedSearchCalls, estimatedUsdMicros, estimatedWebSearchUsdMicros, costSource: "application_estimate",
      });
    },
  };
}

export function markProviderCostMilestone(context, milestone) {
  const metadata = started.get(context);
  if (!metadata || metadata.milestones.has(milestone)) return;
  metadata.milestones.add(milestone);
  try {
    metadata.sink({ event: milestone, timestamp: new Date().toISOString(), operationId: metadata.operationId, origin: paidApiOrigin() });
  } catch { /* Metrics cannot change execution. */ }
}

export function estimateProviderCostMicros(rates, usage) {
  if (!rates || !usage || ![usage.inputTokens, usage.outputTokens].every(Number.isSafeInteger)) return null;
  const { inputTokens, outputTokens, searchCalls = 0 } = usage;
  const reads = rates.cachedInput == null ? 0 : Math.min(inputTokens, usage.cachedInputTokens ?? 0);
  const writes = rates.cacheWrite30m == null ? 0 : Math.min(inputTokens - reads, usage.cacheWriteTokens ?? 0);
  // Provider output includes reasoning. Bill it exactly once.
  return Math.ceil((inputTokens - reads - writes) * rates.input + reads * (rates.cachedInput ?? 0) +
    writes * (rates.cacheWrite30m ?? 0) + outputTokens * rates.output + searchCalls * (rates.search ?? 0) * 1_000_000);
}
