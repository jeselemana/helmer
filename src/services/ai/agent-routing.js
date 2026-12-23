import { ASK_HELIUM_MODEL } from "./ask-helium.js";
import { SOL_RESPONSES_MODEL } from "./responses-config.js";

export const AGENT_HELIUM_MODEL = ASK_HELIUM_MODEL;
export const AGENT_SOL_MODEL = SOL_RESPONSES_MODEL;

export const AGENT_HELIUM_EFFORTS = Object.freeze(["minimal", "low", "medium", "high", "xhigh"]);
export const AGENT_SOL_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);

export const HELIUM_EFFORT_TO_VERTEX_LEVEL = Object.freeze({
  minimal: "MINIMAL",
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
  xhigh: "HIGH",
});

// Complexity & volume signals across az, en, tr, es, ru.
const TRIVIAL_READ_PATTERN = /^(?:salam|hello|hi|merhaba|hola|привет|qısa|briefly|kısaca|list|siyahı|göstər|show|listele|mostrar|покажи)\b/i;

const STRATEGIC_COMPLEX_PATTERN = /(?:hərtərəfli|tam\s+strateg|bazar\s+araşdırma|rəqib\s+analiz|maliyyə\s+model|büdcə\s+optimizasiya|çoxmərhələli|arxitektura|audit\s+hesabat|yol\s+xəritəs[iı]|senari\s+analiz|müqayisəli\s+təhlil|comprehensive|deep\s+research|market\s+research|competitor\s+analysis|financial\s+model|multi-?phase|multi-?step|roadmap|architecture\s+audit|scenario\s+analysis|risk\s+matrix|unit\s+economics|sensitivity|kapsamlı|pazar\s+araştırması|rakip\s+analizi|finansal\s+model|yol\s+haritası|denetim|investigaci[oó]n\s+profunda|an[aá]lisis\s+de\s+mercado|hoja\s+de\s+ruta|modelo\s+financiero|auditor[ií]a|глубокое\s+исследование|анализ\s+рынка|дорожная\s+карта|финансовая\s+модель|аудит)/i;

const EXTREME_DEPTH_PATTERN = /(?:bütün\s+detalları|maksimum\s+dərin|dərin\s+sintez|ziddiyyətli\s+dəlil|sistemli\s+yoxlama|optimallaşdır.*çoxmərhələ|formal\s+təhlil|exhaustive|maximum\s+depth|contradictory\s+evidence|deep\s+synthesis|systematic\s+verification|cross-?check\s+all|competing\s+hypothes|end-?to-?end\s+overhaul|tüm\s+ayrıntılar|sistematik\s+doğrulama|verificaci[oó]n\s+sistem[aá]tica|s[ií]ntesis\s+profunda|полный\s+разбор|максимальн\w+\s+глубин|противоречив\w+\s+данн)/i;

const MEDIUM_TASK_PATTERN = /(?:plan|prioritet|priorit|təhlil|analiz|review|gözdən\s+keçir|brief|yenilə|update|düzəlt|edit|redaktə|müqayisə|compare|xülasə|summar|təklif|recommend|tapşırıq|task|görev|tarea|задач|sırala|organiza|organize|planla|план)/i;

const MULTI_MODULE_PATTERN = /(?:(?:planner|tapşırıq|task|görev|tarea|задач).*(?:brief|strateg|build|araşdır|research|pazar|market))|(?:(?:brief|strateg|build|araşdır|research|pazar|market).*(?:planner|tapşırıq|task|görev|tarea|задач))|(?:(?:build|brief|strateg).*(?:araşdır|research|bazar|market|rəqib|competitor))/i;

const HELIUM_TO_SOL_EFFORT = Object.freeze({
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
});

const SOL_TO_HELIUM_EFFORT = Object.freeze({
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "xhigh",
});

const ELIGIBLE_FALLBACK_CODES = new Set([
  "AI_NOT_CONFIGURED",
  "AI_PROVIDER_UNAVAILABLE",
  "ASK_PROVIDER_UNAVAILABLE",
  "ASK_PROVIDER_TIMEOUT",
  "AI_TIMEOUT",
  "RATE_LIMITED",
  "AI_RATE_LIMITED",
  "AI_AUTH_ERROR",
  "AI_PROVIDER_CONFIG_ERROR",
  "AI_INVALID_OUTPUT",
  "AI_MODEL_UNAVAILABLE",
  "ASK_EMPTY_RESPONSE",
]);

