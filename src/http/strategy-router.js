import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import { markProviderCostMilestone } from "../services/telemetry/provider-cost.js";
import { assertExecutionAuthorized, createExecutionController } from "../services/security/execution-control.js";
import { executionContext } from "../services/security/privacy-policy.js";
import { isLanguage } from "../../public/languages.js";
import { createAskExecutionGuard } from "./ask-execution-guard.js";
import { readExecutionStatus } from "./execution-lock.js";
import { httpStatusOf, publicErrorCode, publicErrorMessage } from "./error-response.js";
import { normalizeClientIpToSubnet } from "../services/security/ai-policy.js";
import {
  createBuildWorker,
  canonicalizeBuildValue,
  computeBuildPayloadFingerprint,
  computeLegacyBuildPayloadFingerprint,
  publicBuildFailure,
  publicBuildRecord,
  runTrackedBuild,
} from "../services/ai/build-worker.js";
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
  estimateBuildPreparation,
} from "../services/ai/strategy-service.js";
import { buildStrategyPersonalizationContext } from "../services/ai/personal-context.js";
import { detectTargetMarket } from "../services/ai/prompts.js";
import { BuildEstimateRequestSchema } from "../services/ai/build-estimate.js";
import { buildConfig } from "../services/ai/build-config.js";
import {
  isGroundedStrategyRecord,
  isExpiredGroundedStrategyRecord,
  resolveGroundedStrategyProvenance,
  applyGroundedProvenanceToStrategy,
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

export const canonicalize = canonicalizeBuildValue;
export const computePayloadFingerprint = computeBuildPayloadFingerprint;
export const computeLegacyPayloadFingerprint = computeLegacyBuildPayloadFingerprint;

const requestWindows = new Map();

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

const publicRecord = publicBuildRecord;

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

export function readBuildGenerationExecution(repository, { ownerId = undefined, idempotencyKey = undefined, redis = undefined, storage = undefined, operation = "generate" } = {}) {
  return readExecutionStatus({
    ownerId, idempotencyKey, operation, redis: redis || repository.redis,
    locksDir: repository.strategiesDir ? path.join(path.dirname(repository.strategiesDir), ".strategy-locks") : null,
    storage, requireRedisAuthority: true,
  });
}

export function createStrategyRouter(repository, learningLoop = null, options = {}) {
  const router = express.Router();
  const telemetryService = options?.telemetryService || null;
  const routeIdempotencyState = new Map();
  const CancelBuildRequestSchema = z.object({
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/),
  }).strict();

  const buildWorker = options.buildWorker || createBuildWorker({ repository, learningLoop, options });
  router.buildWorker = buildWorker;
  const {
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
    dispatchCloudTasksBuild,
    admitBuild: workerAdmitBuild,
    executionPayload,
    executionResult: workerExecutionResult,
    verifyAstraReceipt,
    withAstra,
    observeBuild,
    resolvePreFlightBuildDecision,
    generationServices,
  } = buildWorker;
  const admitBuild = (req, payload, operationId, phase, binding = payload.brief) =>
    workerAdmitBuild(req.user?.id, payload, operationId, phase, binding);
  const executionResult = (strategy, permit, ownerId) =>
    workerExecutionResult(strategy, permit, ownerId);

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
        const useCloudTasks = Boolean(options.cloudTasks?.isEnabled?.() && req.user && options.detachBuildOnDisconnect);
        const tracked = useCloudTasks
          ? await dispatchCloudTasksBuild({
              payload,
              ownerId: req.ownerId,
              user: req.user,
              req,
              language: resolveLanguage(req, payload.language),
              modelImprovement: isModelImprovementEnabled(req),
              privacySnapshot: getReqPrivacySnapshot(req),
            })
          : await getOrCreateGeneration({
              payload,
              ownerId: req.ownerId,
              user: req.user,
              req,
              subscriberId,
              language: resolveLanguage(req, payload.language),
              modelImprovement: isModelImprovementEnabled(req),
              privacySnapshot: getReqPrivacySnapshot(req),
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
          const useCloudTasks = Boolean(options.cloudTasks?.isEnabled?.() && req.user && options.detachBuildOnDisconnect);
          const onChunkHandler = ({ chunk, finishReason, preparationEstimate, resetStream, escalatedToFlagship, routingTier }) => sendEvent({
            chunk,
            finishReason,
            preparationEstimate,
            ...(resetStream ? { resetStream: true } : {}),
            ...(typeof escalatedToFlagship === "boolean" ? { escalatedToFlagship } : {}),
            ...(routingTier ? { routingTier } : {}),
          });
          const tracked = useCloudTasks
            ? await dispatchCloudTasksBuild({
                payload,
                ownerId: req.ownerId,
                user: req.user,
                req,
                language: resolveLanguage(req, payload.language),
                modelImprovement: isModelImprovementEnabled(req),
                privacySnapshot: getReqPrivacySnapshot(req),
                onChunk: onChunkHandler,
              })
            : await getOrCreateGeneration({
                payload,
                ownerId: req.ownerId,
                user: req.user,
                req,
                subscriberId,
                language: resolveLanguage(req, payload.language),
                modelImprovement: isModelImprovementEnabled(req),
                privacySnapshot: getReqPrivacySnapshot(req),
                onEntry: (entry) => { generationEntry = entry; if (disconnected) onClose(); },
                onChunk: onChunkHandler,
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

      // Refinements of saved strategies survive a closed tab: the worker appends the version on its own.
      if (effectiveKey && req.user && options.detachBuildOnDisconnect && options.cloudTasks?.isEnabled?.()) {
        const refinePayload = { ...payload, idempotencyKey: effectiveKey };
        const { savedRecord } = await observeBuild(req, "refining", refinePayload, req.securityContext?.signal, async (splitObserver) =>
          dispatchCloudTasksBuild({
            payload: refinePayload,
            ownerId: req.ownerId,
            user: req.user,
            req,
            language: resolveLanguage(req, payload.language),
            modelImprovement: isModelImprovementEnabled(req),
            privacySnapshot: getReqPrivacySnapshot(req),
            jobType: "refine",
            fingerprint,
            refineTarget: existing,
            splitAskContext: (await splitObserver?.askContext()) || "",
          }), existing.id);
        const escalatedToFlagship = Boolean(savedRecord.strategy?.orchestration?.escalatedToFlagship);
        const responsePayload = {
          strategy: publicRecord(savedRecord),
          ...(escalatedToFlagship
            ? { escalatedToFlagship: true, routingTier: "flagship" }
            : (savedRecord.strategy?.orchestration?.buildMode === "auto"
              ? { escalatedToFlagship: false, routingTier: "standard" }
              : {})),
        };
        req.securityContext?.recordIdempotentResult?.(200, responsePayload);
        if (!res.writableEnded && !res.destroyed) res.json(responsePayload);
        return;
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
    const initialJob = await settleStaleQueuedJob(ownerId, await lookupJob());
    const isRefine = initialJob?.operation === "refine";
    const backend = await readBuildGenerationExecution(repository, {
      ownerId, idempotencyKey, redis: options.redis, storage: options.leaseStorage, operation: isRefine ? "refine" : "generate",
    });
    if (backend.running || activeGenerations.has(`${ownerId}:${idempotencyKey}`) || initialJob?.status === "queued") {
      return res.json({
        status: "running",
        stage: initialJob?.stage || (initialJob?.status === "queued" ? "queued" : "generating"),
        dispatchState: initialJob?.dispatchState || "pre_dispatch",
        modelTier: initialJob?.modelTier || null,
        startedAt: initialJob?.startedAt || null,
        updatedAt: initialJob?.updatedAt || null,
      });
    }
    const records = typeof repository.readTenant === "function"
      ? await repository.readTenant(ownerId, { coalesce: false })
      : await repository.readAll(ownerId);
    const saved = records.find(record => record.ownerId === ownerId && !isExpiredGroundedStrategyRecord(record) &&
      (isRefine
        ? record.versions?.some(version => version.clientSaveId === idempotencyKey)
        : record.clientSaveId === idempotencyKey && record.saveOrigin !== "manual"));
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
    if ((job?.status === "running" || job?.status === "queued") && job.background) {
      return res.json({ ok: true, background: true, alreadyBackground: true, idempotencyKey });
    }
    if (job?.status === "queued") {
      let reservation = null;
      try {
        if (backgroundExecutionLimiter) {
          reservation = await backgroundExecutionLimiter.reserve({
            ownerId: req.ownerId,
            kind: "build",
            operationId: idempotencyKey,
          });
        }
        await saveOwnerBuildJob(req.ownerId, {
          idempotencyKey,
          operation: job.operation || "generate",
          status: "queued",
          stage: job.stage || "queued",
          dispatchState: job.dispatchState || "pre_dispatch",
          dispatchMode: job.dispatchMode || "cloud_tasks",
          background: true,
        }, { checkpoint: true });
        reservation?.stopHeartbeat?.();
        return res.json({ ok: true, background: true, idempotencyKey });
      } catch (err) {
        if (reservation) await reservation.release().catch(() => {});
        return sendLimitOrError(err);
      }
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
      operation: job?.operation || "generate",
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

  router.shutdown = (opts) => buildWorker.shutdown(opts);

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
