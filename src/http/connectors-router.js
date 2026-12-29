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
export const GMAIL_OAUTH_STATE_COOKIE = "helmer_gmail_oauth_state";
export const NOTION_OAUTH_STATE_COOKIE = "helmer_notion_oauth_state";
const CALLBACK_PATH = "/api/connectors/github/callback";
const GDRIVE_CALLBACK_PATH = "/api/connectors/google-drive/callback";
const GMAIL_CALLBACK_PATH = "/api/connectors/gmail/callback";
const NOTION_CALLBACK_PATH = "/api/connectors/notion/callback";
const AGENT_CONNECTED_REDIRECT = "/agent?connectors=1&github=connected";
const AGENT_ERROR_REDIRECT = "/agent?connectors=1&github=error";
const AGENT_CHAT_CONNECTED_REDIRECT = "/agent?github=connected";
const AGENT_CHAT_ERROR_REDIRECT = "/agent?github=error";
const GDRIVE_CONNECTED_REDIRECT = "/agent?connectors=1&gdrive=connected";
const GDRIVE_ERROR_REDIRECT = "/agent?connectors=1&gdrive=error";
const GDRIVE_CHAT_CONNECTED_REDIRECT = "/agent?gdrive=connected";
const GDRIVE_CHAT_ERROR_REDIRECT = "/agent?gdrive=error";
const GMAIL_CONNECTED_REDIRECT = "/agent?connectors=1&gmail=connected";
const GMAIL_ERROR_REDIRECT = "/agent?connectors=1&gmail=error";
const GMAIL_CHAT_CONNECTED_REDIRECT = "/agent?gmail=connected";
const GMAIL_CHAT_ERROR_REDIRECT = "/agent?gmail=error";
const NOTION_CONNECTED_REDIRECT = "/agent?connectors=1&notion=connected";
const NOTION_ERROR_REDIRECT = "/agent?connectors=1&notion=error";
const NOTION_CHAT_CONNECTED_REDIRECT = "/agent?notion=connected";
const NOTION_CHAT_ERROR_REDIRECT = "/agent?notion=error";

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

const GmailCallbackQuerySchema = z.object({
  state: z.string().min(16).max(200).optional(),
  connected_account_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  status: z.enum(["success", "failed"]).optional(),
  error: z.string().max(120).optional(),
  error_description: z.string().max(300).optional(),
}).strict();

const NotionCallbackQuerySchema = z.object({
  state: z.string().min(16).max(200).optional(),
  code: z.string().min(1).max(1024).optional(),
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

function setGmailStateCookie(res, value) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GMAIL_OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${GMAIL_CALLBACK_PATH}; Max-Age=${OAUTH_STATE_TTL_SECONDS}${isProd ? "; Secure" : ""}`
  );
}

function clearGmailStateCookie(res) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${GMAIL_OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=${GMAIL_CALLBACK_PATH}; Max-Age=0${isProd ? "; Secure" : ""}`
  );
}

