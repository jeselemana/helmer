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

const VALID_STAGES = new Set(["plan", "route", "discovery", "connector_read", "research", "synthesize"]);
const LOW_CAPPED_STAGES = new Set(["plan", "route", "discovery", "research"]);

// Trivial direct greetings, single-fact status/format/translate requests, and simple list reads (AZ, EN, TR + ES, RU).
const TRIVIAL_DIRECT_PATTERN = /^(?:salam|hello|hi|hey|merhaba|selam|hola|привет|necəsən|how\s+are\s+you|nasılsın|list\s+tasks|show\s+tasks|tapşırıqları\s+göstər|tapşırıqları\s+siyahıla|görevleri\s+listele|görevleri\s+göster|listar\s+tareas|покажи\s+задачи|status|vəziyyət|durum|qısa|briefly|kısaca|tərcümə|translate|çevir|formatla|format|bəli|xeyr|yes|no|evet|hayır|təşəkkür|thanks|thank\s+you|teşekkür)\b/i;

// Simple single-source read/explain/summarize intent (must NOT escalate on length or generic keywords).
const SIMPLE_READ_SUMMARY_PATTERN = /(?:(?:fayl|file|dosya|repo|pr|pull\s*request|issue|commit|brief|sənəd|document|belge|mətn|text|metin|index\.[a-z]+|README|\.[a-z]{1,4}\b).*(?:oxu|izah\s+et|xülasə|göstər|read|explain|summari[sz]e|summary|show|oku|açıkla|özetle|göster))|(?:(?:oxu|izah\s+et|xülasə|read|explain|summari[sz]e|summary|oku|açıkla|özetle).*(?:fayl|file|dosya|repo|pr|pull\s*request|issue|commit|brief|sənəd|document|belge|mətn|text|metin|index\.[a-z]+|README|\.[a-z]{1,4}\b))|^(?:xülasə\s+et|xülasə|summari[sz]e|summary|özetle|özet|izah\s+et|explain|açıkla)\b/i;

// Explicit multi-source comparison, contradiction reconciliation, or constrained prioritization (MEDIUM).
// Balanced across AZ, EN, TR (with ES/RU coverage).
const MULTI_SOURCE_COMPARE_PATTERN = /(?:(?:çox\s+mənbə|bir\s+neçə\s+mənbə|müxtəlif\s+mənbə|multiple\s+sources?|multi-?source|several\s+sources?|birden\s+fazla\s+kaynak|çoklu\s+kaynak|múltiples\s+fuentes|нескольк\w+\s+источник).*(?:müqayisə|uzlaşdır|yoxla|compare|cross-?check|reconcile|karşılaştır|uzlaştır|çapraz|comparar|сопостав))|(?:(?:ziddiyyət|uyğunsuzluq|conflicting|contradictory|inconsistent|çelişkili|tutarsız|contradictorio|противоречив).*(?:fakt|məlumat|mənbə|məsələ|fact|data|source|claim|bilgi|kaynak|veri|dato|факт))|(?:(?:müqayisə|compare|karşılaştır|cross-?check|çapraz\s+yoxla|çarpaz\s+yoxla|çapraz\s+kontrol).*(?:mənbə|source|kaynak|variant|option|seçenek|təklif|sənəd|document|belge|fayl|file|dosya|brief))|(?:(?:prioritetləşdir|prioriti[sz]e|önceliklendir).*(?:büdcə|budget|bütçe|vaxt|deadline|müddət|süre|məhdudiyyət|constraint|kısıt|resurs|resource|kaynak|kriter|criteria|şərt))|(?:(?:büdcə|budget|bütçe|məhdudiyyət|constraint|kısıt|resurs|resource|kaynak).*(?:prioritetləşdir|prioriti[sz]e|önceliklendir))/i;