const NON_FALLBACK_CODES = new Set([
  "AGENT_CANCELLED",
  "EXECUTION_REVOKED",
  "EXECUTION_LOCK_LOST",
  "EXECUTION_DISABLED",
  "AI_SAFETY_BLOCKED",
  "AI_CONTENT_BLOCKED",
  "DAILY_BUDGET_EXCEEDED",
  "BUDGET_CONFIGURATION_INVALID",
  "AUTH_REQUIRED",
  "VALIDATION_ERROR",
]);

/**
 * Determine Auto model & dynamic effort for an Agent turn.
 * Low and medium workloads default to Gemini 4 Helium (`gemini-helium`).
 * High-volume or complex multi-module/strategic workloads route to GPT-6.2 Sol (`gpt-6.2-sol`).
 */
export function resolveAgentAutoRoute({
  prompt = "",
  historyCount = 0,
  contextChars = 0,
  toolCount = 0,
  modulesInvolved = [],
  stage = "plan",
  hasMultiModuleIntent = false,
  isConnectorDiscoveryTurn = false,
} = {}) {
  const cleanPrompt = String(prompt || "").trim();
  const promptLen = cleanPrompt.length;
  const uniqueModules = new Set(Array.isArray(modulesInvolved) ? modulesInvolved.filter(Boolean) : []);
  const inferredMultiModule = Boolean(hasMultiModuleIntent || uniqueModules.size >= 2 || MULTI_MODULE_PATTERN.test(cleanPrompt));
  const strategicSignal = STRATEGIC_COMPLEX_PATTERN.test(cleanPrompt);
  const extremeDepth = EXTREME_DEPTH_PATTERN.test(cleanPrompt);
  const mediumSignal = MEDIUM_TASK_PATTERN.test(cleanPrompt);

  let complexityScore = 0;
  if (promptLen >= 1800) complexityScore += 4;
  else if (promptLen >= 900) complexityScore += 3;
  else if (promptLen >= 380) complexityScore += 2;
  else if (promptLen >= 120) complexityScore += 1;

  if (contextChars >= 16000) complexityScore += 4;
  else if (contextChars >= 6000) complexityScore += 3;
  else if (contextChars >= 2500) complexityScore += 1;

  if (historyCount >= 18) complexityScore += 3;
  else if (historyCount >= 12) complexityScore += 2;
  else if (historyCount >= 6) complexityScore += 1;

  if (toolCount >= 5) complexityScore += 2;
  else if (toolCount >= 3) complexityScore += 1;

  if (inferredMultiModule) complexityScore += 2;
  if (strategicSignal) complexityScore += 2;
  if (extremeDepth) complexityScore += 3;
  if (mediumSignal) complexityScore += 1;
  if (stage === "research") complexityScore += 2;
  if (stage === "synthesize" && toolCount >= 2) complexityScore += 1;

  // Keep intermediate connector discovery/tool-call turns on fast gemini-helium unless the task
  // itself is genuinely strategic, extreme-depth, multi-module, or exceeds 28K chars.
  const holdOnHeliumForDiscovery = Boolean(
    isConnectorDiscoveryTurn &&
    !extremeDepth &&
    !strategicSignal &&
    uniqueModules.size < 2 &&
    contextChars < 28000
  );

  const isHighVolumeOrComplex = !holdOnHeliumForDiscovery && Boolean(
    contextChars >= 6000 ||
    historyCount >= 12 ||
    uniqueModules.size >= 2 ||
    hasMultiModuleIntent ||
    extremeDepth ||
    (strategicSignal && (promptLen >= 220 || inferredMultiModule || stage === "research" || toolCount >= 2)) ||
    complexityScore >= 6
  );

  if (isHighVolumeOrComplex) {
    /** @type {"low" | "medium" | "high" | "xhigh" | "max"} */
    let effort = "medium";
    if (extremeDepth && (contextChars >= 12000 || complexityScore >= 10 || historyCount >= 16)) {
      effort = "max";
    } else if (extremeDepth || complexityScore >= 9 || (contextChars >= 14000 && strategicSignal)) {
      effort = "xhigh";
    } else if (complexityScore >= 7 || strategicSignal || stage === "research" || inferredMultiModule) {
      effort = "high";
    } else if (complexityScore <= 4 && !strategicSignal) {
      effort = "low";
    }

    return Object.freeze({
      mode: "auto",
      tier: "complex",
      model: AGENT_SOL_MODEL,
      provider: "openai",
      effort,
      vertexThinkingLevel: null,
      complexityScore,
      reason: extremeDepth
        ? "extreme_complexity"
        : contextChars >= 6000
          ? "high_volume_context"
          : inferredMultiModule
            ? "multi_module_workflow"
            : strategicSignal
              ? "complex_strategic_task"
              : "high_complexity_score",
    });
  }

  // Default: low and medium workload -> Gemini 4 Helium
  /** @type {"minimal" | "low" | "medium" | "high" | "xhigh"} */
  let effort = "low";
  if (complexityScore >= 5 || (strategicSignal && mediumSignal)) {
    effort = "xhigh";
  } else if (complexityScore >= 4 || strategicSignal || inferredMultiModule) {
    effort = "high";
  } else if (promptLen <= 32 && historyCount === 0 && contextChars === 0 && toolCount === 0 && TRIVIAL_READ_PATTERN.test(cleanPrompt)) {
    effort = "minimal";
  } else if (complexityScore >= 2 || mediumSignal || toolCount >= 1 || stage === "synthesize") {
    effort = "medium";
  } else if (promptLen <= 60 && historyCount <= 1 && contextChars === 0 && toolCount === 0 && !mediumSignal) {
    effort = "minimal";
  }

  return Object.freeze({
    mode: "auto",
    tier: "standard",
    model: AGENT_HELIUM_MODEL,
    provider: "google-vertex",
    effort,
    vertexThinkingLevel: HELIUM_EFFORT_TO_VERTEX_LEVEL[effort],
    complexityScore,
    reason: effort === "minimal"
      ? "light_direct_request"
      : effort === "low"
        ? "standard_low_request"
        : effort === "medium"
          ? "standard_medium_request"
          : effort === "high"
            ? "elevated_standard_request"
            : "peak_standard_request",
  });
}

