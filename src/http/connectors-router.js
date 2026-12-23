import express from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { EmptyBodySchema } from "../domain/strategy.js";
import { hashOpaqueToken } from "../auth/password.js";
import { hasVerifiedWorkspaceIdentity } from "../auth/workspace-identity.js";
import { parseCookies, requireAuth } from "./auth-middleware.js";
import { httpStatusOf } from "./error-response.js";
import { FILE_ID_RE, MAX_FILES_PER_ADD, OAUTH_STATE_TTL_SECONDS, generatePkcePair } from "../services/connectors/google-drive-connector.js";

export const GITHUB_OAUTH_STATE_COOKIE = "helmer_gh_oauth_state";
export const GOOGLE_DRIVE_OAUTH_STATE_COOKIE = "helmer_gdrive_oauth_state";
const CALLBACK_PATH = "/api/connectors/github/callback";
const GDRIVE_CALLBACK_PATH = "/api/connectors/google-drive/callback";
const AGENT_CONNECTED_REDIRECT = "/agent?connectors=1&github=connected";
const AGENT_ERROR_REDIRECT = "/agent?connectors=1&github=error";
const AGENT_CHAT_CONNECTED_REDIRECT = "/agent?github=connected";
const AGENT_CHAT_ERROR_REDIRECT = "/agent?github=error";
const GDRIVE_CONNECTED_REDIRECT = "/agent?connectors=1&gdrive=connected";
const GDRIVE_ERROR_REDIRECT = "/agent?connectors=1&gdrive=error";
const GDRIVE_CHAT_CONNECTED_REDIRECT = "/agent?gdrive=connected";
const GDRIVE_CHAT_ERROR_REDIRECT = "/agent?gdrive=error";

const GitHubReposQuerySchema = z.object({
  query: z.string().trim().max(120).optional(),
  perPage: z.string().regex(/^\d{1,2}$/).optional(),
}).strict();

const CallbackQuerySchema = z.object({
  state: z.string().min(16).max(200).optional(),
  code: z.string().min(1).max(512).optional(),
  iss: z.literal("https://github.com/login/oauth").optional(),
  installation_id: z.string().regex(/^\d{1,20}$/).optional(),
  setup_action: z.enum(["install", "update", "request"]).optional(),
  error: z.string().max(120).optional(),
  error_description: z.string().max(300).optional(),
  error_uri: z.string().max(400).optional(),
}).strict();

const GoogleDriveCallbackQuerySchema = z.object({
  state: z.string().min(16).max(200).optional(),
  code: z.string().min(1).max(1024).optional(),
  iss: z.literal("https://accounts.google.com").optional(),
  error: z.string().max(120).optional(),
  error_description: z.string().max(300).optional(),
}).strict();

const DriveFileEntrySchema = z.object({
  fileId: z.string().regex(FILE_ID_RE),
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(150),
}).strict();

const AddDriveFilesBodySchema = z.union([
  z.object({
    files: z.array(DriveFileEntrySchema).min(1).max(MAX_FILES_PER_ADD),
  }).strict(),
  DriveFileEntrySchema,
]);

function safeEqualStrings(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

function isProdCookieRuntime() {
  return process.env.NODE_ENV === "production" || Boolean(process.env.K_SERVICE);
}

function setStateCookie(res, value) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GITHUB_OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${CALLBACK_PATH}; Max-Age=${OAUTH_STATE_TTL_SECONDS}${isProd ? "; Secure" : ""}`
  );
}

function clearStateCookie(res) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GITHUB_OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=${CALLBACK_PATH}; Max-Age=0${isProd ? "; Secure" : ""}`
  );
}

function setDriveStateCookie(res, value) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GOOGLE_DRIVE_OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${GDRIVE_CALLBACK_PATH}; Max-Age=${OAUTH_STATE_TTL_SECONDS}${isProd ? "; Secure" : ""}`
  );
}

function clearDriveStateCookie(res) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GOOGLE_DRIVE_OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=${GDRIVE_CALLBACK_PATH}; Max-Age=0${isProd ? "; Secure" : ""}`
  );
}

