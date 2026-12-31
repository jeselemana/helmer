import path from "node:path";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ASTRA_ACTIVE_MESSAGE, astraDispatchContext, createAstraBuildAdmission } from "../security/astra-build-admission.js";
import { createBackgroundExecutionLimiter } from "../security/background-execution-limits.js";
import { markProviderCostMilestone } from "../telemetry/provider-cost.js";
import { assertExecutionActive, assertExecutionAuthorized, createExecutionController } from "../security/execution-control.js";
import { executionContext } from "../security/privacy-policy.js";
import { acquireOwnerExecutionLease } from "../security/owner-execution-lease.js";
import { acquireIdempotencyLock, readExecutionStatus } from "../../http/execution-lock.js";
import { httpStatusOf } from "../../http/error-response.js";
import { buildConfig } from "./build-config.js";
import { deterministicBuildFallbackRoute } from "./decision-router.js";
import { buildStrategyPersonalizationContext } from "./personal-context.js";
import { detectTargetMarket } from "./prompts.js";
import { BUILD_RESPONSES_MODEL } from "./responses-config.js";
import {
  isGroundedStrategyRecord,
  isExpiredGroundedStrategyRecord,
  rememberGroundedStrategyProvenance,
} from "./grounded-chat-retention.js";
import { logWithoutBlocking } from "../learning/learning-loop-service.js";
import { generateStrategy, refineStrategy, assessBrief } from "./strategy-service.js";

const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BUILD_JOB_TTL_MS = 30 * 60 * 1000;
// Longer than the Cloud Tasks retry schedule: a job still queued after this was dropped by the queue.
const BUILD_QUEUE_STALE_MS = 10 * 60 * 1000;
const BUILD_JOB_DURABLE_TTL_MS = 24 * 60 * 60 * 1000;
const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled"]);

export function canonicalizeBuildValue(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeBuildValue);
  }
  const sorted = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (DANGEROUS_PROTO_KEYS.has(key)) continue;
    if (value[key] !== undefined) {
      sorted[key] = canonicalizeBuildValue(value[key]);
    }
  }
  return sorted;
}

export function computeBuildPayloadFingerprint(operation, payload, resourceId = null) {
  const norm = {
    op: operation,
    resId: resourceId || payload?.strategyId || null,
    brief: typeof payload?.brief === "string" ? payload.brief.trim() : "",
    answers: Array.isArray(payload?.answers)
      ? payload.answers.map((a) => ({
          qid: typeof a?.questionId === "string" ? a.questionId.trim() : "",
          q: typeof a?.question === "string" ? a.question.trim() : "",
          a: typeof a?.answer === "string" ? a.answer.trim() : "",
        }))
      : [],
    assumptions: Array.isArray(payload?.assumptions)
      ? payload.assumptions.map((item) => (typeof item === "string" ? item.trim() : ""))
      : [],
    action: payload?.action || null,
    request: typeof payload?.request === "string" ? payload.request.trim() : null,
    language: payload?.language || null,
    autoSave: payload?.autoSave !== undefined ? Boolean(payload.autoSave) : null,
    ...(payload?.webSearch !== undefined ? { webSearch: payload.webSearch } : {}),
    ...(payload?.scope !== undefined ? { scope: payload.scope } : {}),
    strategy: payload?.strategy && typeof payload.strategy === "object" ? canonicalizeBuildValue(payload.strategy) : null,
    ...(payload?.buildMode !== undefined ? { buildMode: payload.buildMode } : {}),
    ...(payload?.fasterThinkingLevel !== undefined ? { fasterThinkingLevel: payload.fasterThinkingLevel } : {}),
    ...(payload?.buildOperationId !== undefined ? { buildOperationId: payload.buildOperationId } : {}),
    ...(payload?.round !== undefined ? { round: Number(payload.round) } : {}),
  };
  return createHash("sha256").update(JSON.stringify(canonicalizeBuildValue(norm))).digest("hex");
}

export function computeLegacyBuildPayloadFingerprint(operation, payload, resourceId = null) {
  const norm = {
    op: operation,
    resId: resourceId || null,
    brief: typeof payload?.brief === "string" ? payload.brief.trim() : "",
    answers: Array.isArray(payload?.answers)
      ? payload.answers.map((a) => ({ q: a?.question || "", a: a?.answer || "" }))
      : [],
    action: payload?.action || null,
    request: typeof payload?.request === "string" ? payload.request.trim() : null,
    language: payload?.language || null,
    strategyTitle: payload?.strategy?.title || null,
    targetMarket: payload?.strategy?.targetMarket || null,
  };
  return createHash("sha256").update(JSON.stringify(norm)).digest("hex");
}

export function publicBuildRecord(record) {
  const { ownerId: _ownerId, clientSaveId: _clientSaveId, learningInteractionId: _learningInteractionId, ...safe } = record;
  return safe;
}