// Deep synthesis signals (eligible for HIGH ONLY during final synthesize stage).
// Balanced across AZ, EN, TR (with ES/RU coverage).
const DEEP_SYNTHESIS_PATTERN = /(?:(?:trade-?\s*off|kompromis|ödünleşim|çoxdəyişənli|multi-?variable|çok\s+değişkenli|dengelenme|strateji\s+seçim|strategic\s+trade-?\s*off|stratejik\s+(?:ödünleşim|denge|tercih))|(?:(?:rəqib|competitor|rakip).*(?:qiymət|pric|fiyat|bazar|market|pazar|mövqelən|position|konumlan))|(?:(?:bazar|market|pazar).*(?:rəqib|competitor|rakip).*(?:qiymət|pric|fiyat|strateg|mövqelən|position|konumlan))|(?:market\s+research.*competitor|comprehensive\s+market\s+research|hərtərəfli\s+bazar\s+araşdırmas[ıi]|kapsamlı\s+pazar\s+araştırması|bazar\s+araşdırma.*(?:rəqib|qiymət|strateg)|pazar\s+araştırması.*(?:rakip|fiyat|stratej))|(?:kök\s+səbəb|root-?\s*cause|kök\s+neden)|(?:arxitektura\s+dizayn|architecture\s+design|system\s+architecture|sistem\s+arxitekturas[ıi]|mimari\s+tasarım|sistem\s+mimarisi|race\s+condition|deadlock)|(?:səbəb-?\s*nəticə|deep\s+causal|derin\s+nedensellik|çoxmənbəli\s+dərin|çok\s+kaynaklı\s+derin|deep\s+synthesis|dərin\s+sintez|derin\s+sentez)|(?:financial\s+model|maliyyə\s+model|finansal\s+model|modelo\s+financiero|финансовая\s+модель)|(?:scenario\s+analysis|senari\s+analiz|senaryo\s+analizi|risk\s+matrix|unit\s+economics|sensitivity\s+analysis|həssaslıq\s+təhlil|duyarlılık\s+analizi)|(?:contradictory\s+evidence|ziddiyyətli\s+dəlil|çelişkili\s+kanıt|systematic\s+verification|sistemli\s+yoxlama|sistematik\s+doğrulama|verificaci[oó]n\s+sistem[aá]tica|s[ií]ntesis\s+profunda|полный\s+разбор|противоречив\w+\s+данн))/i;

const EXTREME_DEPTH_PATTERN = /(?:bütün\s+detalları|maksimum\s+dərin|dərin\s+sintez|ziddiyyətli\s+dəlil|sistemli\s+yoxlama|optimallaşdır.*çoxmərhələ|formal\s+təhlil|exhaustive|maximum\s+depth|contradictory\s+evidence|deep\s+synthesis|systematic\s+verification|cross-?check\s+all|competing\s+hypothes|end-?to-?end\s+overhaul|tüm\s+ayrıntılar|sistematik\s+doğrulama|derin\s+sentez|çelişkili\s+kanıt|verificaci[oó]n\s+sistem[aá]tica|s[ií]ntesis\s+profunda|полный\s+разбор|максимальн\w+\s+глубин|противоречив\w+\s+данн)/i;

const MULTI_MODULE_PATTERN = /(?:(?:planner|tapşırıq|task|görev|tarea|задач).*(?:brief|strateg|build|araşdır|research|pazar|market))|(?:(?:brief|strateg|build|araşdır|research|pazar|market).*(?:planner|tapşırıq|task|görev|tarea|задач))|(?:(?:build|brief|strateg).*(?:araşdır|research|bazar|market|rəqib|competitor))/i;

