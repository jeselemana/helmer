import express from "express";
import { timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { MAINTENANCE_OWNER } from "../services/infra/maintenance.js";
import { acquireTaskLease } from "../services/infra/task-lease.js";
import { buildAllowedOidcAudiences, normalizeTaskUrl } from "../services/infra/cloud-tasks.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OWNER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BUILD_ID_RE = /^[A-Za-z0-9_-]{16,100}$/;
const SAFE_KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BEARER_RE = /^Bearer\s+([A-Za-z0-9._-]{20,8192})$/;
const VALID_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

const AgentTaskPayloadSchema = z.object({
  ownerId: z.string().regex(OWNER_ID_RE),
  runId: z.string().regex(UUID_RE),
  mode: z.enum(["start", "resume"]),
  approvalKey: z.string().regex(SAFE_KEY_RE).optional(),
  dispatchedAt: z.number().finite().optional(),
}).strict().superRefine((data, ctx) => {
  if (data.mode === "resume" && !data.approvalKey) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["approvalKey"],
      message: "approvalKey is required when mode is resume",
    });
  }
});

const ResearchTaskPayloadSchema = z.object({
  ownerId: z.string().regex(OWNER_ID_RE),
  jobId: z.string().regex(UUID_RE),
  mode: z.enum(["start", "resume"]).optional(),
  revisionKey: z.string().regex(SAFE_KEY_RE).optional(),
  dispatchedAt: z.number().finite().optional(),
}).strict();

const BuildTaskPayloadSchema = z.object({
  ownerId: z.string().regex(OWNER_ID_RE),
  buildId: z.string().regex(BUILD_ID_RE),
  jobType: z.enum(["generate", "refine"]),
  revisionKey: z.string().regex(SAFE_KEY_RE).optional(),
  dispatchedAt: z.number().finite().optional(),
}).strict();

const AskTaskPayloadSchema = z.object({
  ownerId: z.string().regex(OWNER_ID_RE),
  runId: z.string().regex(UUID_RE),
  chatId: z.string().regex(UUID_RE).optional(),
  dispatchedAt: z.number().finite().optional(),
}).strict();

const MaintenanceTaskPayloadSchema = z.object({
  ownerId: z.literal(MAINTENANCE_OWNER),
  windowId: z.string().regex(/^[0-9]{1,20}$/),
  dispatchedAt: z.number().finite().optional(),
}).strict();

function safeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseMaxAttempts(raw, fallback = 3) {
  const num = Number.parseInt(String(raw ?? ""), 10);
  if (Number.isSafeInteger(num) && num >= 1 && num <= 20) return num;
  return fallback;
}

function parseRetryCount(req) {
  const raw = req.get?.("X-CloudTasks-TaskRetryCount") ?? req.headers?.["x-cloudtasks-taskretrycount"];
  const num = Number.parseInt(String(raw ?? "0"), 10);
  return Number.isSafeInteger(num) && num >= 0 ? num : 0;
}

function readTelemetryHeaders(req) {
  return {
    taskName: String(req.get?.("X-CloudTasks-TaskName") || "").slice(0, 512) || null,
    queueName: String(req.get?.("X-CloudTasks-QueueName") || "").slice(0, 200) || null,
    retryCount: parseRetryCount(req),
  };
}

export function isTransientTaskError(error) {
  if (!error || typeof error !== "object") return false;
  if (error.transient === true) return true;
  if (error.retryable === false) return false;
  const code = String(error.code || "");
  if (
    [
      "SERVER_SHUTDOWN",
      "RESEARCH_RESTART",
      "TASK_CLIENT_DISCONNECTED",
      "EXECUTION_UNAVAILABLE",
      "TASK_LEASE_LOST",
      "ECONNRESET",
      "ECONNREFUSED",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "EPIPE",
    ].includes(code)
  ) {
    return true;
  }
  const nonRetryableCodes = new Set([
    "VALIDATION_ERROR",
    "NOT_FOUND",
    "USER_CANCELLED",
    "AGENT_CANCELLED",
    "BUILD_CANCELLED",
    "EXECUTION_REVOKED",
    "ACCOUNT_DELETED",
    "DAILY_BUDGET_EXCEEDED",
    "AI_CONTENT_BLOCKED",
    "AI_SAFETY_BLOCKED",
    "AI_AUTH_ERROR",
    "AI_NOT_CONFIGURED",
    "AI_PROVIDER_CONFIG_ERROR",
    "AI_QUOTA_EXHAUSTED",
    "GROUNDING_UNAVAILABLE",
    "RESEARCH_DISPATCH_UNCERTAIN",
    "BUILD_DISPATCH_UNCERTAIN",
    "BUILD_INTERRUPTED",
  ]);
  if (nonRetryableCodes.has(code)) return false;
  const status = Number(error.status || error.statusCode);
  return status === 503 || status === 502 || status === 504;
}