function setNotionStateCookie(res, value) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${NOTION_OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${NOTION_CALLBACK_PATH}; Max-Age=${OAUTH_STATE_TTL_SECONDS}${isProd ? "; Secure" : ""}`
  );
}

function clearNotionStateCookie(res) {
  const isProd = isProdCookieRuntime();
  res.append(
    "Set-Cookie",
    `${NOTION_OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=${NOTION_CALLBACK_PATH}; Max-Age=0${isProd ? "; Secure" : ""}`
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
    GMAIL_NOT_CONFIGURED: "Gmail konnektoru hazırda konfiqurasiya edilməyib.",
    GMAIL_NOT_CONNECTED: "Gmail hesabı qoşulmayıb.",
    GMAIL_NEEDS_REAUTH: "Gmail bağlantısının icazəsi yenilənməlidir.",
    GMAIL_TIMEOUT: "Gmail sorğusu vaxt aşımına düşdü. Bir az sonra yenidən cəhd edin.",
    GMAIL_API_ERROR: "Gmail xidməti ilə əlaqə zamanı xəta baş verdi.",
    GMAIL_OAUTH_FAILED: "Gmail hesabı təsdiqlənmədi. Yenidən qoşulun.",
    NOTION_NOT_CONFIGURED: "Notion konnektoru hazırda konfiqurasiya edilməyib.",
    NOTION_NOT_CONNECTED: "Notion hesabı qoşulmayıb.",
    NOTION_NEEDS_REAUTH: "Notion bağlantısının icazəsi yenilənməlidir.",
    NOTION_FORBIDDEN: "Bu Notion səhifəsinə və ya database-ə giriş icazəsi yoxdur.",
    NOTION_TIMEOUT: "Notion sorğusu vaxt aşımına düşdü. Bir az sonra yenidən cəhd edin.",
    NOTION_API_ERROR: "Notion xidməti ilə əlaqə zamanı xəta baş verdi.",
    NOTION_OAUTH_FAILED: "Notion hesabı təsdiqlənmədi. Yenidən qoşulun.",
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
  gmailConnector = null,
  notionConnector = null,
  agentService = null,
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

    // P2-3: Never exchange an authorization code returned from step === "install" without PKCE.
    // Force a second-hop OAuth+PKCE (S256) authorization before calling verifyAndConnectFromCode.
    if (tokenRecord.step === "install") {
      if (githubConnector?.isConfigured?.()) {
        try {
          const nextState = randomBytes(32).toString("base64url");
          const { codeVerifier, codeChallenge } = generatePkcePair();
          await authStore.createResetToken(hashOpaqueToken(nextState), req.ownerId, OAUTH_STATE_TTL_SECONDS, {
            purpose: "github-connector-state",
            sessionId: req.auth?.sessionId || null,
            authVersion: req.user.authVersion || 1,
            step: "oauth",
            codeVerifier,
            ...(parsed.data.installation_id ? { pendingInstallationId: parsed.data.installation_id } : {}),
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

    if (!parsed.data.code || typeof tokenRecord.codeVerifier !== "string" || tokenRecord.codeVerifier.length < 43) {
      clearStateCookie(res);
      return res.redirect(302, ghErrorRedirect);
    }

    try {
      await githubConnector.verifyAndConnectFromCode({
        ownerId: req.ownerId,
        code: parsed.data.code,
        codeVerifier: tokenRecord.codeVerifier,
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

  // POST /api/connectors/github/disconnect and DELETE /api/connectors/github alias
  const handleGithubDisconnect = async (req, res) => {
    const parsed = EmptyBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    try {
      const outcome = await githubConnector.disconnect(req.ownerId);
      await agentService?.abortRunsForConnector?.(req.ownerId, "github")?.catch?.(() => {});
      return res.json({
        ok: true,
        status: "disconnected",
        connected: false,
        disconnected: true,
        remoteRevoked: Boolean(outcome?.remoteRevoked),
        cacheSyncPending: Boolean(outcome?.cacheSyncPending),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] github disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  };
  router.post("/github/disconnect", requireAuth, requireEligible, writeLimit, handleGithubDisconnect);
  router.delete("/github", requireAuth, requireEligible, writeLimit, handleGithubDisconnect);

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
      const outcome = await googleDriveConnector.disconnect(req.ownerId);
      await agentService?.abortRunsForConnector?.(req.ownerId, "google-drive")?.catch?.(() => {});
      return res.json({
        ok: true,
        status: "disconnected",
        connected: false,
        disconnected: true,
        remoteRevoked: Boolean(outcome?.remoteRevoked),
        cacheSyncPending: Boolean(outcome?.cacheSyncPending),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] google-drive disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // ── Gmail Connector Routes (Composio REST API v3.1 Connect Link) ───────

  // GET /api/connectors/gmail/connect
  router.get("/gmail/connect", writeLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      const acceptsHtml = typeof req.headers?.accept === "string" && req.headers.accept.includes("text/html");
      if (check.status === 401 && acceptsHtml) {
        return res.redirect(302, "/login?next=/agent");
      }
      return res.status(check.status).json({ code: check.code, error: sanitizeConnectorError(check.code) });
    }
    const returnToChat = req.query?.from === "chat";
    if (!gmailConnector?.isConfigured?.()) {
      const wantsJson = req.accepts?.(["html", "json"]) === "json";
      if (wantsJson) {
        return res.status(503).json({
          code: "GMAIL_NOT_CONFIGURED",
          error: sanitizeConnectorError("GMAIL_NOT_CONFIGURED"),
        });
      }
      return res.redirect(302, returnToChat ? GMAIL_CHAT_ERROR_REDIRECT : GMAIL_ERROR_REDIRECT);
    }
    try {
      const state = randomBytes(32).toString("base64url");
      const link = await gmailConnector.createConnectLink(req.ownerId, { state });
      await gmailConnector.saveOAuthState({
        state,
        userId: req.ownerId,
        composioSessionId: link.composioSessionId,
        connectedAccountId: link.connectedAccountId,
        sessionId: req.auth?.sessionId || null,
        authVersion: req.user.authVersion || 1,
        returnToChat,
      });
      setGmailStateCookie(res, state);
      return res.redirect(302, link.redirectUrl);
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] gmail connect error:", { code, name: err?.name, httpStatus: status });
      return res.redirect(302, returnToChat ? GMAIL_CHAT_ERROR_REDIRECT : GMAIL_ERROR_REDIRECT);
    }
  });

  // GET /api/connectors/gmail/callback — Single-use state check + ownership verification
  router.get("/gmail/callback", readLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      clearGmailStateCookie(res);
      return res.redirect(302, "/login?next=/agent");
    }

    const cookies = parseCookies(req.headers?.cookie || "");
    const cookieState = safeDecodeCookieValue(cookies[GMAIL_OAUTH_STATE_COOKIE]);

    const rawQuery = {};
    for (const key of ["state", "connected_account_id", "status", "error", "error_description"]) {
      const value = req.query?.[key];
      if (typeof value === "string") rawQuery[key] = value;
    }
    const parsed = GmailCallbackQuerySchema.safeParse(rawQuery);
    if (!parsed.success || !parsed.data.state) {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: !parsed.success ? "invalid_query" : "missing_state",
        hasState: typeof req.query?.state === "string",
        hasStatus: typeof req.query?.status === "string",
        hasError: typeof req.query?.error === "string",
      });
      clearGmailStateCookie(res);
      return res.redirect(302, GMAIL_ERROR_REDIRECT);
    }

    const queryState = parsed.data.state;
    if (!safeEqualStrings(cookieState, queryState)) {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: "state_mismatch",
        hasCookieState: Boolean(cookieState),
        hasQueryState: Boolean(queryState),
      });
      clearGmailStateCookie(res);
      return res.redirect(302, GMAIL_ERROR_REDIRECT);
    }

    let stateRecord = null;
    try {
      stateRecord = await gmailConnector?.consumeOAuthState?.(queryState);
    } catch (consumeErr) {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: "state_store_error",
        name: consumeErr?.name,
        code: consumeErr?.code,
      });
      stateRecord = null;
    }

    if (
      !stateRecord ||
      stateRecord.purpose !== "gmail-connector-state" ||
      stateRecord.userId !== req.ownerId ||
      (stateRecord.sessionId || null) !== (req.auth?.sessionId || null) ||
      (stateRecord.authVersion || 1) !== (req.user.authVersion || 1) ||
      typeof stateRecord.composioSessionId !== "string" ||
      typeof stateRecord.connectedAccountId !== "string"
    ) {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: !stateRecord ? "state_not_found" : "state_binding_mismatch",
        hasStateRecord: Boolean(stateRecord),
      });
      clearGmailStateCookie(res);
      return res.redirect(302, GMAIL_ERROR_REDIRECT);
    }

    const gmailReturnToChat = Boolean(stateRecord.returnToChat);
    const gmailConnectedRedirect = gmailReturnToChat ? GMAIL_CHAT_CONNECTED_REDIRECT : GMAIL_CONNECTED_REDIRECT;
    const gmailErrorRedirect = gmailReturnToChat ? GMAIL_CHAT_ERROR_REDIRECT : GMAIL_ERROR_REDIRECT;

    clearGmailStateCookie(res);
    if (parsed.data.error || parsed.data.status === "failed") {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: parsed.data.error ? "oauth_error" : "oauth_failed",
      });
      return res.redirect(302, gmailErrorRedirect);
    }
    if (
      parsed.data.connected_account_id &&
      !safeEqualStrings(parsed.data.connected_account_id, stateRecord.connectedAccountId)
    ) {
      console.error("[Connectors Router] gmail callback rejected:", {
        reason: "connected_account_mismatch",
      });
      return res.redirect(302, gmailErrorRedirect);
    }

    try {
      await gmailConnector.verifyAndConnect({
        ownerId: req.ownerId,
        composioSessionId: stateRecord.composioSessionId,
        connectedAccountId: stateRecord.connectedAccountId,
      });
      return res.redirect(302, gmailConnectedRedirect);
    } catch (err) {
      console.error("[Connectors Router] gmail callback error:", {
        code: err?.code,
        name: err?.name,
        httpStatus: Number.isInteger(err?.httpStatus) ? err.httpStatus : null,
      });
      return res.redirect(302, gmailErrorRedirect);
    }
  });

  // GET /api/connectors/gmail/status
  router.get("/gmail/status", requireAuth, requireEligible, readLimit, async (req, res) => {
    if (!gmailConnector?.getStatus) {
      return res.json({
        configured: false,
        status: "disconnected",
        connected: false,
        connectedAt: null,
        accountEmail: null,
      });
    }
    try {
      const status = await gmailConnector.getStatus(req.ownerId);
      return res.json(status);
    } catch (err) {
      console.error("[Connectors Router] gmail status error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // DELETE /api/connectors/gmail
  router.delete("/gmail", requireAuth, requireEligible, writeLimit, async (req, res) => {
    if (!EmptyBodySchema.safeParse(req.body ?? {}).success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    if (!gmailConnector?.disconnect) {
      return res.status(503).json({ code: "GMAIL_NOT_CONFIGURED", error: sanitizeConnectorError("GMAIL_NOT_CONFIGURED") });
    }
    try {
      const outcome = await gmailConnector.disconnect(req.ownerId);
      await agentService?.abortRunsForConnector?.(req.ownerId, "gmail")?.catch?.(() => {});
      return res.json({
        ok: true,
        status: "disconnected",
        connected: false,
        disconnected: true,
        remoteRevoked: Boolean(outcome?.remoteRevoked),
        cacheSyncPending: Boolean(outcome?.cacheSyncPending),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] gmail disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  // ── Notion Connector Routes (Public OAuth 2.0) ──────────────────────────

  // GET /api/connectors/notion/connect
  router.get("/notion/connect", writeLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      const acceptsHtml = typeof req.headers?.accept === "string" && req.headers.accept.includes("text/html");
      if (check.status === 401 && acceptsHtml) {
        return res.redirect(302, "/login?next=/agent");
      }
      return res.status(check.status).json({ code: check.code, error: sanitizeConnectorError(check.code) });
    }
    const returnToChat = req.query?.from === "chat";
    if (!notionConnector?.isConfigured?.()) {
      const wantsJson = req.accepts?.(["html", "json"]) === "json";
      if (wantsJson) {
        return res.status(503).json({
          code: "NOTION_NOT_CONFIGURED",
          error: sanitizeConnectorError("NOTION_NOT_CONFIGURED"),
        });
      }
      return res.redirect(302, returnToChat ? NOTION_CHAT_ERROR_REDIRECT : NOTION_ERROR_REDIRECT);
    }
    try {
      const state = randomBytes(32).toString("base64url");
      await notionConnector.saveOAuthState({
        state,
        userId: req.ownerId,
        sessionId: req.auth?.sessionId || null,
        authVersion: req.user.authVersion || 1,
        returnToChat,
      });
      setNotionStateCookie(res, state);
      return res.redirect(302, notionConnector.getAuthorizeUrl({ state }));
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] notion connect error:", { code, name: err?.name, httpStatus: status });
      return res.redirect(302, returnToChat ? NOTION_CHAT_ERROR_REDIRECT : NOTION_ERROR_REDIRECT);
    }
  });

  // GET /api/connectors/notion/callback — Single-use state check + Basic Auth token exchange
  router.get("/notion/callback", readLimit, async (req, res) => {
    const check = isAgentEligible(req);
    if (!check.ok) {
      clearNotionStateCookie(res);
      return res.redirect(302, "/login?next=/agent");
    }

    const cookies = parseCookies(req.headers?.cookie || "");
    const cookieState = safeDecodeCookieValue(cookies[NOTION_OAUTH_STATE_COOKIE]);

    const rawQuery = {};
    for (const key of ["state", "code", "error", "error_description"]) {
      const value = req.query?.[key];
      if (typeof value === "string") rawQuery[key] = value;
    }
    const parsed = NotionCallbackQuerySchema.safeParse(rawQuery);
    if (!parsed.success || !parsed.data.state) {
      console.error("[Connectors Router] notion callback rejected:", {
        reason: !parsed.success ? "invalid_query" : "missing_state",
        hasState: typeof req.query?.state === "string",
        hasCode: typeof req.query?.code === "string",
        hasError: typeof req.query?.error === "string",
      });
      clearNotionStateCookie(res);
      return res.redirect(302, NOTION_ERROR_REDIRECT);
    }

    const queryState = parsed.data.state;
    if (!safeEqualStrings(cookieState, queryState)) {
      console.error("[Connectors Router] notion callback rejected:", {
        reason: "state_mismatch",
        hasCookieState: Boolean(cookieState),
        hasQueryState: Boolean(queryState),
      });
      clearNotionStateCookie(res);
      return res.redirect(302, NOTION_ERROR_REDIRECT);
    }

    let stateRecord = null;
    try {
      stateRecord = await notionConnector?.consumeOAuthState?.(queryState);
    } catch (consumeErr) {
      console.error("[Connectors Router] notion callback rejected:", {
        reason: "state_store_error",
        name: consumeErr?.name,
        code: consumeErr?.code,
      });
      stateRecord = null;
    }

    if (
      !stateRecord ||
      stateRecord.purpose !== "notion-connector-state" ||
      stateRecord.userId !== req.ownerId ||
      (stateRecord.sessionId || null) !== (req.auth?.sessionId || null) ||
      (stateRecord.authVersion || 1) !== (req.user.authVersion || 1)
    ) {
      console.error("[Connectors Router] notion callback rejected:", {
        reason: !stateRecord ? "state_not_found" : "state_binding_mismatch",
        hasStateRecord: Boolean(stateRecord),
      });
      clearNotionStateCookie(res);
      return res.redirect(302, NOTION_ERROR_REDIRECT);
    }

    const notionReturnToChat = Boolean(stateRecord.returnToChat);
    const notionConnectedRedirect = notionReturnToChat ? NOTION_CHAT_CONNECTED_REDIRECT : NOTION_CONNECTED_REDIRECT;
    const notionErrorRedirect = notionReturnToChat ? NOTION_CHAT_ERROR_REDIRECT : NOTION_ERROR_REDIRECT;

    clearNotionStateCookie(res);
    if (parsed.data.error || !parsed.data.code) {
      console.error("[Connectors Router] notion callback rejected:", {
        reason: parsed.data.error ? "oauth_error" : "missing_code",
      });
      return res.redirect(302, notionErrorRedirect);
    }

    try {
      await notionConnector.exchangeCodeAndConnect({
        ownerId: req.ownerId,
        code: parsed.data.code,
      });
      return res.redirect(302, notionConnectedRedirect);
    } catch (err) {
      console.error("[Connectors Router] notion callback error:", {
        code: err?.code,
        name: err?.name,
        httpStatus: Number.isInteger(err?.httpStatus) ? err.httpStatus : null,
      });
      return res.redirect(302, notionErrorRedirect);
    }
  });

  // GET /api/connectors/notion/status
  router.get("/notion/status", requireAuth, requireEligible, readLimit, async (req, res) => {
    if (!notionConnector?.getStatus) {
      return res.json({
        configured: false,
        status: "disconnected",
        connected: false,
        connectedAt: null,
        workspaceId: null,
        workspaceName: null,
        workspaceIcon: null,
        botId: null,
        accountEmail: null,
        accountName: null,
      });
    }
    try {
      const status = await notionConnector.getStatus(req.ownerId);
      return res.json(status);
    } catch (err) {
      console.error("[Connectors Router] notion status error:", { code: err?.code, name: err?.name });
      return res.status(500).json({ code: "INTERNAL_ERROR", error: sanitizeConnectorError("INTERNAL_ERROR") });
    }
  });

  // DELETE /api/connectors/notion
  router.delete("/notion", requireAuth, requireEligible, writeLimit, async (req, res) => {
    if (!EmptyBodySchema.safeParse(req.body ?? {}).success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: sanitizeConnectorError("VALIDATION_ERROR") });
    }
    if (!notionConnector?.disconnect) {
      return res.status(503).json({ code: "NOTION_NOT_CONFIGURED", error: sanitizeConnectorError("NOTION_NOT_CONFIGURED") });
    }
    try {
      const outcome = await notionConnector.disconnect(req.ownerId);
      await agentService?.abortRunsForConnector?.(req.ownerId, "notion")?.catch?.(() => {});
      return res.json({
        ok: true,
        status: "disconnected",
        connected: false,
        disconnected: true,
        remoteRevoked: Boolean(outcome?.remoteRevoked),
        cacheSyncPending: Boolean(outcome?.cacheSyncPending),
      });
    } catch (err) {
      const status = httpStatusOf(err);
      const code = typeof err?.code === "string" ? err.code : "INTERNAL_ERROR";
      console.error("[Connectors Router] notion disconnect error:", { code, name: err?.name });
      return res.status(status).json({ code, error: sanitizeConnectorError(code) });
    }
  });

  return router;
}
