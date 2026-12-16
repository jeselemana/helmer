import { isLanguage } from "../../public/languages.js";
import { ASTRA_ACTIVE_MESSAGE, astraDispatchContext, createAstraBuildAdmission } from "../services/security/astra-build-admission.js";
import { createBackgroundExecutionLimiter } from "../services/security/background-execution-limits.js";
import { markProviderCostMilestone } from "../services/telemetry/provider-cost.js";
import { assertExecutionActive, assertExecutionAuthorized, createExecutionController } from '../services/security/execution-control.js';
import { executionContext } from '../services/security/privacy-policy.js';
import path from "node:path";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import express from "express";
import { z } from "zod";
import { createAskExecutionGuard } from "./ask-execution-guard.js";
import { acquireIdempotencyLock, readExecutionStatus } from "./execution-lock.js";
import { httpStatusOf, publicErrorCode, publicErrorMessage } from "./error-response.js";
import { normalizeClientIpToSubnet } from "../services/security/ai-policy.js";
import {
  AssessRequestSchema,
  EmptyBodySchema,
  GenerateRequestSchema,
  RefineByIdRequestSchema,
  RefineRequestSchema,
  SaveStrategyRequestSchema,
  StrategyFeedbackSchema,
  UpdateStrategyTitleSchema,
  formatValidationError,
} from "../domain/strategy.js";
import {
  assessBrief,
  estimateBuildPreparation,
  generateStrategy,
  refineStrategy,
} from "../services/ai/strategy-service.js";
import { buildStrategyPersonalizationContext } from "../services/ai/personal-context.js";
import { detectTargetMarket } from "../services/ai/prompts.js";
import { BuildEstimateRequestSchema } from "../services/ai/build-estimate.js";
import { buildConfig } from "../services/ai/build-config.js";
import { deterministicBuildFallbackRoute } from "../services/ai/decision-router.js";
import { BUILD_RESPONSES_MODEL } from "../services/ai/responses-config.js";
import {
  isGroundedStrategyRecord,
  isExpiredGroundedStrategyRecord,
  resolveGroundedStrategyProvenance,
  applyGroundedProvenanceToStrategy,
  rememberGroundedStrategyProvenance,
} from "../services/ai/grounded-chat-retention.js";
import { hasOpenAIConfiguration } from "../services/ai/config.js";
import { resolveBuildVertexClientOptions } from "../services/ai/client.js";
import { logWithoutBlocking } from "../services/learning/learning-loop-service.js";
import { isModelImprovementEnabled } from "./auth-middleware.js";
import { renderArtifact } from "../services/artifacts/render.js";
import { StrategyPdfRequestSchema } from "../services/artifacts/strategy-pdf.js";

const MAX_BUILD_STREAM_BUFFER_BYTES = 2 * 1024 * 1024;
const BUILD_STREAM_DRAIN_TIMEOUT_MS = 15000;

const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const sorted = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (DANGEROUS_PROTO_KEYS.has(key)) continue;
    if (value[key] !== undefined) {
      sorted[key] = canonicalize(value[key]);
    }
  }
  return sorted;
}

export function computePayloadFingerprint(operation, payload, resourceId = null) {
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
    strategy: payload?.strategy && typeof payload.strategy === "object" ? canonicalize(payload.strategy) : null,
    ...(payload?.buildMode !== undefined ? { buildMode: payload.buildMode } : {}),
    ...(payload?.fasterThinkingLevel !== undefined ? { fasterThinkingLevel: payload.fasterThinkingLevel } : {}),
    ...(payload?.buildOperationId !== undefined ? { buildOperationId: payload.buildOperationId } : {}),
    ...(payload?.round !== undefined ? { round: Number(payload.round) } : {}),
  };
  return createHash("sha256").update(JSON.stringify(canonicalize(norm))).digest("hex");
}

export function computeLegacyPayloadFingerprint(operation, payload, resourceId = null) {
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

const activeGenerations = new Map();
const activeRefinements = new Map();
const requestWindows = new Map();

function publicBuildFailure(error) {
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
  const code = typeof error.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : "STRATEGY_ERROR";
  return {
    error: Object.hasOwn(messages, code) ? messages[code] : "Strategiya generasiyası uğursuz oldu. Yenidən cəhd edin.",
    code, status: httpStatusOf(error),
    retryable: ["AI_TIMEOUT", "EXECUTION_TIMEOUT", "BUILD_INTERRUPTED", "BUILD_DISCONNECTED", "AI_RATE_LIMITED", "AI_INVALID_OUTPUT", "AI_MAX_TOKENS", "AI_PROVIDER_UNAVAILABLE"].includes(code),
    ...(typeof error.limitReason === "string" ? { limitReason: error.limitReason } : {}),
    ...(Number.isSafeInteger(error.retryAfterSeconds) ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    ...(Number.isFinite(error.nextAvailableAt) ? { nextAvailableAt: error.nextAvailableAt } : {}),
    ...(Number.isSafeInteger(error.limit) ? { limit: error.limit } : {}),
    ...(Number.isSafeInteger(error.windowMinutes) ? { windowMinutes: error.windowMinutes } : {}),
    ...(typeof error.requestId === "string" && /^[a-f0-9-]{36}$/i.test(error.requestId) ? { requestId: error.requestId } : {}),
  };
}

// Periodic cleanup for requestWindows to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  for (const [key, history] of requestWindows.entries()) {
    const valid = (history || []).filter((timestamp) => now - timestamp < 10 * 60 * 1000);
    if (valid.length === 0) {
      requestWindows.delete(key);
    } else {
      requestWindows.set(key, valid);
    }
  }
}, 5 * 60 * 1000).unref();

function getClientIp(req) {
  return normalizeClientIpToSubnet(req.ip || req.socket?.remoteAddress || "127.0.0.1");
}

function rateLimit(limit, windowMs = 10 * 60 * 1000, scope = "generation", redis = null) {
  const applyLocalRateLimit = (req, res, next) => {
    const now = Date.now();
    const clientIp = getClientIp(req);
    const identifier = req.user?.id ? `user:${req.user.id}` : `ip:${clientIp}`;
    const key = `strat:${scope}:${identifier}:${req.baseUrl || "/api/strategy"}`;
    const history = (requestWindows.get(key) || []).filter((timestamp) => now - timestamp < windowMs);
    if (history.length >= limit) {
      const oldestTs = history[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        error: "Hazırda çox sayda sorğu göndərilib. Bir neçə dəqiqə sonra yenidən yoxla.",
        code: "RATE_LIMITED",
      });
    }
    history.push(now);
    requestWindows.set(key, history);
    return next();
  };

  return (req, res, next) => {
    if (!redis?.isReady) {
      return applyLocalRateLimit(req, res, next);
    }
    const now = Date.now();
    const clientIp = getClientIp(req);
    const identifier = req.user?.id ? `user:${req.user.id}` : `ip:${clientIp}`;
    const actorDigest = createHash("sha256")
      .update(`${scope}:${identifier}:${req.baseUrl || "/api/strategy"}`)
      .digest("hex")
      .slice(0, 32);
    const windowBucket = Math.floor(now / windowMs);
    const redisKey = `strat:rl:${scope}:${actorDigest}:${windowBucket}`;
    const retryAfterSec = Math.max(1, Math.ceil(((windowBucket + 1) * windowMs - now) / 1000));

    return (async () => {
      try {
        let count = null;
        if (typeof redis.eval === "function") {
          count = Number(
            await redis.eval(
              "local c = redis.call('incr', KEYS[1]); if tonumber(c) == 1 then redis.call('pexpire', KEYS[1], ARGV[1]); end; return c",
              { keys: [redisKey], arguments: [String(windowMs)] },
            ),
          );
        } else if (typeof redis.incr === "function") {
          count = Number(await redis.incr(redisKey));
          if (count === 1) {
            if (typeof redis.pExpire === "function") await redis.pExpire(redisKey, windowMs);
            else if (typeof redis.expire === "function") await redis.expire(redisKey, Math.max(1, Math.ceil(windowMs / 1000)));
          }
        }
        if (Number.isFinite(count) && count >= 1) {
          if (count > limit) {
            res.setHeader("Retry-After", String(retryAfterSec));
            return res.status(429).json({
              error: "Hazırda çox sayda sorğu göndərilib. Bir neçə dəqiqə sonra yenidən yoxla.",
              code: "RATE_LIMITED",
            });
          }
          return next();
        }
      } catch {
        // Fallback to process-local rate window if Redis encounters a transient error
      }
      return applyLocalRateLimit(req, res, next);
    })().catch(next);
  };
}

const MAX_BODY_ARRAY_LENGTH = 250;
const MAX_BODY_OBJECT_KEYS = 250;
const MAX_BODY_DEPTH = 14;

function hasOversizedCollection(value, depth = 0) {
  if (!value || typeof value !== "object") return false;
  if (depth > MAX_BODY_DEPTH) return true;
  if (Array.isArray(value)) {
    if (value.length > MAX_BODY_ARRAY_LENGTH) return true;
    for (let i = 0; i < value.length; i += 1) {
      if (hasOversizedCollection(value[i], depth + 1)) return true;
    }
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_BODY_OBJECT_KEYS) return true;
  for (let i = 0; i < keys.length; i += 1) {
    if (DANGEROUS_PROTO_KEYS.has(keys[i])) return true;
    if (hasOversizedCollection(value[keys[i]], depth + 1)) return true;
  }
  return false;
}