function createDefaultVerifyIdToken() {
  const oauthClient = new OAuth2Client();
  return async ({ idToken, audience }) => {
    const ticket = await oauthClient.verifyIdToken({ idToken, audience });
    return ticket?.getPayload?.() || null;
  };
}

function waitForResponseFlush(res, timeoutMs = 500) {
  if (!res || res.writableFinished || res.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.off?.("finish", done);
      res.off?.("close", done);
      resolve();
    };
    timer = setTimeout(done, timeoutMs);
    res.once?.("finish", done);
    res.once?.("close", done);
  });
}

export function createInternalTasksRouter({
  env = process.env,
  redis = null,
  verifyIdToken = null,
  agentService = null,
  researchService = null,
  buildWorker = null,
  askWorker = null,
  maintenance = null,
  isShuttingDown = () => false,
  leaseTtlSeconds = 75,
} = {}) {
  const router = express.Router();
  const idTokenVerifier = typeof verifyIdToken === "function" ? verifyIdToken : createDefaultVerifyIdToken();
  const inFlight = new Set();
  const shutdownController = new AbortController();
  const shuttingDownNow = () => Boolean(isShuttingDown() || shutdownController.signal.aborted);

  // Disable Node.js HTTP timeouts on internal Cloud Tasks endpoints (> 30 min dispatchDeadline).
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    return next();
  });

  // Fail-closed OIDC (+ optional shared secret) authentication middleware.
  // X-CloudTasks-* headers are NEVER trusted for authentication.
  router.use(async (req, res, next) => {
    const oidcEmail = String(env?.INTERNAL_TASK_OIDC_EMAIL || "").trim();
    const routePath = `${req.baseUrl || ""}${req.path || ""}`;
    const audiences = buildAllowedOidcAudiences({
      baseUrl: env?.INTERNAL_TASK_BASE_URL,
      oidcAudience: env?.INTERNAL_TASK_OIDC_AUDIENCE,
      routePath,
    });
    const taskSecret = String(env?.INTERNAL_TASK_SECRET || "").trim() || null;

    if (!oidcEmail || !audiences) {
      return res.status(403).json({ code: "INTERNAL_TASK_AUTH_NOT_CONFIGURED" });
    }

    if (taskSecret) {
      const providedSecret = String(req.get?.("X-Helmer-Task-Secret") || "");
      if (!providedSecret || !safeEqualStrings(providedSecret, taskSecret)) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
    }

    const authHeader = String(req.get?.("Authorization") || "").trim();
    const match = BEARER_RE.exec(authHeader);
    if (!match) {
      return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
    }
    const idToken = match[1];

    try {
      const payload = await idTokenVerifier({ idToken, audience: audiences.verify });
      if (!payload || typeof payload !== "object") {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      if (!VALID_ISSUERS.has(String(payload.iss || ""))) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) * 1000 <= Date.now()) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      let tokenAud = "";
      if (typeof payload.aud === "string") {
        try {
          tokenAud = normalizeTaskUrl(payload.aud);
        } catch {
          tokenAud = "";
        }
      }
      if (!tokenAud || !audiences.canonical.includes(tokenAud)) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      if (payload.email_verified !== true) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      const tokenEmail = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
      if (!tokenEmail || !safeEqualStrings(tokenEmail, oidcEmail.toLowerCase())) {
        return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
      }
      return next();
    } catch {
      return res.status(403).json({ code: "INTERNAL_TASK_FORBIDDEN" });
    }
  });

  // Strict small body limit AFTER authentication.
  router.use(express.json({ limit: "16kb" }));
  router.use((err, req, res, next) => {
    if (!err) return next();
    if (err instanceof SyntaxError || err.type === "entity.parse.failed" || err.type === "entity.too.large" || err.status === 400 || err.status === 413) {
      const telemetry = readTelemetryHeaders(req);
      console.warn("[InternalTasks] Malformed task payload ignored", {
        path: req.path,
        taskName: telemetry.taskName,
        queueName: telemetry.queueName,
        retryCount: telemetry.retryCount,
        reason: err.type || err.name || "invalid_json",
      });
      return res.status(200).json({ ok: false, ignored: true, reason: "invalid_payload" });
    }
    return next(err);
  });

  async function handleTaskRequest({ req, res, scope, schema, resourceKey, executor }) {
    const telemetry = readTelemetryHeaders(req);
    const maxAttempts = parseMaxAttempts(env?.INTERNAL_TASK_MAX_ATTEMPTS, 3);
    const isFinalAttempt = telemetry.retryCount >= maxAttempts - 1;

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      console.warn("[InternalTasks] Invalid task schema ignored", {
        scope,
        taskName: telemetry.taskName,
        queueName: telemetry.queueName,
        retryCount: telemetry.retryCount,
      });
      return res.status(200).json({ ok: false, ignored: true, reason: "invalid_payload" });
    }

    if (shuttingDownNow()) {
      res.setHeader("Retry-After", "15");
      res.setHeader("Connection", "close");
      res.status(503).json({ ok: false, retry: true, reason: "shutting_down" });
      await waitForResponseFlush(res, 500);
      return;
    }

    if (typeof executor !== "function") {
      console.error("[InternalTasks] Worker executor unavailable", { scope, taskName: telemetry.taskName });
      if (!isFinalAttempt) {
        res.setHeader("Retry-After", "30");
        if (shuttingDownNow()) res.setHeader("Connection", "close");
        res.status(503).json({ ok: false, retry: true, reason: "executor_unavailable" });
        await waitForResponseFlush(res, 500);
        return;
      }
      return res.status(200).json({ ok: false, terminal: true, reason: "executor_unavailable" });
    }

    const data = parsed.data;
    const ownerId = data.ownerId;
    const resourceId = data[resourceKey];

    // CRITICAL: listen to res.on("close") with !res.writableEnded — NOT req.on("close")!
    const disconnectController = new AbortController();
    const onResClose = () => {
      if (!res.writableEnded) {
        disconnectController.abort(
          Object.assign(new Error("Task HTTP connection closed"), {
            code: "TASK_CLIENT_DISCONNECTED",
            transient: true,
            status: 503,
          }),
        );
      }
    };
    res.on("close", onResClose);

    let lease = null;
    const runPromise = (async () => {
      try {
        try {
          lease = await acquireTaskLease({
            redis,
            scope,
            ownerId,
            resourceId,
            ttlSeconds: leaseTtlSeconds,
          });
        } catch (leaseErr) {
          console.error("[InternalTasks] Failed to acquire task lease", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
            code: leaseErr?.code || null,
          });
          if (!res.writableEnded && !res.destroyed) {
            if (!isFinalAttempt) {
              res.setHeader("Retry-After", "30");
              if (shuttingDownNow()) res.setHeader("Connection", "close");
              res.status(503).json({ ok: false, retry: true, reason: "lease_unavailable" });
              await waitForResponseFlush(res, 500);
              return;
            }
            res.status(200).json({ ok: false, terminal: true, reason: "lease_unavailable" });
            await waitForResponseFlush(res, 500);
          }
          return;
        }

        if (!lease.acquired) {
          lease = null;
          console.warn("[InternalTasks] Duplicate dispatch hit live lease", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
            retryCount: telemetry.retryCount,
          });
          if (!res.writableEnded && !res.destroyed) {
            res.setHeader("Retry-After", "45");
            if (shuttingDownNow()) res.setHeader("Connection", "close");
            res.status(503).json({ ok: false, retry: true, reason: "lease_busy" });
            await waitForResponseFlush(res, 500);
          }
          return;
        }

        const combinedSignal = AbortSignal.any([disconnectController.signal, lease.signal, shutdownController.signal]);
        let result;
        try {
          result = await executor({
            data,
            attemptId: lease.attemptId,
            signal: combinedSignal,
            isFinalAttempt,
            retryCount: telemetry.retryCount,
            maxAttempts,
            taskName: telemetry.taskName,
            lease,
          });
        } catch (execErr) {
          const transient = isTransientTaskError(execErr);
          console.warn("[InternalTasks] Executor threw error", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
            retryCount: telemetry.retryCount,
            code: execErr?.code || null,
            transient,
            isFinalAttempt,
          });
          result = transient && !isFinalAttempt
            ? { outcome: "retry", code: execErr?.code || "TRANSIENT_ERROR" }
            : { outcome: transient ? "terminal_exhausted" : "domain_error", code: execErr?.code || "TASK_ERROR" };
        }

        // Release lease BEFORE responding so an immediate retry does not collide.
        await lease.release().catch(() => {});
        lease = null;

        if (res.writableEnded || res.destroyed) return;

        const outcome = result?.outcome || "completed";
        if (outcome === "lease_busy") {
          console.warn("[InternalTasks] Executor hit busy lease", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
            retryCount: telemetry.retryCount,
            reason: "lease_busy",
          });
          res.setHeader("Retry-After", "45");
          if (shuttingDownNow()) res.setHeader("Connection", "close");
          res.status(503).json({ ok: false, retry: true, reason: "lease_busy" });
          await waitForResponseFlush(res, 500);
          return;
        }
        if ((outcome === "retry" || outcome === "lease_lost") && !isFinalAttempt) {
          console.warn("[InternalTasks] Scheduling task retry", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
            retryCount: telemetry.retryCount,
            reason: result?.code || "transient_error",
          });
          res.setHeader("Retry-After", "30");
          if (shuttingDownNow()) res.setHeader("Connection", "close");
          res.status(503).json({
            ok: false,
            retry: true,
            reason: result?.code || "transient_error",
          });
          await waitForResponseFlush(res, 500);
          return;
        }
        if (outcome === "not_found") {
          console.warn("[InternalTasks] Task target not found", {
            scope,
            resourceId,
            taskName: telemetry.taskName,
          });
        }
        if (shuttingDownNow()) res.setHeader("Connection", "close");
        res.status(200).json({
          ok: true,
          outcome: (outcome === "retry" || outcome === "lease_lost") ? "terminal_exhausted" : outcome,
          ...(result?.status ? { status: result.status } : {}),
          ...(result?.code ? { code: result.code } : {}),
        });
        await waitForResponseFlush(res, 500);
      } finally {
        res.off("close", onResClose);
        if (lease?.acquired && typeof lease.release === "function") {
          await lease.release().catch(() => {});
        }
        lease = null;
      }
    })();

    inFlight.add(runPromise);
    try {
      await runPromise;
    } finally {
      inFlight.delete(runPromise);
    }
  }

  router.post("/agent-run", (req, res, next) =>
    handleTaskRequest({
      req,
      res,
      scope: "agent",
      schema: AgentTaskPayloadSchema,
      resourceKey: "runId",
      executor: agentService?.executeQueuedTask
        ? ({ data, attemptId, signal, isFinalAttempt, retryCount, maxAttempts, taskName, lease }) =>
            agentService.executeQueuedTask({
              ownerId: data.ownerId,
              runId: data.runId,
              mode: data.mode,
              approvalKey: data.approvalKey || null,
              attemptId,
              signal,
              isFinalAttempt,
              retryCount,
              maxAttempts,
              taskName,
              lease,
            })
        : null,
    }).catch(next),
  );

  router.post("/research-run", (req, res, next) =>
    handleTaskRequest({
      req,
      res,
      scope: "research",
      schema: ResearchTaskPayloadSchema,
      resourceKey: "jobId",
      executor: researchService?.executeQueuedTask
        ? ({ data, attemptId, signal, isFinalAttempt, retryCount, maxAttempts, taskName, lease }) =>
            researchService.executeQueuedTask({
              ownerId: data.ownerId,
              jobId: data.jobId,
              mode: data.mode || "start",
              revisionKey: data.revisionKey || null,
              attemptId,
              signal,
              isFinalAttempt,
              retryCount,
              maxAttempts,
              taskName,
              lease,
            })
        : null,
    }).catch(next),
  );

  router.post("/build-run", (req, res, next) =>
    handleTaskRequest({
      req,
      res,
      scope: "build",
      schema: BuildTaskPayloadSchema,
      resourceKey: "buildId",
      executor: buildWorker?.executeBuildJob
        ? ({ data, attemptId, signal, isFinalAttempt, retryCount, maxAttempts, taskName, lease }) =>
            buildWorker.executeBuildJob({
              ownerId: data.ownerId,
              buildId: data.buildId,
              jobType: data.jobType,
              revisionKey: data.revisionKey || "v1",
              attemptId,
              signal,
              isFinalAttempt,
              retryCount,
              maxAttempts,
              taskName,
              lease,
            })
        : null,
    }).catch(next),
  );

  router.post("/ask-run", (req, res, next) =>
    handleTaskRequest({
      req,
      res,
      scope: "ask",
      schema: AskTaskPayloadSchema,
      resourceKey: "runId",
      executor: askWorker?.executeQueuedTask
        ? ({ data, attemptId, signal, isFinalAttempt, retryCount, maxAttempts, taskName, lease }) =>
            askWorker.executeQueuedTask({
              ownerId: data.ownerId,
              runId: data.runId,
              chatId: data.chatId || null,
              attemptId,
              signal,
              isFinalAttempt,
              retryCount,
              maxAttempts,
              taskName,
              lease,
            })
        : null,
    }).catch(next),
  );

  router.post("/maintenance-run", (req, res, next) =>
    handleTaskRequest({
      req,
      res,
      scope: "maintenance",
      schema: MaintenanceTaskPayloadSchema,
      resourceKey: "windowId",
      executor: maintenance?.run
        ? async ({ signal }) => {
            await maintenance.run({ signal });
            return { outcome: "completed" };
          }
        : null,
    }).catch(next),
  );

  router.drain = async ({ drainMs = 4500 } = {}) => {
    if (!shutdownController.signal.aborted) {
      shutdownController.abort(
        Object.assign(new Error("Server shutting down"), {
          code: "SERVER_SHUTDOWN",
          status: 503,
          transient: true,
        }),
      );
    }
    const pending = [...inFlight];
    if (pending.length === 0) return;
    let timer;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => {
        timer = setTimeout(resolve, drainMs);
      }),
    ]).finally(() => clearTimeout(timer));
  };

  return router;
}