function safeDecodeCookieValue(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

function isAgentEligible(req) {
  if (!req.user || !req.ownerId) return { ok: false, status: 401, code: "AUTH_REQUIRED" };
  if (req.user.status && req.user.status !== "active") return { ok: false, status: 403, code: "ACCOUNT_UNAVAILABLE" };
  if (!hasVerifiedWorkspaceIdentity(req.user)) return { ok: false, status: 403, code: "EMAIL_VERIFICATION_REQUIRED" };
  if (req.user.settings?.personalIntelligence !== true) return { ok: false, status: 403, code: "PERSONALIZATION_REQUIRED" };
  return { ok: true };
}

function sanitizeConnectorError(code) {
  const map = {
    AUTH_REQUIRED: "Bu bölmədən istifadə etmək üçün hesabınıza daxil olun.",
    ACCOUNT_UNAVAILABLE: "Hesab aktiv deyil.",
    EMAIL_VERIFICATION_REQUIRED: "E-poçtunu təsdiqlə.",
    PERSONALIZATION_REQUIRED: "Helmer Agent-dən istifadə etmək üçün Fərdiləşdirmə (Personalization) aktiv olmalıdır.",
    VALIDATION_ERROR: "Sorğu parametrləri düzgün deyil.",
    GITHUB_NOT_CONFIGURED: "GitHub konnektoru hazırda konfiqurasiya edilməyib.",
    GITHUB_NOT_CONNECTED: "GitHub hesabı qoşulmayıb.",
    GITHUB_INSTALLATION_REVOKED: "GitHub bağlantısının icazəsi ləğv edilib. Yenidən qoşulun.",
    GITHUB_REPO_NOT_AUTHORIZED: "Bu repozitoriyaya giriş icazəsi yoxdur.",
    GOOGLE_DRIVE_NOT_CONFIGURED: "Google Drive konnektoru hazırda konfiqurasiya edilməyib.",
    GOOGLE_DRIVE_NOT_CONNECTED: "Google Drive hesabı qoşulmayıb.",
    GOOGLE_DRIVE_NEEDS_REAUTH: "Google Drive bağlantısının icazəsi yenilənməlidir.",
    GOOGLE_DRIVE_FILE_ACCESS_DENIED: "Seçilmiş fayla giriş icazəsi təsdiqlənmədi.",
    GOOGLE_DRIVE_FILE_NOT_AUTHORIZED: "Bu fayl icazə verilmiş siyahıda deyil.",
    UNSUPPORTED_FILE_TYPE: "Bu fayl növü dəstəklənmir.",
    FILE_TOO_LARGE: "Fayl ölçüsü icazə verilən limiti aşır.",
    NOT_FOUND: "Məlumat tapılmadı.",
    RATE_LIMITED: "Çox sayda sorğu göndərildi. Bir az sonra yenidən cəhd edin.",
    EXECUTION_UNAVAILABLE: "Xidmət müvəqqəti əlçatan deyil. Bir az sonra yenidən cəhd edin.",
  };
  return Object.hasOwn(map, code) ? map[code] : "Əməliyyatı tamamlamaq mümkün olmadı.";
}

export function createConnectorsRouter({
  githubConnector = null,
  googleDriveConnector = null,
  authStore = null,
  readRateLimit = null,
  writeRateLimit = null,
} = {}) {
  const router = express.Router();
  const readLimit = readRateLimit || ((_req, _res, next) => next());
  const writeLimit = writeRateLimit || ((_req, _res, next) => next());

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });

  const requireEligible = (req, res, next) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      return res.status(check.status).json({
        code: check.code,
        error: sanitizeConnectorError(check.code),
      });
    }
    return next();
  };

  // GET /api/connectors/github/status
  router.get("/github/status", requireAuth, requireEligible, readLimit, async (req, res) => {
    try {
      const status = await githubConnector.getStatus(req.ownerId);
      return res.json(status);
    } catch (err) {
      console.error("[Connectors Router] github status error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // GET /api/connectors/github/repos — Read-only repository list for inline chat selection
  router.get("/github/repos", requireAuth, requireEligible, readLimit, async (req, res) => {
    const parsed = GitHubReposQuerySchema.safeParse(req.query || {});
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    if (!githubConnector?.listRepos) {
      return res.status(503).json({ code: "GITHUB_NOT_CONFIGURED", error: sanitizeConnectorError("GITHUB_NOT_CONFIGURED") });
    }
    try {
      const perPage = Math.max(1, Math.min(30, Number(parsed.data.perPage) || 20));
      const result = await githubConnector.listRepos(req.ownerId, {
        query: parsed.data.query || "",
        perPage,
      });
      return res.json({
        totalCount: result.totalCount,
        repositories: (result.repositories || []).map((repo) => ({
          owner: repo.owner,
          name: repo.name,
          fullName: repo.fullName,
          private: Boolean(repo.private),
          defaultBranch: repo.defaultBranch || "main",
          language: repo.language || null,
        })),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) {
        console.error("[Connectors Router] github repos error:", { code, name: err?.name });
      }
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // GET /api/connectors/github/connect — Starts GitHub App install (?manage=1) or OAuth+PKCE verification flow
  router.get("/github/connect", writeLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      const acceptsHtml = typeof req.headers?.accept === "string" && req.headers.accept.includes("text/html");
      if (check.status === 401 && acceptsHtml) {
        return res.redirect(302, "/login?next=/agent");
      }
      return res.status(check.status).json({ code: check.code, error: sanitizeConnectorError(check.code) });
    }
    const returnToChat = req.query?.from === "chat";
    const manageInstall = req.query?.manage === "1";
    if (!githubConnector?.isConfigured?.()) {
      const wantsJson = req.accepts?.(["html", "json"]) === "json";
      if (wantsJson) {
        return res.status(503).json({
          code: "GITHUB_NOT_CONFIGURED",
          error: sanitizeConnectorError("GITHUB_NOT_CONFIGURED"),
        });
      }
      return res.redirect(302, returnToChat ? AGENT_CHAT_ERROR_REDIRECT : AGENT_ERROR_REDIRECT);
    }
    try {
      const state = randomBytes(32).toString("base64url");
      if (manageInstall) {
        await authStore.createResetToken(hashOpaqueToken(state), req.ownerId, OAUTH_STATE_TTL_SECONDS, {
          purpose: "github-connector-state",
          sessionId: req.auth?.sessionId || null,
          authVersion: req.user.authVersion || 1,
          step: "install",
          returnToChat,
        });
        setStateCookie(res, state);
        return res.redirect(302, githubConnector.getInstallUrl(state));
      }
      const { codeVerifier, codeChallenge } = generatePkcePair();
      await authStore.createResetToken(hashOpaqueToken(state), req.ownerId, OAUTH_STATE_TTL_SECONDS, {
        purpose: "github-connector-state",
        sessionId: req.auth?.sessionId || null,
        authVersion: req.user.authVersion || 1,
        step: "oauth",
        codeVerifier,
        returnToChat,
      });
      setStateCookie(res, state);
      return res.redirect(302, githubConnector.getOAuthAuthorizeUrl(state, { codeChallenge }));
    } catch (err) {
      console.error("[Connectors Router] github connect error:", { code: err?.code, name: err?.name });
      return res.redirect(302, returnToChat ? AGENT_CHAT_ERROR_REDIRECT : AGENT_ERROR_REDIRECT);
    }
  });

  // GET /api/connectors/github/callback — Single-use state check + PKCE + /user/installations ownership verification
  router.get("/github/callback", readLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      clearStateCookie(res);
      return res.redirect(302, "/login?next=/agent");
    }

    const cookies = parseCookies(req.headers?.cookie || "");
    const cookieState = safeDecodeCookieValue(cookies[GITHUB_OAUTH_STATE_COOKIE]);

    const rawQuery = {};
    for (const [k, v] of Object.entries(req.query || {})) {
      if (typeof v === "string") rawQuery[k] = v;
    }
    const parsed = CallbackQuerySchema.safeParse(rawQuery);
    if (!parsed.success || !parsed.data.state) {
      console.warn("[Connectors Router] github callback rejected:", {
        reason: !parsed.success ? "invalid_query" : "missing_state",
        queryKeys: Object.keys(rawQuery),
        oauthError: typeof rawQuery.error === "string" ? rawQuery.error.slice(0, 80) : null,
        hasCookieState: Boolean(cookieState),
      });
      clearStateCookie(res);
      return res.redirect(302, AGENT_ERROR_REDIRECT);
    }

    const queryState = parsed.data.state;
    if (!safeEqualStrings(cookieState, queryState)) {
      console.warn("[Connectors Router] github callback rejected:", {
        reason: "state_mismatch",
        hasCookieState: Boolean(cookieState),
        hasQueryState: Boolean(queryState),
        hasCode: Boolean(parsed.data.code),
        hasInstallationId: Boolean(parsed.data.installation_id),
      });
      clearStateCookie(res);
      return res.redirect(302, AGENT_ERROR_REDIRECT);
    }

    let tokenRecord = null;
    try {
      tokenRecord = await authStore.consumeResetToken(hashOpaqueToken(queryState));
    } catch {
      tokenRecord = null;
    }

    if (
      !tokenRecord ||
      tokenRecord.purpose !== "github-connector-state" ||
      tokenRecord.userId !== req.ownerId ||
      (tokenRecord.sessionId || null) !== (req.auth?.sessionId || null) ||
      (tokenRecord.authVersion || 1) !== (req.user.authVersion || 1)
    ) {
      console.warn("[Connectors Router] github callback rejected:", {
        reason: !tokenRecord ? "token_missing" : (tokenRecord.purpose !== "github-connector-state" ? "wrong_purpose" : (tokenRecord.userId !== req.ownerId ? "owner_mismatch" : ((tokenRecord.sessionId || null) !== (req.auth?.sessionId || null) ? "session_mismatch" : "auth_version_mismatch"))),
        tokenFound: Boolean(tokenRecord),
        tokenStep: tokenRecord?.step || null,
      });
      clearStateCookie(res);
      return res.redirect(302, AGENT_ERROR_REDIRECT);
    }

    const requestedInstallationId = parsed.data.installation_id || tokenRecord.pendingInstallationId || null;
    const returnToChat = Boolean(tokenRecord.returnToChat);
    const ghConnectedRedirect = returnToChat ? AGENT_CHAT_CONNECTED_REDIRECT : AGENT_CONNECTED_REDIRECT;
    const ghErrorRedirect = returnToChat ? AGENT_CHAT_ERROR_REDIRECT : AGENT_ERROR_REDIRECT;

    if (parsed.data.error || parsed.data.setup_action === "request") {
      console.warn("[Connectors Router] github callback rejected:", {
        reason: parsed.data.error ? "oauth_error" : "setup_request",
        oauthError: typeof parsed.data.error === "string" ? parsed.data.error.slice(0, 80) : null,
      });
      clearStateCookie(res);
      return res.redirect(302, ghErrorRedirect);
    }

    // Two-hop OAuth+PKCE verification when GitHub App "Request user authorization during installation" is disabled.
    if (!parsed.data.code) {
      if (tokenRecord.step === "install" && parsed.data.installation_id && githubConnector?.isConfigured?.()) {
        try {
          const nextState = randomBytes(32).toString("base64url");
          const { codeVerifier, codeChallenge } = generatePkcePair();
          await authStore.createResetToken(hashOpaqueToken(nextState), req.ownerId, OAUTH_STATE_TTL_SECONDS, {
            purpose: "github-connector-state",
            sessionId: req.auth?.sessionId || null,
            authVersion: req.user.authVersion || 1,
            step: "oauth",
            codeVerifier,
            pendingInstallationId: parsed.data.installation_id,
            returnToChat,
          });
          setStateCookie(res, nextState);
          return res.redirect(302, githubConnector.getOAuthAuthorizeUrl(nextState, { codeChallenge }));
        } catch (err) {
          console.error("[Connectors Router] github oauth hop error:", { code: err?.code, name: err?.name });
        }
      }
      clearStateCookie(res);
      return res.redirect(302, ghErrorRedirect);
    }

    if (tokenRecord.step === "oauth" && typeof tokenRecord.codeVerifier !== "string") {
      clearStateCookie(res);
      return res.redirect(302, ghErrorRedirect);
    }

    try {
      await githubConnector.verifyAndConnectFromCode({
        ownerId: req.ownerId,
        code: parsed.data.code,
        codeVerifier: tokenRecord.codeVerifier || null,
        requestedInstallationId,
      });
      clearStateCookie(res);
      return res.redirect(302, ghConnectedRedirect);
    } catch (err) {
      if (
        err?.code === "GITHUB_INSTALLATION_NOT_FOUND" &&
        tokenRecord.step === "oauth" &&
        githubConnector?.isConfigured?.()
      ) {
        try {
          const nextState = randomBytes(32).toString("base64url");
          await authStore.createResetToken(hashOpaqueToken(nextState), req.ownerId, OAUTH_STATE_TTL_SECONDS, {
            purpose: "github-connector-state",
            sessionId: req.auth?.sessionId || null,
            authVersion: req.user.authVersion || 1,
            step: "install",
            returnToChat,
          });
          setStateCookie(res, nextState);
          return res.redirect(302, githubConnector.getInstallUrl(nextState));
        } catch (hopErr) {
          console.error("[Connectors Router] github install fallback error:", { code: hopErr?.code, name: hopErr?.name });
        }
      }
      clearStateCookie(res);
      console.error("[Connectors Router] github callback error:", { code: err?.code, name: err?.name });
      return res.redirect(302, ghErrorRedirect);
    }
  });

  // POST /api/connectors/github/disconnect
  router.post("/github/disconnect", requireAuth, requireEligible, writeLimit, async (req, res) => {
    const parsed = EmptyBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    try {
      await githubConnector.disconnect(req.ownerId);
      return res.json({ ok: true, connected: false });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] github disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // ── Google Drive Connector Routes (drive.file + PKCE S256) ──────────────

  // GET /api/connectors/google-drive/connect
  router.get("/google-drive/connect", writeLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      const acceptsHtml = typeof req.headers?.accept === "string" && req.headers.accept.includes("text/html");
      if (check.status === 401 && acceptsHtml) {
        return res.redirect(302, "/login?next=/agent");
      }
      return res.status(check.status).json({ code: check.code, error: sanitizeConnectorError(check.code) });
    }
    const returnToChat = req.query?.from === "chat";
    if (!googleDriveConnector?.isConfigured?.()) {
      const wantsJson = req.accepts?.(["html", "json"]) === "json";
      if (wantsJson) {
        return res.status(503).json({
          code: "GOOGLE_DRIVE_NOT_CONFIGURED",
          error: sanitizeConnectorError("GOOGLE_DRIVE_NOT_CONFIGURED"),
        });
      }
      return res.redirect(302, returnToChat ? GDRIVE_CHAT_ERROR_REDIRECT : GDRIVE_ERROR_REDIRECT);
    }
    try {
      const state = randomBytes(32).toString("base64url");
      const { codeVerifier, codeChallenge } = generatePkcePair();
      await googleDriveConnector.saveOAuthState({
        state,
        userId: req.ownerId,
        codeVerifier,
        sessionId: req.auth?.sessionId || null,
        authVersion: req.user.authVersion || 1,
        returnToChat,
      });
      setDriveStateCookie(res, state);
      return res.redirect(302, googleDriveConnector.getAuthorizeUrl({ state, codeChallenge }));
    } catch (err) {
      console.error("[Connectors Router] google-drive connect error:", { code: err?.code, name: err?.name });
      return res.redirect(302, returnToChat ? GDRIVE_CHAT_ERROR_REDIRECT : GDRIVE_ERROR_REDIRECT);
    }
  });

  // GET /api/connectors/google-drive/callback — Atomic state consumption + PKCE exchange
  router.get("/google-drive/callback", readLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      clearDriveStateCookie(res);
      return res.redirect(302, "/login?next=/agent");
    }

    const cookies = parseCookies(req.headers?.cookie || "");
    const cookieState = safeDecodeCookieValue(cookies[GOOGLE_DRIVE_OAUTH_STATE_COOKIE]);

    const rawQuery = {};
    for (const key of ["state", "code", "iss", "error", "error_description"]) {
      const value = req.query?.[key];
      if (typeof value === "string") rawQuery[key] = value;
    }
    const parsed = GoogleDriveCallbackQuerySchema.safeParse(rawQuery);
    if (!parsed.success || !parsed.data.state) {
      console.error("[Connectors Router] google-drive callback rejected:", {
        reason: !parsed.success ? "invalid_query" : "missing_params",
        hasState: typeof req.query?.state === "string",
        hasCode: typeof req.query?.code === "string",
        hasIss: typeof req.query?.iss === "string",
        hasError: typeof req.query?.error === "string",
        queryKeys: Object.keys(req.query || {}).slice(0, 12),
      });
      clearDriveStateCookie(res);
      return res.redirect(302, GDRIVE_ERROR_REDIRECT);
    }

    const queryState = parsed.data.state;
    if (!safeEqualStrings(cookieState, queryState)) {
      console.error("[Connectors Router] google-drive callback rejected:", {
        reason: "state_mismatch",
        hasCookieState: Boolean(cookieState),
        hasQueryState: Boolean(queryState),
      });
      clearDriveStateCookie(res);
      return res.redirect(302, GDRIVE_ERROR_REDIRECT);
    }

    let stateRecord = null;
    try {
      stateRecord = await googleDriveConnector?.consumeOAuthState?.(queryState);
    } catch (consumeErr) {
      console.error("[Connectors Router] google-drive callback rejected:", {
        reason: "state_store_error",
        name: consumeErr?.name,
        code: consumeErr?.code,
      });
      stateRecord = null;
    }

    if (
      !stateRecord ||
      stateRecord.purpose !== "google-drive-connector-state" ||
      stateRecord.userId !== req.ownerId ||
      (stateRecord.sessionId || null) !== (req.auth?.sessionId || null) ||
      (stateRecord.authVersion || 1) !== (req.user.authVersion || 1) ||
      typeof stateRecord.codeVerifier !== "string"
    ) {
      console.error("[Connectors Router] google-drive callback rejected:", {
        reason: !stateRecord ? "state_not_found" : "state_binding_mismatch",
        hasStateRecord: Boolean(stateRecord),
        purposeMatches: stateRecord?.purpose === "google-drive-connector-state",
        userMatches: stateRecord?.userId === req.ownerId,
        sessionMatches: (stateRecord?.sessionId || null) === (req.auth?.sessionId || null),
        authVersionMatches: (stateRecord?.authVersion || 1) === (req.user.authVersion || 1),
        hasCodeVerifier: typeof stateRecord?.codeVerifier === "string",
      });
      clearDriveStateCookie(res);
      return res.redirect(302, GDRIVE_ERROR_REDIRECT);
    }

    const driveReturnToChat = Boolean(stateRecord.returnToChat);
    const driveConnectedRedirect = driveReturnToChat ? GDRIVE_CHAT_CONNECTED_REDIRECT : GDRIVE_CONNECTED_REDIRECT;
    const driveErrorRedirect = driveReturnToChat ? GDRIVE_CHAT_ERROR_REDIRECT : GDRIVE_ERROR_REDIRECT;

    clearDriveStateCookie(res);
    if (parsed.data.error || !parsed.data.code) {
      console.error("[Connectors Router] google-drive callback rejected:", {
        reason: parsed.data.error ? "oauth_error" : "missing_code",
        hasError: Boolean(parsed.data.error),
      });
      return res.redirect(302, driveErrorRedirect);
    }
    try {
      await googleDriveConnector.exchangeCodeAndConnect({
        ownerId: req.ownerId,
        code: parsed.data.code,
        codeVerifier: stateRecord.codeVerifier,
      });
      return res.redirect(302, driveConnectedRedirect);
    } catch (err) {
      console.error("[Connectors Router] google-drive callback error:", {
        code: err?.code,
        name: err?.name,
        oauthError: typeof err?.oauthError === "string" ? err.oauthError : null,
        httpStatus: Number.isInteger(err?.httpStatus) ? err.httpStatus : null,
      });
      return res.redirect(302, driveErrorRedirect);
    }
  });

  // GET /api/connectors/google-drive/status
  router.get("/google-drive/status", requireAuth, requireEligible, readLimit, async (req, res) => {
    try {
      const status = await googleDriveConnector.getStatus(req.ownerId);
      return res.json(status);
    } catch (err) {
      console.error("[Connectors Router] google-drive status error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // GET /api/connectors/google-drive/picker-token
  router.get("/google-drive/picker-token", requireAuth, requireEligible, writeLimit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    try {
      const pickerPayload = await googleDriveConnector.getPickerToken(req.ownerId);
      return res.json(pickerPayload);
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) {
        console.error("[Connectors Router] google-drive picker-token error:", { code, name: err?.name });
      }
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // POST /api/connectors/google-drive/files
  router.post("/google-drive/files", requireAuth, requireEligible, writeLimit, async (req, res) => {
    const parsed = AddDriveFilesBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    const filesInput = "files" in parsed.data ? parsed.data.files : [parsed.data];
    try {
      const result = await googleDriveConnector.addAuthorizedFiles(req.ownerId, filesInput);
      return res.json({ ok: true, added: result.added, files: result.files });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      if (status >= 500) {
        console.error("[Connectors Router] google-drive add files error:", { code, name: err?.name });
      }
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // GET /api/connectors/google-drive/files
  router.get("/google-drive/files", requireAuth, requireEligible, readLimit, async (req, res) => {
    try {
      const result = await googleDriveConnector.listAuthorizedFiles(req.ownerId);
      return res.json({ files: result.files });
    } catch (err) {
      console.error("[Connectors Router] google-drive list files error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // DELETE /api/connectors/google-drive/files/:fileId
  router.delete("/google-drive/files/:fileId", requireAuth, requireEligible, writeLimit, async (req, res) => {
    const bodyCheck = EmptyBodySchema.safeParse(req.body ?? {});
    const fileId = String(req.params.fileId || "").trim();
    if (!bodyCheck.success || !FILE_ID_RE.test(fileId)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    try {
      const result = await googleDriveConnector.removeAuthorizedFile(req.ownerId, fileId);
      if (!result.removed) {
        return res.status(404).json({ code: "NOT_FOUND", error: sanitizeConnectorError("NOT_FOUND") });
      }
      return res.json({ ok: true, fileId: result.fileId, files: result.files });
    } catch (err) {
      console.error("[Connectors Router] google-drive remove file error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // DELETE /api/connectors/google-drive
  router.delete("/google-drive", requireAuth, requireEligible, writeLimit, async (req, res) => {
    if (!EmptyBodySchema.safeParse(req.body ?? {}).success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    try {
      await googleDriveConnector.disconnect(req.ownerId);
      return res.json({ ok: true, status: "disconnected", connected: false });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] google-drive disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  return router;
}