function parse(schema, body) {
  if (body && typeof body === "object" && hasOversizedCollection(body)) {
    const error = Object.assign(new Error("Invalid request: collection size limit exceeded."), {
      code: "VALIDATION_ERROR",
      details: [{ field: "body", message: "Collection size limit exceeded." }],
    });
    throw error;
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const error = Object.assign(new Error("Invalid request"), { code: "VALIDATION_ERROR", details: formatValidationError(result.error) });
    throw error;
  }
  return result.data;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function publicRecord(record) {
  const { ownerId: _ownerId, clientSaveId: _clientSaveId, learningInteractionId: _learningInteractionId, ...safe } = record;
  return safe;
}

function resolveLanguage(req, payloadLang) {
  if (isLanguage(payloadLang)) return payloadLang;
  const headerLang = req?.headers?.["x-helmer-language"] || req?.headers?.["x-language"];
  if (isLanguage(headerLang)) return headerLang;
  if (isLanguage(req?.user?.settings?.language)) {
    return req.user.settings.language;
  }
  const accept = String(req?.headers?.["accept-language"] || "").toLowerCase();
  const primary = accept.split(/[-,;]/, 1)[0];
  if (isLanguage(primary)) return primary;
  if (accept.startsWith("en") || accept.includes("en-") || accept.includes("en,")) return "en";
  return "az";
}

function getReqPrivacySnapshot(req) {
  if (req?.securityContext?.privacySnapshot) return req.securityContext.privacySnapshot;
  if (req?.user) {
    return {
      enabled: req.user.settings?.modelImprovement === true && req.user.settings?.personalIntelligence !== false,
      epoch: req.user.privacyEpoch || 0,
      ownerId: req.user.id,
      authVersion: req.user.authVersion || 1,
    };
  }
  return null;
}

async function runTrackedBuild({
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
}) {
  if (!learningLoop && !telemetryService) return { result: await execute(() => {}), interactionId: null };
  const interactionId = learningLoop ? learningLoop.createInteractionId() : null;
  const startedAt = Date.now();
  let providerMeta = { provider: "openai", model: BUILD_RESPONSES_MODEL, usage: null, stageMetrics: [] };
  const isRestricted = onlyNecessaryData || modelImprovement === false;
  let searchObserved = false;
  let searchAttempted = false;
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
    if (learningLoop) {
      logWithoutBlocking(learningLoop.recordInteraction({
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
      }), `Build ${taskType} logging`);
    }
    if (telemetryService) {
      telemetryService.trackBuildStrategy({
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
    }
    return { result, interactionId, providerMeta };
  } catch (error) {
    const errorGroundingActive = searchObserved || searchAttempted;
    const errorRestricted = Boolean(isRestricted || errorGroundingActive || splitContextUsed());
    if (learningLoop) {
      logWithoutBlocking(learningLoop.recordInteraction({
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
      }), `Build ${taskType} failure logging`);
    }
    if (telemetryService) {
      telemetryService.trackBuildStrategy({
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
    }
    throw error;
  }
}

export function readBuildGenerationExecution(repository, { ownerId = undefined, idempotencyKey = undefined, redis = undefined, storage = undefined } = {}) {
  return readExecutionStatus({
    ownerId, idempotencyKey, operation: "generate", redis: redis || repository.redis,
    locksDir: repository.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
    storage, requireRedisAuthority: true,
  });
}

export function createStrategyRouter(repository, learningLoop = null, options = {}) {
  const router = express.Router();
  const telemetryService = options?.telemetryService || null;
  const routeIdempotencyState = new Map();
  const workerInstanceId = randomUUID();
  const localBuildJobs = new Map();
  let localBuildJobsCleanup = null;
  const BUILD_JOB_TTL_MS = 30 * 60 * 1000;
  const CancelBuildRequestSchema = z.object({
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/),
  }).strict();

  const buildJobsRedis = () => {
    const client = options.redis || repository.redis;
    return client?.isReady ? client : null;
  };
  const buildJobStore = options.buildJobStore || null;
  const backgroundExecutionLimiter = options.backgroundExecutionLimiter ||
    (options.detachBuildOnDisconnect ? createBackgroundExecutionLimiter({ redis: options.redis || repository.redis }) : null);
  const BUILD_JOB_DURABLE_TTL_MS = 24 * 60 * 60 * 1000;
  const tenantBuildJobStoreKey = (ownerId) => `tenants/${createHash("sha256").update(String(ownerId)).digest("hex")}`;
  const buildJobsKey = (ownerId) => `helmer:build-jobs:v1:${createHash("sha256").update(String(ownerId)).digest("hex")}`;
  const buildCancelKey = (ownerId, idempotencyKey) => `helmer:build-cancel:v1:${createHash("sha256").update(`${ownerId}:${idempotencyKey}`).digest("hex")}`;
  const buildPromoteAckKey = (ownerId, idempotencyKey) => `helmer:build-promote-ack:v1:${createHash("sha256").update(`${ownerId}:${idempotencyKey}`).digest("hex")}`;
  const buildCancelChannel = "helmer:build-cancel:events:v1";
  const buildPromoteChannel = "helmer:build-promote:events:v1";
  const createBuildCancelledError = () => Object.assign(new Error("Build explicitly cancelled by user"), { code: "BUILD_CANCELLED", status: 499 });
  const cancelWatchers = new Map();
  const committingBuilds = new Set();
  let cancelSubscriber = null;
  let cancelSubscriberInit = null;
  let cancelHubUnsub = null;
  let promoteHubUnsub = null;
  let shuttingDown = false;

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
    if (localBuildJobs.get(ownerId)?.some(job => job.idempotencyKey === idempotencyKey &&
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
      ...(patch.dispatchUncertain !== undefined ? { dispatchUncertain: Boolean(patch.dispatchUncertain) } : {}),
      ...(patch.modelTier ? { modelTier: String(patch.modelTier).slice(0, 60) } : {}),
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
      const filtered = list
        .filter((item) => item && item.ownerId === ownerId && item.idempotencyKey !== record.idempotencyKey && (now - (item.updatedAt || item.startedAt || 0)) < ttlMs);
      const prev = list.find((item) => item?.ownerId === ownerId &&
        item.idempotencyKey === record.idempotencyKey && now - (item.updatedAt || item.startedAt || 0) < ttlMs);
      const terminalSet = new Set(["completed", "failed", "interrupted", "cancelled"]);
      if (record.status === "cancelled" && ["completed", "failed", "interrupted"].includes(prev?.status)) return existing;
      if (record.status === "running" && terminalSet.has(prev?.status)) return existing;
      const resolvedDispatchState = prev?.dispatchState === "settled"
        ? "settled"
        : (record.dispatchState || prev?.dispatchState || "pre_dispatch");
      const merged = {
        ...record,
        executionFence: (prev?.executionFence || 0) + 1,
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
          const live = jobs.filter(job => job.updatedAt > expiresBefore);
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
    return !(options.redis || repository.redis) && durableOk;
  }

  async function readOwnerBuildJobs(ownerId) {
    if (!ownerId) return [];
    const now = Date.now();
    let jobs = localBuildJobs.get(ownerId) || [];
    const r = buildJobsRedis();
    if (!r && (options.redis || repository.redis)) {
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
          const terminalSet = new Set(["completed", "failed", "interrupted", "cancelled"]);
          for (const item of [...durable, ...jobs]) {
            if (!item || item.ownerId !== ownerId || !item.idempotencyKey) continue;
            const prev = byKey.get(item.idempotencyKey);
            if (!prev) {
              byKey.set(item.idempotencyKey, item);
              continue;
            }
            const prevTerm = terminalSet.has(prev.status);
            const curTerm = terminalSet.has(item.status);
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
    for (const job of recent) {
      const requestKey = `${ownerId}:${job.idempotencyKey}`;
      if (job.status === "running") {
        const localRunning = activeGenerations.has(requestKey);
        if (localRunning) {
          reconciled.push(job);
          continue;
        }
        const records = await loadTenantRecords();
        const saved = records.find((rec) => rec.ownerId === ownerId && rec.clientSaveId === job.idempotencyKey && rec.saveOrigin !== "manual" && !isExpiredGroundedStrategyRecord(rec));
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
          redis: options.redis || repository.redis,
          locksDir: repository.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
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
  const admitAstra = options.astraAdmission || createAstraBuildAdmission(options.redis || repository.redis);
  const admitBuild = (req, payload, operationId, phase, binding = payload.brief) =>
    payload.buildMode === "astra" ? admitAstra({ userId: req.user?.id, operationId, phase, brief: binding }) : null;
  const executionPayload = (payload, permit) => permit?.mode === "auto"
    ? { ...payload, buildMode: "auto", fasterThinkingLevel: undefined }
    : payload;
  const astraReceiptSecret = options.astraReceiptSecret || process.env.AUTH_SECRET || process.env.SESSION_SECRET;
  async function observeBuild(req, operation, payload, signal, execute, savedId = null) {
    const observer = options.splitView?.observe(req, operation, payload, signal, savedId);
    try {
      const result = await execute(observer);
      if (observer) {
        if (operation === "assessing") observer.finish(result.assessment);
        else observer.finish(result.savedRecord?.strategy || result.result || result.strategy?.strategy || result.strategy,
          result.savedRecord?.id || savedId, { forceGrounded: result.splitGrounded === true });
        await observer.flush();
      }
      return result;
    } catch (error) {
      observer?.fail();
      throw error;
    }
  }

  function astraReceipt(strategy, ownerId) {
    if (!astraReceiptSecret || !strategy.orchestration?.generatorModel) return null;
    const { orchestration, ...content } = strategy;
    return createHmac("sha256", astraReceiptSecret)
      .update(JSON.stringify(canonicalize(["astra-autofallback-v1", ownerId, orchestration.generatorModel, content])))
      .digest("base64url");
  }
  const executionResult = (strategy, permit, ownerId) => {
    if (permit?.mode !== "auto") return strategy;
    const receipt = astraReceipt(strategy, ownerId);
    return {
      ...strategy,
      orchestration: {
        ...strategy.orchestration,
        buildMode: "auto",
        astraUsage: {
          requestedModel: "gpt-6.3-astra", effectiveMode: "auto", reason: "rolling_limit",
          ...(receipt ? { receipt } : {}),
        },
      },
    };
  };
  function verifyAstraReceipt(strategy, ownerId) {
    const metadata = strategy.orchestration?.astraUsage;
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
  const generationServices = options.generationServices || {
    assessBrief: payload => assessBrief(payload, options.buildOrchestrator),
    generateStrategy: payload => generateStrategy(payload, options.buildOrchestrator),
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
  const isGenerationRequest = req => req.method === "POST" && /^\/(?:estimate|assess|generate|generate-stream|refine|[0-9a-f-]{36}\/refine)\/?$/i.test(req.path);

  const readRequestHeaderKey = (req) => {
    const raw = typeof req.get === "function"
      ? req.get("Idempotency-Key")
      : (req.headers?.["idempotency-key"] || req.headers?.["Idempotency-Key"] || "");
    return typeof raw === "string" ? raw.trim() : "";
  };

  const resolveRequestIdempotencyKey = (req, payload = null) => {
    const headerKey = readRequestHeaderKey(req);
    const rawBodyKey = payload?.idempotencyKey ?? req.body?.idempotencyKey;
    const bodyKey = typeof rawBodyKey === "string" ? rawBodyKey.trim() : "";
    if (bodyKey && headerKey && bodyKey !== headerKey) {
      const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
      });
      throw conflictErr;
    }
    return bodyKey || headerKey || null;
  };

  async function executeSharedRefinement({ refineKey, fingerprint, subscriberId, req, res, execute }) {
    const isSecurityAbortReason = (reason) => Boolean(
      reason &&
      typeof reason === "object" &&
      /^(EXECUTION_|RESEARCH_RESTART|GROUNDING_|PROVENANCE_|DAILY_BUDGET_|MODEL_PRICING_|TOOL_PRICING_)/.test(reason.code || "")
    );

    const attachSubscriber = (entry, subId, subReq, subRes) => {
      entry.subscribers.add(subId);
      const subContext = subReq?.securityContext || null;
      if (subContext) {
        entry.subscriberContexts.set(subId, subContext);
      }

      const subSignal = subContext?.signal || null;
      const onSecurityAbort = () => {
        if (!entry.settled && isSecurityAbortReason(subSignal?.reason)) {
          entry.abortController.abort(subSignal.reason);
        }
      };
      if (subSignal) {
        if (subSignal.aborted) {
          onSecurityAbort();
        } else {
          subSignal.addEventListener("abort", onSecurityAbort, { once: true });
        }
      }

      let detached = false;
      const detach = (fromReqClose = false) => {
        if (detached) return;
        if (fromReqClose && subReq.complete && !subRes.destroyed && !subRes.closed) return;
        if (subRes.writableEnded) return;
        detached = true;
        entry.subscribers.delete(subId);
        entry.subscriberContexts.delete(subId);
        if (entry.subscribers.size === 0 && !entry.settled && !entry.detached) {
          entry.abortController.abort();
          entry.releaseLease?.();
        }
      };
      const onReqClose = () => detach(true);
      const onResClose = () => detach(false);
      subReq.on?.("close", onReqClose);
      subRes.on?.("close", onResClose);

      return () => {
        subReq.off?.("close", onReqClose);
        subRes.off?.("close", onResClose);
        if (subSignal) {
          try { subSignal.removeEventListener("abort", onSecurityAbort); } catch {}
        }
        entry.subscribers.delete(subId);
        entry.subscriberContexts.delete(subId);
        if (entry.settled && entry.subscribers.size === 0) {
          setImmediate(() => {
            if (entry.settled && entry.subscribers.size === 0) {
              entry.releaseLease?.();
            }
          }).unref?.();
        }
      };
    };

    if (refineKey && activeRefinements.has(refineKey)) {
      const entry = activeRefinements.get(refineKey);
      if (entry.fingerprint && entry.fingerprint !== fingerprint) {
        const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
          code: "IDEMPOTENCY_CONFLICT",
          status: 409,
        });
        throw conflictErr;
      }
      if (entry.settled && entry.result) {
        return entry.result;
      }
      const cleanupSubscriber = attachSubscriber(entry, subscriberId, req, res);
      try {
        return await entry.promise;
      } finally {
        cleanupSubscriber();
      }
    }

    const baseContext = req?.securityContext || null;
    const lease = refineKey && baseContext?.transferToBackground
      ? baseContext.transferToBackground({ detachedBackground: false })
      : null;
    const releaseRefineGuard = lease ? req.detachAskExecutionGuard?.() : null;
    const abortController = baseContext ? new AbortController() : createExecutionController();
    let leaseReleased = false;
    const entry = {
      promise: null,
      ownerId: req?.ownerId || null,
      fingerprint,
      abortController,
      subscribers: new Set(),
      subscriberContexts: new Map(),
      settled: false,
      detached: false,
      result: null,
      lease,
      baseContext,
      releaseLease: () => {
        if (leaseReleased || (!lease?.release && !releaseRefineGuard)) return;
        leaseReleased = true;
        if (baseContext) {
          baseContext.isBackgroundJob = false;
          baseContext.detachedBackground = false;
        }
        return Promise.allSettled([
          lease?.release ? Promise.resolve().then(() => lease.release()) : Promise.resolve(),
          releaseRefineGuard ? Promise.resolve().then(() => releaseRefineGuard()) : Promise.resolve(),
        ]).catch(() => {});
      },
    };

    const cleanupCreator = attachSubscriber(entry, subscriberId, req, res);
    if (res?.once) {
      res.once("finish", () => {
        if (entry.settled && entry.subscribers.size === 0) {
          entry.releaseLease?.();
        }
      });
    }

    const sharedContext = baseContext
      ? {
          ...baseContext,
          controller: abortController,
          signal: abortController.signal,
          markMutationPending: () => {
            baseContext.markMutationPending?.();
            for (const ctx of entry.subscriberContexts.values()) {
              if (ctx !== baseContext) ctx?.markMutationPending?.();
            }
          },
          recordIdempotentResult: (...args) => {
            baseContext.recordIdempotentResult?.(...args);
            for (const ctx of entry.subscriberContexts.values()) {
              if (ctx !== baseContext) ctx?.recordIdempotentResult?.(...args);
            }
          },
          assertAuthorized: async () => {
            const activeContexts = entry.subscriberContexts.size > 0
              ? [...entry.subscriberContexts.values()]
              : [baseContext];
            await Promise.all([
              ...activeContexts.map((ctx) => (ctx?.assertAuthorized ? ctx.assertAuthorized() : Promise.resolve())),
              ...(lease?.assertOwned ? [lease.assertOwned()] : []),
            ]);
          },
        }
      : null;

    const refineIdempotencyKey = refineKey && req?.ownerId && refineKey.startsWith(`${req.ownerId}:`)
      ? refineKey.slice(req.ownerId.length + 1)
      : null;
    const stopRefineCancelWatch = watchBuildCancellation(req?.ownerId, refineIdempotencyKey, (cancelError) => {
      if (baseContext) {
        baseContext.explicitCancel = true;
        baseContext.preCommitFailure = true;
      }
      abortController.abort(cancelError);
    });
    const runRefine = async () => {
      try {
        if (await isBuildCancelled(req?.ownerId, refineIdempotencyKey)) {
          if (baseContext) {
            baseContext.explicitCancel = true;
            baseContext.preCommitFailure = true;
          }
          const cancelError = createBuildCancelledError();
          abortController.abort(cancelError);
          throw cancelError;
        }
        const out = await execute(abortController.signal);
        if (await isBuildCancelled(req?.ownerId, refineIdempotencyKey)) {
          if (baseContext) {
            baseContext.explicitCancel = true;
            baseContext.preCommitFailure = true;
          }
          const cancelError = createBuildCancelledError();
          abortController.abort(cancelError);
          throw cancelError;
        }
        return out;
      } finally {
        stopRefineCancelWatch();
      }
    };
    const refinePromise = sharedContext
      ? executionContext.run(sharedContext, runRefine)
      : runRefine();
    entry.promise = refinePromise;
    if (refineKey) {
      activeRefinements.set(refineKey, entry);
      refinePromise.then(
        (val) => {
          entry.settled = true;
          entry.result = val;
          setTimeout(() => {
            if (activeRefinements.get(refineKey) === entry) {
              activeRefinements.delete(refineKey);
            }
          }, 5 * 60 * 1000).unref();
          setImmediate(() => {
            if (entry.subscribers.size === 0) entry.releaseLease?.();
          }).unref?.();
        },
        () => {
          entry.settled = true;
          if (activeRefinements.get(refineKey) === entry) {
            activeRefinements.delete(refineKey);
          }
          entry.releaseLease?.();
        },
      );
    }

    try {
      return await refinePromise;
    } finally {
      cleanupCreator();
    }
  }

  async function runWithRouteIdempotency(operation, ownerId, idKey, fingerprint, fn) {
    if (!idKey) return fn();
    const requestKey = createHash("sha256").update(`${ownerId}:${operation}:${idKey}`).digest("hex");
    const now = Date.now();
    for (const [key, entry] of routeIdempotencyState) if (entry.expiresAt <= now) routeIdempotencyState.delete(key);
    const previous = routeIdempotencyState.get(requestKey);
    if (previous && previous.fingerprint !== fingerprint) {
      const conflictErr = Object.assign(new Error("Eyni sorğu açarı fərqli parametrlərlə istifadə edilib."), {
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
      });
      throw conflictErr;
    }
    if (previous?.status === "completed" && previous.response) {
      return previous.response;
    }
    if (previous?.status === "pending" && previous.promise) {
      return previous.promise;
    }

    const redis = options?.redis;
    const useRedis = Boolean(redis?.isReady && typeof redis.set === "function" && typeof redis.get === "function");
    const redisKey = `strat:route_idem:${requestKey}`;
    const lockToken = randomUUID();
    const pendingPayload = JSON.stringify({ state: "pending", fingerprint, token: lockToken });

    if (useRedis) {
      let claimed = false;
      try {
        claimed = Boolean(await redis.set(redisKey, pendingPayload, { NX: true, EX: 900 }));
      } catch {
        claimed = false;
      }
      if (!claimed) {
        let rawExisting = null;
        try {
          rawExisting = await redis.get(redisKey);
        } catch {
          rawExisting = null;
        }
        if (rawExisting) {
          let existing = null;
          try { existing = JSON.parse(rawExisting); } catch { existing = null; }
          if (!existing || existing.fingerprint !== fingerprint) {
            const conflictErr = Object.assign(new Error("Eyni sorğu açarı fərqli parametrlərlə istifadə edilib."), {
              code: "IDEMPOTENCY_CONFLICT",
              status: 409,
            });
            throw conflictErr;
          }
          if (existing.state === "completed" && existing.response !== undefined) {
            return existing.response;
          }
          if (existing.state === "pending") {
            const pendingErr = Object.assign(new Error("Eyni sorğu artıq icra olunur."), {
              code: "REQUEST_ALREADY_SUBMITTED",
              status: 409,
            });
            throw pendingErr;
          }
        } else {
          // Transient error or race where key disappeared right before get: try NX claim once more cleanly
          try {
            claimed = Boolean(await redis.set(redisKey, pendingPayload, { NX: true, EX: 900 }));
          } catch {}
        }
      }
    }

    if (routeIdempotencyState.size >= 512) routeIdempotencyState.delete(routeIdempotencyState.keys().next().value);
    const entry = {
      fingerprint,
      status: "pending",
      response: null,
      expiresAt: now + 15 * 60 * 1000,
      promise: null,
    };
    entry.promise = Promise.resolve().then(fn).then(
      async (result) => {
        entry.status = "completed";
        entry.response = result;
        if (useRedis) {
          const completedPayload = JSON.stringify({ state: "completed", fingerprint, response: result });
          try {
            if (typeof redis.eval === "function") {
              await redis.eval(
                "if redis.call('get',KEYS[1]) == ARGV[1] then redis.call('set',KEYS[1],ARGV[2],'EX',900); return 1 end; return 0",
                { keys: [redisKey], arguments: [pendingPayload, completedPayload] },
              );
            } else {
              await redis.set(redisKey, completedPayload, { EX: 900 });
            }
          } catch {}
        }
        return result;
      },
      async (err) => {
        if (routeIdempotencyState.get(requestKey) === entry) {
          routeIdempotencyState.delete(requestKey);
        }
        if (useRedis) {
          try {
            if (typeof redis.eval === "function") {
              await redis.eval(
                "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end; return 0",
                { keys: [redisKey], arguments: [pendingPayload] },
              );
            } else if (typeof redis.del === "function") {
              await redis.del(redisKey);
            }
          } catch {}
        }
        throw err;
      },
    );
    routeIdempotencyState.set(requestKey, entry);
    return entry.promise;
  }

  const estimateRateLimit = rateLimit(20, 10 * 60 * 1000, "estimate", options?.redis);
  const generationRateLimit = rateLimit(30, 10 * 60 * 1000, "generation", options?.redis);
  const archiveRateLimit = rateLimit(30, 10 * 60 * 1000, "strategy-archive", options?.redis);
  const cancelRateLimit = rateLimit(30, 10 * 60 * 1000, "strategy-cancel", options?.redis);
  const statusRateLimit = rateLimit(180, 10 * 60 * 1000, "generation-status", options?.redis);
  const pdfRateLimit = rateLimit(12, 60 * 1000, "pdf-export", options?.redis);
  router.use((req, res, next) => {
    if (req.method === "POST" && /^\/export\/pdf\/?$/i.test(req.path)) return pdfRateLimit(req, res, next);
    if (req.method === "GET" && /^\/generation-status\/?$/i.test(req.path)) return statusRateLimit(req, res, next);
    if (req.method === "POST" && /^\/(?:cancel|background)\/?$/i.test(req.path)) return cancelRateLimit(req, res, next);
    if (req.method === "POST" && /^\/estimate\/?$/i.test(req.path)) return estimateRateLimit(req, res, next);
    return (isGenerationRequest(req) ? generationRateLimit : archiveRateLimit)(req, res, next);
  });
  router.use((req, res, next) => {
    if (isGenerationRequest(req)) {
      const headerKey = readRequestHeaderKey(req);
      if (!/^[A-Za-z0-9_-]{16,100}$/.test(headerKey)) {
        return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: "Etibarlı sorğu açarı tələb olunur." });
      }
      const rawBodyKey = req.body?.idempotencyKey;
      const bodyKey = typeof rawBodyKey === "string" ? rawBodyKey.trim() : "";
      if (bodyKey && bodyKey !== headerKey) {
        return res.status(409).json({ code: "IDEMPOTENCY_CONFLICT", error: "Eyni sorğu açarı fərqli parametrlərlə istifadə edilib." });
      }
    }
    return next();
  });
  router.use((req, res, next) => {
    if (isGenerationRequest(req) && !req.user && req.body?.buildMode === "astra") {
      return res.status(401).json(publicBuildFailure({ code: "ASTRA_AUTH_REQUIRED", status: 401 }));
    }
    if (isGenerationRequest(req) && !req.user && req.body?.buildMode === "neon") {
      return res.status(401).json(publicBuildFailure({ code: "NEON_AUTH_REQUIRED", status: 401 }));
    }
    if (options.preflightProviderCheck && !options.generationServices && !options.buildOrchestrator &&
        req.method === "POST" && /^\/(?:assess|generate|generate-stream|refine|[0-9a-f-]{36}\/refine)\/?$/i.test(req.path)) {
      const requestedMode = req.body?.buildMode;
      if (requestedMode === "neon") {
        try {
          resolveBuildVertexClientOptions();
        } catch {
          return res.status(503).json(publicBuildFailure({ code: "AI_NOT_CONFIGURED", status: 503 }));
        }
      } else if (!hasOpenAIConfiguration()) {
        return res.status(503).json(publicBuildFailure({ code: "AI_NOT_CONFIGURED", status: 503 }));
      }
      if (requestedMode === "astra" && !options.astraAdmission) {
        const astraRedis = options.redis || repository?.redis;
        if (!astraRedis?.isReady || typeof astraRedis.eval !== "function") {
          return res.status(503).json(publicBuildFailure({ code: "ASTRA_ADMISSION_UNAVAILABLE", status: 503 }));
        }
      }
    }
    return next();
  });
  router.use(createAskExecutionGuard({
    redis: options.redis, allowGuest: true,
    hasActiveJobForOwner: options.detachBuildOnDisconnect ? () => false : options.hasActiveJobForOwner,
    ownerBusyPayload: (req) => {
      if (!options.backgroundExecutionLimiter || (!options.detachBuildOnDisconnect && options.hasActiveJobForOwner?.(req.ownerId))) {
        return null;
      }
      return {
        code: "BUILD_ALREADY_RUNNING",
        limitReason: "BUILD_ALREADY_RUNNING",
        error: "Eyni anda yalnız bir Build tapşırığı icra edə bilərsiniz.",
        retryable: true,
      };
    },
    matchesRequest: isGenerationRequest,
  }));

  router.post("/export/pdf", asyncRoute(async (req, res) => {
    const payload = StrategyPdfRequestSchema.safeParse(req.body);
    if (!payload.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "PDF ixracı üçün hesabat məlumatları düzgün deyil." });
    }
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableFinished) controller.abort();
    };
    req.once("aborted", abort);
    res.once("close", abort);
    if (req.aborted || res.destroyed) controller.abort();
    try {
      const pdf = await renderArtifact("strategy-pdf", payload.data, { signal: controller.signal });
      if (controller.signal.aborted) return;
      res.set("Cache-Control", "private, no-store");
      return res.attachment("helmer-report.pdf").send(pdf);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.code === "EXECUTION_BUSY") {
        res.set("Retry-After", "3");
        return res.status(429).json({ code: "EXECUTION_BUSY", error: "PDF hazırlanır. Bir az sonra yenidən cəhd edin." });
      }
      console.error("Strategy PDF render failed", { name: error.name, code: error.code });
      return res.status(500).json({ code: "PDF_EXPORT_FAILED", error: "PDF-i hazırlamaq mümkün olmadı." });
    } finally {
      req.off("aborted", abort);
      res.off("close", abort);
    }
  }));

  router.post("/estimate", asyncRoute(async (req, res) => {
    const payload = parse(BuildEstimateRequestSchema, req.body);
    const idKey = readRequestHeaderKey(req);
    const fingerprint = computePayloadFingerprint("estimate", payload);
    const controller = createExecutionController();
    const onRequestClose = () => { if (!req.complete && !res.writableEnded) controller.abort(); };
    const onResponseClose = () => { if (!res.writableEnded) controller.abort(); };
    req.on("close", onRequestClose);
    res.on("close", onResponseClose);
    res.setHeader("Cache-Control", "no-store");
    try {
      const responseBody = await runWithRouteIdempotency("estimate", req.ownerId, idKey, fingerprint, async () => {
        const buildDecision = ["faster", "astra", "neon"].includes(payload.buildMode)
          ? null
          : (await resolvePreFlightBuildDecision({
            payload,
            isBriefGeneration: true,
            signal: controller.signal,
          })).buildDecision;
        const preparationEstimate = await estimateBuildPreparation({
          brief: payload.brief,
          buildMode: payload.buildMode,
          fasterThinkingLevel: payload.fasterThinkingLevel,
          buildDecision,
          ownerId: req.ownerId,
          signal: controller.signal,
        }, options.buildOrchestrator);
        await assertExecutionAuthorized(controller.signal);
        return { preparationEstimate };
      });
      if (!res.writableEnded) res.json(responseBody);
    } finally {
      req.off("close", onRequestClose);
      res.off("close", onResponseClose);
    }
  }));

  router.post(
    "/assess",
    asyncRoute(async (req, res) => {
      const payload = parse(AssessRequestSchema, req.body);
      const idKey = readRequestHeaderKey(req);
      const fingerprint = computePayloadFingerprint("assess", payload);
      const abortController = createExecutionController();
      const onReqClose = () => {
        if (!req.complete && !res.writableEnded) abortController.abort();
      };
      const onResClose = () => {
        if (!res.writableEnded) abortController.abort();
      };
      if (typeof req?.on === "function") req.on("close", onReqClose);
      if (typeof res?.on === "function") res.on("close", onResClose);

      try {
        const responseBody = await runWithRouteIdempotency("assess", req.ownerId, idKey, fingerprint, async () => {
          const permit = await admitBuild(req, payload, payload.buildOperationId || idKey, `assess:${payload.round}`);
          return withAstra(permit, () => observeBuild(req, "assessing", payload, abortController.signal, async (splitObserver) => {
            abortController.signal.throwIfAborted();
            const effectivePayload = executionPayload(payload, permit);
            const language = resolveLanguage(req, payload.language);
            const personalizationContext = buildStrategyPersonalizationContext({
              user: req.user,
            });
            const marketMode = detectTargetMarket({ brief: payload.brief, answers: payload.answers });
            const modelImprovement = isModelImprovementEnabled(req);
            const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
              payload: effectivePayload,
              isBriefGeneration: true,
              signal: abortController.signal,
            });
            let preparationEstimate;
            const tracked = await runTrackedBuild({
              learningLoop, telemetryService, ownerId: req.ownerId, taskType: "build_assess", userPrompt: payload.brief,
              relevantContext: { personalizationApplied: Boolean(personalizationContext), language, marketMode },
              execute: (onUsage) => generationServices.assessBrief({
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language,
                ownerId: req.ownerId,
                personalizationContext,
                signal: abortController.signal,
                onUsage, splitObserver,
                onEstimate: value => { preparationEstimate = value; },
              }),
              onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
              modelImprovement,
              privacySnapshot: getReqPrivacySnapshot(req),
              splitContextUsed: () => splitObserver?.contextUsed,
            });
            return {
              assessment: tracked.result,
              preparationEstimate,
            };
          }));
        });
        if (!res.writableEnded) {
          res.json({
            ...responseBody,
            ...(req.user ? {} : {
              isGuest: true,
            }),
          });
        }
      } finally {
        if (typeof req?.off === "function") req.off("close", onReqClose);
        if (typeof res?.off === "function") res.off("close", onResClose);
      }
    }),
  );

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

  async function getOrCreateGeneration({
    payload,
    ownerId,
    user,
    req,
    subscriberId = randomUUID(),
    onEntry = null,
    onChunk = null,
  }) {
    const fingerprint = computePayloadFingerprint("generate", payload);
    const requestKey = `${ownerId}:${payload.idempotencyKey}`;

    const findSaved = async () => {
      const tenantRecords = typeof repository.readTenant === "function"
        ? await repository.readTenant(ownerId)
        : await repository.readAll(ownerId);

      const existingSaved = tenantRecords.find(
        (r) => r.clientSaveId === payload.idempotencyKey && r.saveOrigin !== "manual"
      );
      if (existingSaved) {
        if (isExpiredGroundedStrategyRecord(existingSaved)) {
          return null;
        }
        if (existingSaved.payloadFingerprint) {
          const matchesCanonical = existingSaved.payloadFingerprint === fingerprint;
          const matchesLegacy = !["astra", "neon"].includes(payload.buildMode) && payload.webSearch === undefined &&
            existingSaved.payloadFingerprint === computeLegacyPayloadFingerprint("generate", payload);
          if (!matchesCanonical && !matchesLegacy) {
            const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
              code: "IDEMPOTENCY_CONFLICT",
              status: 409,
            });
            throw conflictErr;
          }
        } else {
          const savedBrief = typeof existingSaved.brief === "string" ? existingSaved.brief.trim() : "";
          const reqBrief = typeof payload.brief === "string" ? payload.brief.trim() : "";
          const savedAnswers = JSON.stringify(canonicalize(existingSaved.clarification?.answers || []));
          const reqAnswers = JSON.stringify(canonicalize(payload.answers || []));
          const savedBuildMode = existingSaved.strategy?.orchestration?.buildMode;
          const reqBuildMode = payload.buildMode;
          if (
            savedBrief !== reqBrief ||
            savedAnswers !== reqAnswers ||
            payload.webSearch !== undefined ||
            ((savedBuildMode || ["astra", "neon"].includes(reqBuildMode)) && reqBuildMode && savedBuildMode !== reqBuildMode)
          ) {
            const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
              code: "IDEMPOTENCY_CONFLICT",
              status: 409,
            });
            throw conflictErr;
          }
        }
        return {
          result: existingSaved.strategy,
          interactionId: existingSaved.learningInteractionId || null,
          savedRecord: existingSaved,
          fromStore: true,
        };
      }

      return null;
    };
    let reservationOwnedByPromise = false;
    let distLock = null;
    let backgroundLease = null;
    let releaseBackgroundGuard = null;
    let stopGenCancelWatch = null;
    /** @type {{settled?: boolean, backgroundPromoted?: boolean, promotePromise?: Promise<unknown>, backgroundReservation?: {commit(outcome: string): Promise<unknown>, release(): Promise<unknown>}} | null} */
    let entryRef = null;
    try {
      const saved = await findSaved();
      if (saved) return saved;

      // 2. In-process active generation check
      let activeEntry = activeGenerations.get(requestKey);
      if (activeEntry) {
        if (activeEntry.fingerprint !== fingerprint) {
          const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə icra edilir."), {
            code: "IDEMPOTENCY_CONFLICT",
            status: 409,
          });
          throw conflictErr;
        }
        activeEntry.subscribers.add(subscriberId);
        if (onChunk) {
          activeEntry.onChunkListeners.set(subscriberId, onChunk);
        }
        if (onEntry) onEntry(activeEntry);
        return activeEntry.promise;
      }

      // 3. Acquire distributed / cross-process lock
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
        // Another instance holds the lock! Wait and poll for authoritative result or lock release
        const maxWaitMs = Math.min(buildConfig.clientTimeoutMs || 300000, 300000);
        const pollStart = Date.now();
        while (Date.now() - pollStart < maxWaitMs) {
          if (req.aborted || req.res?.destroyed || req.securityContext?.signal?.aborted) {
            const abortErr = Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), { code: "CLIENT_ABORTED", status: 499 });
            throw abortErr;
          }
          await new Promise((r) => setTimeout(r, 500));
          if (req.aborted || req.res?.destroyed || req.securityContext?.signal?.aborted) {
            const abortErr = Object.assign(new Error("Sorğu müştəri tərəfindən dayandırıldı."), { code: "CLIENT_ABORTED", status: 499 });
            throw abortErr;
          }

          const persisted = await findSaved();
          if (persisted) return persisted;

          // Try to acquire lock if previous instance failed or released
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
          const timeoutErr = Object.assign(new Error("Strategiya generasiyası başqa proses tərəfindən icra olunur."), {
            code: "EXECUTION_BUSY",
            status: 429,
          });
          throw timeoutErr;
        }
      }

      // Hold the admission controller open in foreground mode first; promotion to background
      // reserves the shared hourly background quota slot while the single Build lane lease
      // stays held across both foreground and background execution.
      const detached = Boolean(options.detachBuildOnDisconnect && user &&
        req.securityContext?.transferToBackground && req.detachAskExecutionGuard &&
        req.complete && !req.aborted && !req.res?.destroyed);
      backgroundLease = detached ? req.securityContext.transferToBackground({ detachedBackground: false }) : null;
      releaseBackgroundGuard = detached ? req.detachAskExecutionGuard() : null;

      // 4. Create in-flight generation with subscriber tracking
      const masterAbortController = createExecutionController();
      const generationSignal = AbortSignal.any([masterAbortController.signal, distLock.signal,
        backgroundLease?.signal || req.securityContext?.signal].filter(Boolean));
      const subscribers = new Set([subscriberId]);
      const onChunkListeners = new Map();
      if (onChunk) {
        onChunkListeners.set(subscriberId, onChunk);
      }

      stopGenCancelWatch = watchBuildCancellation(ownerId, payload.idempotencyKey, (cancelError) => {
        if (req.securityContext) {
          req.securityContext.explicitCancel = true;
          req.securityContext.preCommitFailure = true;
        }
        masterAbortController.abort(cancelError);
      });

      const generationPromise = (async () => {
      let permit, success = false, isExplicitCancel = false;
      let jobStarted = false;
      /** @type {{key: string, token: string} | null} */
      let commitMarker = null;
      try {
        if (await isBuildCancelled(ownerId, payload.idempotencyKey)) {
          if (req.securityContext) {
            req.securityContext.explicitCancel = true;
            req.securityContext.preCommitFailure = true;
          }
          const cancelError = createBuildCancelledError();
          masterAbortController.abort(cancelError);
          throw cancelError;
        }
        // The pre-lock snapshot may have been read before another replica committed.
        const completed = await findSaved();
        if (completed) return completed;
        const cached = await distLock.readResult();
        if (cached) {
          if (cached.fingerprint !== fingerprint) {
            const error = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
              code: "IDEMPOTENCY_CONFLICT",
              status: 409,
            });
            throw error;
          }
          const replayRecord = cached.tracked?.savedRecord || cached.tracked?.result || null;
          if (!replayRecord || !isExpiredGroundedStrategyRecord(replayRecord)) {
            return cached.tracked;
          }
        }
        generationSignal.throwIfAborted();
        await distLock.assertOwned();
        if (user) {
          const previous = (await readOwnerBuildJobs(ownerId)).find(job => job.idempotencyKey === payload.idempotencyKey);
          if (previous?.status === "running" ||
              (previous?.status === "interrupted" && (previous.dispatchUncertain || previous.dispatchState === "dispatched"))) {
            throw Object.assign(new Error("The previous Build stopped before publishing a result"), { code: "BUILD_INTERRUPTED", status: 503 });
          }
        }
        generationSignal.throwIfAborted();
        permit = await admitBuild(req, payload, payload.idempotencyKey, "generate");
        if (user) {
          jobStarted = true;
          const registered = await saveOwnerBuildJob(ownerId, {
            idempotencyKey: payload.idempotencyKey,
            operation: "generate",
            status: "running",
            stage: "generating",
            dispatchState: "pre_dispatch",
            dispatchUncertain: false,
            modelTier: payload.buildMode || "auto",
            autoSave: typeof req.body?.autoSave === "boolean" ? req.body.autoSave : user.settings?.autoSaveStrategies !== false,
            background: Boolean(entryRef?.backgroundPromoted),
            title: payload.brief.trim().slice(0, 80),
          }, { checkpoint: true });
          if (!registered) {
            throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
          }
        }
        return await astraDispatchContext.run(permit, () => observeBuild(req, "generating", payload, generationSignal, async (splitObserver) => {
          generationSignal.throwIfAborted();
          const effectivePayload = executionPayload(payload, permit);
          const language = resolveLanguage(req, payload.language);
          const personalizationContext = buildStrategyPersonalizationContext({
            user,
          });
          const marketMode = detectTargetMarket({ brief: payload.brief, answers: payload.answers });
          const modelImprovement = isModelImprovementEnabled(req);
          const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
            payload: effectivePayload,
            isBriefGeneration: true,
            signal: generationSignal,
          });
          let dispatchState = "pre_dispatch";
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
            execute: (onUsage) =>
              generationServices.generateStrategy({
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language,
                ownerId,
                personalizationContext,
                signal: generationSignal,
                onUsage, splitObserver,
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
                      background: Boolean(currentEntry?.backgroundPromoted),
                      modelTier,
                    }).catch(() => {});
                  }
                },
                onChunk: (chunkInfo) => {
                  for (const listener of onChunkListeners.values()) {
                    try { listener(chunkInfo); } catch {}
                  }
                },
              }),
            onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
            modelImprovement,
            privacySnapshot: getReqPrivacySnapshot(req),
            splitContextUsed: () => splitObserver?.contextUsed,
          });

          if (entryRef?.promotePromise) {
            await entryRef.promotePromise.catch(() => {});
          }
          generationSignal.throwIfAborted();
          if (await isBuildCancelled(ownerId, payload.idempotencyKey)) {
            if (req.securityContext) {
              req.securityContext.explicitCancel = true;
              req.securityContext.preCommitFailure = true;
            }
            const cancelError = createBuildCancelledError();
            masterAbortController.abort(cancelError);
            throw cancelError;
          }
          await distLock.assertOwned();
          await assertExecutionAuthorized(generationSignal);
          const strategy = executionResult(tracked.result, permit, req.ownerId);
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
          const explicitAutoSave = typeof req?.body?.autoSave === "boolean" ? req.body.autoSave : undefined;
          const shouldAutoSave = isGuest
            ? false
            : explicitAutoSave !== undefined
              ? explicitAutoSave
              : (user?.settings?.autoSaveStrategies !== false);

          // Cancellation and publication compete before any result is committed.
          // Once publication starts, the committed result wins over a later Stop.
          generationSignal.throwIfAborted();
          if (user && redis) {
            if (!redis.isReady) throw Object.assign(new Error("Build job state unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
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
              modelTier,
            }, { checkpoint: true });
          }
          // Snapshot only user-facing choices. Never store routed provider names in mail jobs.
          const execution = {
            startedAt: executionStartedAt,
            mode: payload.buildMode || "auto",
            effort: !payload.fasterThinkingLevel || permit?.mode === "auto" ? "auto"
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
              const error = Object.assign(new Error("Tenant was deleted during generation."), {
                code: "TENANT_DELETED",
                status: 404,
              });
              throw error;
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
            savedStrategy: savedRecord ? publicRecord(savedRecord) : null,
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
          markProviderCostMilestone(req.securityContext, "ai_result_committed");
          success = true;
          if (user) {
            const completedAt = Date.now();
            // A browser can disconnect while the Archive write is in progress.
            if (entryRef?.promotePromise) await entryRef.promotePromise.catch(() => {});
            if (entryRef?.backgroundPromoted && user.id === ownerId && savedRecord?.ownerId === ownerId &&
                savedRecord.clientSaveId === payload.idempotencyKey && savedRecord.saveOrigin === "generate") {
              // Persist only the reference before publishing completion. The worker owns all delivery I/O.
              try {
                await options.buildCompletionEmails?.enqueue({
                  ownerId, idempotencyKey: payload.idempotencyKey, savedId: savedRecord.id, execution: { ...execution, completedAt },
                });
              } catch {
                console.warn("Build email enqueue failed");
              }
            }
            await saveOwnerBuildJob(ownerId, {
              idempotencyKey: payload.idempotencyKey,
              operation: "generate",
              status: "completed",
              background: Boolean(entryRef?.backgroundPromoted),
              stage: "completed",
              dispatchState: "settled",
              dispatchUncertain: false,
              modelTier,
              title: savedRecord?.title || completedResult.result?.title || "",
              savedId: savedRecord ? savedRecord.id : null,
              completedAt,
            }, { checkpoint: true });
          }
          return { ...completedResult, splitGrounded: isGroundedGeneration };
        }));
      } catch (genError) {
        if (req.securityContext && !req.securityContext.mutationPending && !req.securityContext.mutationCommitted) {
          req.securityContext.preCommitFailure = true;
        }
        const reason = typeof generationSignal.reason?.code === "string" ? generationSignal.reason : genError;
        isExplicitCancel = Boolean(req.securityContext?.explicitCancel || reason?.code === "BUILD_CANCELLED");
        const isInterrupted = reason?.code === "SERVER_SHUTDOWN" || reason?.name === "AbortError";
        const failure = isExplicitCancel ? createBuildCancelledError()
          : isInterrupted ? { code: reason?.code === "SERVER_SHUTDOWN" ? "BUILD_INTERRUPTED" : "BUILD_DISCONNECTED", status: 503 }
            : reason;
        const currentEntry = entryRef || activeGenerations.get(requestKey);
        const wasDispatched = currentEntry?.dispatchState === "dispatched";
        if (user && (jobStarted || isExplicitCancel)) {
          await saveOwnerBuildJob(ownerId, {
            idempotencyKey: payload.idempotencyKey,
            operation: "generate",
            status: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
            stage: isExplicitCancel ? "cancelled" : isInterrupted ? "interrupted" : "failed",
            dispatchState: isInterrupted ? (currentEntry?.dispatchState || "pre_dispatch") : "settled",
            dispatchUncertain: Boolean(isInterrupted && wasDispatched),
            completedAt: Date.now(),
            failure: publicBuildFailure(failure),
          }, { checkpoint: true });
        }
        throw isExplicitCancel ? failure : reason;
      } finally {
        if (entryRef) entryRef.settled = true;
        stopGenCancelWatch();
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

      const entry = {
        ownerId,
        idempotencyKey: payload.idempotencyKey,
        fingerprint,
        promise: generationPromise,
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

      entry.promoteToBackground = ({ allowReclaim = false } = {}) => {
        if (entry.backgroundPromoted) {
          return Promise.resolve({ ok: true, background: true, alreadyBackground: true, idempotencyKey: payload.idempotencyKey });
        }
        if (entry.settled || masterAbortController.signal.aborted) {
          return Promise.resolve({ ok: false, status: "settled" });
        }
        if (entry.promotePromise) return entry.promotePromise;
        entry.promotePromise = (async () => {
          if (entry.backgroundPromoted) {
            return { ok: true, background: true, alreadyBackground: true, idempotencyKey: payload.idempotencyKey };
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
                operationId: payload.idempotencyKey,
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
            if (req.securityContext) {
              req.securityContext.detachedBackground = true;
            }
            await saveOwnerBuildJob(ownerId, {
              idempotencyKey: payload.idempotencyKey,
              operation: "generate",
              status: "running",
              stage: entry.currentStage || "generating",
              dispatchState: entry.dispatchState || "pre_dispatch",
              background: true,
            }, { checkpoint: true }).catch(() => {});
            return { ok: true, background: true, idempotencyKey: payload.idempotencyKey };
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

  router.post(
    "/generate",
    asyncRoute(async (req, res) => {
      const payload = parse(GenerateRequestSchema, req.body);
      const subscriberId = randomUUID();
      let entry = null, disconnected = false;
      const cleanupSubscriber = () => {
        disconnected = true;
        entry?.subscribers.delete(subscriberId);
        if (entry?.subscribers.size === 0 && !entry.detached && !entry.settled) {
          handleNoSubscribersDisconnect(entry, req.user);
        }
      };
      const onReqClose = () => {
        if (!req.complete && !res.writableEnded) cleanupSubscriber();
      };
      const onResClose = () => {
        if (!res.writableEnded) cleanupSubscriber();
      };
      req.on?.("close", onReqClose);
      res.on?.("close", onResClose);
      try {
        const tracked = await getOrCreateGeneration({
          payload, ownerId: req.ownerId, user: req.user, req, subscriberId,
          onEntry: value => { entry = value; if (disconnected) cleanupSubscriber(); },
        });
        if (!disconnected && !res.writableEnded && !res.destroyed) {
          markProviderCostMilestone(req.securityContext, "ai_first_user_output");
          const savedRecord = tracked.savedRecord || null;
          const escalatedToFlagship = Boolean(tracked.result?.orchestration?.escalatedToFlagship);
          res.json({
            strategy: tracked.result,
            savedStrategy: savedRecord ? publicRecord(savedRecord) : null,
            savedId: savedRecord ? savedRecord.id : null,
            ...(escalatedToFlagship
            ? { escalatedToFlagship: true, routingTier: "flagship" }
            : (tracked.result?.orchestration?.buildMode === "auto"
              ? { escalatedToFlagship: false, routingTier: "standard" }
              : {})),
            ...(req.user ? {} : {
              isGuest: true,
            }),
          });
        }
      } finally {
        req.off?.("close", onReqClose);
        res.off?.("close", onResClose);
        cleanupSubscriber();
      }
    }),
  );

  router.post(
    "/generate-stream",
    asyncRoute(async (req, res) => {
      const payload = parse(GenerateRequestSchema, req.body);
      const subscriberId = randomUUID();
      /** @type {{masterAbortController?: AbortController, settled?: boolean, detached?: boolean, subscribers?: Set<string>, onChunkListeners?: Map<string, Function>} | null} */
      let generationEntry = null;
      let disconnected = false;
      let drainDeadline;
      const onDrain = () => {
        clearTimeout(drainDeadline);
        drainDeadline = undefined;
      };
      const disposeDrain = () => {
        onDrain();
        res.off("drain", onDrain);
        res.off("finish", disposeDrain);
        res.off("close", disposeDrain);
      };

      const onClose = () => {
        if (req.complete && !res.destroyed && !res.closed) return;
        disconnected = true;
        clearInterval(heartbeat);
        onDrain();
        if (generationEntry) {
          generationEntry.subscribers?.delete(subscriberId);
          generationEntry.onChunkListeners?.delete(subscriberId);
          if (generationEntry.subscribers?.size === 0 && !generationEntry.detached && !generationEntry.settled) {
            handleNoSubscribersDisconnect(generationEntry, req.user);
          }
        }
      };
      let heartbeat;

      try {
        if (typeof req?.on === "function") req.on("close", onClose);
        if (typeof res?.on === "function") res.on("close", onClose);

        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "private, no-store, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        const closeSlowStream = () => {
          if (!generationEntry?.detached) {
            generationEntry?.masterAbortController?.abort();
          }
          res.destroy();
          onClose();
        };
        const writeFrame = (frame) => {
          if (res.writableEnded || res.destroyed || disconnected) return false;
          if (res.writableLength + Buffer.byteLength(frame) > MAX_BUILD_STREAM_BUFFER_BYTES) {
            closeSlowStream();
            return false;
          }
          if (!res.write(frame) && !drainDeadline) {
            drainDeadline = setTimeout(closeSlowStream, BUILD_STREAM_DRAIN_TIMEOUT_MS);
            drainDeadline.unref();
          }
          return true;
        };
        res.on("drain", onDrain);
        res.once("finish", disposeDrain);
        res.once("close", disposeDrain);
        // Emit real SSE comment bytes immediately so reverse proxies (e.g. Cloudflare 100s read timeout)
        // observe active streaming before the first model event or 15s keepalive tick.
        if (!writeFrame(": stream-open\n\n")) {
          return;
        }
        if (typeof res.flush === "function") res.flush();
        const keepaliveMs = Math.max(
          50,
          Math.min(
            Number(options.sseKeepaliveIntervalMs ?? buildConfig.sseKeepaliveIntervalMs ?? 15000) || 15000,
            45000
          )
        );
        heartbeat = setInterval(() => {
          if (!res.writableNeedDrain && writeFrame(": keepalive\n\n")) {
            if (typeof res.flush === "function") res.flush();
          }
        }, keepaliveMs);
        heartbeat.unref?.();

        const sendEvent = (data) => {
          const sent = writeFrame(`data: ${JSON.stringify(data)}\n\n`);
          if (sent && typeof res.flush === "function") res.flush();
          if (sent && (data.chunk || data.done)) markProviderCostMilestone(req.securityContext, "ai_first_user_output");
          return sent;
        };

        try {
          const tracked = await getOrCreateGeneration({
            payload,
            ownerId: req.ownerId,
            user: req.user,
            req,
            subscriberId,
            onEntry: (entry) => { generationEntry = entry; if (disconnected) onClose(); },
            onChunk: ({ chunk, finishReason, preparationEstimate, resetStream, escalatedToFlagship, routingTier }) => sendEvent({
              chunk,
              finishReason,
              preparationEstimate,
              ...(resetStream ? { resetStream: true } : {}),
              ...(typeof escalatedToFlagship === "boolean" ? { escalatedToFlagship } : {}),
              ...(routingTier ? { routingTier } : {}),
            }),
          });
          const strategy = tracked.result;
          const savedRecord = tracked.savedRecord || null;
          const escalatedToFlagship = Boolean(strategy?.orchestration?.escalatedToFlagship);

          sendEvent({
            done: true,
            strategy,
            savedStrategy: savedRecord ? publicRecord(savedRecord) : null,
            savedId: savedRecord ? savedRecord.id : null,
            ...(escalatedToFlagship
              ? { escalatedToFlagship: true, routingTier: "flagship" }
              : (strategy?.orchestration?.buildMode === "auto"
                ? { escalatedToFlagship: false, routingTier: "standard" }
                : {})),
            ...(req.user ? {} : {
              isGuest: true,
            }),
          });
          if (writeFrame("data: [DONE]\n\n")) res.end();
        } catch (streamError) {
          if (disconnected || streamError.name === "AbortError" ||
              (generationEntry?.masterAbortController?.signal?.aborted && !streamError.code)) {
            return res.end();
          }

          sendEvent(publicBuildFailure(streamError));
          res.end();
        }
      } finally {
        clearInterval(heartbeat);
        if (typeof req?.off === "function") req.off("close", onClose);
        if (typeof res?.off === "function") res.off("close", onClose);
        onClose();
      }
    }),
  );

  router.post(
    "/refine",
    asyncRoute(async (req, res) => {
      const payload = parse(RefineRequestSchema, req.body);
      const effectiveKey = resolveRequestIdempotencyKey(req, payload);
      if (typeof repository.loadOwnerProvenance === "function") {
        await repository.loadOwnerProvenance(req.ownerId);
      }
      const ownerRecordsForRefine = typeof repository.readTenant === "function"
        ? await repository.readTenant(req.ownerId, { clone: false })
        : [];
      const refineProvenance = typeof repository.resolveProvenance === "function"
        ? await repository.resolveProvenance(req.ownerId, payload.strategy, ownerRecordsForRefine)
        : resolveGroundedStrategyProvenance(req.ownerId, payload.strategy, ownerRecordsForRefine);
      if (isGroundedStrategyRecord(payload.strategy) || refineProvenance.grounded) {
        throw Object.assign(new Error("Grounded strategy is restricted"), {
          code: refineProvenance.expired ? "GROUNDED_STRATEGY_EXPIRED" : "GROUNDED_STRATEGY_RESTRICTED",
          status: refineProvenance.expired ? 410 : 422,
        });
      }

      const fingerprint = computePayloadFingerprint("refine", payload);
      const refineKey = effectiveKey ? `${req.ownerId}:${effectiveKey}` : null;
      const subscriberId = randomUUID();

      const result = await executeSharedRefinement({
        refineKey,
        fingerprint,
        subscriberId,
        req,
        res,
        execute: async (signal) => {
          const permit = await admitBuild(req, payload, effectiveKey, "refine", fingerprint);
          return withAstra(permit, () => observeBuild(req, "refining", payload, signal, async (splitObserver) => {
            signal.throwIfAborted();
            const effectivePayload = executionPayload(payload, permit);
            const language = resolveLanguage(req, payload.language);
            const personalizationContext = buildStrategyPersonalizationContext({
              user: req.user,
            });
            const marketMode = detectTargetMarket({ brief: payload.brief, answers: payload.answers, strategy: payload.strategy });
            const modelImprovement = isModelImprovementEnabled(req);
            const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
              payload: effectivePayload,
              existingStrategy: payload.strategy,
              isBriefGeneration: false,
              signal,
            });
            const tracked = await runTrackedBuild({
              learningLoop, telemetryService, ownerId: req.ownerId, taskType: `build_refine_${payload.action}`, userPrompt: payload.action === "custom" ? payload.request : payload.action,
              relevantContext: { personalizationApplied: Boolean(personalizationContext), language, marketMode },
              execute: (onUsage) => generationServices.refineStrategy({
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language, splitObserver,
              }, req.ownerId, signal, personalizationContext, undefined, onUsage),
              onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
              modelImprovement,
              privacySnapshot: getReqPrivacySnapshot(req),
              splitContextUsed: () => splitObserver?.contextUsed,
            });
            const strategy = executionResult(tracked.result, permit, req.ownerId);
            const escalatedToFlagship = Boolean(strategy?.orchestration?.escalatedToFlagship);
            const responsePayload = {
              strategy,
              ...(escalatedToFlagship
              ? { escalatedToFlagship: true, routingTier: "flagship" }
              : (strategy?.orchestration?.buildMode === "auto"
                ? { escalatedToFlagship: false, routingTier: "standard" }
                : {})),
            };
            req.securityContext?.recordIdempotentResult?.(200, responsePayload);
            return responsePayload;
          }));
        },
      });
      if (!res.writableEnded && !res.destroyed && !res.closed) {
        res.json(result);
      }
    }),
  );

  router.post(
    "/save",
    asyncRoute(async (req, res) => {
      const payload = parse(SaveStrategyRequestSchema, req.body);
      verifyAstraReceipt(payload.strategy, req.ownerId);
      for (const version of payload.versions) verifyAstraReceipt(version.data, req.ownerId);
      if (typeof repository.loadOwnerProvenance === "function") {
        await repository.loadOwnerProvenance(req.ownerId);
      }
      const saveProvenance = typeof repository.resolveProvenance === "function"
        ? await repository.resolveProvenance(req.ownerId, payload)
        : resolveGroundedStrategyProvenance(req.ownerId, payload);
      if (saveProvenance.expired) {
        return res.status(410).json({ error: "Veb araşdırmalı strategiyanın saxlama müddəti bitib.", code: "GROUNDED_STRATEGY_EXPIRED" });
      }
      const authoritativeSavePayload = saveProvenance.grounded
        ? applyGroundedProvenanceToStrategy(structuredClone(payload), saveProvenance)
        : payload;
      const record = await repository.create(
        {
          ...authoritativeSavePayload,
          saveOrigin: "manual",
          payloadFingerprint: null,
        },
        req.ownerId,
      );
      if (!record) {
        return res.status(410).json({ error: "Strategiya saxlama müddəti bitib və ya etibarsızdır.", code: "GROUNDED_STRATEGY_EXPIRED" });
      }
      const latestVersion = payload.versions.at(-1);
      const isGroundedRecord = isGroundedStrategyRecord(record) || isGroundedStrategyRecord(authoritativeSavePayload) || saveProvenance.grounded;
      if (learningLoop && payload.acceptForLearning && record.learningInteractionId && !isGroundedRecord) {
        const learningUpdate = learningLoop.recordSignal(record.learningInteractionId, req.ownerId, { accepted: true })
          .then(() => payload.versions.length > 1 ? learningLoop.recordIteration({
            parentInteractionId: record.learningInteractionId,
            ownerId: req.ownerId,
            modificationRequest: latestVersion.changeRequest,
            response: latestVersion.data,
            modelProvider: latestVersion?.data?.orchestration?.generatorModel?.startsWith("gemini-") ? "google"
              : latestVersion?.data?.orchestration?.generatorModel?.startsWith("gpt-") ? "openai" : null,
            modelName: latestVersion?.data?.orchestration?.generatorModel || null,
            finalAccepted: true,
          }) : null);
        logWithoutBlocking(learningUpdate, "Build acceptance logging");
      }
      res.status(201).json({ strategy: publicRecord(record) });
    }),
  );

  router.post(
    "/feedback",
    asyncRoute(async (req, res) => {
      const payload = parse(StrategyFeedbackSchema, req.body);
      const { strategyId, clientSaveId, feedback, brief, title, groundingActive: clientGroundingActive } = payload;

      if (typeof repository.loadOwnerProvenance === "function") {
        await repository.loadOwnerProvenance(req.ownerId);
      }

      let existing = null;
      let interactionId = null;
      let strategyTitle = title || "";
      let isGroundedExisting = false;

      if (strategyId) {
        existing = await repository.getById(strategyId, req.ownerId);
        if (existing) {
          interactionId = existing.learningInteractionId || null;
          strategyTitle = existing.strategy?.title || existing.title || strategyTitle;
          isGroundedExisting = isGroundedStrategyRecord(existing);
        }
      }

      const provenance = typeof repository.resolveProvenance === "function"
        ? await repository.resolveProvenance(
            req.ownerId,
            existing || { id: strategyId, clientSaveId: clientSaveId || null, title, strategy: { title }, brief },
            existing ? [existing] : []
          )
        : resolveGroundedStrategyProvenance(
            req.ownerId,
            existing || { id: strategyId, clientSaveId: clientSaveId || null, title, strategy: { title }, brief },
            existing ? [existing] : []
          );

      const serverGrounded = Boolean(isGroundedExisting || provenance.grounded || clientGroundingActive === true);
      const isUnverifiedOrGrounded = !strategyId || !existing || serverGrounded;
      const modelImprovement = isModelImprovementEnabled(req);
      const isRestrictedFeedback = !modelImprovement || isUnverifiedOrGrounded;

      if (learningLoop && interactionId && feedback && !isUnverifiedOrGrounded) {
        logWithoutBlocking(
          learningLoop.recordSignal(interactionId, req.ownerId, {
            explicitRating: feedback === "like" ? "positive" : "negative",
            accepted: feedback === "like",
          }),
          "Strategy learning signal"
        );
      }

      if (telemetryService && feedback && typeof telemetryService.trackStrategyFeedback === "function") {
        logWithoutBlocking(
          telemetryService.trackStrategyFeedback({
            ownerId: req.ownerId,
            sessionId: req.guestOwnerId,
            strategyId: strategyId || null,
            strategyTitle: isRestrictedFeedback ? "" : strategyTitle,
            brief: isRestrictedFeedback ? "" : (brief || ""),
            feedback,
            groundingActive: serverGrounded,
            onlyNecessaryData: isRestrictedFeedback,
            modelImprovement: !isRestrictedFeedback,
          }),
          "Strategy telemetry feedback"
        );
      }

      return res.json({ success: true, feedback });
    }),
  );

  router.post(
    "/:id/refine",
    asyncRoute(async (req, res) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
        const error = Object.assign(new Error("Invalid strategy id"), {
          code: "VALIDATION_ERROR",
          details: [{ field: "id", message: "Strategiya ID-si düzgün deyil." }],
        });
        throw error;
      }

      const clientPayload = parse(RefineByIdRequestSchema, req.body);

      const existing = await repository.getById(req.params.id, req.ownerId);
      if (!existing) return res.status(404).json({ error: "Strategiya tapılmadı.", code: "NOT_FOUND" });

      if (req.securityContext) {
        req.securityContext.assertResources = async () => {
          if (!await repository.getById(existing.id, req.ownerId, { coalesce: false })) {
            throw Object.assign(new Error("Execution context removed"), { code: "EXECUTION_REVOKED", status: 403 });
          }
        };
      }

      const payload = parse(RefineRequestSchema, {
        action: clientPayload.action,
        scope: clientPayload.scope,
        request: clientPayload.request,
        language: clientPayload.language,
        webSearch: clientPayload.webSearch,
        idempotencyKey: clientPayload.idempotencyKey,
        buildMode: clientPayload.buildMode,
        fasterThinkingLevel: clientPayload.fasterThinkingLevel,
        brief: existing.brief || "",
        answers: existing.clarification?.answers || existing.answers || [],
        strategy: existing.strategy,
      });

      const effectiveKey = resolveRequestIdempotencyKey(req, payload);
      const fingerprint = computePayloadFingerprint("refine_id", clientPayload, req.params.id);
      const refineKey = effectiveKey ? `${req.ownerId}:${effectiveKey}` : null;

      // Check if version with this idempotencyKey was already appended (replay after restart)
      if (effectiveKey && Array.isArray(existing.versions)) {
        const completedVersion = existing.versions.find((v) => v.clientSaveId === effectiveKey);
        if (completedVersion) {
          if (completedVersion.payloadFingerprint) {
            const matchesCanonical = completedVersion.payloadFingerprint === fingerprint;
            const matchesLegacy = !["astra", "neon"].includes(clientPayload.buildMode) && clientPayload.webSearch === undefined && clientPayload.scope === undefined &&
              completedVersion.payloadFingerprint === computeLegacyPayloadFingerprint("refine_id", clientPayload, req.params.id);
            if (!matchesCanonical && !matchesLegacy) {
              const conflictErr = Object.assign(new Error("Eyni idempotency açarı fərqli parametrlərlə istifadə edilib."), {
                code: "IDEMPOTENCY_CONFLICT",
                status: 409,
              });
              throw conflictErr;
            }
          } else if (["astra", "neon"].includes(clientPayload.buildMode) || clientPayload.webSearch !== undefined || clientPayload.scope !== undefined) {
            throw Object.assign(new Error("Idempotency fingerprint differs"), { code: "IDEMPOTENCY_CONFLICT", status: 409 });
          }
          return res.json({ strategy: publicRecord(existing) });
        }
      }

      if (typeof repository.loadOwnerProvenance === "function") {
        await repository.loadOwnerProvenance(req.ownerId);
      }
      const existingRefineProvenance = typeof repository.resolveProvenance === "function"
        ? await repository.resolveProvenance(req.ownerId, existing, [existing])
        : resolveGroundedStrategyProvenance(req.ownerId, existing, [existing]);
      if (isGroundedStrategyRecord(existing) || existingRefineProvenance.grounded) {
        throw Object.assign(new Error("Grounded strategy is restricted"), {
          code: existingRefineProvenance.expired ? "GROUNDED_STRATEGY_EXPIRED" : "GROUNDED_STRATEGY_RESTRICTED",
          status: existingRefineProvenance.expired ? 410 : 422,
        });
      }

      const subscriberId = randomUUID();
      const result = await executeSharedRefinement({
        refineKey,
        fingerprint,
        subscriberId,
        req,
        res,
        execute: async (signal) => {
          const permit = await admitBuild(req, payload, effectiveKey, "refine", fingerprint);
          return withAstra(permit, () => observeBuild(req, "refining", payload, signal, async (splitObserver) => {
            signal.throwIfAborted();
            const effectivePayload = executionPayload(payload, permit);
            const language = resolveLanguage(req, payload.language);
            const personalizationContext = buildStrategyPersonalizationContext({
              user: req.user,
            });
            const modelImprovement = isModelImprovementEnabled(req);
            const { buildDecision, effectiveBuildMode } = await resolvePreFlightBuildDecision({
              payload: effectivePayload,
              existingStrategy: payload.strategy,
              isBriefGeneration: false,
              signal,
            });
            const tracked = await runTrackedBuild({
              learningLoop, telemetryService, ownerId: req.ownerId, taskType: `build_refine_${payload.action}`, userPrompt: payload.action === "custom" ? payload.request : payload.action,
              relevantContext: { resourceId: existing.id, personalizationApplied: Boolean(personalizationContext), language },
              execute: (onUsage) => generationServices.refineStrategy({
                ...effectivePayload,
                ...(effectiveBuildMode ? { buildMode: effectiveBuildMode } : {}),
                buildDecision,
                language, splitObserver,
              }, req.ownerId, signal, personalizationContext, undefined, onUsage),
              onlyNecessaryData: !modelImprovement || Boolean(buildDecision?.needsMarketSearch),
              modelImprovement,
              privacySnapshot: getReqPrivacySnapshot(req),
              splitContextUsed: () => splitObserver?.contextUsed,
            });
            const strategy = executionResult(tracked.result, permit, req.ownerId);
            const changeRequest = payload.action === "custom" ? payload.request : payload.action;
            await assertExecutionAuthorized(signal);
            req.securityContext?.markMutationPending?.();
            const updated = await repository.appendVersion(
              req.params.id,
              req.ownerId,
              strategy,
              changeRequest,
              { clientSaveId: effectiveKey || null, payloadFingerprint: fingerprint, expectedBase: {
                versionId: existing.currentVersionId ?? null,
                strategy: existing.strategy,
              } }
            );
            if (!updated) {
              throw Object.assign(new Error("Refinement target is no longer available"), { code: "EXECUTION_REVOKED", status: 403 });
            }
            const escalatedToFlagship = Boolean(strategy?.orchestration?.escalatedToFlagship);
            const responsePayload = {
              strategy: publicRecord(updated),
              ...(escalatedToFlagship
              ? { escalatedToFlagship: true, routingTier: "flagship" }
              : (strategy?.orchestration?.buildMode === "auto"
                ? { escalatedToFlagship: false, routingTier: "standard" }
                : {})),
            };
            req.securityContext?.recordIdempotentResult?.(200, responsePayload);
            markProviderCostMilestone(executionContext.getStore(), "ai_result_committed");
            const isGroundedRefine = isGroundedStrategyRecord(strategy) || tracked.providerMeta?.stageMetrics?.some(stage => stage.groundingActive);
            if (modelImprovement && !splitObserver?.contextUsed && !isGroundedRefine && learningLoop && existing.learningInteractionId) {
              logWithoutBlocking(
                learningLoop.recordIteration({
                  parentInteractionId: existing.learningInteractionId, interactionId: tracked.interactionId, ownerId: req.ownerId,
                  privacySnapshot: getReqPrivacySnapshot(req),
                  modificationRequest: changeRequest, response: strategy, modelProvider: tracked.providerMeta.provider,
                  modelName: tracked.providerMeta.model, finalAccepted: false,
                }),
                "Build iteration logging",
              );
            }
            return responsePayload;
          }, existing.id));
        },
      });
      if (!res.writableEnded && !res.destroyed && !res.closed) {
        res.json(result);
      }
    }),
  );

  router.get(
    "/",
    asyncRoute(async (req, res) => {
      const strategies = await repository.list(req.ownerId);
      res.json({ strategies });
    }),
  );

  router.get("/generation-status", asyncRoute(async (req, res) => {
    const idempotencyKey = readRequestHeaderKey(req);
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) {
      return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: "Etibarlı sorğu açarı tələb olunur." });
    }
    if (!req.ownerId) return res.status(401).json({ code: "AUTH_REQUIRED" });
    res.set("Cache-Control", "private, no-store");
    const { ownerId } = req;
    const lookupJob = async () => req.user
      ? (await readOwnerBuildJobs(ownerId)).find(item => item.idempotencyKey === idempotencyKey) : null;
    const initialJob = await lookupJob();
    const backend = await readBuildGenerationExecution(repository, {
      ownerId, idempotencyKey, redis: options.redis, storage: options.leaseStorage,
    });
    if (backend.running || activeGenerations.has(`${ownerId}:${idempotencyKey}`)) {
      return res.json({
        status: "running",
        stage: initialJob?.stage || "generating",
        dispatchState: initialJob?.dispatchState || "pre_dispatch",
        modelTier: initialJob?.modelTier || null,
        startedAt: initialJob?.startedAt || null,
        updatedAt: initialJob?.updatedAt || null,
      });
    }
    const records = typeof repository.readTenant === "function"
      ? await repository.readTenant(ownerId, { coalesce: false })
      : await repository.readAll(ownerId);
    const saved = records.find(record => record.ownerId === ownerId && record.clientSaveId === idempotencyKey &&
      record.saveOrigin !== "manual" && !isExpiredGroundedStrategyRecord(record));
    const cached = backend.result?.tracked;
    if (saved || (cached?.result && !cached.savedRecord && !isExpiredGroundedStrategyRecord(cached.result))) {
      await req.securityContext?.assertAuthorized?.();
      return res.json({
        status: "completed",
        strategy: saved?.strategy || cached.result,
        savedStrategy: saved && req.user ? publicRecord(saved) : null,
        savedId: saved && req.user ? saved.id : null,
        ...(req.user && !saved && backend.result?.buildRequest ? { buildRequest: backend.result.buildRequest } : {}),
      });
    }
    // A running job's terminal update can land while the lease and result are being read.
    const job = initialJob?.status === "running" ? await lookupJob() : initialJob;
    if (["failed", "cancelled", "interrupted"].includes(job?.status)) {
      await req.securityContext?.assertAuthorized?.();
      const code = job.status === "cancelled" ? "BUILD_CANCELLED"
        : job.status === "interrupted" ? "BUILD_INTERRUPTED" : "STRATEGY_ERROR";
      return res.json({
        status: job.status,
        stage: job.stage || job.status,
        dispatchUncertain: Boolean(job.dispatchUncertain ?? job.dispatchState === "dispatched"),
        failure: job.failure || publicBuildFailure({ code }),
      });
    }
    if (initialJob?.status === "running" && job?.status === "completed") return res.json({ status: "running", stage: "committing" });
    if (job?.status === "running") {
      return res.json({
        status: "interrupted",
        stage: "interrupted",
        dispatchUncertain: Boolean(job.dispatchUncertain ?? job.dispatchState === "dispatched"),
        failure: publicBuildFailure({ code: "BUILD_INTERRUPTED", status: 503 }),
      });
    }
    return res.json({ status: "unknown" });
  }));

  router.get("/jobs/active", asyncRoute(async (req, res) => {
    if (!req.user || !req.ownerId) return res.status(401).json({ code: "AUTH_REQUIRED" });
    res.set("Cache-Control", "private, no-store");
    const jobs = await listOwnerBuildJobs(req.ownerId);
    return res.json({ jobs });
  }));

  router.post("/background", asyncRoute(async (req, res) => {
    if (!req.user || !req.ownerId) return res.status(401).json({ code: "AUTH_REQUIRED" });
    const parsed = CancelBuildRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "Etibarlı sorğu açarı tələb olunur." });
    }
    res.set("Cache-Control", "private, no-store");
    if (!options.detachBuildOnDisconnect) {
      return res.status(400).json({ code: "BACKGROUND_DISABLED", error: "Arxa fon icrası hazırda deaktivdir." });
    }
    const { idempotencyKey } = parsed.data;
    const requestKey = `${req.ownerId}:${idempotencyKey}`;
    const sendLimitOrError = (err) => {
      if (Number.isSafeInteger(err?.retryAfterSeconds) && err.retryAfterSeconds > 0) {
        res.setHeader("Retry-After", String(err.retryAfterSeconds));
      }
      return res.status(httpStatusOf(err)).json(publicBuildFailure(err));
    };

    const activeEntry = activeGenerations.get(requestKey);
    if (activeEntry && activeEntry.ownerId === req.ownerId) {
      try {
        const outcome = await activeEntry.promoteToBackground?.();
        if (outcome?.background) {
          return res.json({
            ok: true,
            background: true,
            ...(outcome.alreadyBackground ? { alreadyBackground: true } : {}),
            idempotencyKey,
          });
        }
        return res.status(409).json({ code: "JOB_ALREADY_FINISHED", error: "Strategiya generasiyası artıq tamamlanıb." });
      } catch (err) {
        return sendLimitOrError(err);
      }
    }

    const jobs = await readOwnerBuildJobs(req.ownerId).catch(() => localBuildJobs.get(req.ownerId) || []);
    const job = jobs.find(item => item.idempotencyKey === idempotencyKey);
    if (job?.status === "running" && job.background) {
      return res.json({ ok: true, background: true, alreadyBackground: true, idempotencyKey });
    }
    const r = buildJobsRedis();
    if (job?.status === "running" && r) {
      let reservation = null;
      const ackKey = buildPromoteAckKey(req.ownerId, idempotencyKey);
      try {
        if (backgroundExecutionLimiter) {
          reservation = await backgroundExecutionLimiter.reserve({
            ownerId: req.ownerId,
            kind: "build",
            operationId: idempotencyKey,
          });
        }
        await r.del(ackKey).catch(() => {});
        if (typeof r.publish === "function") {
          await r.publish(buildPromoteChannel, JSON.stringify({ ownerId: req.ownerId, idempotencyKey })).catch(() => {});
        }
        for (let i = 0; i < 80; i++) {
          const rawAck = await r.get(ackKey).catch(() => null);
          if (rawAck) {
            const ack = JSON.parse(rawAck);
            if (ack.ok) {
              reservation?.stopHeartbeat?.();
              return res.json({ ok: true, background: true, idempotencyKey });
            }
            if (reservation) await reservation.release().catch(() => {});
            const err = ack.error || { code: "BUILD_ALREADY_RUNNING", status: 429 };
            if (Number.isSafeInteger(err.retryAfterSeconds) && err.retryAfterSeconds > 0) {
              res.setHeader("Retry-After", String(err.retryAfterSeconds));
            }
            return res.status(err.status || 429).json(err);
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        if (reservation) await reservation.release().catch(() => {});
        return res.status(409).json({ code: "JOB_UNAVAILABLE", error: "Strategiya işini arxa plana keçirmək mümkün olmadı." });
      } catch (err) {
        if (reservation) await reservation.release().catch(() => {});
        return sendLimitOrError(err);
      }
    }
    if (["completed", "failed", "interrupted", "cancelled"].includes(job?.status)) {
      return res.status(409).json({ code: "JOB_ALREADY_FINISHED", status: job.status, error: "Strategiya generasiyası artıq tamamlanıb." });
    }
    return res.status(404).json({ code: "NOT_FOUND", error: "Aktiv strategiya generasiyası tapılmadı." });
  }));

  router.post("/cancel", asyncRoute(async (req, res) => {
    if (!req.user || !req.ownerId) return res.status(401).json({ code: "AUTH_REQUIRED" });
    const parsed = CancelBuildRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "Etibarlı sorğu açarı tələb olunur." });
    }
    res.set("Cache-Control", "private, no-store");
    const { idempotencyKey } = parsed.data;
    const jobs = await readOwnerBuildJobs(req.ownerId).catch(() => localBuildJobs.get(req.ownerId) || []);
    const job = jobs.find(item => item.idempotencyKey === idempotencyKey);
    if (["completed", "failed", "interrupted"].includes(job?.status)) {
      return res.json({ cancelled: false, status: job.status, idempotencyKey });
    }
    const requestKey = `${req.ownerId}:${idempotencyKey}`;
    if (committingBuilds.has(requestKey)) return res.json({ cancelled: false, status: "committing", idempotencyKey });
    const r = buildJobsRedis();
    if (r) {
      const key = buildCancelKey(req.ownerId, idempotencyKey);
      if (!await r.set(key, "1", { NX: true, EX: 300 }) && await r.get(key) !== "1") {
        return res.json({ cancelled: false, status: "committing", idempotencyKey });
      }
      if (typeof r.publish === "function") {
        await r.publish(buildCancelChannel, JSON.stringify({ ownerId: req.ownerId, idempotencyKey })).catch(() => {});
      }
    }
    const cancelled = abortLocalBuildByKey(requestKey, req.ownerId);
    if (!r && !cancelled && (options.redis || repository.redis)) {
      return res.status(503).json({ code: "EXECUTION_UNAVAILABLE", error: "Ləğv əməliyyatını təsdiqləmək mümkün olmadı." });
    }
    if (backgroundExecutionLimiter && (job || cancelled || activeGenerations.has(requestKey))) {
      await backgroundExecutionLimiter.markUserCancelled({
        ownerId: req.ownerId,
        kind: "build",
        operationId: idempotencyKey,
      }).catch(() => {});
    }
    await saveOwnerBuildJob(req.ownerId, {
      idempotencyKey,
      operation: "generate",
      status: "cancelled",
      stage: "cancelled",
      dispatchState: "settled",
      completedAt: Date.now(),
    }, { checkpoint: true });
    return res.json({ cancelled: true, activeAborted: cancelled, idempotencyKey });
  }));

  router.get(
    "/:id",
    asyncRoute(async (req, res) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
        return res.status(400).json({ error: "Strategiya ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
      }
      const existing = await repository.getById(req.params.id, req.ownerId);
      if (!existing) return res.status(404).json({ error: "Strategiya tapılmadı.", code: "NOT_FOUND" });
      return res.json({ strategy: publicRecord(existing) });
    }),
  );

  router.delete(
    "/:id",
    asyncRoute(async (req, res) => {
      parse(EmptyBodySchema, req.body ?? {});
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
        return res.status(400).json({ error: "Strategiya ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
      }
      const success = await repository.delete(req.params.id, req.ownerId);
      if (!success) return res.status(404).json({ error: "Strategiya tapılmadı.", code: "NOT_FOUND" });
      return res.json({ success: true, id: req.params.id });
    }),
  );

  router.patch(
    "/:id",
    asyncRoute(async (req, res) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
        return res.status(400).json({ error: "Strategiya ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
      }
      const parsed = UpdateStrategyTitleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || "Strategiya adı boş ola bilməz.",
          code: "VALIDATION_ERROR",
          details: formatValidationError(parsed.error),
        });
      }
      const updated = await repository.updateTitle(req.params.id, req.ownerId, parsed.data.title);
      if (!updated) return res.status(404).json({ error: "Strategiya tapılmadı.", code: "NOT_FOUND" });
      return res.json({ strategy: publicRecord(updated) });
    }),
  );

  router.post(
    "/:id/duplicate",
    asyncRoute(async (req, res) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
        return res.status(400).json({ error: "Strategiya ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
      }
      parse(EmptyBodySchema, req.body ?? {});
      const duplicate = await repository.duplicate(req.params.id, req.ownerId);
      if (!duplicate) return res.status(404).json({ error: "Strategiya tapılmadı.", code: "NOT_FOUND" });
      return res.status(201).json({ strategy: publicRecord(duplicate) });
    }),
  );

  router.shutdown = async ({ commitGraceMs = 4500, abortGraceMs = 3000 } = {}) => {
    shuttingDown = true;
    try { cancelHubUnsub?.(); } catch {}
    cancelHubUnsub = null;
    try { promoteHubUnsub?.(); } catch {}
    promoteHubUnsub = null;
    if (cancelSubscriber?.isOpen) cancelSubscriber.destroy();
    clearInterval(localBuildJobsCleanup);
    const shutdownError = Object.assign(new Error("Server shutting down"), { code: "SERVER_SHUTDOWN", status: 503 });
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
    for (const entry of activeRefinements.values()) {
      if (entry.baseContext && !entry.baseContext.mutationCommitted) {
        entry.baseContext.preCommitFailure = true;
        entry.baseContext.isBackgroundJob = false;
        entry.baseContext.detachedBackground = false;
      }
      entry.abortController?.abort(shutdownError);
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
  };

  return router;
}

