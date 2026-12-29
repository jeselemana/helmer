import express from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { LANGUAGES, isLanguage } from "../../public/languages.js";
import { EmptyBodySchema } from "../domain/strategy.js";
import { requireAuth } from "./auth-middleware.js";
import { hasVerifiedWorkspaceIdentity } from "../auth/workspace-identity.js";
import { httpStatusOf } from "./error-response.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const MAX_AGENT_STREAMS = 64;
const MAX_AGENT_STREAMS_PER_OWNER = 4;
const MAX_STREAM_DURATION_MS = 12 * 60 * 1000;

const ConnectorContextSchema = z.object({
  githubRepo: z.object({
    owner: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/),
    name: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).refine((v) => v !== "." && v !== ".."),
  }).strict().optional(),
  driveFileIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{10,128}$/)).min(1).max(20).optional(),
}).strict();

export const CreateAgentRunSchema = z.object({
  prompt: z.string().trim().min(1).max(12000),
  threadId: z.string().regex(UUID_RE).nullable().optional(),
  mode: z.literal("auto").optional(),
  language: z.enum(LANGUAGES).optional(),
  connectors: z.array(z.enum(["github", "google-drive", "gmail", "notion"])).max(4).optional(),
  continuationOfRunId: z.string().regex(UUID_RE).optional(),
  acceptedCodingHandoffRunId: z.string().regex(UUID_RE).optional(),
  connectorContext: ConnectorContextSchema.optional(),
}).strict();

export const ApprovalDecisionSchema = z.object({
  approvalToken: z.string().trim().min(16).max(200),
  note: z.string().trim().max(500).optional(),
  threadId: z.string().regex(UUID_RE).optional(),
  toolName: z.string().trim().min(1).max(80).optional(),
  connector: z.enum(["github", "google-drive", "gmail", "notion"]).optional(),
  paramsHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
}).strict();

export const BatchApprovalItemSchema = z.object({
  actionId: z.string().regex(UUID_RE),
  approvalToken: z.string().trim().min(16).max(200),
  decision: z.enum(["approve", "reject"]),
  threadId: z.string().regex(UUID_RE),
  toolName: z.string().trim().min(1).max(80),
  connector: z.enum(["github", "google-drive", "gmail", "notion"]),
  paramsHash: z.string().regex(/^[a-f0-9]{64}$/i),
}).strict();

export const BatchApprovalDecisionSchema = z.object({
  threadId: z.string().regex(UUID_RE),
  decisions: z.array(BatchApprovalItemSchema).min(1).max(20),
  note: z.string().trim().max(500).optional(),
}).strict();

export const ConnectorIdSchema = z.enum(["build", "planner", "ask"]);

export const UpdateConnectorSchema = z.object({
  enabled: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
}).strict().refine((data) => typeof data.enabled === "boolean" || typeof data.requireApproval === "boolean", {
  message: "At least one connector setting is required.",
});

function resolveRequestLanguage(req, bodyLang) {
  if (isLanguage(bodyLang)) return bodyLang;
  const headerLang = req.get?.("x-helmer-language");
  if (isLanguage(headerLang)) return headerLang;
  if (isLanguage(req.user?.settings?.language)) return req.user.settings.language;
  return "az";
}

function readIdempotencyKey(req) {
  const key = String(req.get?.("Idempotency-Key") || "").trim();
  return IDEMPOTENCY_KEY_RE.test(key) ? key : null;
}