export function resolveAgentFallbackRoute(primaryRoute) {
  if (!primaryRoute || primaryRoute.model === AGENT_HELIUM_MODEL) {
    const mappedEffort = HELIUM_TO_SOL_EFFORT[primaryRoute?.effort] || "medium";
    return Object.freeze({
      mode: "auto",
      tier: "complex",
      model: AGENT_SOL_MODEL,
      provider: "openai",
      effort: mappedEffort,
      vertexThinkingLevel: null,
      complexityScore: primaryRoute?.complexityScore ?? 0,
      reason: "fallback_from_helium",
      fallbackFromModel: AGENT_HELIUM_MODEL,
    });
  }
  const mappedEffort = SOL_TO_HELIUM_EFFORT[primaryRoute?.effort] || "high";
  return Object.freeze({
    mode: "auto",
    tier: "standard",
    model: AGENT_HELIUM_MODEL,
    provider: "google-vertex",
    effort: mappedEffort,
    vertexThinkingLevel: HELIUM_EFFORT_TO_VERTEX_LEVEL[mappedEffort],
    complexityScore: primaryRoute?.complexityScore ?? 0,
    reason: "fallback_from_sol",
    fallbackFromModel: AGENT_SOL_MODEL,
  });
}

export function isAgentFallbackEligibleError(error) {
  if (!error) return false;
  if (error.name === "AbortError") return false;
  const code = typeof error.code === "string" ? error.code : "";
  if (NON_FALLBACK_CODES.has(code)) return false;
  if (ELIGIBLE_FALLBACK_CODES.has(code)) return true;
  if (error.name === "APIConnectionTimeoutError" || error.name === "TimeoutError" || error.code === "ETIMEDOUT") return true;
  const status = Number(error.status);
  if (status === 429 || status === 502 || status === 503 || status === 504 || status === 500) return true;
  if (/could not load the default credentials|default credentials.*not found/i.test(String(error.message || ""))) return true;
  return false;
}
