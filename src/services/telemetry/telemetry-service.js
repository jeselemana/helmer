import { randomUUID } from "node:crypto";
import { anonymizeIp, categorizeBrief, maskIdentifier, redactPayload, redactSensitiveText } from "./privacy.js";
import { calculateEstimatedCost } from "./pricing.js";
import { detectTargetMarket } from "../ai/prompts.js";
import { isGroundedStrategyRecord, isGroundedAssistantMessage, hasGroundedContent } from "../ai/grounded-chat-retention.js";

function resolveTelemetryTokens(usage) {
  if (!usage || typeof usage !== "object") {
    return { promptTokens: null, completionTokens: null };
  }
  const src = usage.usage && typeof usage.usage === "object" ? usage.usage : usage;
  const promptRaw =
    src.prompt_tokens ??
    src.input_tokens ??
    src.inputTokens ??
    src.promptTokenCount ??
    null;
  const thoughtsRaw = Number(
    src.thoughts_tokens ??
    src.thoughtsTokenCount ??
    src.output_tokens_details?.reasoning_tokens ??
    src.completion_tokens_details?.reasoning_tokens ??
    0
  ) || 0;
  let completionRaw =
    src.completion_tokens ??
    src.output_tokens ??
    src.outputTokens ??
    null;
  if (completionRaw === null && src.candidatesTokenCount !== undefined) {
    completionRaw = (Number(src.candidatesTokenCount) || 0) + thoughtsRaw;
  } else if (
    completionRaw !== null &&
    thoughtsRaw > 0 &&
    src.candidatesTokenCount !== undefined &&
    Number(completionRaw) === Number(src.candidatesTokenCount)
  ) {
    completionRaw = Number(completionRaw) + thoughtsRaw;
  } else if (
    completionRaw !== null &&
    thoughtsRaw > 0 &&
    src.output_tokens === undefined && src.output_tokens_details === undefined && src.completion_tokens_details === undefined &&
    src.total_tokens !== undefined &&
    Number(src.total_tokens) >= (Number(promptRaw) || 0) + Number(completionRaw) + thoughtsRaw
  ) {
    completionRaw = Number(completionRaw) + thoughtsRaw;
  }
  return {
    promptTokens: promptRaw !== null && promptRaw !== undefined ? Number(promptRaw) : null,
    completionTokens: completionRaw !== null && completionRaw !== undefined ? Number(completionRaw) : null,
  };
}

export class TelemetryService {
  constructor(repository, privacyPolicy = null, options = {}) {
    this.repository = repository;
    this.privacyPolicy = privacyPolicy;
    this.strategyRepository = options.strategyRepository || null;
  }

  persistEvent(event, ownerId) {
    return this.repository.recordEvent(event, { ownerId, prepare: async current => {
      if (current.modelImprovement === undefined || !this.privacyPolicy || await this.privacyPolicy.allows(ownerId)) return current;
      return { ...current, onlyNecessaryData: true, modelImprovement: false, summary: '[Zəruri əməliyyat qeydi - Məzmun ötürülmür]', category: 'Zəruri Əməliyyat', marketMode: 'GLOBAL_MODE', qualityScore: null,
        metadata: { onlyNecessaryData: true, dataRestricted: true, model: current.model, tokens: current.tokens?.total, latencyMs: current.latencyMs } };
    } });
  }