function sanitizeAgentErrorMessage(code) {
  const map = {
    AUTH_REQUIRED: "Bu bölmədən istifadə etmək üçün hesabınıza daxil olun.",
    VALIDATION_ERROR: "Sorğu parametrləri düzgün deyil.",
    IDEMPOTENCY_KEY_REQUIRED: "Etibarlı sorğu açarı tələb olunur.",
    NOT_FOUND: "Məlumat tapılmadı.",
    APPROVAL_TOKEN_INVALID: "Təsdiq kodu doğrulanmadı.",
    APPROVAL_ALREADY_DECIDED: "Bu əməliyyat üzrə artıq qərar verilib.",
    APPROVAL_PARAMS_MISMATCH: "Təsdiq parametrləri uyğun gəlmədi.",
    CONNECTOR_DISABLED: "Bu modul hazırda Connectors bölməsində deaktivdir.",
    GITHUB_NOT_CONNECTED: "GitHub hesabı qoşulmayıb. Connectors bölməsindən qoşun.",
    GITHUB_INSTALLATION_REVOKED: "GitHub bağlantısının icazəsi ləğv edilib. Yenidən qoşulun.",
    GITHUB_REPO_NOT_AUTHORIZED: "Bu repozitoriyaya giriş icazəsi yoxdur.",
    GOOGLE_DRIVE_NOT_CONNECTED: "Google Drive hesabı qoşulmayıb. Connectors bölməsindən qoşun.",
    GOOGLE_DRIVE_NEEDS_REAUTH: "Google Drive bağlantısının icazəsi yenilənməlidir. Yenidən qoşulun.",
    GMAIL_NOT_CONFIGURED: "Gmail konnektoru hazırda konfiqurasiya edilməyib.",
    GMAIL_NOT_CONNECTED: "Gmail hesabı qoşulmayıb. Connectors bölməsindən qoşun.",
    GMAIL_NEEDS_REAUTH: "Gmail bağlantısının icazəsi yenilənməlidir. Yenidən qoşulun.",
    GMAIL_APPROVAL_REQUIRED: "Bu Gmail əməliyyatı üçün təsdiq tələb olunur.",
    NOTION_NOT_CONFIGURED: "Notion konnektoru hazırda konfiqurasiya edilməyib.",
    NOTION_NOT_CONNECTED: "Notion hesabı qoşulmayıb. Connectors bölməsindən qoşun.",
    NOTION_NEEDS_REAUTH: "Notion bağlantısının icazəsi yenilənməlidir. Yenidən qoşulun.",
    NOTION_FORBIDDEN: "Bu Notion səhifəsinə və ya database-ə giriş icazəsi yoxdur.",
    NOTION_APPROVAL_REQUIRED: "Bu Notion əməliyyatı üçün təsdiq tələb olunur.",
    PERSONALIZATION_REQUIRED: "Helmer Agent-dən istifadə etmək üçün Fərdiləşdirmə (Personalization) aktiv olmalıdır.",
    EXECUTION_BUSY: "Hazırda paralel Agent icraları limitinə çatılıb. Mövcud işin bitməsini gözləyin.",
    IDEMPOTENCY_CONFLICT: "Eyni sorğu açarı fərqli məzmunla göndərilib.",
    GROUNDED_BUILD_MUTATION_BLOCKED: "Veb axtarışı ilə əldə olunan məlumat birbaşa Build brief-ə yazıla bilməz.",
    RATE_LIMITED: "Çox sayda sorğu göndərildi. Bir az sonra yenidən cəhd edin.",
    EXECUTION_UNAVAILABLE: "İcra xidməti müvəqqəti əlçatan deyil.",
  };
  return Object.hasOwn(map, code) ? map[code] : "Əməliyyatı tamamlamaq mümkün olmadı.";
}