export function strategyErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  if (error instanceof SyntaxError || error?.type === "entity.parse.failed" || error?.name === "SyntaxError") {
    return res.status(400).json({
      error: "Sorğu formatı yanlışdır (JSON sintaksis xətası).",
      code: "INVALID_JSON",
    });
  }

  if (["AI_TIMEOUT", "AI_CONTENT_BLOCKED", "AI_SAFETY_BLOCKED", "GROUNDING_UNAVAILABLE", "GROUNDED_STRATEGY_RESTRICTED", "BUILD_ALREADY_RUNNING", "BACKGROUND_TASK_LIMIT_REACHED"].includes(error.code)) {
    if (Number.isSafeInteger(error.retryAfterSeconds) && error.retryAfterSeconds > 0) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
    }
    return res.status(httpStatusOf(error)).json(publicBuildFailure(error));
  }

  if (/^(EXECUTION_|PROVENANCE_|DAILY_BUDGET_|MODEL_PRICING_|TOOL_PRICING_)/.test(error.code || "")) {
    return res.status(httpStatusOf(error)).json({
      error: "Sorğunu təhlükəsiz şəkildə tamamlamaq mümkün olmadı. Yenidən cəhd edin.", code: error.code,
    });
  }

  if (error.code === "VALIDATION_ERROR") {
    return res.status(400).json({
      error: error.details?.[0]?.message || "Göndərilən məlumatları yoxla.",
      code: error.code,
      details: error.details,
    });
  }

  if (["REFINEMENT_SCOPE_REQUIRED", "REFINEMENT_SCOPE_INVALID", "REFINEMENT_BASE_CHANGED"].includes(error.code)) {
    const messages = {
      REFINEMENT_SCOPE_REQUIRED: "Dəyişdirmək istədiyiniz sahəni və ya bütün strategiyanı seçin.",
      REFINEMENT_SCOPE_INVALID: "Dəyişiklik üçün seçilən sahələri yoxlayın.",
      REFINEMENT_BASE_CHANGED: "Strategiya bu müddətdə dəyişib. Ən son versiyada yenidən cəhd edin.",
    };
    return res.status(error.code === "REFINEMENT_BASE_CHANGED" ? 409 : 422).json({ error: messages[error.code], code: error.code });
  }

  if (typeof error.code === "string" && (error.code.startsWith("ASTRA_") || error.code === "NEON_AUTH_REQUIRED")) return res.status(httpStatusOf(error)).json(publicBuildFailure(error));

  if (error.code === "IDEMPOTENCY_CONFLICT" || error.status === 409) {
    return res.status(409).json({
      error: "Eyni idempotency açarı fərqli parametrlərlə istifadə edilib.",
      code: "IDEMPOTENCY_CONFLICT",
    });
  }

  if (error.code === "AI_NOT_CONFIGURED") {
    return res.status(503).json({
      error: "Seçilmiş AI xidməti hələ konfiqurasiya edilməyib.",
      code: error.code,
    });
  }

  if (error.status === 401 || error.code === "invalid_api_key" || error.code === "AI_AUTH_ERROR") {
    return res.status(503).json({
      error: "AI bağlantısı doğrulanmadı. Serverin giriş icazələrini yoxlayın.",
      code: "AI_AUTH_ERROR",
    });
  }

  if (error.status === 429 || error.code === "rate_limit_exceeded" || error.code === "AI_RATE_LIMITED") {
    return res.status(429).json({
      error: "AI xidmətində sorğu limiti aşılıb (429). Bir az sonra yenidən yoxla.",
      code: "AI_RATE_LIMITED",
    });
  }

  if (["AI_PROVIDER_CONFIG_ERROR", "AI_MODEL_UNAVAILABLE"].includes(error.code)) {
    return res.status(503).json(publicBuildFailure(error));
  }

  if (error.status === 503 || error.code === "AI_PROVIDER_UNAVAILABLE") {
    return res.status(503).json({
      error: "AI xidməti ilə əlaqə yaratmaq mümkün olmadı. Yenidən cəhd edin.",
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  }

  if (error.code === "AI_MAX_TOKENS") {
    return res.status(422).json({
      error: "Strategiya generasiyası token limitinə çatdı.",
      code: "AI_MAX_TOKENS",
    });
  }

  if (error.code === "AI_INVALID_OUTPUT") {
    return res.status(502).json({
      error: "Strategiya strukturunu tamamlamaq mümkün olmadı. Yenidən cəhd et.",
      code: error.code,
    });
  }

  console.error("Strategy request failed", {
    method: req.method,
    path: req.path,
    code: error.code,
    status: error.status,
    name: error.name,
  });
  return res.status(httpStatusOf(error)).json({
    error: publicErrorMessage(error, "Helmer hazırda sorğunu tamamlaya bilmədi. Məlumatların qorunub — yenidən cəhd et."),
    code: publicErrorCode(error, "STRATEGY_ERROR"),
  });
}