  async trackBuildStrategy({
    ownerId = null,
    sessionId = null,
    brief = "",
    answers = [],
    strategy = null,
    model = null,
    latencyMs = null,
    usage = null,
    groundingActive = false,
    status = "success",
    qualityScore = null,
    error = null,
    action = "build_strategy",
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const effectiveGrounding = Boolean(groundingActive || isGroundedStrategyRecord(strategy));
    const isRestricted = effectiveGrounding || onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const rawMarket = isRestricted ? "global" : detectTargetMarket({ brief, answers, strategy });
    const marketMode = rawMarket === "azerbaijan" ? "LOCAL_AZ_MODE" : "GLOBAL_MODE";
    const category = isRestricted ? "Zəruri Əməliyyat" : categorizeBrief(brief || strategy?.title || "");
    const resolvedTokens = resolveTelemetryTokens(usage);
    const cost = calculateEstimatedCost(model, resolvedTokens.promptTokens, resolvedTokens.completionTokens, usage ?? {});
    const summary = isRestricted
      ? "[Zəruri məlumat] Model inkişafına töhfə deaktivdir - Məzmun ötürülmür"
      : redactSensitiveText(brief || strategy?.title || "Strategiya generasiyası", 80);

    const event = {
      id: `evt_bld_${randomUUID()}`,
      eventType: action,
      mode: "build",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode,
      category,
      model,
      groundingActive: effectiveGrounding,
      latencyMs: Number.isFinite(Number(latencyMs)) ? Math.round(Number(latencyMs)) : null,
      tokens: {
        prompt: cost.inputTokens,
        completion: cost.outputTokens,
        total: cost.totalTokens,
      },
      costUsd: usage == null ? null : cost.costUsd,
      costAzn: usage == null ? null : cost.costAzn,
      status: status === "error" ? "error" : "success",
      qualityScore: isRestricted ? null : (Number.isFinite(Number(qualityScore)) ? Number(Number(qualityScore).toFixed(2)) : null),
      summary,
      error: error ? String(error.code || "OPERATION_FAILED").slice(0, 80) : null,
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      metadata: isRestricted
        ? {
            model,
            groundingActive: effectiveGrounding,
            tokens: cost.totalTokens,
            latencyMs,
            onlyNecessaryData: true,
            dataRestricted: true,
            restrictedReason: "Model inkişafına töhfə deaktivdir - yalnız zəruri telemetriya ötürülüb",
          }
        : redactPayload({
            model,
            groundingActive: effectiveGrounding,
            marketMode,
            category,
            tokens: cost.totalTokens,
            latencyMs,
            qualityScore,
            versionCount: Array.isArray(strategy?.versions) ? strategy.versions.length : 1,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry build event logging error:", err.message);
      return null;
    });
  }

  async trackAskQuery({
    ownerId = null,
    sessionId = null,
    model = null,
    latencyMs = null,
    usage = null,
    providerUsage = null,
    searchCalls = 0,
    groundingActive = false,
    status = "success",
    querySnippet = "",
    error = null,
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const isRestricted = Boolean(groundingActive) || onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const resolvedAskTokens = resolveTelemetryTokens(usage);
    searchCalls = Number.isSafeInteger(searchCalls) && searchCalls > 0 ? searchCalls : 0;
    const cost = providerUsage?.length ? providerUsage.map(item => calculateEstimatedCost(item.model, item.inputTokens, item.outputTokens, item)).reduce((sum, item) => ({ costUsd: sum.costUsd == null || item.costUsd == null ? null : sum.costUsd + item.costUsd, costAzn: sum.costAzn == null || item.costAzn == null ? null : sum.costAzn + item.costAzn, inputTokens: sum.inputTokens + item.inputTokens, outputTokens: sum.outputTokens + item.outputTokens, totalTokens: sum.totalTokens + item.totalTokens }), { costUsd: 0, costAzn: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }) : calculateEstimatedCost(model, resolvedAskTokens.promptTokens, resolvedAskTokens.completionTokens, { ...usage, searchCalls });
    const rawMarket = isRestricted ? "global" : detectTargetMarket({ brief: querySnippet });
    const marketMode = rawMarket === "azerbaijan" ? "LOCAL_AZ_MODE" : "GLOBAL_MODE";
    const summary = isRestricted
      ? "[Zəruri məlumat] Model inkişafına töhfə deaktivdir - Məzmun ötürülmür"
      : redactSensitiveText(querySnippet || "İnteraktiv Ask sorğusu", 80);

    const event = {
      id: `evt_ask_${randomUUID()}`,
      eventType: "ask_query",
      mode: "ask",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode,
      category: isRestricted ? "Zəruri Əməliyyat" : "İnteraktiv Məsləhət",
      model,
      groundingActive: Boolean(groundingActive),
      searchCalls,
      latencyMs: Number.isFinite(Number(latencyMs)) ? Math.round(Number(latencyMs)) : null,
      tokens: {
        prompt: cost.inputTokens,
        completion: cost.outputTokens,
        total: cost.totalTokens,
      },
      costUsd: usage == null && !providerUsage?.length ? null : cost.costUsd,
      costAzn: usage == null && !providerUsage?.length ? null : cost.costAzn,
      status: status === "error" ? "error" : "success",
      summary,
      error: error ? String(error.code || "OPERATION_FAILED").slice(0, 80) : null,
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      metadata: isRestricted
        ? {
            model,
            groundingActive: Boolean(groundingActive),
            tokens: cost.totalTokens,
            latencyMs,
            onlyNecessaryData: true,
            dataRestricted: true,
            restrictedReason: "Model inkişafına töhfə deaktivdir - yalnız zəruri telemetriya ötürülüb",
          }
        : redactPayload({
            model,
            groundingActive: Boolean(groundingActive),
            tokens: cost.totalTokens,
            latencyMs,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry ask event logging error:", err.message);
      return null;
    });
  }

  async trackSummary({
    ownerId = null,
    sessionId = null,
    model = null,
    latencyMs = null,
    usage = null,
    status = "success",
    error = null,
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const isRestricted = onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const resolvedSummaryTokens = resolveTelemetryTokens(usage);
    const cost = calculateEstimatedCost(model, resolvedSummaryTokens.promptTokens, resolvedSummaryTokens.completionTokens, usage?.usage ?? usage ?? {});

    const event = {
      id: `evt_sum_${randomUUID()}`,
      eventType: "summary_generate",
      mode: "summary",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: isRestricted ? "Zəruri Əməliyyat" : "İcraçı Xülasə",
      model,
      latencyMs: Number.isFinite(Number(latencyMs)) ? Math.round(Number(latencyMs)) : null,
      tokens: {
        prompt: cost.inputTokens,
        completion: cost.outputTokens,
        total: cost.totalTokens,
      },
      costUsd: usage == null ? null : cost.costUsd,
      costAzn: usage == null ? null : cost.costAzn,
      status: status === "error" ? "error" : "success",
      summary: isRestricted
        ? "[Zəruri məlumat] Model inkişafına töhfə deaktivdir - Məzmun ötürülmür"
        : "Strateji icraçı xülasəsi generasiyası (Luna)",
      error: error ? String(error.code || "OPERATION_FAILED").slice(0, 80) : null,
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      metadata: isRestricted
        ? {
            model,
            tokens: cost.totalTokens,
            latencyMs,
            onlyNecessaryData: true,
            dataRestricted: true,
            restrictedReason: "Model inkişafına töhfə deaktivdir - yalnız zəruri telemetriya ötürülüb",
          }
        : redactPayload({
            model,
            tokens: cost.totalTokens,
            latencyMs,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry summary event logging error:", err.message);
      return null;
    });
  }

  async trackExport({
    ownerId = null,
    sessionId = null,
    format = "pdf",
    title = "",
    status = "success",
    groundingActive = false,
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const isRestricted = Boolean(groundingActive) || onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const cleanFormat = String(format || "pdf").toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const safeTitle = isRestricted ? "" : redactSensitiveText(title || "Strategiya hesabatı", 60);

    const event = {
      id: `evt_exp_${randomUUID()}`,
      eventType: "export_download",
      mode: "export",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: isRestricted ? "Zəruri Əməliyyat" : "Sənəd İxracı",
      model: "system-exporter",
      format: cleanFormat,
      groundingActive: Boolean(groundingActive),
      latencyMs: null,
      tokens: null,
      costUsd: 0,
      costAzn: 0,
      status: status === "error" ? "error" : "success",
      summary: isRestricted
        ? `Strategiya ixracı: ${cleanFormat.toUpperCase()}`
        : `Strategiya ixracı: ${cleanFormat.toUpperCase()}${safeTitle ? ` (${safeTitle})` : ""}`,
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      metadata: isRestricted
        ? {
            format: cleanFormat,
            onlyNecessaryData: true,
            dataRestricted: true,
            restrictedReason: "Model inkişafına töhfə deaktivdir - yalnız zəruri telemetriya ötürülüb",
          }
        : redactPayload({
            format: cleanFormat,
            titleLength: safeTitle.length,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry export event logging error:", err.message);
      return null;
    });
  }

  async trackAuth({
    ownerId = null,
    sessionId = null,
    action = "login",
    provider = "credentials",
    ip = null,
    status = "success",
    reason = null,
  } = {}) {
    const cleanAction = String(action || "login").toLowerCase().replace(/[^a-z0-9_]/g, "");

    const event = {
      id: `evt_ath_${randomUUID()}`,
      eventType: `auth_${cleanAction}`,
      mode: "auth",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: "İstifadəçi Sessiyası",
      model: null,
      anonymizedIp: anonymizeIp(ip),
      provider: String(provider || "credentials").slice(0, 30),
      latencyMs: null,
      tokens: null,
      costUsd: 0,
      costAzn: 0,
      status: status === "error" || status === "failed" ? "error" : "success",
      summary: `Autentifikasiya: ${cleanAction.toUpperCase()} (${provider})`,
      metadata: redactPayload({
        action: cleanAction,
        provider,
        reason: reason ? String(reason).slice(0, 100) : null,
      }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry auth event logging error:", err.message);
      return null;
    });
  }

  async trackSystemError({
    ownerId = null,
    sessionId = null,
    path = "",
    method = "POST",
    statusCode = 500,
    errorCode = "SYSTEM_ERROR",
    latencyMs = null,
  } = {}) {
    const event = {
      id: `evt_sys_${randomUUID()}`,
      eventType: "system_error",
      mode: "system",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: "Sistem Xətası",
      model: null,
      statusCode: Number(statusCode) || 500,
      latencyMs: Number.isFinite(Number(latencyMs)) ? Math.round(Number(latencyMs)) : null,
      tokens: null,
      costUsd: 0,
      costAzn: 0,
      status: "error",
      summary: `HTTP ${statusCode} [${String(errorCode).slice(0, 40)}] - ${String(method).toUpperCase()} ${String(path).slice(0, 60)}`,
      metadata: redactPayload({
        path: String(path).slice(0, 100),
        method: String(method).toUpperCase(),
        statusCode,
        errorCode,
      }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry system error logging error:", err.message);
      return null;
    });
  }

  async trackTaskFeedback({
    ownerId = null,
    sessionId = null,
    taskId = "",
    taskText = "",
    feedback = "like",
    strategyId = null,
    strategyTitle = null,
    source = "brief",
    userNote = "",
    groundingActive = false,
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const isRestricted = Boolean(groundingActive) || onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const isLike = feedback === "like";
    const feedbackLabel = isLike ? "Faydalı oldu (Like 👍)" : "Faydalı olmadı (Dislike 👎)";
    const safeTaskSnippet = isRestricted
      ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
      : redactSensitiveText(taskText || "Tapşırıq", 80);
    const safeStrategyTitle = isRestricted
      ? null
      : (strategyTitle ? redactSensitiveText(strategyTitle, 60) : null);

    const baseExplanation = isRestricted
      ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
      : (isLike
          ? `İstifadəçi "${safeStrategyTitle || "Strategiya"}" briefindən olan tapşırığın icrasını FAYDALI hesab etdi.`
          : `İstifadəçi "${safeStrategyTitle || "Strategiya"}" briefindən olan tapşırığın icrasını FAYDASIZ / QEYRİ-EFFEKTİV hesab etdi.`);

    const explanation = (!isRestricted && userNote) ? `${baseExplanation} İstifadəçi qeydi: "${redactSensitiveText(userNote, 200)}"` : baseExplanation;

    const event = {
      id: `evt_fbk_${randomUUID()}`,
      eventType: "task_feedback",
      mode: "planner",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: isRestricted ? "Zəruri Əməliyyat" : "İcra Rəyi",
      model: "user-feedback",
      groundingActive: Boolean(groundingActive),
      latencyMs: null,
      tokens: null,
      costUsd: 0,
      costAzn: 0,
      status: isLike ? "success" : "warning",
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      summary: isRestricted
        ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
        : `Planner Rəyi: [${feedbackLabel}] "${safeTaskSnippet}"`,
      metadata: isRestricted
        ? {
            taskId,
            feedback,
            rating: isLike ? "positive" : "negative",
            source,
            groundingActive: Boolean(groundingActive),
            onlyNecessaryData: true,
            dataRestricted: true,
            izahat: "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]",
            explanation: "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]",
          }
        : redactPayload({
            taskId,
            feedback,
            rating: isLike ? "positive" : "negative",
            taskTitle: safeTaskSnippet,
            strategyId,
            strategyTitle: safeStrategyTitle,
            source,
            izahat: explanation,
            explanation,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry task feedback logging error:", err.message);
      return null;
    });
  }

  async trackStrategyFeedback({
    ownerId = null,
    sessionId = null,
    strategyId = null,
    strategyTitle = null,
    brief = "",
    feedback = "like",
    groundingActive = false,
    onlyNecessaryData = false,
    modelImprovement = true,
  } = {}) {
    const isRestricted = Boolean(groundingActive) || !strategyId || onlyNecessaryData === true || modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(ownerId));
    const isLike = feedback === "like";
    const feedbackLabel = isLike ? "Razı qaldı (Like 👍)" : "Razı qalmadı (Dislike 👎)";
    const safeTitle = isRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : redactSensitiveText(strategyTitle || brief || "Strategiya", 80);

    const explanation = isRestricted
      ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
      : (isLike
          ? `İstifadəçi "${safeTitle}" nəticəsindən RAZI QALDI (Like 👍).`
          : `İstifadəçi "${safeTitle}" nəticəsindən RAZI QALMADI (Dislike 👎).`);

    const event = {
      id: `evt_fbk_${randomUUID()}`,
      eventType: "strategy_feedback",
      mode: "build",
      maskedUserId: maskIdentifier(ownerId || sessionId),
      marketMode: null,
      category: isRestricted ? "Zəruri Əməliyyat" : "Strategiya Rəyi",
      model: "user-feedback",
      groundingActive: Boolean(groundingActive),
      latencyMs: null,
      tokens: null,
      costUsd: 0,
      costAzn: 0,
      status: isLike ? "success" : "warning",
      onlyNecessaryData: isRestricted,
      modelImprovement: !isRestricted,
      summary: isRestricted
        ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
        : `Nəticə Rəyi: [${feedbackLabel}] "${safeTitle}"`,
      metadata: isRestricted
        ? {
            strategyId,
            feedback,
            rating: isLike ? "positive" : "negative",
            groundingActive: Boolean(groundingActive),
            onlyNecessaryData: true,
            dataRestricted: true,
            izahat: "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]",
            explanation: "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]",
          }
        : redactPayload({
            strategyId,
            feedback,
            rating: isLike ? "positive" : "negative",
            strategyTitle: safeTitle,
            brief: redactSensitiveText(brief, 120),
            izahat: explanation,
            explanation,
          }),
      timestamp: new Date().toISOString(),
    };

    return this.persistEvent(event, ownerId).catch((err) => {
      console.warn("⚠️ Telemetry strategy feedback logging error:", err.message);
      return null;
    });
  }

  async syncHistoricalIfEmpty({ strategyRepository = undefined, chatRepository = undefined, aiLearningRepository = undefined } = {}) {
    try {
      const store = await this.repository.readStore();
      if (store.events.length > 0) return; // Already has telemetry records

      const backfillEvents = [];

      // 1. Backfill from AI Learning repository if available
      if (aiLearningRepository && typeof aiLearningRepository.readStore === "function") {
        const learningStore = await aiLearningRepository.readStore().catch(() => null);
        if (learningStore && Array.isArray(learningStore.interactions)) {
          for (const item of learningStore.interactions) {
            const groundingActive = Boolean(
              item.groundingActive ||
              item.searchGrounded ||
              item.mode === "ask_research" ||
              item.taskType === "deep_research" ||
              hasGroundedContent(item.relevantContext) ||
              isGroundedStrategyRecord(item.relevantContext) ||
              isGroundedStrategyRecord(item) ||
              isGroundedStrategyRecord(item.modelResponse) ||
              isGroundedStrategyRecord(item.response)
            );
            const isRestricted = groundingActive || item.onlyNecessaryData === true || item.modelImprovement === false || (this.privacyPolicy && !await this.privacyPolicy.allows(item.ownerId));
            const rawMarket = isRestricted ? "global" : detectTargetMarket({ brief: item.userPrompt });
            const marketMode = rawMarket === "azerbaijan" ? "LOCAL_AZ_MODE" : "GLOBAL_MODE";
            const cost = calculateEstimatedCost(item.modelName, item.inputTokens, item.outputTokens);
            backfillEvents.push({
              ownerId: item.ownerId || item.sessionId,
              id: `evt_hst_${item.id || randomUUID()}`,
              eventType: item.mode === "build" ? (item.taskType || "build_strategy") : "ask_query",
              mode: item.mode || "build",
              maskedUserId: maskIdentifier(item.ownerId || item.sessionId),
              marketMode,
              category: isRestricted ? "Zəruri Əməliyyat" : (item.mode === "build" ? categorizeBrief(item.userPrompt) : "İnteraktiv Məsləhət"),
              model: item.modelName || null,
              groundingActive,
              latencyMs: item.latencyMs || null,
              tokens: {
                prompt: cost.inputTokens,
                completion: cost.outputTokens,
                total: cost.totalTokens,
              },
              costUsd: cost.costUsd,
              costAzn: cost.costAzn,
              status: item.requestStatus === "error" ? "error" : "success",
              qualityScore: isRestricted ? null : (Number.isFinite(item.qualityScore) ? Number(item.qualityScore.toFixed(2)) : null),
              onlyNecessaryData: isRestricted,
              modelImprovement: !isRestricted,
              summary: isRestricted
                ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
                : redactSensitiveText(item.userPrompt || "Tarixi qarşılıqlı əlaqə", 80),
              metadata: isRestricted
                ? {
                    taskType: item.taskType,
                    model: item.modelName,
                    groundingActive,
                    tokens: cost.totalTokens,
                    onlyNecessaryData: true,
                    dataRestricted: true,
                  }
                : redactPayload({
                    taskType: item.taskType,
                    model: item.modelName,
                    tokens: cost.totalTokens,
                  }),
              timestamp: item.createdAt || new Date().toISOString(),
            });
          }
        }
      }

      // 2. Backfill from strategyRepository if learning was empty
      if (backfillEvents.length === 0 && strategyRepository && typeof strategyRepository.readAll === "function") {
        const strategies = await strategyRepository.readAll().catch(() => []);
        for (const strat of strategies) {
          const groundingActive = isGroundedStrategyRecord(strat);
          const isRestricted = groundingActive || Boolean(this.privacyPolicy && !await this.privacyPolicy.allows(strat.ownerId));
          const rawMarket = isRestricted ? "global" : detectTargetMarket({ brief: strat.brief, answers: strat.answers, strategy: strat.strategy });
          const marketMode = rawMarket === "azerbaijan" ? "LOCAL_AZ_MODE" : "GLOBAL_MODE";
          backfillEvents.push({
            ownerId: strat.ownerId,
            id: `evt_hst_st_${strat.id || randomUUID()}`,
            eventType: "build_strategy",
            mode: "build",
            maskedUserId: maskIdentifier(strat.ownerId),
            marketMode,
            category: isRestricted ? "Zəruri Əməliyyat" : categorizeBrief(strat.brief || strat.title || ""),
            model: null,
            groundingActive,
            latencyMs: null,
            tokens: null,
            costUsd: null,
            costAzn: null,
            status: "success",
            qualityScore: null,
            onlyNecessaryData: isRestricted,
            modelImprovement: !isRestricted,
            summary: isRestricted
              ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]"
              : redactSensitiveText(strat.brief || strat.title || "Tarixi strategiya", 80),
            metadata: isRestricted
              ? {
                  groundingActive,
                  usageUnavailable: true,
                  onlyNecessaryData: true,
                  dataRestricted: true,
                }
              : redactPayload({
                  title: redactSensitiveText(strat.title, 40),
                  usageUnavailable: true,
                  marketMode,
                }),
            timestamp: strat.createdAt || new Date().toISOString(),
          });
        }
      }

      if (backfillEvents.length > 0 && chatRepository && typeof chatRepository.readAll === "function") {
        const chats = await chatRepository.readAll().catch(() => []);
        for (const chat of chats) {
          if (!Array.isArray(chat?.messages)) continue;
          const chatGrounded = chat.messages.some((m) => isGroundedAssistantMessage(m));
          if (!chatGrounded) continue;
          for (const evt of backfillEvents) {
            if (evt.mode === "ask" && evt.ownerId === chat.ownerId && (evt.groundingActive || evt.metadata?.chatId === chat.id)) {
              evt.groundingActive = true;
              evt.onlyNecessaryData = true;
              evt.modelImprovement = false;
              evt.category = "Zəruri Əməliyyat";
              evt.marketMode = "GLOBAL_MODE";
              evt.qualityScore = null;
              evt.summary = "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]";
              evt.metadata = {
                ...(evt.metadata || {}),
                groundingActive: true,
                onlyNecessaryData: true,
                dataRestricted: true,
              };
            }
          }
        }
      }

      if (backfillEvents.length > 0) {
        // Sort descending by timestamp
        backfillEvents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        for (const { ownerId, ...event } of backfillEvents) await this.persistEvent(event, ownerId);
      }
    } catch (err) {
      console.warn("⚠️ Historical telemetry sync skipped:", err.message);
    }
  }
}