const HELIUM_TO_SOL_EFFORT = Object.freeze({
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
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

function normalizeStage({ stage = "plan", isConnectorDiscoveryTurn = false, isConnectorReadTurn = false } = {}) {
  if (isConnectorDiscoveryTurn) return "discovery";
  if (isConnectorReadTurn) return "connector_read";
  const candidate = typeof stage === "string" ? stage.trim().toLowerCase() : "plan";
  return VALID_STAGES.has(candidate) ? candidate : "plan";
}

/**
 * Determine Auto model & dynamic thinking effort for an Agent turn.
 * Strictly stage + intent + task-structure driven:
 * - NEVER escalates based on prompt length, contextChars, historyCount, or token count.
 * - NEVER escalates on standalone generic keywords ("plan", "analiz", "təhlil", "brief", "review", "task").
 * - `plan` / `route` / `discovery` / `research` are capped at LOW (MINIMAL for trivial direct requests).
 * - `connector_read` is LOW (MEDIUM only when cross-checking multiple sources).
 * - `HIGH` is allowed ONLY on `synthesize` for explicit multi-variable strategic trade-offs,
 *   competitor+pricing+market synthesis, complex root-cause debugging/architecture, or deep causal analysis.
 */
export function resolveAgentAutoRoute({
  prompt = "",
  historyCount: _historyCount = 0,
  contextChars: _contextChars = 0,
  toolCount = 0,
  modulesInvolved = [],
  stage = "plan",
  hasMultiModuleIntent = false,
  isConnectorDiscoveryTurn = false,
  isConnectorReadTurn = false,
  hasMultiSourceData = false,
} = {}) {
  const cleanPrompt = String(prompt || "").trim();
  const safeToolCount = Number.isInteger(toolCount) && toolCount > 0 ? toolCount : 0;
  const uniqueModules = new Set(Array.isArray(modulesInvolved) ? modulesInvolved.filter(Boolean) : []);
  const effectiveStage = normalizeStage({ stage, isConnectorDiscoveryTurn, isConnectorReadTurn });

  const inferredMultiModule = Boolean(
    hasMultiModuleIntent || uniqueModules.size >= 2 || MULTI_MODULE_PATTERN.test(cleanPrompt)
  );
  const deepSynthesisSignal = DEEP_SYNTHESIS_PATTERN.test(cleanPrompt);
  const extremeDepth = EXTREME_DEPTH_PATTERN.test(cleanPrompt);
  const multiSourceCompareSignal = MULTI_SOURCE_COMPARE_PATTERN.test(cleanPrompt);
  const isSimpleSingleReadOnly =
    SIMPLE_READ_SUMMARY_PATTERN.test(cleanPrompt) &&
    !deepSynthesisSignal &&
    !multiSourceCompareSignal &&
    !extremeDepth;
  const isTrivialPrompt =
    !deepSynthesisSignal &&
    !multiSourceCompareSignal &&
    !extremeDepth &&
    !inferredMultiModule &&
    TRIVIAL_DIRECT_PATTERN.test(cleanPrompt);
  const multiSource = Boolean(hasMultiSourceData || safeToolCount >= 2 || uniqueModules.size >= 2);

  // Structural complexity score (zero length/context/history inputs).
  let complexityScore = 0;
  if (safeToolCount >= 3) complexityScore += 2;
  else if (safeToolCount >= 2) complexityScore += 1;
  if (inferredMultiModule) complexityScore += 2;
  if (multiSourceCompareSignal) complexityScore += 2;
  if (deepSynthesisSignal) complexityScore += 3;
  if (extremeDepth) complexityScore += 3;
  if (effectiveStage === "research" && (deepSynthesisSignal || inferredMultiModule)) complexityScore += 2;

  // Keep intermediate connector discovery/read turns on fast gemini-helium unless extreme depth.
  const holdOnHeliumForDiscovery = Boolean(
    (effectiveStage === "discovery" || effectiveStage === "connector_read") &&
    !extremeDepth
  );

  // Route to GPT-6.2 Sol strictly for structural deep/multi-module workloads (never length-based).
  const isComplexSolTask = !holdOnHeliumForDiscovery && Boolean(
    extremeDepth ||
    ((uniqueModules.size >= 2 || hasMultiModuleIntent) &&
      (deepSynthesisSignal || effectiveStage === "research" || multiSourceCompareSignal)) ||
    (deepSynthesisSignal && effectiveStage === "research")
  );

  if (isComplexSolTask) {
    /** @type {"low" | "medium" | "high" | "xhigh" | "max"} */
    let effort = "high";
    if (extremeDepth && (uniqueModules.size >= 2 || inferredMultiModule || effectiveStage === "research" || complexityScore >= 7)) {
      effort = "max";
    } else if (extremeDepth || (deepSynthesisSignal && inferredMultiModule && effectiveStage === "research")) {
      effort = "xhigh";
    } else if (!deepSynthesisSignal && !extremeDepth) {
      effort = "medium";
    }

    const routeReason = extremeDepth
      ? "sol:extreme_depth"
      : inferredMultiModule && effectiveStage === "research"
        ? "sol:multi_module_research"
        : deepSynthesisSignal && effectiveStage === "research"
          ? "sol:deep_research"
          : "sol:multi_module_synthesis";

    return Object.freeze({
      mode: "auto",
      tier: "complex",
      model: AGENT_SOL_MODEL,
      provider: "openai",
      effort,
      vertexThinkingLevel: null,
      complexityScore,
      stage: effectiveStage,
      deepSynthesis: deepSynthesisSignal,
      multiSource,
      routeReason,
      reason: routeReason,
    });
  }

  // Gemini 4 Helium: strictly stage + intent + task structure.
  /** @type {"minimal" | "low" | "medium" | "high"} */
  let effort = "low";
  let routeReason = `stage=${effectiveStage}:capped_low`;

  if (LOW_CAPPED_STAGES.has(effectiveStage)) {
    if (
      effectiveStage === "plan" &&
      safeToolCount === 0 &&
      uniqueModules.size === 0 &&
      !deepSynthesisSignal &&
      !multiSourceCompareSignal &&
      isTrivialPrompt
    ) {
      effort = "minimal";
      routeReason = "stage=plan:trivial_minimal";
    } else {
      effort = "low";
      routeReason = `stage=${effectiveStage}:capped_low`;
    }
  } else if (effectiveStage === "connector_read") {
    if ((hasMultiSourceData || safeToolCount >= 2) && multiSourceCompareSignal) {
      effort = "medium";
      routeReason = "connector_read:multi_source_cross_check";
    } else {
      effort = "low";
      routeReason = "connector_read:single_source_low";
    }
  } else {
    // effectiveStage === "synthesize"
    if (deepSynthesisSignal && !isSimpleSingleReadOnly) {
      effort = "high";
      routeReason = "synth:deep_tradeoff_or_root_cause";
    } else if (
      multiSourceCompareSignal ||
      (multiSource && !isSimpleSingleReadOnly && !isTrivialPrompt)
    ) {
      effort = "medium";
      routeReason = multiSourceCompareSignal
        ? "synth:multi_source_tradeoff"
        : "synth:multi_source_synthesis";
    } else if (safeToolCount === 0 && uniqueModules.size === 0 && isTrivialPrompt) {
      effort = "minimal";
      routeReason = "synth:trivial_minimal";
    } else {
      effort = "low";
      routeReason = safeToolCount === 1
        ? "synth:simple_single_tool"
        : isSimpleSingleReadOnly
          ? "synth:simple_read_summary"
          : "synth:direct_low";
    }
  }

  return Object.freeze({
    mode: "auto",
    tier: "standard",
    model: AGENT_HELIUM_MODEL,
    provider: "google-vertex",
    effort,
    vertexThinkingLevel: HELIUM_EFFORT_TO_VERTEX_LEVEL[effort],
    complexityScore,
    stage: effectiveStage,
    deepSynthesis: deepSynthesisSignal,
    multiSource,
    routeReason,
    reason: routeReason,
  });
}

export function resolveAgentFallbackRoute(primaryRoute, options = {}) {
  const effectiveStage = normalizeStage({
    stage: options.stage ?? primaryRoute?.stage ?? "plan",
    isConnectorDiscoveryTurn: Boolean(options.isConnectorDiscoveryTurn),
    isConnectorReadTurn: Boolean(options.isConnectorReadTurn),
  });

  if (!primaryRoute || primaryRoute.model === AGENT_HELIUM_MODEL) {
    const mappedEffort = HELIUM_TO_SOL_EFFORT[primaryRoute?.effort] || "medium";
    const routeReason = "fallback_from_helium";
    return Object.freeze({
      mode: "auto",
      tier: "complex",
      model: AGENT_SOL_MODEL,
      provider: "openai",
      effort: mappedEffort,
      vertexThinkingLevel: null,
      complexityScore: primaryRoute?.complexityScore ?? 0,
      stage: effectiveStage,
      deepSynthesis: Boolean(primaryRoute?.deepSynthesis),
      multiSource: Boolean(primaryRoute?.multiSource),
      routeReason,
      reason: routeReason,
      fallbackFromModel: AGENT_HELIUM_MODEL,
    });
  }

  // Sol -> Helium fallback: strictly stage-gated so plan/discovery/research/connector_read NEVER hit HIGH.
  /** @type {"minimal" | "low" | "medium" | "high"} */
  let mappedEffort = "low";
  let routeReason = `fallback_from_sol:stage=${effectiveStage}_capped_low`;

  if (LOW_CAPPED_STAGES.has(effectiveStage)) {
    mappedEffort = "low";
    routeReason = `fallback_from_sol:stage=${effectiveStage}_capped_low`;
  } else if (effectiveStage === "connector_read") {
    mappedEffort = primaryRoute?.multiSource ? "medium" : "low";
    routeReason = "fallback_from_sol:connector_read_capped";
  } else {
    // synthesize stage
    const isHighSol = ["high", "xhigh", "max"].includes(primaryRoute?.effort);
    if (isHighSol && primaryRoute?.deepSynthesis !== false) {
      mappedEffort = "high";
      routeReason = "fallback_from_sol:synth_deep_high";
    } else if (primaryRoute?.effort === "medium" || primaryRoute?.multiSource) {
      mappedEffort = "medium";
      routeReason = "fallback_from_sol:synth_medium";
    } else {
      mappedEffort = "low";
      routeReason = "fallback_from_sol:synth_low";
    }
  }

  return Object.freeze({
    mode: "auto",
    tier: "standard",
    model: AGENT_HELIUM_MODEL,
    provider: "google-vertex",
    effort: mappedEffort,
    vertexThinkingLevel: HELIUM_EFFORT_TO_VERTEX_LEVEL[mappedEffort],
    complexityScore: primaryRoute?.complexityScore ?? 0,
    stage: effectiveStage,
    deepSynthesis: Boolean(primaryRoute?.deepSynthesis),
    multiSource: Boolean(primaryRoute?.multiSource),
    routeReason,
    reason: routeReason,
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