export function createAgentRouter({
  agentService = null,
  authStore = null,
  userRepository = null,
  redis = null,
  readRateLimit = null,
  writeRateLimit = null,
  runRateLimit = null,
} = {}) {
  const router = express.Router();
  const readLimit = readRateLimit || ((_req, _res, next) => next());
  const writeLimit = writeRateLimit || ((_req, _res, next) => next());
  const runLimit = runRateLimit || ((_req, _res, next) => next());
  const ownerStreams = new Map();
  let streamCount = 0;

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.use(requireAuth);
  router.use((req, res, next) => {
    if (req.user?.status && req.user.status !== "active") {
      return res.status(403).json({ code: "ACCOUNT_UNAVAILABLE", error: "Hesab aktiv deyil." });
    }
    if (!hasVerifiedWorkspaceIdentity(req.user)) {
      return res.status(403).json({ code: "EMAIL_VERIFICATION_REQUIRED", error: "E-poçtunu təsdiqlə." });
    }
    if (req.user?.settings?.personalIntelligence !== true) {
      return res.status(403).json({
        code: "PERSONALIZATION_REQUIRED",
        error: sanitizeAgentErrorMessage("PERSONALIZATION_REQUIRED"),
      });
    }
    return next();
  });

  // GET /api/agent/connectors — Owner's Helmer module permissions & approval settings
  router.get("/connectors", readLimit, async (req, res) => {
    try {
      const connectors = await agentService.getConnectors(req.ownerId);
      return res.json({ connectors });
    } catch (err) {
      console.error("[Agent Router] getConnectors error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // PATCH /api/agent/connectors/:connectorId — Update single connector permission / requireApproval
  router.patch("/connectors/:connectorId", writeLimit, async (req, res) => {
    const idParsed = ConnectorIdSchema.safeParse(String(req.params.connectorId || "").trim());
    if (!idParsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    const bodyParsed = UpdateConnectorSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    if (idParsed.data === "ask" && bodyParsed.data.requireApproval !== undefined) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const connectors = await agentService.updateConnector(req.ownerId, idParsed.data, bodyParsed.data);
      return res.json({ connectors });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) console.error("[Agent Router] updateConnector error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeAgentErrorMessage(code) });
    }
  });

  // GET /api/agent/threads — Isolated Agent Activity history
  router.get("/threads", readLimit, async (req, res) => {
    try {
      const threads = await agentService.listThreads(req.ownerId);
      return res.json({ threads });
    } catch (err) {
      console.error("[Agent Router] listThreads error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // GET /api/agent/threads/:threadId — Full isolated Agent thread with runs & approval tokens
  router.get("/threads/:threadId", readLimit, async (req, res) => {
    const threadId = String(req.params.threadId || "").trim();
    if (!UUID_RE.test(threadId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const thread = await agentService.getThread(req.ownerId, threadId);
      if (!thread) {
        return res.status(404).json({ code: "NOT_FOUND", error: sanitizeAgentErrorMessage("NOT_FOUND") });
      }
      return res.json({ thread });
    } catch (err) {
      console.error("[Agent Router] getThread error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // DELETE /api/agent/threads/:threadId — Delete isolated Agent thread only
  router.delete("/threads/:threadId", writeLimit, async (req, res) => {
    const threadId = String(req.params.threadId || "").trim();
    if (!UUID_RE.test(threadId) || !EmptyBodySchema.safeParse(req.body ?? {}).success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const ok = await agentService.deleteThread(req.ownerId, threadId);
      if (!ok) {
        return res.status(404).json({ code: "NOT_FOUND", error: sanitizeAgentErrorMessage("NOT_FOUND") });
      }
      return res.json({ ok: true, id: threadId });
    } catch (err) {
      console.error("[Agent Router] deleteThread error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // GET /api/agent/runs/active — Active/awaiting runs for indicator restoration after reload
  router.get("/runs/active", readLimit, async (req, res) => {
    try {
      const runs = await agentService.listActiveRuns(req.ownerId);
      return res.json({ runs });
    } catch (err) {
      console.error("[Agent Router] listActiveRuns error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // POST /api/agent/runs — Start a new Auto-routed Agent run (strictly rejects manual model/effort)
  router.post("/runs", runLimit, async (req, res) => {
    const idempotencyKey = readIdempotencyKey(req);
    if (!idempotencyKey) {
      return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: sanitizeAgentErrorMessage("IDEMPOTENCY_KEY_REQUIRED") });
    }
    const parsed = CreateAgentRunSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const privacySnapshot = req.securityContext?.privacySnapshot || {
        enabled: req.user?.settings?.modelImprovement === true && req.user?.settings?.personalIntelligence !== false,
        epoch: req.user?.privacyEpoch || 0,
        ownerId: req.user?.id,
        authVersion: req.user?.authVersion || 1,
      };
      const requestedConnectors = Array.isArray(parsed.data.connectors)
        ? [...new Set(parsed.data.connectors)]
        : [];
      const result = await agentService.startRun({
        ownerId: req.ownerId,
        prompt: parsed.data.prompt,
        threadId: parsed.data.threadId || null,
        language: resolveRequestLanguage(req, parsed.data.language),
        connectors: requestedConnectors,
        continuationOfRunId: parsed.data.continuationOfRunId || null,
        acceptedCodingHandoffRunId: parsed.data.acceptedCodingHandoffRunId || null,
        connectorContext: parsed.data.connectorContext || null,
        idempotencyKey,
        user: req.user,
        sessionId: req.auth?.sessionId || null,
        privacySnapshot,
      });
      return res.status(202).json({
        threadId: result.threadId,
        run: result.run,
        status: result.run.status,
        replayed: Boolean(result.replayed),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) console.error("[Agent Router] startRun error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeAgentErrorMessage(code) });
    }
  });

  // GET /api/agent/runs/:runId — Poll single Agent run snapshot
  router.get("/runs/:runId", readLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    if (!UUID_RE.test(runId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const run = await agentService.getRun(req.ownerId, runId);
      if (!run) {
        return res.status(404).json({ code: "NOT_FOUND", error: sanitizeAgentErrorMessage("NOT_FOUND") });
      }
      return res.json({ run });
    } catch (err) {
      console.error("[Agent Router] getRun error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // GET /api/agent/runs/:runId/stream — Live SSE stream for Agent run
  router.get("/runs/:runId/stream", readLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    if (!UUID_RE.test(runId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    const ownerId = req.ownerId;
    const activeForOwner = ownerStreams.get(ownerId) || 0;
    if (streamCount >= MAX_AGENT_STREAMS || activeForOwner >= MAX_AGENT_STREAMS_PER_OWNER) {
      res.setHeader("Retry-After", "10");
      return res.status(429).json({ code: "RATE_LIMITED", error: sanitizeAgentErrorMessage("RATE_LIMITED") });
    }

    const initialRun = await agentService.getRun(ownerId, runId).catch(() => null);
    if (!initialRun) {
      return res.status(404).json({ code: "NOT_FOUND", error: sanitizeAgentErrorMessage("NOT_FOUND") });
    }

    const streamToken = randomUUID();
    const globalSlotsKey = "helmer:agent:sse-slots";
    if (redis?.isReady && typeof redis.zAdd === "function" && typeof redis.zRem === "function") {
      await redis.zAdd(globalSlotsKey, { score: Date.now() + MAX_STREAM_DURATION_MS, value: streamToken }).catch(() => {});
    }

    ownerStreams.set(ownerId, activeForOwner + 1);
    streamCount += 1;
    let closed = false;
    let unsubscribe = null;
    let heartbeat = null;
    let deadline = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(deadline);
      unsubscribe?.();
      unsubscribe = null;
      const remaining = (ownerStreams.get(ownerId) || 1) - 1;
      if (remaining > 0) ownerStreams.set(ownerId, remaining);
      else ownerStreams.delete(ownerId);
      streamCount = Math.max(0, streamCount - 1);
      if (redis?.isReady && typeof redis.zRem === "function") {
        void redis.zRem(globalSlotsKey, streamToken).catch(() => {});
      }
    };

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const writeEvent = (payload) => {
      if (closed || res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        res.flush?.();
      } catch {
        cleanup();
      }
    };

    const assertSession = async () => {
      if (authStore && req.auth?.sessionId) {
        const session = await authStore.getSession(req.auth.sessionId).catch(() => null);
        if (!session ||
          session.userId !== ownerId ||
          (session.expiresAt !== undefined && session.expiresAt <= Date.now()) ||
          session.authVersion !== (req.user?.authVersion || 1)) {
          return false;
        }
      }
      if (userRepository) {
        const freshUser = await userRepository.findById(ownerId, { force: true }).catch(() => null);
        if (!freshUser || (freshUser.status && freshUser.status !== "active") || freshUser.settings?.personalIntelligence !== true) {
          return false;
        }
      }
      return true;
    };

    res.once("close", cleanup);
    res.once("finish", cleanup);
    deadline = setTimeout(() => { cleanup(); res.end(); }, MAX_STREAM_DURATION_MS);
    deadline.unref?.();

    writeEvent({ type: "snapshot", run: initialRun });
    if (["completed", "stopped", "failed", "awaiting_approval"].includes(initialRun.status)) {
      cleanup();
      return res.end();
    }

    unsubscribe = agentService.subscribe(runId, ownerId, (event) => {
      if (closed) return;
      writeEvent(event);
      if (
        ["done", "cancelled", "failed", "awaiting_approval"].includes(event?.type) ||
        event?.run?.status === "awaiting_approval"
      ) {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
      }
    });

    heartbeat = setInterval(async () => {
      if (closed) return;
      const valid = await assertSession();
      if (!valid) {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
        return;
      }
      if (!res.writableEnded && !res.destroyed) {
        res.write(": ping\n\n");
      }
    }, 15000);
    heartbeat.unref?.();
  });

  // POST /api/agent/runs/:runId/cancel — Stop active Agent run
  router.post("/runs/:runId/cancel", writeLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    if (!UUID_RE.test(runId) || !EmptyBodySchema.safeParse(req.body ?? {}).success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const outcome = await agentService.cancelRun(req.ownerId, runId);
      return res.json(outcome);
    } catch (err) {
      console.error("[Agent Router] cancelRun error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeAgentErrorMessage("INTERNAL_ERROR") });
    }
  });

  // POST /api/agent/runs/:runId/approvals/batch — Atomically decide a batch of external approvals
  router.post("/runs/:runId/approvals/batch", writeLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    const idempotencyKey = readIdempotencyKey(req);
    if (!idempotencyKey) {
      return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: sanitizeAgentErrorMessage("IDEMPOTENCY_KEY_REQUIRED") });
    }
    if (!UUID_RE.test(runId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    const parsed = BatchApprovalDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const result = await agentService.decideApprovalsBatch({
        ownerId: req.ownerId,
        runId,
        threadId: parsed.data.threadId,
        decisions: parsed.data.decisions,
        idempotencyKey,
        note: parsed.data.note || "",
        user: req.user,
        sessionId: req.auth?.sessionId || null,
        privacySnapshot: req.securityContext?.privacySnapshot || null,
      });
      return res.json(result);
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) console.error("[Agent Router] batch approval error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeAgentErrorMessage(code) });
    }
  });

  // POST /api/agent/runs/:runId/approvals/:actionId/approve
  router.post("/runs/:runId/approvals/:actionId/approve", writeLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    const actionId = String(req.params.actionId || "").trim();
    const idempotencyKey = readIdempotencyKey(req);
    if (!idempotencyKey) {
      return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: sanitizeAgentErrorMessage("IDEMPOTENCY_KEY_REQUIRED") });
    }
    if (!UUID_RE.test(runId) || !UUID_RE.test(actionId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    const parsed = ApprovalDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const result = await agentService.decideApproval({
        ownerId: req.ownerId,
        runId,
        actionId,
        approvalToken: parsed.data.approvalToken,
        decision: "approve",
        idempotencyKey,
        note: parsed.data.note || "",
        threadId: parsed.data.threadId,
        toolName: parsed.data.toolName,
        connector: parsed.data.connector,
        paramsHash: parsed.data.paramsHash,
        user: req.user,
        sessionId: req.auth?.sessionId || null,
        privacySnapshot: req.securityContext?.privacySnapshot || null,
        requireExternalVerification: true,
      });
      return res.json(result);
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) console.error("[Agent Router] approve error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeAgentErrorMessage(code) });
    }
  });

  // POST /api/agent/runs/:runId/approvals/:actionId/reject
  router.post("/runs/:runId/approvals/:actionId/reject", writeLimit, async (req, res) => {
    const runId = String(req.params.runId || "").trim();
    const actionId = String(req.params.actionId || "").trim();
    const idempotencyKey = readIdempotencyKey(req);
    if (!idempotencyKey) {
      return res.status(400).json({ code: "IDEMPOTENCY_KEY_REQUIRED", error: sanitizeAgentErrorMessage("IDEMPOTENCY_KEY_REQUIRED") });
    }
    if (!UUID_RE.test(runId) || !UUID_RE.test(actionId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    const parsed = ApprovalDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeAgentErrorMessage("VALIDATION_ERROR") });
    }
    try {
      const result = await agentService.decideApproval({
        ownerId: req.ownerId,
        runId,
        actionId,
        approvalToken: parsed.data.approvalToken,
        decision: "reject",
        idempotencyKey,
        note: parsed.data.note || "",
        threadId: parsed.data.threadId,
        toolName: parsed.data.toolName,
        connector: parsed.data.connector,
        paramsHash: parsed.data.paramsHash,
        user: req.user,
        sessionId: req.auth?.sessionId || null,
        privacySnapshot: req.securityContext?.privacySnapshot || null,
        requireExternalVerification: true,
      });
      return res.json(result);
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) console.error("[Agent Router] reject error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeAgentErrorMessage(code) });
    }
  });

  return router;
}