export function publicBuildFailure(error) {
  const messages = {
    ASTRA_BUILD_ACTIVE: ASTRA_ACTIVE_MESSAGE,
    ASTRA_ADMISSION_UNAVAILABLE: "Astra istifadəsi hazırda yoxlanıla bilmir. Bir az sonra yenidən cəhd edin.",
    ASTRA_AUTH_REQUIRED: "Astra ilə Build yaratmaq üçün hesabınıza daxil olun.",
    NEON_AUTH_REQUIRED: "Gemini 4 Neon ilə Build yaratmaq üçün hesabınıza daxil olun.",
    ASTRA_OPERATION_COMPLETE: "Bu Astra əməliyyatı artıq tamamlanıb.",
    AI_NOT_CONFIGURED: "AI bağlantısının server konfiqurasiyası tamamlanmayıb.",
    AI_AUTH_ERROR: "AI bağlantısı doğrulanmadı. Serverin giriş icazələrini yoxlayın.",
    AI_PROVIDER_CONFIG_ERROR: "AI bağlantısının server konfiqurasiyasını yoxlamaq lazımdır.",
    AI_MODEL_UNAVAILABLE: "Seçilmiş AI modeli layihə və ya region üçün əlçatan deyil.",
    AI_PROVIDER_UNAVAILABLE: "AI xidməti ilə əlaqə yaratmaq mümkün olmadı. Yenidən cəhd edin.",
    AI_QUOTA_EXHAUSTED: "AI xidmətinin istifadə limiti dolub. Bir az sonra yenidən cəhd edin.",
    AI_TIMEOUT: "Strategiyanın hazırlanması vaxt limitinə çatdı. Yenidən cəhd edin.",
    EXECUTION_TIMEOUT: "Strategiyanın hazırlanması vaxt limitinə çatdı. Yenidən cəhd edin.",
    EXECUTION_BUSY: "Hazırda başqa tapşırıq icra olunur. Bir az sonra yenidən cəhd edin.",
    EXECUTION_DISABLED: "AI icrası hazırda müvəqqəti dayandırılıb. Bir az sonra yenidən cəhd edin.",
    EXECUTION_UNAVAILABLE: "Sorğunu təhlükəsiz şəkildə başlatmaq mümkün olmadı. Yenidən cəhd edin.",
    USER_STORE_UNAVAILABLE: "Sorğunu təhlükəsiz şəkildə başlatmaq mümkün olmadı. Yenidən cəhd edin.",
    EXECUTION_REVOKED: "Sessiya və ya hesab konteksti dəyişdiyi üçün strategiya generasiyası dayandırıldı.",
    EXECUTION_LOCK_LOST: "İcra sessiyası kəsildi. Yenidən cəhd edin.",
    DAILY_BUDGET_EXCEEDED: "Gündəlik AI istifadə limitinə çatılıb. Sabah yenidən cəhd edin.",
    BUILD_CONTEXT_LIMIT: "Brif məzmunu icazə verilən maksimum həddi aşır. Mətni qısaldıb yenidən cəhd edin.",
    IDEMPOTENCY_CONFLICT: "Eyni sorğu açarı fərqli parametrlərlə istifadə edilib. Yeni cəhd başladın.",
    REQUEST_ALREADY_SUBMITTED: "Eyni sorğu artıq icra olunur.",
    BUILD_CANCELLED: "Strategiyanın hazırlanması ləğv edildi.",
    BUILD_DISCONNECTED: "Bağlantı kəsildiyi üçün strategiyanın hazırlanması dayandı.",
    BUILD_INTERRUPTED: "Strategiyanın hazırlanması serverdə dayandı. Yenidən cəhd edin.",
    AI_RATE_LIMITED: "AI xidmətlərində hazırda sorğu sıxlığı var. Bir az sonra yenidən cəhd edin.",
    AI_INVALID_OUTPUT: "Strategiyanın cavab formatını tamamlamaq mümkün olmadı. Yenidən cəhd edin.",
    AI_MAX_TOKENS: "Strategiyanın cavab həcmi limitə çatdı. Yenidən cəhd edin.",
    AI_CONTENT_BLOCKED: "Bu sorğunu tamamlamaq mümkün olmadı. Sorğunu nəzərdən keçirin.",
    AI_SAFETY_BLOCKED: "Bu sorğunu tamamlamaq mümkün olmadı. Sorğunu nəzərdən keçirin.",
    GROUNDING_UNAVAILABLE: "Canlı araşdırma üçün mənbə ilə dəstəklənən məlumat tapılmadı. Yenidən cəhd edin.",
    GROUNDED_STRATEGY_RESTRICTED: "Veb araşdırması olan strategiyanı model ilə redaktə etmək mümkün deyil. Orijinal brifdən yeni strategiya yaradın.",
    BUILD_ALREADY_RUNNING: "Eyni anda arxa planda yalnız bir Build tapşırığı icra edə bilərsiniz.",
    BACKGROUND_TASK_LIMIT_REACHED: "Saatda maksimum 8 Build və Deep Research arxa fon tapşırığı icra edə bilərsiniz. Zəhmət olmasa daha sonra yenidən cəhd edin.",
  };
  const code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : "STRATEGY_ERROR";
  return {
    error: Object.hasOwn(messages, code) ? messages[code] : "Strategiya generasiyası uğursuz oldu. Yenidən cəhd edin.",
    code,
    status: httpStatusOf(error),
    retryable: ["AI_TIMEOUT", "EXECUTION_TIMEOUT", "BUILD_INTERRUPTED", "BUILD_DISCONNECTED", "AI_RATE_LIMITED", "AI_INVALID_OUTPUT", "AI_MAX_TOKENS", "AI_PROVIDER_UNAVAILABLE", "USER_STORE_UNAVAILABLE"].includes(code),
    ...(typeof error?.limitReason === "string" ? { limitReason: error.limitReason } : {}),
    ...(Number.isSafeInteger(error?.retryAfterSeconds) ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    ...(Number.isFinite(error?.nextAvailableAt) ? { nextAvailableAt: error.nextAvailableAt } : {}),
    ...(Number.isSafeInteger(error?.limit) ? { limit: error.limit } : {}),
    ...(Number.isSafeInteger(error?.windowMinutes) ? { windowMinutes: error.windowMinutes } : {}),
    ...(typeof error?.requestId === "string" && /^[a-f0-9-]{36}$/i.test(error.requestId) ? { requestId: error.requestId } : {}),
  };
}

export async function runTrackedBuild({
  learningLoop,
  telemetryService,
  ownerId,
  taskType,
  userPrompt,
  relevantContext,
  execute,
  onlyNecessaryData = false,
  modelImprovement = true,
  privacySnapshot = null,
  splitContextUsed = () => false,
  awaitPostHooks = false,
}) {
  if (!learningLoop && !telemetryService) return { result: await execute(() => {}), interactionId: null };
  const interactionId = learningLoop ? learningLoop.createInteractionId() : null;
  const startedAt = Date.now();
  let providerMeta = { provider: "openai", model: BUILD_RESPONSES_MODEL, usage: null, stageMetrics: [] };
  const isRestricted = onlyNecessaryData || modelImprovement === false;
  let searchObserved = false;
  let searchAttempted = false;

  const waitPostHooks = async (promises) => {
    const valid = promises.filter(Boolean);
    if (!awaitPostHooks || !valid.length) return;
    let timer;
    await Promise.race([
      Promise.allSettled(valid),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 2000);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  };

  try {
    const result = await execute((meta) => {
      searchObserved ||= Boolean(meta?.groundingActive || meta?.searchGrounded);
      searchAttempted ||= Boolean(meta?.searchAttempted);
      if (!meta?.model) return;
      const prevUsage = providerMeta.usage;
      const stageMetrics = [
        ...(Array.isArray(providerMeta.stageMetrics) ? providerMeta.stageMetrics : []),
        ...(meta?.phase ? [{
          phase: meta.phase,
          model: meta.model,
          thinkingLevel: meta.thinkingLevel || null,
          latencyMs: meta.latencyMs ?? 0,
          firstChunkMs: meta.firstChunkMs ?? null,
          usageStatus: meta.usageStatus || (meta?.usage ? "measured" : "unavailable"),
          estimatedUsdMicros: meta.estimatedUsdMicros ?? null,
          groundingActive: Boolean(meta.groundingActive),
          verifiedSourcesCount: Number(meta.verifiedSourcesCount || 0),
          attempt: meta.attempt || 1,
          location: meta.location || null,
          fallbackUsed: Boolean(meta.fallbackUsed),
          usage: meta.usage || null,
        }] : []),
      ];
      let nextUsage = prevUsage;
      if (meta?.usage) {
        const prompt_tokens = (prevUsage?.prompt_tokens || 0) + (meta.usage.prompt_tokens || 0);
        const visible_output_tokens = (prevUsage?.visible_output_tokens || 0) + (meta.usage.visible_output_tokens ?? meta.usage.completion_tokens ?? 0);
        const thoughts_tokens = (prevUsage?.thoughts_tokens || 0) + (meta.usage.thoughts_tokens || 0);
        const completion_tokens = (prevUsage?.completion_tokens || 0) + (meta.usage.completion_tokens || 0);
        const total_tokens = (prevUsage?.total_tokens || 0) + (meta.usage.total_tokens || 0);
        const estimatedUsdMicros = (prevUsage?.estimatedUsdMicros || 0) + (meta.estimatedUsdMicros || 0);
        nextUsage = {
          prompt_tokens,
          visible_output_tokens,
          thoughts_tokens,
          completion_tokens,
          total_tokens,
          estimatedUsdMicros,
          usageStatus: "measured",
        };
      }
      providerMeta = { ...providerMeta, ...meta, usage: nextUsage, stageMetrics };
    });
    const groundingActive = searchObserved || isGroundedStrategyRecord(result);
    const effectiveRestricted = Boolean(isRestricted || groundingActive || splitContextUsed());
    const hooks = [];
    if (learningLoop) {
      const p = learningLoop.recordInteraction({
        id: interactionId,
        ownerId,
        mode: "build",
        taskType,
        userPrompt: effectiveRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : userPrompt,
        relevantContext: effectiveRestricted ? null : relevantContext,
        modelProvider: providerMeta.provider,
        modelName: providerMeta.model,
        modelResponse: effectiveRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : result,
        usage: providerMeta.usage,
        latencyMs: Date.now() - startedAt,
        requestStatus: "success",
        groundingActive,
        onlyNecessaryData: effectiveRestricted,
        modelImprovement: !effectiveRestricted,
        privacySnapshot,
      });
      logWithoutBlocking(p, `Build ${taskType} logging`);
      hooks.push(p);
    }
    if (telemetryService) {
      const t = telemetryService.trackBuildStrategy({
        ownerId,
        brief: effectiveRestricted ? "" : userPrompt,
        model: providerMeta.model,
        latencyMs: Date.now() - startedAt,
        usage: providerMeta.usage,
        groundingActive,
        status: "success",
        strategy: effectiveRestricted ? null : result,
        action: taskType,
        onlyNecessaryData: effectiveRestricted,
        modelImprovement: !effectiveRestricted,
      }).catch(() => {});
      hooks.push(t);
    }
    await waitPostHooks(hooks);
    return { result, interactionId, providerMeta };
  } catch (error) {
    const errorGroundingActive = searchObserved || searchAttempted;
    const errorRestricted = Boolean(isRestricted || errorGroundingActive || splitContextUsed());
    const hooks = [];
    if (learningLoop) {
      const p = learningLoop.recordInteraction({
        id: interactionId,
        ownerId,
        mode: "build",
        taskType,
        userPrompt: errorRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : userPrompt,
        relevantContext: errorRestricted ? null : relevantContext,
        modelProvider: providerMeta.provider,
        modelName: providerMeta.model,
        modelResponse: errorRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : "",
        usage: providerMeta.usage,
        latencyMs: Date.now() - startedAt,
        requestStatus: "error",
        errorType: error?.code || error?.name || "BUILD_ERROR",
        groundingActive: errorGroundingActive,
        onlyNecessaryData: errorRestricted,
        modelImprovement: !errorRestricted,
        privacySnapshot,
      });
      logWithoutBlocking(p, `Build ${taskType} failure logging`);
      hooks.push(p);
    }
    if (telemetryService) {
      const t = telemetryService.trackBuildStrategy({
        ownerId,
        brief: errorRestricted ? "" : userPrompt,
        model: providerMeta.model,
        latencyMs: Date.now() - startedAt,
        usage: providerMeta.usage,
        groundingActive: errorGroundingActive,
        status: "error",
        error,
        action: taskType,
        onlyNecessaryData: errorRestricted,
        modelImprovement: !errorRestricted,
      }).catch(() => {});
      hooks.push(t);
    }
    await waitPostHooks(hooks);
    throw error;
  }
}

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const buildCancelChannel = "helmer:build-cancel:events:v1";
const buildPromoteChannel = "helmer:build-promote:events:v1";
const buildEventsChannel = (ownerId, idempotencyKey) => `helmer:build-events:v1:${sha256(`${ownerId}:${idempotencyKey}`)}`;
const buildQueuedKey = (ownerId) => `helmer:build-queued:v1:${sha256(ownerId)}`;
const buildFgCountKey = (ownerId, idempotencyKey) => `helmer:build-fg:v1:${sha256(`${ownerId}:${idempotencyKey}`)}`;
const buildTaskInputKey = (ownerId, buildId) => `build-task-inputs/${sha256(ownerId)}/${sha256(buildId)}`;
const LUA_DECR_FLOOR_ZERO = "local v = tonumber(redis.call('get', KEYS[1]) or '0'); if v <= 1 then redis.call('del', KEYS[1]); return 0 else return redis.call('decr', KEYS[1]) end";
const sharedActiveGenerations = new Map();
const sharedActiveRefinements = new Map();

function isClientDisconnected(req) {
  return Boolean(req?.aborted || req?.res?.destroyed || req?.securityContext?.signal?.aborted);
}

async function awaitWithTimeout(promise, timeoutMs = 1500) {
  if (!promise) return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createBuildWorker({
  repository,
  learningLoop = null,
  options = {},
}) {
  const telemetryService = options?.telemetryService || null;
  const userRepository = options?.userRepository || null;
  const cloudTasks = options?.cloudTasks || null;
  const workerInstanceId = randomUUID();
  const activeGenerations = options?.activeGenerations || sharedActiveGenerations;
  const activeRefinements = options?.activeRefinements || sharedActiveRefinements;
  const committingBuilds = new Set();
  const localBuildJobs = new Map();
  const cancelWatchers = new Map();
  let localBuildJobsCleanup = null;
  let cancelSubscriber = null;
  let cancelSubscriberInit = null;
  let cancelHubUnsub = null;
  let promoteHubUnsub = null;
  let shuttingDown = false;

  const buildJobsRedis = () => {
    const client = options.redis || repository?.redis;
    return client?.isReady ? client : null;
  };
  const buildJobStore = options.buildJobStore || null;
  const backgroundExecutionLimiter = options.backgroundExecutionLimiter ||
    (options.detachBuildOnDisconnect ? createBackgroundExecutionLimiter({ redis: options.redis || repository?.redis }) : null);

  const tenantBuildJobStoreKey = (ownerId) => `tenants/${sha256(ownerId)}`;
  const buildJobsKey = (ownerId) => `helmer:build-jobs:v1:${sha256(ownerId)}`;
  const buildCancelKey = (ownerId, idempotencyKey) => `helmer:build-cancel:v1:${sha256(`${ownerId}:${idempotencyKey}`)}`;
  const buildPromoteAckKey = (ownerId, idempotencyKey) => `helmer:build-promote-ack:v1:${sha256(`${ownerId}:${idempotencyKey}`)}`;
  const createBuildCancelledError = () => Object.assign(new Error("Build explicitly cancelled by user"), { code: "BUILD_CANCELLED", status: 499 });

  const admitAstra = options.astraAdmission || createAstraBuildAdmission(options.redis || repository?.redis);
  const admitBuild = (ownerId, payload, operationId, phase, binding = payload.brief) =>
    payload.buildMode === "astra" ? admitAstra({ userId: ownerId, operationId, phase, brief: binding }) : null;
  const executionPayload = (payload, permit) => permit?.mode === "auto"
    ? { ...payload, buildMode: "auto", fasterThinkingLevel: undefined }
    : payload;
  const astraReceiptSecret = options.astraReceiptSecret || process.env.AUTH_SECRET || process.env.SESSION_SECRET;

  function astraReceipt(strategy, ownerId) {
    if (!astraReceiptSecret || !strategy?.orchestration?.generatorModel) return null;
    const { orchestration, ...content } = strategy;
    return createHmac("sha256", astraReceiptSecret)
      .update(JSON.stringify(canonicalizeBuildValue(["astra-autofallback-v1", ownerId, orchestration.generatorModel, content])))
      .digest("base64url");
  }

  function executionResult(strategy, permit, ownerId) {
    if (permit?.mode !== "auto") return strategy;
    const receipt = astraReceipt(strategy, ownerId);
    return {
      ...strategy,
      orchestration: {
        ...strategy.orchestration,
        buildMode: "auto",
        astraUsage: {
          requestedModel: "gpt-6.3-astra",
          effectiveMode: "auto",
          reason: "rolling_limit",
          ...(receipt ? { receipt } : {}),
        },
      },
    };
  }

  function verifyAstraReceipt(strategy, ownerId) {
    const metadata = strategy?.orchestration?.astraUsage;
    if (!metadata) return;
    const expected = astraReceipt(strategy, ownerId);
    if (expected && metadata.receipt && timingSafeEqual(Buffer.from(metadata.receipt), Buffer.from(expected))) {
      strategy.orchestration.buildMode = "auto";
    } else {
      delete strategy.orchestration.astraUsage;
    }
  }

  async function finishAstra(permit, success) {
    try { await permit?.finish?.(success); }
    catch { console.warn("Astra admission settlement unavailable"); }
  }

  async function withAstra(permit, execute) {
    let success = false;
    try {
      const result = await astraDispatchContext.run(permit, execute);
      success = true;
      return result;
    } finally {
      await finishAstra(permit, success);
    }
  }

  async function observeBuild(req, operation, payload, signal, execute, savedId = null) {
    const observer = req ? options.splitView?.observe(req, operation, payload, signal, savedId) : null;
    try {
      const result = await execute(observer);
      if (observer) {
        if (operation === "assessing") observer.finish(result.assessment);
        else {
          observer.finish(
            result.savedRecord?.strategy || result.result || result.strategy?.strategy || result.strategy,
            result.savedRecord?.id || savedId,
            { forceGrounded: result.splitGrounded === true },
          );
        }
        await observer.flush();
      }
      return result;
    } catch (error) {
      if (error?.continuesInBackground !== true) observer?.fail();
      throw error;
    }
  }

  const generationServices = options.generationServices || {
    assessBrief: (payload) => assessBrief(payload, options.buildOrchestrator),
    generateStrategy: (payload) => generateStrategy(payload, options.buildOrchestrator),
    refineStrategy: (payload, ownerId, signal, personalization, onChunk, onUsage) =>
      refineStrategy(payload, ownerId, signal, personalization, onChunk, onUsage, options.buildOrchestrator),
  };

  const decisionRouter = options?.decisionRouter;
  const resolvePreFlightBuildDecision = async ({ payload, existingStrategy = null, isBriefGeneration = true, signal }) => {
    const savedBuildMode = existingStrategy?.orchestration?.buildMode;
    const effectiveBuildMode = payload.buildMode || (["faster", "neon"].includes(savedBuildMode) ? savedBuildMode : "auto");
    if (!decisionRouter || effectiveBuildMode !== "auto") {
      return { buildDecision: null, effectiveBuildMode };
    }
    const promptText = payload.action === "custom" ? payload.request : (payload.brief || "");
    const existingSummary = existingStrategy?.summary || payload.strategy?.summary || "";
    try {
      const decision = await decisionRouter.routeBuild({
        prompt: promptText,
        hasAttachments: Boolean(payload.hasAttachments),
        isBriefGeneration,
        hasExistingBrief: Boolean(existingStrategy || payload.strategy),
        existingBriefSummary: existingSummary,
        signal,
      });
      if (!decision || typeof decision !== "object" || !decision.targetModel || !decision.thinkingLevel) {
        return {
          buildDecision: deterministicBuildFallbackRoute({
            prompt: promptText,
            hasExistingBrief: Boolean(existingStrategy || payload.strategy),
            existingBriefSummary: existingSummary,
            fallbackReason: "decision_invalid_format",
          }),
          effectiveBuildMode,
        };
      }
      return { buildDecision: decision, effectiveBuildMode };
    } catch (error) {
      assertExecutionActive(error, signal);
      if (error?.isSafetyBlock || ["AI_SAFETY_BLOCKED", "AI_CONTENT_BLOCKED"].includes(error?.code)) throw error;
      console.warn("[Build decision] Pre-flight routing failed; using deterministic local fallback", {
        code: error?.code || "DECISION_ERROR",
      });
      return {
        buildDecision: deterministicBuildFallbackRoute({
          prompt: promptText,
          hasExistingBrief: Boolean(existingStrategy || payload.strategy),
          existingBriefSummary: existingSummary,
          fallbackReason: "decision_exception",
        }),
        effectiveBuildMode,
      };
    }
  };

  const publishBuildEvent = (ownerId, idempotencyKey, event) => {
    const r = buildJobsRedis();
    if (!r || typeof r.publish !== "function") return;
    void r.publish(buildEventsChannel(ownerId, idempotencyKey), JSON.stringify(event)).catch(() => {});
  };

  function abortLocalBuildByKey(requestKey, ownerId) {
    if (committingBuilds.has(requestKey)) return false;
    const cancelError = createBuildCancelledError();
    let aborted = false;
    const genEntry = activeGenerations.get(requestKey);
    if (genEntry && genEntry.ownerId === ownerId) {
      if (genEntry.securityContext) {
        genEntry.securityContext.explicitCancel = true;
        genEntry.securityContext.preCommitFailure = true;
      }
      genEntry.masterAbortController?.abort(cancelError);
      aborted = true;
    }
    const refineEntry = activeRefinements.get(requestKey);
    if (refineEntry && (!refineEntry.ownerId || refineEntry.ownerId === ownerId)) {
      if (refineEntry.baseContext) {
        refineEntry.baseContext.explicitCancel = true;
        refineEntry.baseContext.preCommitFailure = true;
      }
      refineEntry.abortController?.abort(cancelError);
      aborted = true;
    }
    const watchers = cancelWatchers.get(requestKey);
    if (watchers) {
      for (const notify of [...watchers]) {
        try { notify(cancelError); } catch {}
      }
    }
    return aborted;
  }

  async function handleRemotePromoteSignal(ownerId, idempotencyKey) {
    if (!ownerId || !idempotencyKey) return;
    const entry = activeGenerations.get(`${ownerId}:${idempotencyKey}`);
    if (!entry || entry.ownerId !== ownerId) return;
    const r = buildJobsRedis();
    const ackKey = buildPromoteAckKey(ownerId, idempotencyKey);
    try {
      const outcome = await entry.promoteToBackground?.({ allowReclaim: true });
      if (r && outcome?.background) {
        await r.set(ackKey, JSON.stringify({ ok: true }), { EX: 30 }).catch(() => {});
      } else if (r) {
        await r.set(ackKey, JSON.stringify({ ok: false, error: { code: "JOB_ALREADY_FINISHED", status: 409, error: "Strategiya generasiyası artıq tamamlanıb." } }), { EX: 30 }).catch(() => {});
      }
    } catch (err) {
      if (r) {
        await r.set(ackKey, JSON.stringify({ ok: false, error: publicBuildFailure(err) }), { EX: 30 }).catch(() => {});
      }
    }
  }

  function ensureCancelSubscriber() {
    if (shuttingDown || cancelHubUnsub || cancelSubscriber?.isOpen || cancelSubscriberInit) return;
    if (options.pubsubHub?.isSupported?.()) {
      cancelSubscriberInit = Promise.all([
        options.pubsubHub.subscribe(buildCancelChannel, (raw) => {
          try {
            const msg = JSON.parse(raw);
            if (!msg?.ownerId || !msg?.idempotencyKey) return;
            abortLocalBuildByKey(`${msg.ownerId}:${msg.idempotencyKey}`, msg.ownerId);
          } catch {}
        }).then((unsub) => { cancelHubUnsub = unsub; }),
        options.pubsubHub.subscribe(buildPromoteChannel, (raw) => {
          try {
            const msg = JSON.parse(raw);
            if (!msg?.ownerId || !msg?.idempotencyKey) return;
            void handleRemotePromoteSignal(msg.ownerId, msg.idempotencyKey);
          } catch {}
        }).then((unsub) => { promoteHubUnsub = unsub; }),
      ]).catch(() => {}).finally(() => {
        cancelSubscriberInit = null;
      });
      return;
    }
    const r = buildJobsRedis();
    if (!r || typeof r.duplicate !== "function") return;
    cancelSubscriberInit = (async () => {
      let sub;
      try {
        sub = r.duplicate({ socket: { keepAlive: true, keepAliveInitialDelay: 15000, connectTimeout: 10000 } });
        cancelSubscriber = sub;
        sub.on?.("error", () => {});
        await sub.connect();
        await sub.subscribe(buildCancelChannel, (raw) => {
          try {
            const msg = JSON.parse(raw);
            if (!msg?.ownerId || !msg?.idempotencyKey) return;
            abortLocalBuildByKey(`${msg.ownerId}:${msg.idempotencyKey}`, msg.ownerId);
          } catch {}
        });
        await sub.subscribe(buildPromoteChannel, (raw) => {
          try {
            const msg = JSON.parse(raw);
            if (!msg?.ownerId || !msg?.idempotencyKey) return;
            void handleRemotePromoteSignal(msg.ownerId, msg.idempotencyKey);
          } catch {}
        });
      } catch {
        if (sub?.isOpen) sub.destroy?.();
        cancelSubscriber = null;
      } finally {
        cancelSubscriberInit = null;
      }
    })();
  }

  async function isBuildCancelled(ownerId, idempotencyKey) {
    if (!ownerId || !idempotencyKey) return false;
    if (localBuildJobs.get(ownerId)?.some((job) => job.idempotencyKey === idempotencyKey &&
        job.status === "cancelled" && Date.now() - job.updatedAt < 300_000)) return true;
    const r = buildJobsRedis();
    if (!r || typeof r.get !== "function") return false;
    try {
      return (await r.get(buildCancelKey(ownerId, idempotencyKey))) === "1";
    } catch {
      return false;
    }
  }

  function watchBuildCancellation(ownerId, idempotencyKey, onCancel) {
    if (!ownerId || !idempotencyKey || typeof onCancel !== "function") return () => {};
    const requestKey = `${ownerId}:${idempotencyKey}`;
    let stopped = false;
    let triggered = false;
    const trigger = (err) => {
      if (stopped || triggered) return;
      triggered = true;
      onCancel(err || createBuildCancelledError());
    };
    let set = cancelWatchers.get(requestKey);
    if (!set) {
      set = new Set();
      cancelWatchers.set(requestKey, set);
    }
    set.add(trigger);
    ensureCancelSubscriber();
    let checking = false;
    const check = async () => {
      if (stopped || triggered || checking) return;
      checking = true;
      try {
        if (await isBuildCancelled(ownerId, idempotencyKey)) trigger(createBuildCancelledError());
      } finally {
        checking = false;
      }
    };
    void check();
    const timer = buildJobsRedis() ? setInterval(() => { void check(); }, 1500) : null;
    timer?.unref?.();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      const current = cancelWatchers.get(requestKey);
      if (current) {
        current.delete(trigger);
        if (current.size === 0) cancelWatchers.delete(requestKey);
      }
    };
  }

  async function saveOwnerBuildJob(ownerId, patch, { checkpoint = false } = {}) {
    if (!ownerId || !patch?.idempotencyKey) return null;
    const now = Date.now();
    const record = {
      idempotencyKey: String(patch.idempotencyKey),
      ownerId,
      operation: patch.operation || "generate",
      status: patch.status || "running",
      stage: patch.stage || patch.status || "running",
      dispatchState: patch.dispatchState || null,
      ...(patch.dispatchMode ? { dispatchMode: patch.dispatchMode } : {}),
      ...(patch.dispatchUncertain !== undefined ? { dispatchUncertain: Boolean(patch.dispatchUncertain) } : {}),
      ...(patch.modelTier ? { modelTier: String(patch.modelTier).slice(0, 60) } : {}),
      ...(Number.isInteger(patch.leaseEpoch) ? { leaseEpoch: patch.leaseEpoch } : {}),
      ...(patch.activeAttemptId !== undefined ? { activeAttemptId: patch.activeAttemptId } : {}),
      title: typeof patch.title === "string" ? patch.title.slice(0, 140) : "",
      savedId: patch.savedId || null,
      ...(typeof patch.autoSave === "boolean" ? { autoSave: patch.autoSave } : {}),
      ...(typeof patch.background === "boolean" ? { background: patch.background } : {}),
      startedAt: patch.startedAt || now,
      updatedAt: now,
      completedAt: patch.completedAt || null,
      ...(patch.failure ? { failure: patch.failure } : {}),
      workerInstanceId: patch.workerInstanceId || workerInstanceId,
    };
    const updateList = (existing = [], ttlMs = BUILD_JOB_TTL_MS, maxEntries = 5) => {
      const list = Array.isArray(existing) ? existing : [];
      const filtered = list.filter(
        (item) => item && item.ownerId === ownerId && item.idempotencyKey !== record.idempotencyKey && (now - (item.updatedAt || item.startedAt || 0)) < ttlMs,
      );
      const prev = list.find(
        (item) => item?.ownerId === ownerId && item.idempotencyKey === record.idempotencyKey && now - (item.updatedAt || item.startedAt || 0) < ttlMs,
      );
      if (record.status === "cancelled" && ["completed", "failed", "interrupted"].includes(prev?.status)) return existing;
      if ((record.status === "running" || record.status === "queued") && TERMINAL_JOB_STATUSES.has(prev?.status)) return existing;
      // Fencing: reject stale attempt writes when a newer leaseEpoch or activeAttemptId holds the job.
      if (Number.isInteger(prev?.leaseEpoch) && Number.isInteger(record.leaseEpoch)) {
        if (record.leaseEpoch < prev.leaseEpoch) return existing;
        if (
          record.leaseEpoch === prev.leaseEpoch &&
          prev.activeAttemptId &&
          record.activeAttemptId &&
          prev.activeAttemptId !== record.activeAttemptId
        ) {
          return existing;
        }
      }
      const resolvedDispatchState = prev?.dispatchState === "settled"
        ? "settled"
        : (record.dispatchState || prev?.dispatchState || "pre_dispatch");
      const merged = {
        ...record,
        executionFence: (prev?.executionFence || 0) + 1,
        leaseEpoch: Number.isInteger(record.leaseEpoch) ? record.leaseEpoch : prev?.leaseEpoch,
        activeAttemptId: record.activeAttemptId !== undefined ? record.activeAttemptId : prev?.activeAttemptId,
        dispatchMode: record.dispatchMode || prev?.dispatchMode || "in_process",
        dispatchState: resolvedDispatchState,
        dispatchUncertain: record.dispatchUncertain ?? prev?.dispatchUncertain ?? (record.status === "interrupted" && resolvedDispatchState === "dispatched"),
        modelTier: record.modelTier || prev?.modelTier || null,
        startedAt: prev?.startedAt || record.startedAt,
        title: record.title || prev?.title || "",
        autoSave: record.autoSave ?? prev?.autoSave,
        background: typeof record.background === "boolean" ? record.background : Boolean(prev?.background),
      };
      return [merged, ...filtered].slice(0, maxEntries);
    };
    const nextLocal = updateList(localBuildJobs.get(ownerId));
    localBuildJobs.set(ownerId, nextLocal);
    if (!localBuildJobsCleanup) {
      localBuildJobsCleanup = setInterval(() => {
        const expiresBefore = Date.now() - BUILD_JOB_TTL_MS;
        for (const [owner, jobs] of localBuildJobs) {
          const live = jobs.filter((job) => job.updatedAt > expiresBefore);
          if (live.length) localBuildJobs.set(owner, live);
          else localBuildJobs.delete(owner);
        }
        if (!localBuildJobs.size) {
          clearInterval(localBuildJobsCleanup);
          localBuildJobsCleanup = null;
        }
      }, BUILD_JOB_TTL_MS);
      localBuildJobsCleanup.unref();
    }
    let durableOk = true;
    if (checkpoint && buildJobStore) {
      try {
        await buildJobStore.mutate(tenantBuildJobStoreKey(ownerId), (current) => ({
          value: updateList(current, BUILD_JOB_DURABLE_TTL_MS, 10),
          result: true,
        }));
      } catch {
        durableOk = false;
      }
    }
    const r = buildJobsRedis();
    if (r) {
      try {
        const key = buildJobsKey(ownerId);
        for (let attempt = 0; attempt < 5; attempt++) {
          const raw = await r.get(key);
          const parsed = raw ? JSON.parse(raw) : [];
          const merged = updateList(parsed);
          if (merged === parsed || await r.eval(
            "if (redis.call('get', KEYS[1]) or '') ~= ARGV[1] then return 0 end; redis.call('set', KEYS[1], ARGV[2], 'PX', ARGV[3]); return 1",
            { keys: [key], arguments: [raw || "", JSON.stringify(merged), String(BUILD_JOB_TTL_MS)] },
          )) return durableOk;
        }
      } catch {}
    }
    return !(options.redis || repository?.redis) && durableOk;
  }

  async function readOwnerBuildJobs(ownerId) {
    if (!ownerId) return [];
    const now = Date.now();
    let jobs = localBuildJobs.get(ownerId) || [];
    const r = buildJobsRedis();
    if (!r && (options.redis || repository?.redis)) {
      throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
    }
    if (r) {
      const raw = await r.get(buildJobsKey(ownerId));
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) jobs = parsed;
    }
    if (buildJobStore) {
      try {
        const durable = await buildJobStore.read(tenantBuildJobStoreKey(ownerId));
        if (Array.isArray(durable) && durable.length) {
          const byKey = new Map();
          for (const item of [...durable, ...jobs]) {
            if (!item || item.ownerId !== ownerId || !item.idempotencyKey) continue;
            const prev = byKey.get(item.idempotencyKey);
            if (!prev) {
              byKey.set(item.idempotencyKey, item);
              continue;
            }
            const prevTerm = TERMINAL_JOB_STATUSES.has(prev.status);
            const curTerm = TERMINAL_JOB_STATUSES.has(item.status);
            if ((curTerm && !prevTerm) || (curTerm === prevTerm && (item.updatedAt || 0) >= (prev.updatedAt || 0))) {
              byKey.set(item.idempotencyKey, item);
            }
          }
          jobs = [...byKey.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        }
      } catch {}
    }
    return jobs.filter((item) => item && item.ownerId === ownerId && (now - (item.updatedAt || item.startedAt || 0)) < BUILD_JOB_TTL_MS);
  }

  async function settleStaleQueuedJob(ownerId, job) {
    if (job?.status !== "queued" || job.dispatchMode !== "cloud_tasks" ||
        Date.now() - (job.updatedAt || job.startedAt || 0) < BUILD_QUEUE_STALE_MS) return job;
    const operation = job.operation === "refine" ? "refine" : "generate";
    const backend = await readExecutionStatus({
      ownerId,
      idempotencyKey: job.idempotencyKey,
      operation,
      redis: options.redis || repository?.redis,
      locksDir: repository?.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
      storage: options.leaseStorage,
      requireRedisAuthority: true,
    });
    if (backend.running || backend.result?.tracked?.result) return job;
    // Persist the terminal state so a late delivery cannot start a second paid run.
    const settled = {
      idempotencyKey: job.idempotencyKey,
      operation,
      status: "interrupted",
      stage: "interrupted",
      dispatchState: "settled",
      dispatchUncertain: false,
      completedAt: Date.now(),
      failure: publicBuildFailure({ code: "BUILD_INTERRUPTED", status: 503 }),
    };
    await saveOwnerBuildJob(ownerId, settled, { checkpoint: true });
    await clearTaskInput(ownerId, job.idempotencyKey);
    await backgroundExecutionLimiter?.releaseUnowned({
      ownerId, kind: "build", operationId: job.idempotencyKey,
    }).catch(() => {});
    return { ...job, ...settled };
  }

  async function listOwnerBuildJobs(ownerId) {
    const recent = await readOwnerBuildJobs(ownerId);
    if (recent.length === 0) return [];
    const now = Date.now();
    let tenantRecords = null;
    const loadTenantRecords = async () => {
      if (tenantRecords !== null) return tenantRecords;
      tenantRecords = typeof repository.readTenant === "function"
        ? await repository.readTenant(ownerId, { coalesce: false })
        : await repository.readAll(ownerId);
      return tenantRecords;
    };
    const reconciled = [];
    for (const item of recent) {
      const job = await settleStaleQueuedJob(ownerId, item);
      const requestKey = `${ownerId}:${job.idempotencyKey}`;
      if (job.status === "queued") {
        reconciled.push({ ...job, status: "running", stage: job.stage || "queued" });
        continue;
      }
      if (job.status === "running") {
        const localRunning = (job.operation === "refine" ? activeRefinements : activeGenerations).has(requestKey);
        if (localRunning) {
          reconciled.push(job);
          continue;
        }
        const records = await loadTenantRecords();
        const saved = records.find((rec) => rec.ownerId === ownerId && !isExpiredGroundedStrategyRecord(rec) &&
          (job.operation === "refine"
            ? rec.versions?.some((version) => version.clientSaveId === job.idempotencyKey)
            : rec.clientSaveId === job.idempotencyKey && rec.saveOrigin !== "manual"));
        if (saved) {
          reconciled.push({
            ...job,
            status: "completed",
            stage: "completed",
            savedId: saved.id,
            title: saved.title || saved.strategy?.title || job.title,
            completedAt: saved.createdAt ? Date.parse(saved.createdAt) || now : now,
          });
          continue;
        }
        const backend = await readExecutionStatus({
          ownerId,
          idempotencyKey: job.idempotencyKey,
          operation: job.operation === "refine" ? "refine" : "generate",
          redis: options.redis || repository?.redis,
          locksDir: repository?.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
          storage: options.leaseStorage,
          requireRedisAuthority: job.operation !== "refine",
        });
        if (backend.running) {
          reconciled.push(job);
        } else if (backend.result?.tracked?.result) {
          reconciled.push({
            ...job,
            status: "completed",
            stage: "completed",
            savedId: backend.result.tracked.savedRecord?.id || null,
            title: backend.result.tracked.result?.title || job.title,
            completedAt: now,
          });
        } else {
          void backgroundExecutionLimiter?.releaseUnowned({
            ownerId,
            kind: "build",
            operationId: job.idempotencyKey,
          }).catch(() => {});
          reconciled.push({
            ...job,
            status: "interrupted",
            stage: "interrupted",
            completedAt: now,
            failure: publicBuildFailure({ code: "BUILD_INTERRUPTED", status: 503 }),
          });
        }
      } else {
        reconciled.push(job);
      }
    }
    return reconciled.map(({ workerInstanceId: _wid, ...pub }) => ({ ...pub, background: Boolean(pub.background) }));
  }

  async function findSavedGeneration(ownerId, idempotencyKey, payload, fingerprint) {
    const tenantRecords = typeof repository.readTenant === "function"
      ? await repository.readTenant(ownerId)
      : await repository.readAll(ownerId);
    const existingSaved = tenantRecords.find((r) => r.clientSaveId === idempotencyKey && r.saveOrigin !== "manual");
    if (!existingSaved || isExpiredGroundedStrategyRecord(existingSaved)) return null;
    if (existingSaved.payloadFingerprint) {
      const matchesCanonical = existingSaved.payloadFingerprint === fingerprint;
      const matchesLegacy = !["astra", "neon"].includes(payload.buildMode) && payload.webSearch === undefined &&
        existingSaved.payloadFingerprint === computeLegacyBuildPayloadFingerprint("generate", payload);
      if (!matchesCanonical && !matchesLegacy) {
        throw Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
          code: "IDEMPOTENCY_CONFLICT",
          status: 409,
        });
      }
    } else {
      const savedBrief = typeof existingSaved.brief === "string" ? existingSaved.brief.trim() : "";
      const reqBrief = typeof payload.brief === "string" ? payload.brief.trim() : "";
      const savedAnswers = JSON.stringify(canonicalizeBuildValue(existingSaved.clarification?.answers || []));
      const reqAnswers = JSON.stringify(canonicalizeBuildValue(payload.answers || []));
      const savedBuildMode = existingSaved.strategy?.orchestration?.buildMode;
      const reqBuildMode = payload.buildMode;
      if (
        savedBrief !== reqBrief ||
        savedAnswers !== reqAnswers ||
        payload.webSearch !== undefined ||
        ((savedBuildMode || ["astra", "neon"].includes(reqBuildMode)) && reqBuildMode && savedBuildMode !== reqBuildMode)
      ) {
        throw Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
          code: "IDEMPOTENCY_CONFLICT",
          status: 409,
        });
      }
    }
    return {
      result: existingSaved.strategy,
      interactionId: existingSaved.learningInteractionId || null,
      savedRecord: existingSaved,
      fromStore: true,
    };
  }

  async function saveTaskInput(ownerId, buildId, input) {
    if (!buildJobStore) {
      throw Object.assign(new Error("Build job store unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
    }
    await buildJobStore.mutate(buildTaskInputKey(ownerId, buildId), () => ({
      value: { ...input, savedAt: Date.now() },
      result: true,
    }));
  }

  async function readTaskInput(ownerId, buildId) {
    if (!buildJobStore) return null;
    return buildJobStore.read(buildTaskInputKey(ownerId, buildId)).catch(() => null);
  }

  async function clearTaskInput(ownerId, buildId) {
    if (!buildJobStore) return;
    await buildJobStore.mutate(buildTaskInputKey(ownerId, buildId), () => ({
      value: null,
      result: true,
    })).catch(() => {});
  }

  function handleNoSubscribersDisconnect(entry, user) {
    if (!entry || entry.subscribers?.size > 0 || entry.settled || entry.backgroundPromoted) return;
    if (!options.detachBuildOnDisconnect || !user) {
      entry.masterAbortController?.abort();
      return;
    }
    if (typeof entry.promoteToBackground !== "function") {
      entry.masterAbortController?.abort(Object.assign(new Error("Build disconnected"), { code: "BUILD_DISCONNECTED", status: 503 }));
      return;
    }
    void entry.promoteToBackground()
      .then((res) => {
        if (!res?.background && !entry.backgroundPromoted && !entry.settled) {
          entry.masterAbortController?.abort(Object.assign(new Error("Build disconnected"), { code: "BUILD_DISCONNECTED", status: 503 }));
        }
      })
      .catch((err) => {
        if (!entry.backgroundPromoted && !entry.settled) {
          entry.masterAbortController?.abort(
            err && typeof err.code === "string"
              ? err
              : Object.assign(new Error("Build disconnected"), { code: "BUILD_DISCONNECTED", status: 503 }),
          );
        }
      });
  }

  async function runGenerationAttempt({
    payload,
    ownerId,
    user,
    req = null,
    fingerprint,
    requestKey,
    distLock,
    masterAbortController,
    generationSignal,
    entryRef,
    onChunkListeners = new Map(),
    autoSavePreference = undefined,
    language = "az",
    modelImprovement = false,
    privacySnapshot = null,
    cloudTaskMode = false,
    attemptId = null,
    leaseEpoch = undefined,
    isFinalAttempt = true,
  }) {
    let permit = null;
    let success = false;
    let isExplicitCancel = false;
    let jobStarted = false;
    let dispatchState = "pre_dispatch";
    /** @type {{key: string, token: string} | null} */
    let commitMarker = null;
    const redis = options?.redis || repository?.redis || null;

    try {
      if (await isBuildCancelled(ownerId, payload.idempotencyKey)) {
        if (req?.securityContext) {
          req.securityContext.explicitCancel = true;
          req.securityContext.preCommitFailure = true;
        }
        const cancelError = createBuildCancelledError();
        masterAbortController.abort(cancelError);
        throw cancelError;
      }

      const completed = await findSavedGeneration(ownerId, payload.idempotencyKey, payload, fingerprint);
      if (completed) {
        return { tracked: completed, outcome: "completed" };
      }

      const cached = await distLock.readResult();
      if (cached) {
        if (cached.fingerprint !== fingerprint) {
          throw Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
            code: "IDEMPOTENCY_CONFLICT",
            status: 409,
          });
        }
        const replayRecord = cached.tracked?.savedRecord || cached.tracked?.result || null;
        if (!replayRecord || !isExpiredGroundedStrategyRecord(replayRecord)) {
          return { tracked: cached.tracked, outcome: "completed" };
        }
      }

      generationSignal.throwIfAborted();
      await distLock.assertOwned();

      if (user) {
        const previous = (await readOwnerBuildJobs(ownerId)).find((job) => job.idempotencyKey === payload.idempotencyKey);
        if (
          (!cloudTaskMode && previous?.status === "running") ||
          (previous?.status === "interrupted" && (previous.dispatchUncertain || previous.dispatchState === "dispatched"))
        ) {
          throw Object.assign(new Error("The previous Build stopped before publishing a result"), {
            code: cloudTaskMode ? "BUILD_DISPATCH_UNCERTAIN" : "BUILD_INTERRUPTED",
            status: 503,
          });
        }
        if (cloudTaskMode && previous?.dispatchState === "dispatched") {
          throw Object.assign(new Error("The previous Build dispatch state is uncertain"), {
            code: "BUILD_DISPATCH_UNCERTAIN",
            status: 503,
          });
        }
      }

      generationSignal.throwIfAborted();
      permit = await admitBuild(user?.id || ownerId, payload, payload.idempotencyKey, "generate");
      if (user) {
        jobStarted = true;
        const registered = await saveOwnerBuildJob(ownerId, {
          idempotencyKey: payload.idempotencyKey,
          operation: "generate",
          status: "running",
          stage: "generating",
          dispatchState: "pre_dispatch",
          dispatchMode: cloudTaskMode ? "cloud_tasks" : "in_process",
          dispatchUncertain: false,
          leaseEpoch,
          activeAttemptId: attemptId,
          modelTier: payload.buildMode || "auto",
          autoSave: typeof autoSavePreference === "boolean" ? autoSavePreference : user.settings?.autoSaveStrategies !== false,
          background: Boolean(entryRef?.backgroundPromoted),
          title: payload.brief.trim().slice(0, 80),
        }, { checkpoint: true });
        if (!registered) {
          throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
        }
      }

      const trackedOutcome = await astraDispatchContext.run(permit, () =>
        observeBuild(req, "generating", payload, generationSignal, async (splitObserver) => {
          generationSignal.throwIfAborted();
          const effectivePayload = executionPayload(payload, permit);
          const personalizationContext = buildStrategyPersonalizationContext({ user });
          const marketMode = detectTargetMarket({ brief: payload.brief, answers: payload.answers });
          const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
            payload: effectivePayload,
            isBriefGeneration: true,
            signal: generationSignal,
          });
          let modelTier = payload.buildMode || "auto";
          const currentEntry = entryRef || activeGenerations.get(requestKey);
          const executionStartedAt = Date.now();

          const tracked = await runTrackedBuild({
            learningLoop,
            telemetryService,
            ownerId,
            taskType: "build_generate",
            userPrompt: payload.brief,
            relevantContext: {
              personalizationApplied: Boolean(personalizationContext),
              language,
              marketMode,
              decisionRouterSource: buildDecision?.routerSource,
            },
            awaitPostHooks: cloudTaskMode,
            execute: (onUsage) =>
              generationServices.generateStrategy({
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language,
                ownerId,
                personalizationContext,
                signal: generationSignal,
                onUsage,
                splitObserver,
                onDispatchIntent: async (info) => {
                  dispatchState = "dispatched";
                  modelTier = info?.model || modelTier;
                  if (currentEntry) {
                    currentEntry.dispatchState = "dispatched";
                    currentEntry.currentStage = "provider_dispatched";
                  }
                  if (user) {
                    await saveOwnerBuildJob(ownerId, {
                      idempotencyKey: payload.idempotencyKey,
                      operation: "generate",
                      status: "running",
                      stage: "provider_dispatched",
                      dispatchState: "dispatched",
                      leaseEpoch,
                      activeAttemptId: attemptId,
                      background: Boolean(currentEntry?.backgroundPromoted),
                      modelTier,
                    }, { checkpoint: true });
                  }
                },
                onProgress: (stageName, info) => {
                  if (info?.model) modelTier = info.model;
                  if (currentEntry) currentEntry.currentStage = stageName;
                  if (user) {
                    void saveOwnerBuildJob(ownerId, {
                      idempotencyKey: payload.idempotencyKey,
                      operation: "generate",
                      status: "running",
                      stage: stageName,
                      dispatchState,
                      leaseEpoch,
                      activeAttemptId: attemptId,
                      background: Boolean(currentEntry?.backgroundPromoted),
                      modelTier,
                    }).catch(() => {});
                  }
                },
                onChunk: (chunkInfo) => {
                  for (const listener of onChunkListeners.values()) {
                    try { listener(chunkInfo); } catch {}
                  }
                  if (cloudTaskMode) {
                    publishBuildEvent(ownerId, payload.idempotencyKey, { type: "chunk", ...chunkInfo });
                  }
                },
              }),
            onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
            modelImprovement,
            privacySnapshot,
            splitContextUsed: () => splitObserver?.contextUsed,
          });

          if (entryRef?.promotePromise) {
            await entryRef.promotePromise.catch(() => {});
          }
          generationSignal.throwIfAborted();
          if (await isBuildCancelled(ownerId, payload.idempotencyKey)) {
            if (req?.securityContext) {
              req.securityContext.explicitCancel = true;
              req.securityContext.preCommitFailure = true;
            }
            const cancelError = createBuildCancelledError();
            masterAbortController.abort(cancelError);
            throw cancelError;
          }
          await distLock.assertOwned();
          await assertExecutionAuthorized(generationSignal);

          const strategy = executionResult(tracked.result, permit, ownerId);
          const isGroundedGeneration =
            isGroundedStrategyRecord(strategy) ||
            Boolean(tracked.providerMeta?.stageMetrics?.some((stage) => stage.groundingActive));
          if (isGroundedGeneration) {
            if (typeof repository.rememberProvenance === "function") {
              await repository.rememberProvenance(ownerId, strategy, {
                clientSaveId: payload.idempotencyKey,
                forceGrounded: true,
              });
            } else {
              rememberGroundedStrategyProvenance(ownerId, strategy, {
                clientSaveId: payload.idempotencyKey,
                forceGrounded: true,
              });
            }
          }

          const isGuest = !user && (Boolean(req?.securityContext?.guest) || String(ownerId || "").startsWith("guest_"));
          const shouldAutoSave = isGuest
            ? false
            : autoSavePreference !== undefined
              ? autoSavePreference
              : (user?.settings?.autoSaveStrategies !== false);

          generationSignal.throwIfAborted();
          if (user && redis) {
            if (!redis.isReady) {
              throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
            }
            const key = buildCancelKey(ownerId, payload.idempotencyKey);
            const token = `commit:${distLock.token}`;
            if (!await redis.set(key, token, { NX: true, EX: 300 })) {
              if (await isBuildCancelled(ownerId, payload.idempotencyKey)) throw createBuildCancelledError();
              throw Object.assign(new Error("Build publication unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
            }
            commitMarker = { key, token };
          }
          generationSignal.throwIfAborted();
          committingBuilds.add(requestKey);
          if (user) {
            await saveOwnerBuildJob(ownerId, {
              idempotencyKey: payload.idempotencyKey,
              operation: "generate",
              status: "running",
              stage: "committing",
              dispatchState,
              leaseEpoch,
              activeAttemptId: attemptId,
              modelTier,
            }, { checkpoint: true });
          }

          const execution = {
            startedAt: executionStartedAt,
            mode: payload.buildMode || "auto",
            effort: !payload.fasterThinkingLevel || permit?.mode === "auto"
              ? "auto"
              : String(strategy.orchestration?.thinkingLevel || strategy.orchestration?.fasterThinkingLevel || "").toLowerCase() || null,
          };

          let savedRecord = null;
          if (shouldAutoSave) {
            if (entryRef?.backgroundPromoted && user?.id === ownerId) {
              try {
                await options.buildCompletionEmails?.prepare({ ownerId, idempotencyKey: payload.idempotencyKey, execution });
              } catch {
                console.warn("Build email recovery index unavailable");
              }
            }
            const now = new Date().toISOString();
            req?.securityContext?.markMutationPending?.();
            savedRecord = await repository.create(
              {
                clientSaveId: payload.idempotencyKey,
                saveOrigin: "generate",
                payloadFingerprint: fingerprint,
                brief: payload.brief,
                answers: payload.answers,
                assumptions: payload.assumptions,
                strategy,
                versions: [
                  {
                    versionNumber: 1,
                    data: strategy,
                    changeRequest: "İlkin strategiya",
                    createdAt: now,
                  },
                ],
                learningInteractionId: tracked.interactionId,
              },
              ownerId,
            );
            if (!savedRecord) {
              throw Object.assign(new Error("Tenant was deleted during generation."), {
                code: "TENANT_DELETED",
                status: 404,
              });
            }
          }

          if (isGroundedGeneration && savedRecord) {
            if (typeof repository.rememberProvenance === "function") {
              await repository.rememberProvenance(ownerId, savedRecord, {
                id: savedRecord.id,
                clientSaveId: savedRecord.clientSaveId || payload.idempotencyKey,
                forceGrounded: true,
              });
            } else {
              rememberGroundedStrategyProvenance(ownerId, savedRecord, {
                id: savedRecord.id,
                clientSaveId: savedRecord.clientSaveId || payload.idempotencyKey,
                forceGrounded: true,
              });
            }
          }

          const completedResult = { ...tracked, result: savedRecord?.strategy || strategy, savedRecord };
          const escalatedToFlagship = Boolean(completedResult.result?.orchestration?.escalatedToFlagship);
          req?.securityContext?.recordIdempotentResult?.(200, {
            strategy: completedResult.result,
            savedStrategy: savedRecord ? publicBuildRecord(savedRecord) : null,
            savedId: savedRecord ? savedRecord.id : null,
            ...(escalatedToFlagship
              ? { escalatedToFlagship: true, routingTier: "flagship" }
              : (completedResult.result?.orchestration?.buildMode === "auto"
                ? { escalatedToFlagship: false, routingTier: "standard" }
                : {})),
          });
          if (!shouldAutoSave) {
            const buildRequest = { brief: payload.brief, answers: payload.answers, assumptions: payload.assumptions };
            await distLock.saveResult({ fingerprint, tracked: completedResult, buildRequest });
          }
          markProviderCostMilestone(req?.securityContext || executionContext.getStore(), "ai_result_committed");
          success = true;

          if (user) {
            const completedAt = Date.now();
            if (entryRef?.promotePromise) await entryRef.promotePromise.catch(() => {});
            const shouldEmail = Boolean(
              entryRef?.backgroundPromoted &&
              user.id === ownerId &&
              savedRecord?.ownerId === ownerId &&
              savedRecord.clientSaveId === payload.idempotencyKey &&
              savedRecord.saveOrigin === "generate",
            );
            await saveOwnerBuildJob(ownerId, {
              idempotencyKey: payload.idempotencyKey,
              operation: "generate",
              status: "completed",
              background: Boolean(entryRef?.backgroundPromoted),
              stage: "completed",
              dispatchState: "settled",
              dispatchUncertain: false,
              leaseEpoch,
              activeAttemptId: null,
              modelTier,
              title: savedRecord?.title || completedResult.result?.title || "",
              savedId: savedRecord ? savedRecord.id : null,
              completedAt,
            }, { checkpoint: true });
            if (shouldEmail) {
              const mailEvent = {
                ownerId,
                idempotencyKey: payload.idempotencyKey,
                savedId: savedRecord.id,
                execution: { ...execution, completedAt },
              };
              try {
                if (cloudTaskMode && typeof options.buildCompletionEmails?.deliverNow === "function") {
                  await options.buildCompletionEmails.deliverNow(mailEvent);
                } else {
                  await options.buildCompletionEmails?.enqueue?.(mailEvent);
                }
              } catch {
                console.warn("Build email enqueue failed");
              }
            }
          }

          if (cloudTaskMode) {
            publishBuildEvent(ownerId, payload.idempotencyKey, {
              type: "done",
              done: true,
              strategy: completedResult.result,
              savedStrategy: savedRecord ? publicBuildRecord(savedRecord) : null,
              savedId: savedRecord ? savedRecord.id : null,
              ...(escalatedToFlagship
                ? { escalatedToFlagship: true, routingTier: "flagship" }
                : (completedResult.result?.orchestration?.buildMode === "auto"
                  ? { escalatedToFlagship: false, routingTier: "standard" }
                  : {})),
            });
          }

          return { ...completedResult, splitGrounded: isGroundedGeneration };
        }),
      );

      return { tracked: trackedOutcome, outcome: "completed" };
    } catch (genError) {
      if (req?.securityContext && !req.securityContext.mutationPending && !req.securityContext.mutationCommitted) {
        req.securityContext.preCommitFailure = true;
      }
      const reason = typeof generationSignal.reason?.code === "string" ? generationSignal.reason : genError;
      isExplicitCancel = Boolean(req?.securityContext?.explicitCancel || reason?.code === "BUILD_CANCELLED");
      const reasonCode = String(reason?.code || "");
      const isTransient = ["SERVER_SHUTDOWN", "TASK_CLIENT_DISCONNECTED", "EXECUTION_UNAVAILABLE"].includes(reasonCode) ||
        reason?.transient === true;
      const currentEntry = entryRef || activeGenerations.get(requestKey);
      const wasDispatched = dispatchState === "dispatched" || currentEntry?.dispatchState === "dispatched";

      if (cloudTaskMode && isTransient && !wasDispatched && !isExplicitCancel && !isFinalAttempt) {
        if (user) {
          await saveOwnerBuildJob(ownerId, {
            idempotencyKey: payload.idempotencyKey,
            operation: "generate",
            status: "queued",
            stage: "retry_pending",
            dispatchState: "pre_dispatch",
            dispatchMode: "cloud_tasks",
            dispatchUncertain: false,
            leaseEpoch,
            activeAttemptId: null,
          }, { checkpoint: true });
        }
        return { outcome: "retry", code: reasonCode || "SERVER_SHUTDOWN" };
      }

      const isInterrupted = reasonCode === "SERVER_SHUTDOWN" || reason?.name === "AbortError" || isTransient;
      const failure = isExplicitCancel
        ? createBuildCancelledError()
        : isInterrupted
          ? { code: reasonCode === "SERVER_SHUTDOWN" ? "BUILD_INTERRUPTED" : (wasDispatched ? "BUILD_DISPATCH_UNCERTAIN" : "BUILD_DISCONNECTED"), status: 503 }
          : reason;

      if (user && (jobStarted || isExplicitCancel || cloudTaskMode)) {
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: payload.idempotencyKey,
          operation: "generate",
          status: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
          stage: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
          dispatchState: isInterrupted ? (currentEntry?.dispatchState || dispatchState || "pre_dispatch") : "settled",
          dispatchUncertain: Boolean(isInterrupted && wasDispatched),
          leaseEpoch,
          activeAttemptId: null,
          completedAt: Date.now(),
          failure: publicBuildFailure(failure),
        }, { checkpoint: true });
      }
      if (cloudTaskMode) {
        publishBuildEvent(ownerId, payload.idempotencyKey, {
          type: "error",
          ...publicBuildFailure(failure),
        });
      }
      throw isExplicitCancel ? failure : reason;
    } finally {
      if (entryRef) entryRef.settled = true;
      committingBuilds.delete(requestKey);
      if (commitMarker && !success) {
        await redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end; return 0",
          { keys: [commitMarker.key], arguments: [commitMarker.token] },
        ).catch(() => {});
      }
      await finishAstra(permit, success);
      const activeReservation = entryRef?.backgroundReservation || null;
      if (activeReservation) {
        if (success) {
          await activeReservation.commit("completed").catch(() => {});
        } else if (isExplicitCancel) {
          await activeReservation.commit("user_cancelled").catch(() => {});
        } else {
          await activeReservation.release().catch(() => {});
        }
      }
    }
  }

  function createEntryPromoteFn({ entry, ownerId, idempotencyKey, user, req = null, masterAbortController }) {
    return ({ allowReclaim = false } = {}) => {
      if (entry.backgroundPromoted) {
        return Promise.resolve({ ok: true, background: true, alreadyBackground: true, idempotencyKey });
      }
      if (entry.settled || masterAbortController.signal.aborted) {
        return Promise.resolve({ ok: false, status: "settled" });
      }
      if (entry.promotePromise) return entry.promotePromise;
      entry.promotePromise = (async () => {
        if (entry.backgroundPromoted) {
          return { ok: true, background: true, alreadyBackground: true, idempotencyKey };
        }
        if (entry.settled || masterAbortController.signal.aborted) {
          return { ok: false, status: "settled" };
        }
        if (!options.detachBuildOnDisconnect || !user) {
          throw Object.assign(new Error("Arxa fon icrası aktiv deyil."), { code: "BACKGROUND_DISABLED", status: 400 });
        }
        let reservation = null;
        try {
          if (backgroundExecutionLimiter) {
            reservation = await backgroundExecutionLimiter.reserve({
              ownerId,
              kind: "build",
              operationId: idempotencyKey,
              allowReclaim,
            });
          }
          if (entry.settled || masterAbortController.signal.aborted) {
            if (reservation) await reservation.release().catch(() => {});
            return { ok: false, status: "settled" };
          }
          entry.backgroundReservation = reservation;
          entry.backgroundPromoted = true;
          entry.detached = true;
          if (req?.securityContext) {
            req.securityContext.detachedBackground = true;
          }
          await saveOwnerBuildJob(ownerId, {
            idempotencyKey,
            operation: entry.operation || "generate",
            status: "running",
            stage: entry.currentStage || "generating",
            dispatchState: entry.dispatchState || "pre_dispatch",
            background: true,
          }, { checkpoint: true }).catch(() => {});
          return { ok: true, background: true, idempotencyKey };
        } catch (err) {
          if (reservation && !entry.backgroundPromoted) {
            await reservation.release().catch(() => {});
          }
          throw err;
        }
      })().finally(() => {
        entry.promotePromise = null;
      });
      return entry.promotePromise;
    };
  }

  async function getOrCreateGeneration({
    payload,
    ownerId,
    user,
    req,
    subscriberId = randomUUID(),
    onEntry = null,
    onChunk = null,
    language = "az",
    modelImprovement = false,
    privacySnapshot = null,
  }) {
    const fingerprint = computeBuildPayloadFingerprint("generate", payload);
    const requestKey = `${ownerId}:${payload.idempotencyKey}`;
    let reservationOwnedByPromise = false;
    let distLock = null;
    let backgroundLease = null;
    let releaseBackgroundGuard = null;
    let stopGenCancelWatch = null;
    let entryRef = null;

    try {
      const saved = await findSavedGeneration(ownerId, payload.idempotencyKey, payload, fingerprint);
      if (saved) return saved;

      const activeEntry = activeGenerations.get(requestKey);
      if (activeEntry) {
        if (activeEntry.fingerprint !== fingerprint) {
          throw Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə icra edilir."), {
            code: "IDEMPOTENCY_CONFLICT",
            status: 409,
          });
        }
        activeEntry.subscribers.add(subscriberId);
        if (onChunk) activeEntry.onChunkListeners.set(subscriberId, onChunk);
        if (onEntry) onEntry(activeEntry);
        return activeEntry.promise;
      }

      const redis = options?.redis || repository?.redis || null;
      const locksDir = repository?.strategiesDir
        ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks")
        : null;

      distLock = await acquireIdempotencyLock({
        ownerId,
        idempotencyKey: payload.idempotencyKey,
        operation: "generate",
        redis,
        locksDir,
        timeoutMs: 120000,
        storage: options.leaseStorage,
        requireRedisAuthority: true,
      });

      if (!distLock) {
        const maxWaitMs = Math.min(buildConfig.clientTimeoutMs || 300000, 300000);
        const pollStart = Date.now();
        while (Date.now() - pollStart < maxWaitMs) {
          if (req.aborted || req.res?.destroyed || req.securityContext?.signal?.aborted) {
            throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), { code: "CLIENT_ABORTED", status: 499 });
          }
          await new Promise((r) => setTimeout(r, 500));
          if (req.aborted || req.res?.destroyed || req.securityContext?.signal?.aborted) {
            throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), { code: "CLIENT_ABORTED", status: 499 });
          }
          const persisted = await findSavedGeneration(ownerId, payload.idempotencyKey, payload, fingerprint);
          if (persisted) return persisted;
          distLock = await acquireIdempotencyLock({
            ownerId,
            idempotencyKey: payload.idempotencyKey,
            operation: "generate",
            redis,
            locksDir,
            timeoutMs: 120000,
            storage: options.leaseStorage,
            requireRedisAuthority: true,
          });
          if (distLock) break;
        }
        if (!distLock) {
          throw Object.assign(new Error("Strategiya generasiyası başqa proses tərəfindən icra olunur."), {
            code: "EXECUTION_BUSY",
            status: 429,
          });
        }
      }

      const detached = Boolean(
        options.detachBuildOnDisconnect && user &&
        req.securityContext?.transferToBackground && req.detachAskExecutionGuard &&
        req.complete && !req.aborted && !req.res?.destroyed,
      );
      backgroundLease = detached ? req.securityContext.transferToBackground({ detachedBackground: false }) : null;
      releaseBackgroundGuard = detached ? req.detachAskExecutionGuard() : null;

      const masterAbortController = createExecutionController();
      const generationSignal = AbortSignal.any([
        masterAbortController.signal,
        distLock.signal,
        backgroundLease?.signal || req.securityContext?.signal,
      ].filter(Boolean));
      const subscribers = new Set([subscriberId]);
      const onChunkListeners = new Map();
      if (onChunk) onChunkListeners.set(subscriberId, onChunk);

      stopGenCancelWatch = watchBuildCancellation(ownerId, payload.idempotencyKey, (cancelError) => {
        if (req.securityContext) {
          req.securityContext.explicitCancel = true;
          req.securityContext.preCommitFailure = true;
        }
        masterAbortController.abort(cancelError);
      });

      const explicitAutoSave = typeof req?.body?.autoSave === "boolean" ? req.body.autoSave : undefined;
      const entry = {
        ownerId,
        idempotencyKey: payload.idempotencyKey,
        fingerprint,
        promise: null,
        masterAbortController,
        securityContext: req.securityContext || null,
        subscribers,
        onChunkListeners,
        detached: false,
        backgroundPromoted: false,
        backgroundReservation: null,
        settled: false,
        promotePromise: null,
        currentStage: "generating",
        dispatchState: "pre_dispatch",
        promoteToBackground: null,
      };
      entryRef = entry;
      entry.promoteToBackground = createEntryPromoteFn({
        entry,
        ownerId,
        idempotencyKey: payload.idempotencyKey,
        user,
        req,
        masterAbortController,
      });

      const generationPromise = (async () => {
        try {
          const outcome = await runGenerationAttempt({
            payload,
            ownerId,
            user,
            req,
            fingerprint,
            requestKey,
            distLock,
            masterAbortController,
            generationSignal,
            entryRef: entry,
            onChunkListeners,
            autoSavePreference: explicitAutoSave,
            language,
            modelImprovement,
            privacySnapshot,
            cloudTaskMode: false,
          });
          return outcome.tracked;
        } finally {
          stopGenCancelWatch();
          if (backgroundLease) {
            req.securityContext.isBackgroundJob = false;
            req.securityContext.detachedBackground = false;
            await Promise.allSettled([backgroundLease.release(), releaseBackgroundGuard?.()]);
          }
          if (distLock) {
            await distLock.release().catch(() => {});
          }
        }
      })();

      entry.promise = generationPromise;
      activeGenerations.set(requestKey, entry);
      if (onEntry) onEntry(entry);

      const clearActive = () => {
        if (activeGenerations.get(requestKey) === entry) {
          activeGenerations.delete(requestKey);
        }
      };
      generationPromise.then(clearActive, clearActive);
      reservationOwnedByPromise = true;
      return generationPromise;
    } finally {
      if (!reservationOwnedByPromise) {
        stopGenCancelWatch?.();
        if (backgroundLease) {
          if (req.securityContext) {
            req.securityContext.isBackgroundJob = false;
            req.securityContext.detachedBackground = false;
          }
          await Promise.allSettled([backgroundLease.release(), releaseBackgroundGuard?.()]);
        }
        if (distLock) {
          await distLock.release().catch(() => {});
        }
      }
    }
  }

  async function runRefinementAttempt({
    payload,
    ownerId,
    user,
    strategyId = null,
    buildId,
    fingerprint,
    distLock,
    masterAbortController,
    generationSignal,
    entryRef,
    language = "az",
    modelImprovement = false,
    privacySnapshot = null,
    expectedBase = null,
    splitAskContext = "",
    attemptId = null,
    leaseEpoch = undefined,
    isFinalAttempt = true,
  }) {
    let permit = null;
    let success = false;
    let isExplicitCancel = false;
    let dispatchState = "pre_dispatch";
    const requestKey = `${ownerId}:${buildId}`;
    const splitObserver = splitAskContext
      ? { stage() {}, askContext: async () => splitAskContext }
      : undefined;
    try {
      if (await isBuildCancelled(ownerId, buildId)) {
        const cancelError = createBuildCancelledError();
        masterAbortController.abort(cancelError);
        throw cancelError;
      }
      if (strategyId) {
        const existing = await repository.getById(strategyId, ownerId, { coalesce: false });
        if (existing?.versions?.some((v) => v.clientSaveId === buildId)) {
          return { outcome: "completed" };
        }
      }
      const cached = await distLock.readResult();
      if (cached) {
        if (cached.fingerprint !== fingerprint) {
          throw Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
            code: "IDEMPOTENCY_CONFLICT",
            status: 409,
          });
        }
        return { outcome: "completed" };
      }

      generationSignal.throwIfAborted();
      await distLock.assertOwned();

      permit = await admitBuild(user?.id || ownerId, payload, buildId, "refine", fingerprint);
      await saveOwnerBuildJob(ownerId, {
        idempotencyKey: buildId,
        operation: "refine",
        status: "running",
        stage: "refining",
        dispatchState: "pre_dispatch",
        dispatchMode: "cloud_tasks",
        dispatchUncertain: false,
        leaseEpoch,
        activeAttemptId: attemptId,
        modelTier: payload.buildMode || "auto",
        background: Boolean(entryRef?.backgroundPromoted),
      }, { checkpoint: true });

      await astraDispatchContext.run(permit, async () => {
        generationSignal.throwIfAborted();
        const effectivePayload = executionPayload(payload, permit);
        const personalizationContext = buildStrategyPersonalizationContext({ user });
        const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
          payload: effectivePayload,
          existingStrategy: payload.strategy,
          isBriefGeneration: false,
          signal: generationSignal,
        });
        dispatchState = "dispatched";
        if (entryRef) entryRef.dispatchState = "dispatched";
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: buildId,
          operation: "refine",
          status: "running",
          stage: "provider_dispatched",
          dispatchState: "dispatched",
          dispatchMode: "cloud_tasks",
          leaseEpoch,
          activeAttemptId: attemptId,
        }, { checkpoint: true });

        const tracked = await runTrackedBuild({
          learningLoop,
          telemetryService,
          ownerId,
          taskType: `build_refine_${payload.action}`,
          userPrompt: payload.action === "custom" ? payload.request : payload.action,
          relevantContext: {
            ...(strategyId ? { resourceId: strategyId } : {}),
            personalizationApplied: Boolean(personalizationContext),
            language,
          },
          awaitPostHooks: true,
          execute: (onUsage) =>
            generationServices.refineStrategy(
              {
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language,
                splitObserver,
              },
              ownerId,
              generationSignal,
              personalizationContext,
              undefined,
              onUsage,
            ),
          onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
          modelImprovement,
          privacySnapshot,
          splitContextUsed: () => Boolean(splitAskContext),
        });

        generationSignal.throwIfAborted();
        if (await isBuildCancelled(ownerId, buildId)) {
          throw createBuildCancelledError();
        }
        await distLock.assertOwned();
        await assertExecutionAuthorized(generationSignal);

        const strategy = executionResult(tracked.result, permit, ownerId);
        const changeRequest = payload.action === "custom" ? payload.request : payload.action;
        committingBuilds.add(requestKey);
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: buildId,
          operation: "refine",
          status: "running",
          stage: "committing",
          dispatchState,
          leaseEpoch,
          activeAttemptId: attemptId,
        }, { checkpoint: true });

        let savedRecord = null;
        let parentInteractionId = null;
        if (strategyId) {
          const existing = await repository.getById(strategyId, ownerId, { coalesce: false });
          if (!existing) {
            throw Object.assign(new Error("Refinement target is no longer available"), { code: "EXECUTION_REVOKED", status: 403 });
          }
          savedRecord = await repository.appendVersion(
            strategyId,
            ownerId,
            strategy,
            changeRequest,
            {
              clientSaveId: buildId,
              payloadFingerprint: fingerprint,
              // Compare with the strategy the user refined, not the one found at commit time.
              expectedBase: expectedBase || {
                versionId: existing.currentVersionId ?? null,
                strategy: existing.strategy,
              },
            },
          );
          if (!savedRecord) {
            throw Object.assign(new Error("Refinement target is no longer available"), { code: "EXECUTION_REVOKED", status: 403 });
          }
          parentInteractionId = existing.learningInteractionId || null;
        } else {
          await distLock.saveResult({ fingerprint, tracked: { ...tracked, result: strategy } });
        }
        success = true;
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: buildId,
          operation: "refine",
          status: "completed",
          stage: "completed",
          dispatchState: "settled",
          dispatchUncertain: false,
          leaseEpoch,
          activeAttemptId: null,
          savedId: savedRecord?.id || strategyId || null,
          completedAt: Date.now(),
        }, { checkpoint: true });
        publishBuildEvent(ownerId, buildId, {
          type: "done",
          done: true,
          strategy: savedRecord ? publicBuildRecord(savedRecord) : strategy,
          savedId: savedRecord?.id || strategyId || null,
        });
        const grounded = isGroundedStrategyRecord(strategy) ||
          tracked.providerMeta?.stageMetrics?.some((stage) => stage.groundingActive);
        if (savedRecord && learningLoop && parentInteractionId && modelImprovement && !splitAskContext && !grounded) {
          await awaitWithTimeout(Promise.resolve().then(() => learningLoop.recordIteration({
            parentInteractionId,
            interactionId: tracked.interactionId,
            ownerId,
            privacySnapshot,
            modificationRequest: changeRequest,
            response: strategy,
            modelProvider: tracked.providerMeta?.provider,
            modelName: tracked.providerMeta?.model,
            finalAccepted: false,
          })), 2000);
        }
      });

      return { outcome: "completed", status: "completed" };
    } catch (refineError) {
      const reason = typeof generationSignal.reason?.code === "string" ? generationSignal.reason : refineError;
      isExplicitCancel = reason?.code === "BUILD_CANCELLED";
      const reasonCode = String(reason?.code || "");
      const isTransient = ["SERVER_SHUTDOWN", "TASK_CLIENT_DISCONNECTED", "EXECUTION_UNAVAILABLE"].includes(reasonCode) ||
        reason?.transient === true;
      const wasDispatched = dispatchState === "dispatched" || entryRef?.dispatchState === "dispatched";

      if (isTransient && !wasDispatched && !isExplicitCancel && !isFinalAttempt) {
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: buildId,
          operation: "refine",
          status: "queued",
          stage: "retry_pending",
          dispatchState: "pre_dispatch",
          dispatchMode: "cloud_tasks",
          dispatchUncertain: false,
          leaseEpoch,
          activeAttemptId: null,
        }, { checkpoint: true });
        return { outcome: "retry", code: reasonCode || "SERVER_SHUTDOWN" };
      }

      const isInterrupted = reasonCode === "SERVER_SHUTDOWN" || reason?.name === "AbortError" || isTransient;
      const failure = isExplicitCancel
        ? createBuildCancelledError()
        : isInterrupted
          ? { code: reasonCode === "SERVER_SHUTDOWN" ? "BUILD_INTERRUPTED" : (wasDispatched ? "BUILD_DISPATCH_UNCERTAIN" : "BUILD_DISCONNECTED"), status: 503 }
          : reason;
      await saveOwnerBuildJob(ownerId, {
        idempotencyKey: buildId,
        operation: "refine",
        status: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
        stage: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
        dispatchState: isInterrupted ? dispatchState : "settled",
        dispatchUncertain: Boolean(isInterrupted && wasDispatched),
        leaseEpoch,
        activeAttemptId: null,
        completedAt: Date.now(),
        failure: publicBuildFailure(failure),
      }, { checkpoint: true });
      publishBuildEvent(ownerId, buildId, { type: "error", ...publicBuildFailure(failure) });
      throw isExplicitCancel ? failure : reason;
    } finally {
      if (entryRef) entryRef.settled = true;
      committingBuilds.delete(requestKey);
      await finishAstra(permit, success);
      const activeReservation = entryRef?.backgroundReservation || null;
      if (activeReservation) {
        if (success) await activeReservation.commit("completed").catch(() => {});
        else if (isExplicitCancel) await activeReservation.commit("user_cancelled").catch(() => {});
        else await activeReservation.release().catch(() => {});
      }
    }
  }

  async function executeBuildJob({
    ownerId,
    buildId,
    jobType = "generate",
    revisionKey = "v1",
    attemptId = null,
    signal = null,
    isFinalAttempt = true,
    inlineContext = null,
  }) {
    if (inlineContext) {
      return getOrCreateGeneration(inlineContext);
    }

    if (!ownerId || !buildId) {
      return { outcome: "not_found" };
    }
    const jobs = await readOwnerBuildJobs(ownerId).catch(() => []);
    const job = jobs.find((item) => item.idempotencyKey === buildId);
    if (!job) {
      const savedInput = await readTaskInput(ownerId, buildId);
      if (!savedInput) return { outcome: "not_found" };
    }
    if (job && TERMINAL_JOB_STATUSES.has(job.status)) {
      if (job.status === "interrupted" && (job.dispatchUncertain || job.dispatchState === "dispatched")) {
        return { outcome: "domain_error", status: "interrupted", code: "BUILD_DISPATCH_UNCERTAIN" };
      }
      return { outcome: "already_terminal", status: job.status };
    }
    if (job?.dispatchState === "dispatched") {
      await saveOwnerBuildJob(ownerId, {
        idempotencyKey: buildId,
        operation: jobType,
        status: "interrupted",
        stage: "interrupted",
        dispatchState: "dispatched",
        dispatchUncertain: true,
        completedAt: Date.now(),
        failure: publicBuildFailure({ code: "BUILD_INTERRUPTED", status: 503 }),
      }, { checkpoint: true }).catch(() => {});
      await clearTaskInput(ownerId, buildId);
      return { outcome: "domain_error", status: "interrupted", code: "BUILD_DISPATCH_UNCERTAIN" };
    }

    const input = await readTaskInput(ownerId, buildId);
    if (!input?.payload) {
      return { outcome: "not_found" };
    }

    if (await isBuildCancelled(ownerId, buildId)) {
      await saveOwnerBuildJob(ownerId, {
        idempotencyKey: buildId,
        operation: jobType,
        status: "cancelled",
        stage: "cancelled",
        dispatchState: "settled",
        completedAt: Date.now(),
      }, { checkpoint: true }).catch(() => {});
      await clearTaskInput(ownerId, buildId);
      return { outcome: "cancelled", status: "cancelled" };
    }

    let freshUser = null;
    if (userRepository?.findById) {
      try {
        freshUser = await userRepository.findById(ownerId, { force: true });
      } catch (err) {
        if (isFinalAttempt) {
          const failCode = "USER_STORE_UNAVAILABLE";
          const failure = publicBuildFailure({ code: failCode, status: 503 });
          await saveOwnerBuildJob(ownerId, {
            idempotencyKey: buildId,
            operation: jobType,
            status: "failed",
            stage: "failed",
            dispatchState: "settled",
            activeAttemptId: null,
            completedAt: Date.now(),
            failure,
          }, { checkpoint: true }).catch(() => {});
          await clearTaskInput(ownerId, buildId);
          publishBuildEvent(ownerId, buildId, { type: "error", ...failure });
          return { outcome: "terminal_exhausted", status: "failed", code: failCode };
        }
        return { outcome: "retry", code: err?.code || "USER_STORE_UNAVAILABLE" };
      }
      if (!freshUser || (freshUser.status && freshUser.status !== "active") || freshUser.scheduledDeletionAt) {
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: buildId,
          operation: jobType,
          status: "failed",
          stage: "failed",
          dispatchState: "settled",
          completedAt: Date.now(),
          failure: publicBuildFailure({ code: "EXECUTION_REVOKED", status: 403 }),
        }, { checkpoint: true }).catch(() => {});
        await clearTaskInput(ownerId, buildId);
        return { outcome: "domain_error", status: "failed", code: "EXECUTION_REVOKED" };
      }
    } else if (input.userSnapshot) {
      freshUser = input.userSnapshot;
    }

    const redis = options?.redis || repository?.redis || null;
    const requestKey = `${ownerId}:${buildId}`;
    let clearInputAfter = false;
    const masterAbortController = createExecutionController();
    const onExternalAbort = () => {
      if (signal?.reason?.code === "SERVER_SHUTDOWN" && committingBuilds.has(requestKey)) {
        return;
      }
      if (!masterAbortController.signal.aborted) {
        masterAbortController.abort(
          signal?.reason || Object.assign(new Error("Task aborted"), { code: "TASK_CLIENT_DISCONNECTED", transient: true }),
        );
      }
    };
    if (signal) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let ownerLease = null;
    let distLock = null;
    let stopCancelWatch = null;
    let fgGraceTimer = null;
    let fgWatchTimer = null;
    let fgChecking = false;

    const clearFgTimers = () => {
      if (fgGraceTimer) {
        clearTimeout(fgGraceTimer);
        fgGraceTimer = null;
      }
      if (fgWatchTimer) {
        clearInterval(fgWatchTimer);
        fgWatchTimer = null;
      }
    };

    try {
      try {
        ownerLease = await acquireOwnerExecutionLease(redis, ownerId, masterAbortController, { lane: "build" });
      } catch (leaseErr) {
        if (leaseErr?.code === "EXECUTION_BUSY" || leaseErr?.code === "BUILD_ALREADY_RUNNING" || leaseErr?.status === 429) {
          if (!masterAbortController.signal.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (!masterAbortController.signal.aborted) {
              try {
                ownerLease = await acquireOwnerExecutionLease(redis, ownerId, masterAbortController, { lane: "build" });
              } catch (retryErr) {
                if (retryErr?.code === "EXECUTION_BUSY" || retryErr?.code === "BUILD_ALREADY_RUNNING" || retryErr?.status === 429) {
                  return { outcome: "lease_busy" };
                }
                throw retryErr;
              }
            }
          }
          if (!ownerLease) return { outcome: "lease_busy" };
        } else {
          throw leaseErr;
        }
      }

      const locksDir = repository?.strategiesDir
        ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks")
        : null;
      distLock = await acquireIdempotencyLock({
        ownerId,
        idempotencyKey: buildId,
        operation: jobType,
        redis,
        locksDir,
        timeoutMs: 120000,
        storage: options.leaseStorage,
        requireRedisAuthority: true,
      });
      if (!distLock) {
        return { outcome: "lease_busy" };
      }

      if (redis?.isReady) {
        const queuedVal = await redis.get(buildQueuedKey(ownerId)).catch(() => null);
        if (queuedVal === buildId) {
          await redis.del(buildQueuedKey(ownerId)).catch(() => {});
        }
      }

      const leaseEpoch = (Number.isInteger(job?.leaseEpoch) ? job.leaseEpoch : 0) + 1;
      const effectiveAttemptId = attemptId || randomUUID();
      const generationSignal = AbortSignal.any([
        masterAbortController.signal,
        distLock.signal,
      ].filter(Boolean));

      stopCancelWatch = watchBuildCancellation(ownerId, buildId, (cancelError) => {
        masterAbortController.abort(cancelError);
      });

      const entry = {
        ownerId,
        idempotencyKey: buildId,
        fingerprint: input.fingerprint || computeBuildPayloadFingerprint(jobType, input.payload),
        promise: null,
        masterAbortController,
        securityContext: null,
        subscribers: new Set(),
        onChunkListeners: new Map(),
        detached: Boolean(job?.background),
        backgroundPromoted: Boolean(job?.background),
        backgroundReservation: null,
        settled: false,
        promotePromise: null,
        operation: jobType,
        currentStage: jobType === "refine" ? "refining" : "generating",
        dispatchState: "pre_dispatch",
        cloudTaskMode: true,
        promoteToBackground: null,
      };
      entry.promoteToBackground = createEntryPromoteFn({
        entry,
        ownerId,
        idempotencyKey: buildId,
        user: freshUser,
        req: null,
        masterAbortController,
      });
      if (job?.background && backgroundExecutionLimiter) {
        entry.backgroundReservation = await backgroundExecutionLimiter.reserve({
          ownerId,
          kind: "build",
          operationId: buildId,
          allowReclaim: true,
        }).catch(() => null);
      }

      const foregroundAttachGraceMs = Number.isFinite(options.foregroundAttachGraceMs)
        ? Math.max(0, options.foregroundAttachGraceMs)
        : 3000;
      const foregroundDisconnectGraceMs = Number.isFinite(options.foregroundDisconnectGraceMs)
        ? Math.max(0, options.foregroundDisconnectGraceMs)
        : 1500;
      const foregroundWatchIntervalMs = Number.isFinite(options.foregroundWatchIntervalMs)
        ? Math.max(20, options.foregroundWatchIntervalMs)
        : 2000;
      const fgKey = buildFgCountKey(ownerId, buildId);
      const shouldGuardPassiveDisconnect = Boolean(
        !entry.backgroundPromoted &&
        options.detachBuildOnDisconnect !== false &&
        backgroundExecutionLimiter &&
        redis?.isReady
      );

      const readFgCount = async () => {
        if (!redis?.isReady) return 0;
        const raw = await redis.get(fgKey).catch(() => null);
        const parsed = Number.parseInt(String(raw ?? "0"), 10);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
      };

      const enforcePassiveDisconnectQuota = async () => {
        if (entry.settled || masterAbortController.signal.aborted || entry.backgroundPromoted) {
          clearFgTimers();
          return;
        }
        const countNow = await readFgCount();
        if (countNow >= 1) return;
        const latestJobs = await readOwnerBuildJobs(ownerId).catch(() => []);
        const latestJob = latestJobs.find((item) => item.idempotencyKey === buildId);
        if (latestJob?.background === true) {
          try {
            const reclaimed = await entry.promoteToBackground({ allowReclaim: true });
            if (reclaimed?.background || entry.backgroundPromoted) {
              clearFgTimers();
              return;
            }
          } catch (err) {
            if (!entry.backgroundPromoted && !entry.settled) {
              clearFgTimers();
              masterAbortController.abort(err);
            }
            return;
          }
        }
        try {
          const promoted = await entry.promoteToBackground();
          if (promoted?.background || entry.backgroundPromoted) {
            clearFgTimers();
            return;
          }
          if (!entry.settled && !entry.backgroundPromoted) {
            clearFgTimers();
            masterAbortController.abort(Object.assign(new Error("Build disconnected"), { code: "BUILD_DISCONNECTED", status: 503 }));
          }
        } catch (err) {
          if (!entry.settled && !entry.backgroundPromoted) {
            clearFgTimers();
            masterAbortController.abort(
              err && typeof err.code === "string"
                ? err
                : Object.assign(new Error("Build disconnected"), { code: "BUILD_DISCONNECTED", status: 503 }),
            );
          }
        }
      };

      if (shouldGuardPassiveDisconnect) {
        const initialFgCount = await readFgCount();
        if (initialFgCount === 0) {
          fgGraceTimer = setTimeout(() => {
            fgGraceTimer = null;
            void enforcePassiveDisconnectQuota();
          }, foregroundAttachGraceMs);
          fgGraceTimer.unref?.();
        }
        fgWatchTimer = setInterval(async () => {
          if (entry.settled || masterAbortController.signal.aborted || entry.backgroundPromoted) {
            clearFgTimers();
            return;
          }
          if (fgChecking) return;
          fgChecking = true;
          try {
            const fgNow = await readFgCount();
            if (fgNow >= 1) {
              if (fgGraceTimer) {
                clearTimeout(fgGraceTimer);
                fgGraceTimer = null;
              }
            } else if (!fgGraceTimer) {
              fgGraceTimer = setTimeout(() => {
                fgGraceTimer = null;
                void enforcePassiveDisconnectQuota();
              }, foregroundDisconnectGraceMs);
              fgGraceTimer.unref?.();
            }
          } finally {
            fgChecking = false;
          }
        }, foregroundWatchIntervalMs);
        fgWatchTimer.unref?.();
      }

      const privacySnapshot = input.privacySnapshot || (freshUser ? {
        enabled: freshUser.settings?.modelImprovement === true && freshUser.settings?.personalIntelligence !== false,
        epoch: freshUser.privacyEpoch || 0,
        ownerId: freshUser.id || ownerId,
        authVersion: freshUser.authVersion || 1,
      } : null);

      const ctx = {
        ownerId,
        privacySnapshot,
        controller: masterAbortController,
        signal: generationSignal,
        guest: false,
        isBackgroundJob: true,
        detachedBackground: Boolean(job?.background),
        assertAuthorized: async () => {
          generationSignal.throwIfAborted();
          await ownerLease?.assertOwned?.();
        },
      };

      const runPromise = executionContext.run(ctx, () =>
        jobType === "refine"
          ? runRefinementAttempt({
              payload: input.payload,
              ownerId,
              user: freshUser,
              strategyId: input.strategyId || null,
              buildId,
              fingerprint: entry.fingerprint,
              distLock,
              masterAbortController,
              generationSignal,
              entryRef: entry,
              language: input.language || "az",
              modelImprovement: Boolean(input.modelImprovement),
              privacySnapshot,
              expectedBase: input.expectedBase || null,
              splitAskContext: typeof input.splitAskContext === "string" ? input.splitAskContext : "",
              attemptId: effectiveAttemptId,
              leaseEpoch,
              isFinalAttempt,
            })
          : runGenerationAttempt({
              payload: input.payload,
              ownerId,
              user: freshUser,
              req: null,
              fingerprint: entry.fingerprint,
              requestKey,
              distLock,
              masterAbortController,
              generationSignal,
              entryRef: entry,
              autoSavePreference: input.autoSave,
              language: input.language || "az",
              modelImprovement: Boolean(input.modelImprovement),
              privacySnapshot,
              cloudTaskMode: true,
              attemptId: effectiveAttemptId,
              leaseEpoch,
              isFinalAttempt,
            }),
      );
      entry.promise = runPromise;
      const targetMap = jobType === "refine" ? activeRefinements : activeGenerations;
      targetMap.set(requestKey, entry);

      try {
        const result = await runPromise;
        if (result?.outcome === "completed") {
          clearInputAfter = true;
          return { outcome: "completed", status: "completed" };
        }
        if (result?.outcome === "retry") {
          return { outcome: "retry", code: result.code };
        }
        clearInputAfter = true;
        return { outcome: result?.outcome || "completed", code: result?.code };
      } catch (err) {
        clearInputAfter = true;
        const code = String(err?.code || "BUILD_FAILED");
        return {
          outcome: code === "BUILD_CANCELLED" ? "cancelled" : "domain_error",
          status: code === "BUILD_CANCELLED" ? "cancelled" : "failed",
          code,
        };
      } finally {
        clearFgTimers();
        if (targetMap.get(requestKey) === entry) {
          targetMap.delete(requestKey);
        }
      }
    } finally {
      clearFgTimers();
      if (signal) signal.removeEventListener("abort", onExternalAbort);
      stopCancelWatch?.();
      if (clearInputAfter) {
        await clearTaskInput(ownerId, buildId);
      }
      if (distLock) await distLock.release().catch(() => {});
      if (ownerLease) await ownerLease.release().catch(() => {});
    }
  }

  async function dispatchCloudTasksBuild({
    ownerId,
    payload,
    user,
    req,
    language = "az",
    modelImprovement = false,
    privacySnapshot = null,
    onChunk = null,
    jobType = "generate",
    revisionKey = "v1",
    fingerprint: requestFingerprint = null,
    refineTarget = null,
    splitAskContext = "",
  }) {
    const isRefine = jobType === "refine";
    const res = req?.res || null;
    let earlyDisconnected = false;
    const onEarlyClose = () => {
      if (!res?.writableEnded) earlyDisconnected = true;
    };
    const isDisconnectedNow = () => earlyDisconnected || isClientDisconnected(req);
    if (res) res.once?.("close", onEarlyClose);

    try {
      if (isDisconnectedNow()) {
        throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), {
          name: "AbortError",
          code: "CLIENT_ABORTED",
          status: 499,
        });
      }

      const fingerprint = requestFingerprint || computeBuildPayloadFingerprint(jobType, payload);
      const findRefined = async () => {
        const record = await repository.getById(refineTarget?.id, ownerId, { coalesce: false });
        return record?.versions?.some((version) => version.clientSaveId === payload.idempotencyKey)
          ? { result: record.strategy, savedRecord: record }
          : null;
      };
      const saved = isRefine ? null : await findSavedGeneration(ownerId, payload.idempotencyKey, payload, fingerprint);
      if (saved) return saved;

      if (isDisconnectedNow()) {
        throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), {
          name: "AbortError",
          code: "CLIENT_ABORTED",
          status: 499,
        });
      }

      const r = buildJobsRedis();
      if (r) {
        const queued = await r.get(buildQueuedKey(ownerId)).catch(() => null);
        if (queued && queued !== payload.idempotencyKey) {
          throw Object.assign(new Error("Build already running"), {
            code: "BUILD_ALREADY_RUNNING",
            limitReason: "BUILD_ALREADY_RUNNING",
            status: 429,
          });
        }
      }

      const fgTtlSeconds = Math.max(15, Math.min(300, Math.floor(Number(options.buildFgCountTtlSeconds) || 60)));
      const fgKey = buildFgCountKey(ownerId, payload.idempotencyKey);
      let fgIncremented = false;
      let fgHeartbeatTimer = null;

      if (isDisconnectedNow()) {
        throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), {
          name: "AbortError",
          code: "CLIENT_ABORTED",
          status: 499,
        });
      }

      const explicitAutoSave = typeof req?.body?.autoSave === "boolean" ? req.body.autoSave : undefined;
      await saveTaskInput(ownerId, payload.idempotencyKey, {
        payload,
        fingerprint,
        ...(isRefine ? {
          strategyId: refineTarget.id,
          expectedBase: { versionId: refineTarget.currentVersionId ?? null, strategy: refineTarget.strategy },
          ...(splitAskContext ? { splitAskContext } : {}),
        } : {}),
        autoSave: explicitAutoSave,
        language,
        modelImprovement,
        privacySnapshot,
        userSnapshot: user ? {
          id: user.id,
          status: user.status,
          settings: user.settings,
          privacyEpoch: user.privacyEpoch,
          authVersion: user.authVersion,
        } : null,
      });

      if (isDisconnectedNow()) {
        await clearTaskInput(ownerId, payload.idempotencyKey);
        throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), {
          name: "AbortError",
          code: "CLIENT_ABORTED",
          status: 499,
        });
      }

      const registered = await saveOwnerBuildJob(ownerId, {
        idempotencyKey: payload.idempotencyKey,
        operation: jobType,
        status: "queued",
        stage: "queued",
        dispatchState: "pre_dispatch",
        dispatchMode: "cloud_tasks",
        dispatchUncertain: false,
        modelTier: payload.buildMode || "auto",
        autoSave: typeof explicitAutoSave === "boolean" ? explicitAutoSave : user?.settings?.autoSaveStrategies !== false,
        background: false,
        title: String((isRefine && refineTarget.title) || payload.brief || "").trim().slice(0, 80),
      }, { checkpoint: true });

      if (!registered) {
        await clearTaskInput(ownerId, payload.idempotencyKey);
        throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
      }

      if (r) {
        await r.set(buildQueuedKey(ownerId), payload.idempotencyKey, { EX: 30 }).catch(() => {});
      }

      if (isDisconnectedNow()) {
        await clearTaskInput(ownerId, payload.idempotencyKey);
        if (r) await r.del(buildQueuedKey(ownerId)).catch(() => {});
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: payload.idempotencyKey,
          operation: jobType,
          status: "cancelled",
          stage: "cancelled",
          dispatchState: "settled",
          completedAt: Date.now(),
        }, { checkpoint: true }).catch(() => {});
        throw Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), {
          name: "AbortError",
          code: "CLIENT_ABORTED",
          status: 499,
        });
      }

      // Increment foreground counter BEFORE enqueueing so worker sees active stream immediately.
      if (r && typeof r.incr === "function") {
        await awaitWithTimeout(
          r.incr(fgKey).then(() => {
            fgIncremented = true;
            return r.expire?.(fgKey, fgTtlSeconds);
          }),
          1500,
        );
      }

      try {
        await cloudTasks.enqueueBuildTask({
          ownerId,
          buildId: payload.idempotencyKey,
          jobType,
          revisionKey,
        });
      } catch (enqueueErr) {
        if (fgIncremented && r && typeof r.eval === "function") {
          await awaitWithTimeout(r.eval(LUA_DECR_FLOOR_ZERO, { keys: [fgKey], arguments: [] }), 1500);
          fgIncremented = false;
        }
        await clearTaskInput(ownerId, payload.idempotencyKey);
        if (r) await r.del(buildQueuedKey(ownerId)).catch(() => {});
        await saveOwnerBuildJob(ownerId, {
          idempotencyKey: payload.idempotencyKey,
          operation: jobType,
          status: "failed",
          stage: "dispatch_failed",
          dispatchState: "dispatch_failed",
          completedAt: Date.now(),
          failure: publicBuildFailure({ code: "EXECUTION_UNAVAILABLE", status: 503 }),
        }, { checkpoint: true }).catch(() => {});
        throw Object.assign(new Error("Failed to dispatch Build task"), {
          code: "EXECUTION_UNAVAILABLE",
          status: 503,
          cause: enqueueErr,
        });
      }

      // Release the HTTP admission lease so the Cloud Tasks worker can acquire the Build lane lease.
      if (typeof req?.securityContext?.releaseExecutionLeaseForCloudTasks === "function") {
        await req.securityContext.releaseExecutionLeaseForCloudTasks().catch(() => {});
      } else if (req?.securityContext && !req.securityContext.mutationCommitted) {
        req.securityContext.isBackgroundJob = false;
        req.securityContext.detachedBackground = false;
      }
      if (req?.detachAskExecutionGuard) {
        const releaseGuard = req.detachAskExecutionGuard();
        await releaseGuard?.().catch?.(() => {});
      }

      // Keep fgKey TTL alive while this SSE/HTTP stream remains open.
      if (fgIncremented && r && typeof r.expire === "function") {
        const fgHeartbeatMs = Math.max(1000, Math.floor((fgTtlSeconds * 1000) / 3));
        fgHeartbeatTimer = setInterval(() => {
          void r.expire?.(fgKey, fgTtlSeconds).catch(() => {});
        }, fgHeartbeatMs);
        fgHeartbeatTimer.unref?.();
      }

      // Stream live events over PubSub + poll authoritative state so the frontend SSE contract is unchanged.
      let unsubEvents = null;
      let settled = false;
      let onResClose = null;
      try {
        if (isDisconnectedNow()) {
          throw Object.assign(new Error("Build stream client disconnected"), {
            name: "AbortError",
            code: "CLIENT_ABORTED",
            status: 499,
            continuesInBackground: true,
          });
        }
        if (res) res.off?.("close", onEarlyClose);
        const waitOutcome = await new Promise((resolve, reject) => {
          const deadline = Date.now() + Math.min(buildConfig.clientTimeoutMs || 540_000, 600_000);
          let pollTimer = null;

          const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            if (pollTimer) clearInterval(pollTimer);
            unsubEvents?.();
            fn(value);
          };

          onResClose = () => {
            if (!res?.writableEnded) {
              finish(reject, Object.assign(new Error("Build stream client disconnected"), {
                name: "AbortError",
                code: "CLIENT_ABORTED",
                status: 499,
                continuesInBackground: true,
              }));
            }
          };
          if (res) {
            if (res.destroyed && !res.writableEnded) {
              onResClose();
              return;
            }
            res.on?.("close", onResClose);
          }

          const checkStatus = async () => {
            if (settled) return;
            if (Date.now() > deadline) {
              return finish(reject, Object.assign(new Error("Build status wait timeout"), { code: "BUILD_INTERRUPTED", status: 503 }));
            }
            try {
              if (isRefine) {
                const job = (await readOwnerBuildJobs(ownerId)).find((j) => j.idempotencyKey === payload.idempotencyKey);
                if (job?.status === "completed") {
                  const refined = await findRefined();
                  if (refined) return finish(resolve, refined);
                  return finish(reject, Object.assign(new Error("Refinement target is no longer available"), { code: "EXECUTION_REVOKED", status: 403 }));
                } else if (["failed", "cancelled", "interrupted"].includes(job?.status)) {
                  const failure = job.failure || { code: job.status === "cancelled" ? "BUILD_CANCELLED" : "BUILD_INTERRUPTED", status: 503 };
                  return finish(reject, Object.assign(new Error(failure.error || failure.code), failure));
                }
                return;
              }
              const existing = await findSavedGeneration(ownerId, payload.idempotencyKey, payload, fingerprint);
              if (existing) return finish(resolve, existing);
              const backend = await readExecutionStatus({
                ownerId,
                idempotencyKey: payload.idempotencyKey,
                operation: jobType,
                redis: options.redis || repository?.redis,
                locksDir: repository?.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
                storage: options.leaseStorage,
                requireRedisAuthority: true,
              });
              if (backend.result?.tracked?.result) return finish(resolve, backend.result.tracked);
              const currentJobs = await readOwnerBuildJobs(ownerId).catch(() => []);
              const current = currentJobs.find((j) => j.idempotencyKey === payload.idempotencyKey);
              if (current && ["failed", "cancelled", "interrupted"].includes(current.status)) {
                const failErr = current.failure || { code: current.status === "cancelled" ? "BUILD_CANCELLED" : "BUILD_INTERRUPTED", status: 503 };
                return finish(reject, Object.assign(new Error(failErr.error || failErr.code), failErr));
              }
            } catch {}
          };

          if (options.pubsubHub?.isSupported?.()) {
            void options.pubsubHub.subscribe(buildEventsChannel(ownerId, payload.idempotencyKey), (raw) => {
              if (settled) return;
              try {
                const evt = JSON.parse(raw);
                if (evt?.type === "chunk" && typeof onChunk === "function") {
                  onChunk(evt);
                } else if (evt?.type === "done") {
                  void checkStatus();
                } else if (evt?.type === "error") {
                  finish(reject, Object.assign(new Error(evt.error || evt.code), evt));
                }
              } catch {}
            }).then((fn) => {
              if (settled) fn?.();
              else unsubEvents = fn;
            }).catch(() => {});
          }
          pollTimer = setInterval(() => { void checkStatus(); }, 1500);
          pollTimer.unref?.();
          void checkStatus();
        });
        return waitOutcome;
      } finally {
        settled = true;
        if (fgHeartbeatTimer) {
          clearInterval(fgHeartbeatTimer);
          fgHeartbeatTimer = null;
        }
        if (res && onResClose) res.off?.("close", onResClose);
        unsubEvents?.();
        if (fgIncremented && r && typeof r.eval === "function") {
          await awaitWithTimeout(r.eval(LUA_DECR_FLOOR_ZERO, { keys: [fgKey], arguments: [] }), 1500);
        }
      }
    } finally {
      if (res) res.off?.("close", onEarlyClose);
    }
  }

  async function shutdown({ commitGraceMs = 4500, abortGraceMs = 3000 } = {}) {
    shuttingDown = true;
    try { cancelHubUnsub?.(); } catch {}
    cancelHubUnsub = null;
    try { promoteHubUnsub?.(); } catch {}
    promoteHubUnsub = null;
    if (cancelSubscriber?.isOpen) cancelSubscriber.destroy();
    clearInterval(localBuildJobsCleanup);
    const shutdownError = Object.assign(new Error("Server shutting down"), { code: "SERVER_SHUTDOWN", status: 503, transient: true });
    const committingPending = [];
    const abortablePending = [];
    for (const [requestKey, entry] of activeGenerations.entries()) {
      if (committingBuilds.has(requestKey)) {
        if (entry.promise) committingPending.push(entry.promise.catch(() => {}));
        continue;
      }
      if (entry.securityContext && !entry.securityContext.mutationCommitted) {
        entry.securityContext.preCommitFailure = true;
        entry.securityContext.isBackgroundJob = false;
        entry.securityContext.detachedBackground = false;
      }
      entry.masterAbortController?.abort(shutdownError);
      if (entry.promise) abortablePending.push(entry.promise.catch(() => {}));
    }
    for (const [requestKey, entry] of activeRefinements.entries()) {
      if (committingBuilds.has(requestKey)) {
        if (entry.promise) committingPending.push(entry.promise.catch(() => {}));
        continue;
      }
      if (entry.baseContext && !entry.baseContext.mutationCommitted) {
        entry.baseContext.preCommitFailure = true;
        entry.baseContext.isBackgroundJob = false;
        entry.baseContext.detachedBackground = false;
      }
      (entry.abortController || entry.masterAbortController)?.abort(shutdownError);
      if (entry.promise) abortablePending.push(entry.promise.catch(() => {}));
    }
    const waits = [];
    if (abortablePending.length) {
      let abortTimer;
      waits.push(Promise.race([
        Promise.allSettled(abortablePending),
        new Promise((resolve) => { abortTimer = setTimeout(resolve, abortGraceMs); abortTimer.unref?.(); }),
      ]).finally(() => clearTimeout(abortTimer)));
    }
    if (committingPending.length) {
      let commitTimer;
      waits.push(Promise.race([
        Promise.allSettled(committingPending),
        new Promise((resolve) => { commitTimer = setTimeout(resolve, commitGraceMs); commitTimer.unref?.(); }),
      ]).finally(() => clearTimeout(commitTimer)));
    }
    if (waits.length) await Promise.allSettled(waits);
  }

  return {
    activeGenerations,
    activeRefinements,
    committingBuilds,
    localBuildJobs,
    backgroundExecutionLimiter,
    buildCancelChannel,
    buildPromoteChannel,
    buildCancelKey,
    buildPromoteAckKey,
    buildJobsRedis,
    abortLocalBuildByKey,
    isBuildCancelled,
    watchBuildCancellation,
    saveOwnerBuildJob,
    readOwnerBuildJobs,
    listOwnerBuildJobs,
    settleStaleQueuedJob,
    handleNoSubscribersDisconnect,
    getOrCreateGeneration,
    executeBuildJob,
    dispatchCloudTasksBuild,
    admitBuild,
    executionPayload,
    executionResult,
    verifyAstraReceipt,
    finishAstra,
    withAstra,
    observeBuild,
    resolvePreFlightBuildDecision,
    generationServices,
    shutdown,
  };
}
