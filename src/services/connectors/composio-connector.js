import os from "node:os";
import path from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { TenantLockManager } from "../../repositories/tenant-lock.js";
import {
  normalizeResponseHeaders,
  parseRetryAfterMs,
  withRetry,
} from "./reader-utils.js";

export const COMPOSIO_API_ORIGIN = "https://backend.composio.dev";
export const COMPOSIO_API_BASE = `${COMPOSIO_API_ORIGIN}/api/v3.1`;
export const GMAIL_TOOLKIT_SLUG = "gmail";
export const OAUTH_STATE_TTL_SECONDS = 600;
export const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_QUERY_CHARS = 500;
export const MAX_RESULTS_LIMIT = 25;
export const DEFAULT_RESULTS_LIMIT = 10;
export const MAX_RECIPIENTS = 10;
export const MAX_SUBJECT_CHARS = 300;
export const MAX_BODY_CHARS = 20_000;
export const MAX_EXCERPT_CHARS = 2_000;
export const MAX_MESSAGE_BODY_CHARS = 16_000;
export const MAX_LABEL_IDS = 10;
export const MAX_THREAD_MESSAGES = 20;

export const COMPOSIO_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const GMAIL_MESSAGE_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
export const GMAIL_THREAD_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
export const GMAIL_LABEL_ID_RE = /^[A-Za-z0-9_/-]{1,80}$/;
export const PAGE_TOKEN_RE = /^[A-Za-z0-9_=+.-]{1,512}$/;
const EMAIL_RE = /^[^\s@<>"'\r\n]{1,64}@[^\s@<>"'\r\n]{1,190}\.[^\s@<>"'\r\n]{2,63}$/;
const LOG_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const REVOKE_TIMEOUT_MS = 10_000;
const ENVELOPE_CACHE_TTL_SECONDS = 60;
const NONE_SENTINEL = "__HELMER_NONE__";
const CALLBACK_PATH = "/api/connectors/gmail/callback";
const MAX_LIST_SNIPPET_CHARS = 300;
const DEFAULT_ALLOWED_COMPOSIO_REDIRECT_HOSTS = Object.freeze([
  "backend.composio.dev",
  "connect.composio.dev",
  "app.composio.dev",
  "platform.composio.dev",
  "accounts.google.com",
]);
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const GMAIL_DISALLOWED_SCOPES = new Set([
  "https://www.googleapis.com/auth/gmail.settings.basic",
  "https://www.googleapis.com/auth/gmail.settings.sharing",
]);
const GMAIL_MIN_ALLOWED_SCOPES = new Set([
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

// Official Composio v3.1 live tool slugs for Gmail (verified against /api/v3.1/tools?toolkit_slug=gmail)
export const COMPOSIO_GMAIL_TOOL_SLUGS = Object.freeze({
  GET_PROFILE: "GMAIL_GET_PROFILE",
  FETCH_EMAILS: "GMAIL_FETCH_EMAILS",
  FETCH_MESSAGE: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
  FETCH_THREAD: "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
  LIST_THREADS: "GMAIL_LIST_THREADS",
  LIST_DRAFTS: "GMAIL_LIST_DRAFTS",
  LIST_LABELS: "GMAIL_LIST_LABELS",
  CREATE_DRAFT: "GMAIL_CREATE_EMAIL_DRAFT",
  SEND_EMAIL: "GMAIL_SEND_EMAIL",
  REPLY_TO_THREAD: "GMAIL_REPLY_TO_THREAD",
});

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || Boolean(env.K_SERVICE);
}

function isTombstone(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && val._tombstone === true);
}

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function sanitizeControlChars(value, { preserveNewlines = true } = {}) {
  const str = String(value ?? "");
  if (preserveNewlines) {
    return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  }
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeAccountEmail(raw) {
  if (typeof raw !== "string") return null;
  const clean = sanitizeControlChars(raw, { preserveNewlines: false }).slice(0, 254);
  if (!clean || !EMAIL_RE.test(clean)) return null;
  return clean;
}

function sanitizeLogId(raw) {
  if (typeof raw !== "string") return null;
  const clean = raw.trim();
  return LOG_ID_RE.test(clean) ? clean : null;
}

function assertSafeApiKey(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (/placeholder|example|your_|changeme|\*\*\*|\.\.\./i.test(clean)) return "";
  return clean;
}

function assertSafeOwnerId(ownerId) {
  if (typeof ownerId !== "string") {
    throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
  }
  const clean = ownerId.trim();
  if (
    !clean ||
    clean.length > 200 ||
    clean.toLowerCase() === "default" ||
    /[\x00-\x1f\x7f]/.test(clean)
  ) {
    throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
  }
  return clean;
}

function assertValidEmail(raw, fieldLabel = "email") {
  const clean = sanitizeControlChars(raw, { preserveNewlines: false }).slice(0, 254);
  if (!clean || !EMAIL_RE.test(clean)) {
    throw Object.assign(new Error(`Invalid ${fieldLabel}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

function normalizeEmailList(raw) {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw Object.assign(new Error("Invalid email list"), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (raw.length > MAX_RECIPIENTS) {
    throw Object.assign(new Error("Too many recipients"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return [...new Set(raw.map((entry) => assertValidEmail(entry, "recipient")))];
}

function assertValidComposioId(raw, fallbackCode = "VALIDATION_ERROR", status = 400) {
  const clean = String(raw || "").trim();
  if (!COMPOSIO_ID_RE.test(clean)) {
    throw Object.assign(new Error("Invalid Composio identifier"), { code: fallbackCode, status });
  }
  return clean;
}

function assertValidMessageId(raw) {
  const clean = String(raw || "").trim();
  if (!GMAIL_MESSAGE_ID_RE.test(clean)) {
    throw Object.assign(new Error("Invalid Gmail message ID"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

function assertValidThreadId(raw) {
  const clean = String(raw || "").trim();
  if (!GMAIL_THREAD_ID_RE.test(clean)) {
    throw Object.assign(new Error("Invalid Gmail thread ID"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

export function validateCallbackUrl(rawUrl, env = process.env) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.username || parsed.password || parsed.hash) return null;
    if (isProductionRuntime(env)) {
      if (parsed.protocol !== "https:") return null;
    } else if (parsed.protocol !== "https:") {
      if (parsed.protocol !== "http:") return null;
      const host = parsed.hostname.toLowerCase();
      if (host !== "localhost" && host !== "127.0.0.1") return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isAllowedRedirectHostname(rawHost) {
  const host = String(rawHost || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
  if (host.includes("*") || host.includes(":") || host.startsWith("[") || host.endsWith("]")) return false;
  if (IPV4_LITERAL_RE.test(host)) return false;
  return HOSTNAME_RE.test(host);
}

function parseExtraRedirectHosts(env = process.env) {
  const raw = String(env?.COMPOSIO_ALLOWED_REDIRECT_HOSTS || "").trim();
  if (!raw) return [];
  const out = [];
  for (const part of raw.split(",")) {
    const host = part.trim().toLowerCase().replace(/\.$/, "");
    if (isAllowedRedirectHostname(host)) out.push(host);
  }
  return out;
}

export function validateComposioRedirectUrl(rawUrl, env = process.env) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port) return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!isAllowedRedirectHostname(host)) return null;
    const extraHosts = parseExtraRedirectHosts(env);
    const allowed =
      DEFAULT_ALLOWED_COMPOSIO_REDIRECT_HOSTS.includes(host) ||
      host === "composio.dev" ||
      host.endsWith(".composio.dev") ||
      extraHosts.includes(host);
    if (!allowed) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractGrantedScopesFromAccount(matched) {
  if (!matched || typeof matched !== "object") return [];
  const rawCandidates = [
    matched.state?.val?.scope,
    matched.state?.val?.scopes,
    matched.data?.scope,
    matched.data?.scopes,
    matched.scopes,
    matched.permissions,
  ];
  const out = new Set();
  for (const candidate of rawCandidates) {
    if (typeof candidate === "string") {
      for (const part of candidate.split(/[\s,]+/)) {
        const cleaned = sanitizeControlChars(part, { preserveNewlines: false }).slice(0, 180);
        if (cleaned && /^[A-Za-z0-9._:/-]+$/.test(cleaned)) out.add(cleaned);
      }
    } else if (Array.isArray(candidate)) {
      for (const item of candidate) {
        if (typeof item !== "string") continue;
        const cleaned = sanitizeControlChars(item, { preserveNewlines: false }).slice(0, 180);
        if (cleaned && /^[A-Za-z0-9._:/-]+$/.test(cleaned)) out.add(cleaned);
      }
    }
  }
  return [...out].slice(0, 40);
}

function deriveEncryptionKey(env = process.env) {
  const secret =
    env.COMPOSIO_TOKEN_ENCRYPTION_KEY ||
    env.AUTH_SECRET ||
    env.SESSION_SECRET ||
    (isProductionRuntime(env) ? "" : "local-dev-composio-gmail-connector-key");
  if (!secret) {
    throw new Error("COMPOSIO_TOKEN_ENCRYPTION_KEY, AUTH_SECRET, or SESSION_SECRET is required in production.");
  }
  return createHash("sha256").update(`helmer:composio-gmail-connector:v1:${secret}`).digest();
}

function encryptPayload(payloadObj, aadContext, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(aadContext), "utf8"));
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((buf) => buf.toString("base64")).join(".");
}

function decryptPayload(ciphertext, aadContext, key) {
  if (typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(".");
  if (parts.length !== 3) return null;
  const [iv, tag, body] = parts.map((part) => Buffer.from(part, "base64"));
  if (iv.length !== 12 || tag.length !== 16) return null;
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(String(aadContext), "utf8"));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(body), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

function buildTimedSignal(externalSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(Object.assign(new Error("Composio API timeout"), {
      code: "GMAIL_TIMEOUT",
      status: 504,
    }));
  }, timeoutMs);
  timer.unref?.();

  let cleanupExternal = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      timeoutController.abort(externalSignal.reason);
      return { signal: timeoutController.signal, cleanup: () => {} };
    }
    const onAbort = () => timeoutController.abort(externalSignal.reason);
    externalSignal.addEventListener("abort", onAbort, { once: true });
    cleanupExternal = () => externalSignal.removeEventListener("abort", onAbort);
  }

  return {
    signal: timeoutController.signal,
    cleanup: () => {
      clearTimeout(timer);
      cleanupExternal?.();
    },
  };
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== "") {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw Object.assign(new Error("Upstream response exceeded size limit"), {
        code: "GMAIL_API_ERROR",
        status: 502,
      });
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const buf = Buffer.from(value);
        total += buf.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw Object.assign(new Error("Upstream response exceeded size limit"), {
            code: "GMAIL_API_ERROR",
            status: 502,
          });
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  if (typeof response.text === "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw Object.assign(new Error("Upstream response exceeded size limit"), {
        code: "GMAIL_API_ERROR",
        status: 502,
      });
    }
    return text;
  }

  return "";
}

function isAuthFailureText(rawText) {
  const lower = String(rawText || "").toLowerCase();
  return (
    lower.includes("invalid_grant") ||
    lower.includes("invalid token") ||
    lower.includes("token expired") ||
    lower.includes("unauthorized") ||
    lower.includes("revoked") ||
    lower.includes("no active connection") ||
    lower.includes("not connected") ||
    lower.includes("re-authenticate") ||
    lower.includes("reauthenticate") ||
    lower.includes("connected account is not active")
  );
}

function isSessionMissingText(rawText) {
  const lower = String(rawText || "").toLowerCase();
  return lower.includes("session") && (lower.includes("not found") || lower.includes("expired") || lower.includes("deleted"));
}

function extractHeaderMap(headers) {
  const map = {};
  if (!Array.isArray(headers)) return map;
  for (const h of headers) {
    if (!h || typeof h.name !== "string") continue;
    const key = h.name.toLowerCase();
    if (["from", "to", "cc", "subject", "date", "message-id"].includes(key) && typeof h.value === "string") {
      map[key] = sanitizeControlChars(h.value, { preserveNewlines: false }).slice(0, 500);
    }
  }
  return map;
}

function decodeBase64UrlText(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    return Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return "";
  }
}

function extractPayloadText(payload, depth = 0) {
  if (!payload || typeof payload !== "object" || depth > 5) return "";
  const mime = typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
  if (mime === "text/plain" && typeof payload.body?.data === "string") {
    return decodeBase64UrlText(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (typeof part?.mimeType === "string" && part.mimeType.toLowerCase() === "text/plain" && typeof part.body?.data === "string") {
        return decodeBase64UrlText(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractPayloadText(part, depth + 1);
      if (nested) return nested;
    }
  }
  if (mime.startsWith("text/") && typeof payload.body?.data === "string") {
    return decodeBase64UrlText(payload.body.data);
  }
  return "";
}

function sanitizeMessageSummary(msg, { includeBody = false, snippetMaxChars = MAX_EXCERPT_CHARS } = {}) {
  if (!msg || typeof msg !== "object") return null;
  const id = typeof msg.messageId === "string"
    ? msg.messageId
    : (typeof msg.id === "string" ? msg.id : "");
  const threadId = typeof msg.threadId === "string"
    ? msg.threadId
    : (typeof msg.thread_id === "string" ? msg.thread_id : "");
  const headers = extractHeaderMap(msg.payload?.headers);

  const from = sanitizeControlChars(msg.sender ?? headers.from ?? msg.from ?? "", { preserveNewlines: false }).slice(0, 254);
  const to = sanitizeControlChars(msg.to ?? headers.to ?? "", { preserveNewlines: false }).slice(0, 400);
  const subject = sanitizeControlChars(msg.subject ?? headers.subject ?? "", { preserveNewlines: false }).slice(0, MAX_SUBJECT_CHARS);
  const date = sanitizeControlChars(msg.messageTimestamp ?? headers.date ?? msg.date ?? "", { preserveNewlines: false }).slice(0, 80);
  const labelIds = Array.isArray(msg.labelIds)
    ? msg.labelIds.filter((l) => typeof l === "string" && GMAIL_LABEL_ID_RE.test(l)).slice(0, 20)
    : [];

  const safeSnippetLimit = Math.max(1, Math.min(MAX_EXCERPT_CHARS, Math.trunc(Number(snippetMaxChars) || MAX_EXCERPT_CHARS)));
  let snippet = sanitizeControlChars(msg.snippet ?? msg.preview?.body ?? "", { preserveNewlines: false }).slice(0, safeSnippetLimit);
  const rawBody = typeof msg.messageText === "string"
    ? msg.messageText
    : (typeof msg.body === "string"
      ? msg.body
      : extractPayloadText(msg.payload));
  const cleanBody = includeBody && rawBody
    ? sanitizeControlChars(rawBody, { preserveNewlines: true }).slice(0, MAX_MESSAGE_BODY_CHARS)
    : "";
  if (!snippet && rawBody) {
    snippet = sanitizeControlChars(rawBody, { preserveNewlines: false }).slice(0, Math.min(safeSnippetLimit, 400));
  }

  const out = {
    messageId: sanitizeControlChars(id, { preserveNewlines: false }).slice(0, 128),
    threadId: sanitizeControlChars(threadId, { preserveNewlines: false }).slice(0, 128),
    from,
    to,
    subject,
    date,
    labelIds,
    snippet,
  };
  if (includeBody) {
    out.body = cleanBody || snippet;
    out.truncated = Boolean(rawBody && rawBody.length > MAX_MESSAGE_BODY_CHARS);
    if (headers.cc) out.cc = headers.cc;
  }
  return out;
}

function shouldRetryGmailRead(err) {
  if (!err) return false;
  if (err.name === "AbortError") return false;
  const code = typeof err.code === "string" ? err.code : "";
  if ([
    "AUTH_REQUIRED",
    "VALIDATION_ERROR",
    "GMAIL_NOT_CONFIGURED",
    "GMAIL_NOT_CONNECTED",
    "GMAIL_NEEDS_REAUTH",
    "ACCOUNT_DELETED",
    "AGENT_CANCELLED",
  ].includes(code)) {
    return false;
  }
  const status = Number(err.status);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 413 || status === 415) {
    return false;
  }
  return code === "RATE_LIMITED" || code === "GMAIL_API_ERROR" || code === "GMAIL_TIMEOUT";
}

function unwrapComposioExecuteData(payload) {
  if (!payload || typeof payload !== "object") return {};
  if (payload.data && typeof payload.data === "object") return payload.data;
  return payload;
}

export function createComposioConnector({
  env = process.env,
  apiKey = undefined,
  callbackUrl = undefined,
  appUrl = undefined,
  buildJobStore = null,
  redis = null,
  authStore = null,
  lockDir = null,
  encryptionKey = null,
  fetchImpl = globalThis.fetch,
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
  retryOptions = {},
} = {}) {
  const safeTimeoutMs = clampInt(requestTimeoutMs, REQUEST_TIMEOUT_MS, 50, 60_000);
  const resolvedRetry = {
    maxRetries: Number.isFinite(Number(retryOptions?.maxRetries)) ? Math.max(0, Math.min(3, Math.trunc(Number(retryOptions.maxRetries)))) : 2,
    baseDelayMs: Number.isFinite(Number(retryOptions?.baseDelayMs)) ? Math.max(0, Number(retryOptions.baseDelayMs)) : 250,
    maxDelayMs: Number.isFinite(Number(retryOptions?.maxDelayMs)) ? Math.max(0, Number(retryOptions.maxDelayMs)) : 4000,
  };
  const resolvedApiKey = assertSafeApiKey(apiKey !== undefined ? apiKey : env.COMPOSIO_API_KEY);
  const derivedAppCallback = (() => {
    const base = String(appUrl || env.APP_URL || "").trim().replace(/\/+$/, "");
    return base ? `${base}${CALLBACK_PATH}` : "";
  })();
  const resolvedCallbackUrl = validateCallbackUrl(
    callbackUrl !== undefined ? callbackUrl : (env.COMPOSIO_GMAIL_CALLBACK_URL || derivedAppCallback),
    env
  );
  const resolvedKey = encryptionKey || deriveEncryptionKey(env);
  const rawConfiguredAuthConfigId = sanitizeControlChars(env.COMPOSIO_GMAIL_AUTH_CONFIG_ID || "", { preserveNewlines: false });
  const configuredAuthConfigId = rawConfiguredAuthConfigId && COMPOSIO_ID_RE.test(rawConfiguredAuthConfigId)
    ? rawConfiguredAuthConfigId
    : null;
  const enforceMinScopes = String(env.COMPOSIO_GMAIL_ENFORCE_MIN_SCOPES || "").trim().toLowerCase() === "true";

  const lockManager = new TenantLockManager(
    lockDir || buildJobStore?.directory || path.join(os.tmpdir(), "helmer-composio-gmail-locks")
  );
  const ownerQueues = new Map();
  const memoryRecords = new Map(); // Used ONLY when no persistent store (buildJobStore or redis) is configured
  const deletedOwners = new Set();
  const recentDisconnects = new Map();
  const isRecentDisconnect = (ownerId) => {
    const exp = recentDisconnects.get(ownerId);
    if (!exp) return false;
    if (exp <= Date.now()) {
      recentDisconnects.delete(ownerId);
      return false;
    }
    return true;
  };

  const hasPersistentStore = () => Boolean(buildJobStore || (redis && typeof redis.get === "function"));
  const storeKey = (ownerId) => `composio-gmail-connectors/${sha256(ownerId)}`;
  const redisRecordKey = (ownerId) => `helmer:gmail-connector:v1:${sha256(ownerId)}`;
  const redisOAuthStateKey = (state) => `helmer:gmail:oauth-state:v1:${sha256(state)}`;

  const withOwnerLock = (ownerId, fn) => {
    const prev = ownerQueues.get(ownerId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    ownerQueues.set(ownerId, next);
    const clear = () => {
      if (ownerQueues.get(ownerId) === next) ownerQueues.delete(ownerId);
    };
    next.then(clear, clear);
    return next;
  };

  function isConfigured() {
    return Boolean(resolvedApiKey && resolvedCallbackUrl && typeof fetchImpl === "function");
  }

  function assertConfigured() {
    if (!isConfigured()) {
      throw Object.assign(new Error("Gmail connector is not configured"), {
        code: "GMAIL_NOT_CONFIGURED",
        status: 503,
      });
    }
  }

  function assertApiPath(pathname) {
    if (typeof pathname !== "string" || !pathname.startsWith("/")) {
      throw Object.assign(new Error("Invalid Composio endpoint path"), {
        code: "GMAIL_API_ERROR",
        status: 502,
      });
    }
    const url = new URL(`${COMPOSIO_API_BASE}${pathname}`);
    if (url.origin !== COMPOSIO_API_ORIGIN || !url.pathname.startsWith("/api/v3.1/")) {
      throw Object.assign(new Error("Refused non-Composio origin"), {
        code: "GMAIL_API_ERROR",
        status: 502,
      });
    }
    return url.toString();
  }

  async function composioRequest(pathname, {
    method = "GET",
    body = undefined,
    signal = undefined,
    timeoutMs = safeTimeoutMs,
    retryable = false,
  } = {}) {
    assertConfigured();
    const targetUrl = assertApiPath(pathname);

    const runOnce = async () => {
      const { signal: timedSignal, cleanup } = buildTimedSignal(signal, timeoutMs);
      try {
        const headers = {
          "x-api-key": resolvedApiKey,
          Accept: "application/json",
        };
        const init = {
          method,
          headers,
          signal: timedSignal,
          redirect: "error",
        };
        if (body !== undefined) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(body);
        }

        let res;
        try {
          res = await fetchImpl(targetUrl, init);
        } catch (err) {
          if (signal?.aborted) {
            throw signal.reason instanceof Error
              ? signal.reason
              : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 });
          }
          if (timedSignal.aborted) {
            throw Object.assign(new Error("Composio API timeout"), { code: "GMAIL_TIMEOUT", status: 504 });
          }
          throw Object.assign(new Error("Composio API network failure"), { code: "GMAIL_API_ERROR", status: 502 });
        }

        const normHeaders = normalizeResponseHeaders(res.headers);
        const rawText = await readBoundedText(res, MAX_RESPONSE_BYTES);
        let parsed = null;
        if (rawText) {
          try {
            parsed = JSON.parse(rawText);
          } catch {
            parsed = null;
          }
        }

        if (!res.ok) {
          const errSummary = parsed?.error?.message || parsed?.message || "";
          const httpStatus = Number(res.status) || 502;
          if (httpStatus === 429) {
            throw Object.assign(new Error("Composio API rate limited"), {
              code: "RATE_LIMITED",
              status: 429,
              httpStatus,
              headers: normHeaders,
              retryAfterMs: parseRetryAfterMs(normHeaders, { maxDelayMs: resolvedRetry.maxDelayMs }),
            });
          }
          if (httpStatus === 401 || httpStatus === 403) {
            const isApiKeyErr = /api[_\s-]?key/i.test(errSummary);
            const code = !isApiKeyErr && isAuthFailureText(errSummary) ? "GMAIL_NEEDS_REAUTH" : "GMAIL_API_ERROR";
            throw Object.assign(new Error("Composio authorization rejected"), {
              code,
              status: code === "GMAIL_NEEDS_REAUTH" ? 403 : 502,
              httpStatus,
            });
          }
          if (httpStatus === 404) {
            throw Object.assign(new Error("Composio resource not found"), {
              code: "GMAIL_RESOURCE_NOT_FOUND",
              status: 404,
              httpStatus,
              sessionMissing: isSessionMissingText(errSummary),
            });
          }
          if (httpStatus === 400 || httpStatus === 422) {
            throw Object.assign(new Error("Invalid Gmail request"), {
              code: "VALIDATION_ERROR",
              status: 400,
              httpStatus,
            });
          }
          throw Object.assign(new Error("Composio API error"), {
            code: "GMAIL_API_ERROR",
            status: httpStatus >= 500 ? 502 : httpStatus,
            httpStatus,
            headers: normHeaders,
          });
        }

        return { status: res.status, data: parsed, headers: normHeaders };
      } finally {
        cleanup();
      }
    };

    if (!retryable || resolvedRetry.maxRetries <= 0) {
      return runOnce();
    }
    return withRetry(runOnce, {
      signal,
      maxRetries: resolvedRetry.maxRetries,
      baseDelayMs: resolvedRetry.baseDelayMs,
      maxDelayMs: resolvedRetry.maxDelayMs,
      shouldRetry: shouldRetryGmailRead,
    });
  }

  async function saveOAuthState({
    state,
    userId,
    composioSessionId,
    connectedAccountId,
    sessionId = null,
    authVersion = 1,
    returnToChat = false,
  }) {
    const cleanOwnerId = assertSafeOwnerId(userId);
    const cleanState = String(state || "");
    if (cleanState.length < 16 || cleanState.length > 200) {
      throw Object.assign(new Error("Invalid OAuth state"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const cleanComposioSessionId = assertValidComposioId(composioSessionId);
    const cleanConnectedAccountId = assertValidComposioId(connectedAccountId);
    const payload = {
      purpose: "gmail-connector-state",
      userId: cleanOwnerId,
      composioSessionId: cleanComposioSessionId,
      connectedAccountId: cleanConnectedAccountId,
      sessionId: sessionId || null,
      authVersion: Number(authVersion) || 1,
      returnToChat: Boolean(returnToChat),
    };
    if (redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisOAuthStateKey(cleanState), JSON.stringify(payload), { EX: OAUTH_STATE_TTL_SECONDS });
      return;
    }
    if (authStore?.createResetToken) {
      await authStore.createResetToken(`gmail-oauth:${sha256(cleanState)}`, cleanOwnerId, OAUTH_STATE_TTL_SECONDS, payload);
      return;
    }
    throw Object.assign(new Error("OAuth state storage unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
  }

  async function consumeOAuthState(state) {
    if (typeof state !== "string" || state.length < 16 || state.length > 200) return null;
    if (redis?.isReady) {
      const key = redisOAuthStateKey(state);
      let raw;
      if (typeof redis.getDel === "function") {
        try {
          raw = await redis.getDel(key);
        } catch {
          raw = undefined;
        }
      }
      if (raw === undefined && typeof redis.eval === "function") {
        raw = await redis.eval(
          "local v = redis.call('get', KEYS[1]); if v then redis.call('del', KEYS[1]) end; return v;",
          { keys: [key] }
        );
      } else if (raw === undefined && typeof redis.get === "function" && typeof redis.del === "function") {
        raw = await redis.get(key);
        if (raw !== null && raw !== undefined) await redis.del(key);
      }
      if (!raw) return null;
      try {
        const parsed = JSON.parse(String(raw));
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    }
    if (authStore?.consumeResetToken) {
      const record = await authStore.consumeResetToken(`gmail-oauth:${sha256(state)}`);
      return record && typeof record === "object" ? record : null;
    }
    return null;
  }

  function isDisconnectedMarker(record) {
    return Boolean(
      record &&
      typeof record === "object" &&
      record.status === "disconnected" &&
      typeof record.encrypted !== "string" &&
      !isTombstone(record)
    );
  }

  function buildDisconnectedMarker(ownerId, { cacheSyncPending = false, version = null } = {}) {
    return {
      ownerId,
      status: "disconnected",
      disconnectedAt: new Date().toISOString(),
      version: version || randomUUID(),
      cacheSyncPending: Boolean(cacheSyncPending),
    };
  }

  async function reconcileDisconnectedRedis(ownerId, marker) {
    if (!redis?.isReady || typeof redis.set !== "function") return false;
    let synced = false;
    try {
      await redis.set(redisRecordKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS });
      synced = true;
    } catch {
      if (typeof redis.del === "function") {
        try {
          await redis.del(redisRecordKey(ownerId));
          synced = true;
        } catch {}
      }
    }
    if (synced && buildJobStore && isDisconnectedMarker(marker) && marker.cacheSyncPending === true) {
      await buildJobStore.mutate(storeKey(ownerId), (current) => {
        if (!isDisconnectedMarker(current) || current.version !== marker.version) {
          return { value: current, result: false };
        }
        return { value: { ...current, cacheSyncPending: false }, result: true };
      }).catch(() => {});
    }
    return synced;
  }

  async function readStoredEnvelope(ownerId) {
    if (!ownerId || deletedOwners.has(ownerId)) return null;

    if (buildJobStore) {
      try {
        const stored = await buildJobStore.read(storeKey(ownerId));
        if (isTombstone(stored) || isDisconnectedMarker(stored)) {
          await reconcileDisconnectedRedis(ownerId, stored);
          return null;
        }
        if (stored && stored.ownerId === ownerId && typeof stored.encrypted === "string") {
          if (redis?.isReady && typeof redis.set === "function") {
            let needsSync = true;
            if (typeof redis.get === "function") {
              try {
                const cached = await redis.get(redisRecordKey(ownerId));
                if (cached && cached !== NONE_SENTINEL) {
                  const parsed = JSON.parse(cached);
                  if (
                    parsed &&
                    parsed.ownerId === ownerId &&
                    parsed.connectionVersion === stored.connectionVersion &&
                    parsed.status === stored.status &&
                    parsed.updatedAt === stored.updatedAt
                  ) {
                    needsSync = false;
                  }
                }
              } catch {}
            }
            if (needsSync) {
              await redis.set(redisRecordKey(ownerId), JSON.stringify(stored), { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
            }
          }
          return stored;
        }
        if (stored !== null && stored !== undefined) return null;
      } catch {
        return null;
      }
    }

    if (!isRecentDisconnect(ownerId) && redis?.isReady && typeof redis.get === "function") {
      try {
        const cached = await redis.get(redisRecordKey(ownerId));
        if (cached === NONE_SENTINEL) return null;
        if (typeof cached === "string" && cached) {
          const parsed = JSON.parse(cached);
          if (parsed && !isTombstone(parsed) && !isDisconnectedMarker(parsed) && parsed.ownerId === ownerId && typeof parsed.encrypted === "string") {
            return parsed;
          }
        }
      } catch {}
    }

    if (!hasPersistentStore()) {
      const mem = memoryRecords.get(ownerId);
      if (mem && !isDisconnectedMarker(mem) && mem.ownerId === ownerId && typeof mem.encrypted === "string") {
        return mem;
      }
    }
    return null;
  }

  function buildEnvelope(ownerId, { status, composioSessionId, connectedAccountId, accountEmail, connectedAt, grantedScopes = [], connectionVersion = null }) {
    const safeScopes = Array.isArray(grantedScopes)
      ? grantedScopes
          .filter((s) => typeof s === "string" && /^[A-Za-z0-9._:/-]+$/.test(s))
          .slice(0, 40)
      : [];
    const safePayload = {
      toolkitSlug: GMAIL_TOOLKIT_SLUG,
      composioSessionId: status === "needs_reauth" ? null : (composioSessionId || null),
      connectedAccountId: status === "needs_reauth" ? null : (connectedAccountId || null),
      accountEmail: sanitizeAccountEmail(accountEmail),
      grantedScopes: safeScopes,
    };
    return {
      ownerId,
      version: 1,
      connectionVersion: typeof connectionVersion === "string" && connectionVersion ? connectionVersion : randomUUID(),
      status: status === "needs_reauth" ? "needs_reauth" : "connected",
      encrypted: encryptPayload(safePayload, ownerId, resolvedKey),
      connectedAt: connectedAt || new Date().toISOString(),
      updatedAt: Date.now(),
    };
  }

  function decryptEnvelopeRecord(envelope, ownerId) {
    if (!envelope || isTombstone(envelope) || isDisconnectedMarker(envelope) || envelope.ownerId !== ownerId || typeof envelope.encrypted !== "string") {
      return null;
    }
    try {
      const data = decryptPayload(envelope.encrypted, ownerId, resolvedKey);
      if (!data || typeof data !== "object") return null;
      if (data.toolkitSlug && data.toolkitSlug !== GMAIL_TOOLKIT_SLUG) return null;
      const status = envelope.status === "needs_reauth" ? "needs_reauth" : "connected";
      const composioSessionId = typeof data.composioSessionId === "string" && COMPOSIO_ID_RE.test(data.composioSessionId)
        ? data.composioSessionId
        : null;
      const connectedAccountId = typeof data.connectedAccountId === "string" && COMPOSIO_ID_RE.test(data.connectedAccountId)
        ? data.connectedAccountId
        : null;
      const grantedScopes = Array.isArray(data.grantedScopes)
        ? data.grantedScopes.filter((s) => typeof s === "string" && /^[A-Za-z0-9._:/-]+$/.test(s)).slice(0, 40)
        : [];
      return {
        status,
        connectionVersion: typeof envelope.connectionVersion === "string" && envelope.connectionVersion ? envelope.connectionVersion : null,
        composioSessionId,
        connectedAccountId,
        accountEmail: sanitizeAccountEmail(data.accountEmail),
        grantedScopes,
        connectedAt: typeof envelope.connectedAt === "string" ? envelope.connectedAt : null,
      };
    } catch {
      return null;
    }
  }

  async function readDecryptedRecord(ownerId) {
    const envelope = await readStoredEnvelope(ownerId);
    return decryptEnvelopeRecord(envelope, ownerId);
  }

  async function mutateRecord(ownerId, updater) {
    let outcome;
    if (buildJobStore) {
      outcome = await buildJobStore.mutate(storeKey(ownerId), (current) => {
        const step = updater(current);
        if (step?.error) {
          return { value: current, result: { wrote: false, envelope: null, error: step.error } };
        }
        if (step?.skip) {
          return { value: current, result: { wrote: false, envelope: null, result: step.result } };
        }
        return { value: step.value, result: { wrote: true, envelope: step.value, result: step.result } };
      });
    } else {
      const current = deletedOwners.has(ownerId)
        ? { _tombstone: true }
        : (memoryRecords.get(ownerId) ?? null);
      const step = updater(current);
      if (step?.error) {
        outcome = { wrote: false, envelope: null, error: step.error };
      } else if (step?.skip) {
        outcome = { wrote: false, envelope: null, result: step.result };
      } else {
        if (!hasPersistentStore()) memoryRecords.set(ownerId, step.value);
        outcome = { wrote: true, envelope: step.value, result: step.result };
      }
    }
    if (outcome?.error) throw outcome.error;
    if (outcome?.wrote && outcome.envelope && redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisRecordKey(ownerId), JSON.stringify(outcome.envelope), { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
    }
    return outcome;
  }

  async function markNeedsReauth(ownerId) {
    if (!ownerId || deletedOwners.has(ownerId)) return;
    const lockKey = sha256(`gmail-conn:${ownerId}`);
    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, () =>
      mutateRecord(ownerId, (current) => {
        if (!current || isTombstone(current) || isDisconnectedMarker(current)) return { skip: true, result: false };
        const existing = decryptEnvelopeRecord(current, ownerId);
        if (!existing) return { skip: true, result: false };
        return {
          value: buildEnvelope(ownerId, {
            status: "needs_reauth",
            composioSessionId: null,
            connectedAccountId: null,
            accountEmail: existing.accountEmail,
            connectedAt: existing.connectedAt,
            connectionVersion: existing.connectionVersion,
          }),
          result: true,
        };
      })
    )).catch(() => {});
  }

  async function createComposioSession(ownerId, { connectedAccountId = null, authConfigId = configuredAuthConfigId, signal = undefined } = {}) {
    const cleanOwnerId = assertSafeOwnerId(ownerId);
    const body = {
      user_id: cleanOwnerId,
      toolkits: { enable: [GMAIL_TOOLKIT_SLUG] },
      manage_connections: { enable: false },
      workbench: { enable: false },
    };
    if (connectedAccountId && COMPOSIO_ID_RE.test(connectedAccountId)) {
      body.connected_accounts = { [GMAIL_TOOLKIT_SLUG]: connectedAccountId };
    }
    if (authConfigId && COMPOSIO_ID_RE.test(authConfigId)) {
      body.auth_configs = { [GMAIL_TOOLKIT_SLUG]: authConfigId };
    }
    const res = await composioRequest("/tool_router/session", {
      method: "POST",
      body,
      signal,
      retryable: false,
    });
    const sessionId = assertValidComposioId(res.data?.session_id, "GMAIL_API_ERROR", 502);
    return sessionId;
  }

  async function deleteComposioSessionBestEffort(composioSessionId, { signal = undefined } = {}) {
    if (!composioSessionId || !COMPOSIO_ID_RE.test(composioSessionId) || !isConfigured()) return;
    try {
      await composioRequest(`/tool_router/session/${encodeURIComponent(composioSessionId)}`, {
        method: "DELETE",
        signal,
        timeoutMs: REVOKE_TIMEOUT_MS,
        retryable: false,
      });
    } catch {}
  }

  async function revokeConnectedAccountBestEffort(connectedAccountId, { signal = undefined } = {}) {
    if (!connectedAccountId || !COMPOSIO_ID_RE.test(connectedAccountId) || !isConfigured()) return false;
    let revoked = false;
    try {
      await composioRequest(`/connected_accounts/${encodeURIComponent(connectedAccountId)}/revoke`, {
        method: "POST",
        signal,
        timeoutMs: REVOKE_TIMEOUT_MS,
        retryable: false,
      });
      revoked = true;
    } catch {}
    try {
      await composioRequest(`/connected_accounts/${encodeURIComponent(connectedAccountId)}`, {
        method: "DELETE",
        signal,
        timeoutMs: REVOKE_TIMEOUT_MS,
        retryable: false,
      });
      revoked = true;
    } catch {}
    return revoked;
  }

  async function createConnectLink(ownerId, { state, signal = undefined } = {}) {
    assertConfigured();
    const cleanOwnerId = assertSafeOwnerId(ownerId);
    if (deletedOwners.has(cleanOwnerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }
    const cleanState = String(state || "");
    if (cleanState.length < 16 || cleanState.length > 200) {
      throw Object.assign(new Error("Invalid OAuth state"), { code: "VALIDATION_ERROR", status: 400 });
    }

    const cbUrl = new URL(resolvedCallbackUrl);
    cbUrl.searchParams.set("state", cleanState);

    const composioSessionId = await createComposioSession(cleanOwnerId, { signal });
    let linkRes;
    try {
      const linkBody = {
        toolkit: GMAIL_TOOLKIT_SLUG,
        callback_url: cbUrl.toString(),
      };
      if (configuredAuthConfigId) {
        linkBody.auth_config_id = configuredAuthConfigId;
      }
      linkRes = await composioRequest(`/tool_router/session/${encodeURIComponent(composioSessionId)}/link`, {
        method: "POST",
        body: linkBody,
        signal,
        retryable: false,
      });
    } catch (err) {
      await deleteComposioSessionBestEffort(composioSessionId, { signal });
      throw err;
    }

    const redirectUrl = validateComposioRedirectUrl(linkRes.data?.redirect_url, env);
    if (!redirectUrl) {
      await deleteComposioSessionBestEffort(composioSessionId, { signal });
      throw Object.assign(new Error("Invalid Composio redirect URL"), { code: "GMAIL_API_ERROR", status: 502 });
    }
    let connectedAccountId;
    try {
      connectedAccountId = assertValidComposioId(linkRes.data?.connected_account_id, "GMAIL_API_ERROR", 502);
    } catch (err) {
      await deleteComposioSessionBestEffort(composioSessionId, { signal });
      throw err;
    }
    return {
      composioSessionId,
      connectedAccountId,
      redirectUrl,
    };
  }

  async function executeSessionToolRaw({
    ownerId,
    composioSessionId,
    connectedAccountId,
    toolSlug,
    argumentsObj = {},
    signal = undefined,
    retryable = false,
  }) {
    const cleanOwnerId = assertSafeOwnerId(ownerId);
    let activeSessionId = assertValidComposioId(composioSessionId, "GMAIL_NEEDS_REAUTH", 403);
    const cleanAccountId = assertValidComposioId(connectedAccountId, "GMAIL_NEEDS_REAUTH", 403);

    const callOnce = async (sid) => {
      const res = await composioRequest(`/tool_router/session/${encodeURIComponent(sid)}/execute`, {
        method: "POST",
        body: {
          tool_slug: toolSlug,
          arguments: argumentsObj,
        },
        signal,
        retryable,
      });
      const payload = res.data && typeof res.data === "object" ? res.data : {};
      const logId = sanitizeLogId(payload.log_id || payload.logId);
      if (payload.result_type === "blocked") {
        throw Object.assign(new Error("Gmail tool blocked by session policy"), {
          code: "GMAIL_API_ERROR",
          status: 403,
        });
      }
      if (payload.result_type === "input_required") {
        throw Object.assign(new Error("Additional approval required for Gmail action"), {
          code: "GMAIL_APPROVAL_REQUIRED",
          status: 403,
        });
      }
      if (payload.successful === false || (payload.error !== null && payload.error !== undefined && payload.error !== "")) {
        const errText = typeof payload.error === "string"
          ? payload.error
          : (typeof payload.error?.message === "string" ? payload.error.message : "");
        if (isAuthFailureText(errText)) {
          await markNeedsReauth(cleanOwnerId);
          throw Object.assign(new Error("Gmail requires re-authorization"), {
            code: "GMAIL_NEEDS_REAUTH",
            status: 403,
          });
        }
        if (/rate.?limit|quota/i.test(errText)) {
          throw Object.assign(new Error("Gmail rate limit reached"), {
            code: "RATE_LIMITED",
            status: 429,
          });
        }
        throw Object.assign(new Error("Gmail tool execution failed"), {
          code: "GMAIL_API_ERROR",
          status: 502,
        });
      }
      return {
        data: unwrapComposioExecuteData(payload),
        logId,
      };
    };

    try {
      return await callOnce(activeSessionId);
    } catch (err) {
      if (err?.code === "GMAIL_NEEDS_REAUTH") {
        await markNeedsReauth(cleanOwnerId);
        throw err;
      }
      // If a stored Composio session expired or was pruned, rotate strictly to a new
      // session for the same owner (never retry writes after an ambiguous failure).
      if (err?.code === "GMAIL_RESOURCE_NOT_FOUND" && err?.sessionMissing) {
        const refreshedSessionId = await createComposioSession(cleanOwnerId, {
          connectedAccountId: cleanAccountId,
          authConfigId: configuredAuthConfigId,
          signal,
        });
        const lockKey = sha256(`gmail-conn:${cleanOwnerId}`);
        const rotateOutcome = await withOwnerLock(cleanOwnerId, () => lockManager.runInLock(lockKey, () =>
          mutateRecord(cleanOwnerId, (current) => {
            if (!current || isTombstone(current) || isDisconnectedMarker(current)) return { skip: true, result: "stale_connection" };
            const existing = decryptEnvelopeRecord(current, cleanOwnerId);
            if (!existing || existing.connectedAccountId !== cleanAccountId) return { skip: true, result: "stale_connection" };
            return {
              value: buildEnvelope(cleanOwnerId, {
                status: "connected",
                composioSessionId: refreshedSessionId,
                connectedAccountId: cleanAccountId,
                accountEmail: existing.accountEmail,
                grantedScopes: existing.grantedScopes,
                connectedAt: existing.connectedAt,
                connectionVersion: existing.connectionVersion,
              }),
              result: true,
            };
          })
        ));
        if (rotateOutcome?.result === "stale_connection") {
          await deleteComposioSessionBestEffort(refreshedSessionId, { signal });
          throw Object.assign(new Error("Gmail connector is not connected"), {
            code: "GMAIL_NOT_CONNECTED",
            status: 403,
          });
        }
        activeSessionId = refreshedSessionId;
        return await callOnce(activeSessionId);
      }
      if (err?.code === "GMAIL_RESOURCE_NOT_FOUND") {
        throw Object.assign(new Error("Gmail resource not found"), {
          code: "NOT_FOUND",
          status: 404,
        });
      }
      throw err;
    }
  }

  async function requireConnectedRecord(ownerId) {
    assertConfigured();
    const cleanOwnerId = assertSafeOwnerId(ownerId);
    if (deletedOwners.has(cleanOwnerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }
    const record = await readDecryptedRecord(cleanOwnerId);
    if (!record) {
      throw Object.assign(new Error("Gmail connector is not connected"), {
        code: "GMAIL_NOT_CONNECTED",
        status: 403,
      });
    }
    if (record.status === "needs_reauth" || !record.composioSessionId || !record.connectedAccountId) {
      throw Object.assign(new Error("Gmail requires re-authorization"), {
        code: "GMAIL_NEEDS_REAUTH",
        status: 403,
      });
    }
    return { ownerId: cleanOwnerId, record };
  }

  async function verifyAndConnect({
    ownerId,
    composioSessionId,
    connectedAccountId,
    signal = undefined,
  }) {
    assertConfigured();
    const cleanOwnerId = assertSafeOwnerId(ownerId);
    if (deletedOwners.has(cleanOwnerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }
    const cleanSessionId = assertValidComposioId(composioSessionId, "VALIDATION_ERROR", 400);
    const cleanAccountId = assertValidComposioId(connectedAccountId, "VALIDATION_ERROR", 400);

    // Strictly verify ownership against Composio using ownerId filter + server-stored connectedAccountId.
    const query = new URLSearchParams({
      toolkit_slugs: GMAIL_TOOLKIT_SLUG,
      user_ids: cleanOwnerId,
      connected_account_ids: cleanAccountId,
      limit: "5",
    });
    const listRes = await composioRequest(`/connected_accounts?${query.toString()}`, {
      method: "GET",
      signal,
      retryable: true,
    });
    const items = Array.isArray(listRes.data?.items) ? listRes.data.items : [];
    const matched = items.find(
      (item) => item && item.id === cleanAccountId && item.toolkit?.slug === GMAIL_TOOLKIT_SLUG
    );
    if (!matched || matched.status !== "ACTIVE") {
      throw Object.assign(new Error("Gmail account is not active for this user"), {
        code: "GMAIL_OAUTH_FAILED",
        status: 403,
      });
    }

    if (configuredAuthConfigId) {
      const actualAuthConfigId = String(
        matched.auth_config?.id ?? matched.authConfigId ?? matched.auth_config_id ?? ""
      ).trim();
      if (!actualAuthConfigId || actualAuthConfigId !== configuredAuthConfigId) {
        await revokeConnectedAccountBestEffort(cleanAccountId, { signal });
        await deleteComposioSessionBestEffort(cleanSessionId, { signal });
        throw Object.assign(new Error("Gmail auth config mismatch"), {
          code: "GMAIL_AUTH_CONFIG_MISMATCH",
          status: 403,
        });
      }
    }

    const grantedScopes = extractGrantedScopesFromAccount(matched);
    if (grantedScopes.length === 0 && enforceMinScopes) {
      console.warn("[ComposioGmail] Rejected Gmail connection with unverified/empty scopes under enforceMinScopes policy.");
      await revokeConnectedAccountBestEffort(cleanAccountId, { signal });
      await deleteComposioSessionBestEffort(cleanSessionId, { signal });
      throw Object.assign(new Error("Gmail scopes could not be verified"), {
        code: "GMAIL_SCOPE_UNVERIFIED",
        status: 403,
      });
    }
    if (grantedScopes.length > 0) {
      const disallowed = grantedScopes.filter((s) => GMAIL_DISALLOWED_SCOPES.has(s));
      if (disallowed.length > 0) {
        console.warn("[ComposioGmail] Rejected disallowed Gmail scopes:", { scopes: disallowed });
        await revokeConnectedAccountBestEffort(cleanAccountId, { signal });
        await deleteComposioSessionBestEffort(cleanSessionId, { signal });
        throw Object.assign(new Error("Gmail granted disallowed scopes"), {
          code: "GMAIL_SCOPE_NOT_ALLOWED",
          status: 403,
        });
      }
      const broadScopes = grantedScopes.filter((s) => !GMAIL_MIN_ALLOWED_SCOPES.has(s));
      if (broadScopes.length > 0) {
        if (enforceMinScopes) {
          console.warn("[ComposioGmail] Rejected over-broad Gmail scopes:", { scopes: broadScopes });
          await revokeConnectedAccountBestEffort(cleanAccountId, { signal });
          await deleteComposioSessionBestEffort(cleanSessionId, { signal });
          throw Object.assign(new Error("Gmail granted scopes exceed minimum policy"), {
            code: "GMAIL_SCOPE_NOT_ALLOWED",
            status: 403,
          });
        }
        console.warn("[ComposioGmail] Connected with broad Gmail scopes (review Auth Config):", { scopes: broadScopes });
      }
    }

    let accountEmail = null;
    try {
      const profileOut = await executeSessionToolRaw({
        ownerId: cleanOwnerId,
        composioSessionId: cleanSessionId,
        connectedAccountId: cleanAccountId,
        toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.GET_PROFILE,
        argumentsObj: { user_id: "me" },
        signal,
        retryable: false,
      });
      accountEmail = sanitizeAccountEmail(
        profileOut.data?.emailAddress ?? profileOut.data?.email_address ?? profileOut.data?.profile?.emailAddress
      );
    } catch {
      accountEmail = null;
    }

    if (deletedOwners.has(cleanOwnerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }

    let previousToCleanup = null;
    const lockKey = sha256(`gmail-conn:${cleanOwnerId}`);
    const { result: connectResult } = await withOwnerLock(cleanOwnerId, () => lockManager.runInLock(lockKey, () =>
      mutateRecord(cleanOwnerId, (current) => {
        if (isTombstone(current)) {
          return {
            error: Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 }),
          };
        }
        const existing = decryptEnvelopeRecord(current, cleanOwnerId);
        if (existing) {
          if (existing.composioSessionId && existing.composioSessionId !== cleanSessionId) {
            previousToCleanup = {
              ...(previousToCleanup || {}),
              composioSessionId: existing.composioSessionId,
            };
          }
          if (existing.connectedAccountId && existing.connectedAccountId !== cleanAccountId) {
            previousToCleanup = {
              ...(previousToCleanup || {}),
              connectedAccountId: existing.connectedAccountId,
            };
          }
        }
        const nowIso = new Date().toISOString();
        const envelope = buildEnvelope(cleanOwnerId, {
          status: "connected",
          composioSessionId: cleanSessionId,
          connectedAccountId: cleanAccountId,
          accountEmail,
          grantedScopes,
          connectedAt: nowIso,
          connectionVersion: randomUUID(),
        });
        return { value: envelope, result: { connectedAt: nowIso } };
      })
    ));

    if (previousToCleanup?.composioSessionId) {
      await deleteComposioSessionBestEffort(previousToCleanup.composioSessionId, { signal });
    }
    if (previousToCleanup?.connectedAccountId) {
      await revokeConnectedAccountBestEffort(previousToCleanup.connectedAccountId, { signal });
    }
    recentDisconnects.delete(cleanOwnerId);

    return {
      configured: isConfigured(),
      status: "connected",
      connected: true,
      connectedAt: connectResult.connectedAt,
      accountEmail,
      grantedScopes,
    };
  }

  async function getStatus(ownerId) {
    const configured = isConfigured();
    if (!ownerId || typeof ownerId !== "string") {
      return {
        configured,
        status: "disconnected",
        connected: false,
        connectedAt: null,
        accountEmail: null,
      };
    }
    const record = await readDecryptedRecord(ownerId);
    if (!record) {
      return {
        configured,
        status: "disconnected",
        connected: false,
        connectedAt: null,
        accountEmail: null,
      };
    }
    const status = record.status === "needs_reauth"
      ? "needs_reauth"
      : (record.composioSessionId && record.connectedAccountId ? "connected" : "needs_reauth");
    return {
      configured,
      status,
      connected: status === "connected",
      connectedAt: record.connectedAt || null,
      accountEmail: record.accountEmail || null,
      grantedScopes: Array.isArray(record.grantedScopes) ? record.grantedScopes : [],
    };
  }

  async function isConnected(ownerId) {
    const status = await getStatus(ownerId);
    return status.connected === true;
  }

  async function getProfile(ownerId, { signal = undefined } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.GET_PROFILE,
      argumentsObj: { user_id: "me" },
      signal,
      retryable: true,
    });
    const d = out.data || {};
    return {
      emailAddress: sanitizeAccountEmail(d.emailAddress ?? d.email_address ?? d.profile?.emailAddress),
      messagesTotal: Number.isFinite(Number(d.messagesTotal ?? d.messages_total)) ? Math.trunc(Number(d.messagesTotal ?? d.messages_total)) : null,
      threadsTotal: Number.isFinite(Number(d.threadsTotal ?? d.threads_total)) ? Math.trunc(Number(d.threadsTotal ?? d.threads_total)) : null,
      logId: out.logId,
    };
  }

  async function fetchEmails(ownerId, {
    query = "",
    maxResults = DEFAULT_RESULTS_LIMIT,
    pageToken = "",
    labelIds = null,
    includeSpamTrash = false,
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanQuery = sanitizeControlChars(query || "", { preserveNewlines: false }).slice(0, MAX_QUERY_CHARS);
    const safeMax = clampInt(maxResults, DEFAULT_RESULTS_LIMIT, 1, MAX_RESULTS_LIMIT);
    const args = {
      user_id: "me",
      max_results: safeMax,
      verbose: false,
      include_payload: false,
      include_spam_trash: Boolean(includeSpamTrash),
    };
    if (cleanQuery) args.query = cleanQuery;
    if (pageToken) {
      const cleanToken = String(pageToken).trim();
      if (!PAGE_TOKEN_RE.test(cleanToken)) {
        throw Object.assign(new Error("Invalid page token"), { code: "VALIDATION_ERROR", status: 400 });
      }
      args.page_token = cleanToken;
    }
    if (Array.isArray(labelIds) && labelIds.length > 0) {
      args.label_ids = labelIds
        .map((id) => String(id || "").trim())
        .filter((id) => GMAIL_LABEL_ID_RE.test(id))
        .slice(0, MAX_LABEL_IDS);
    }

    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.FETCH_EMAILS,
      argumentsObj: args,
      signal,
      retryable: true,
    });
    const rawList = Array.isArray(out.data?.messages)
      ? out.data.messages
      : (Array.isArray(out.data?.items) ? out.data.items : []);
    const messages = rawList.slice(0, safeMax).map((m) => sanitizeMessageSummary(m, { includeBody: false, snippetMaxChars: MAX_LIST_SNIPPET_CHARS })).filter(Boolean);
    const nextPageToken = typeof out.data?.nextPageToken === "string" && PAGE_TOKEN_RE.test(out.data.nextPageToken)
      ? out.data.nextPageToken
      : null;
    return {
      count: messages.length,
      messages,
      nextPageToken,
      logId: out.logId,
    };
  }

  async function getMessage(ownerId, { messageId, signal = undefined } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanId = assertValidMessageId(messageId);
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.FETCH_MESSAGE,
      argumentsObj: { user_id: "me", message_id: cleanId, format: "full" },
      signal,
      retryable: true,
    });
    const message = sanitizeMessageSummary(out.data?.message || out.data, { includeBody: true });
    return {
      message,
      logId: out.logId,
    };
  }

  async function getThread(ownerId, { threadId, pageToken = "", signal = undefined } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanId = assertValidThreadId(threadId);
    const args = { user_id: "me", thread_id: cleanId };
    if (pageToken) {
      const cleanToken = String(pageToken).trim();
      if (!PAGE_TOKEN_RE.test(cleanToken)) {
        throw Object.assign(new Error("Invalid page token"), { code: "VALIDATION_ERROR", status: 400 });
      }
      args.page_token = cleanToken;
    }
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.FETCH_THREAD,
      argumentsObj: args,
      signal,
      retryable: true,
    });
    const rawMessages = Array.isArray(out.data?.messages) ? out.data.messages : [];
    const messages = rawMessages
      .slice(0, MAX_THREAD_MESSAGES)
      .map((m) => sanitizeMessageSummary(m, { includeBody: true }))
      .filter(Boolean);
    return {
      threadId: cleanId,
      count: messages.length,
      messages,
      logId: out.logId,
    };
  }

  async function listThreads(ownerId, {
    query = "",
    maxResults = DEFAULT_RESULTS_LIMIT,
    pageToken = "",
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanQuery = sanitizeControlChars(query || "", { preserveNewlines: false }).slice(0, MAX_QUERY_CHARS);
    const safeMax = clampInt(maxResults, DEFAULT_RESULTS_LIMIT, 1, MAX_RESULTS_LIMIT);
    const args = {
      user_id: "me",
      max_results: safeMax,
      verbose: true,
    };
    if (cleanQuery) args.query = cleanQuery;
    if (pageToken) {
      const cleanToken = String(pageToken).trim();
      if (!PAGE_TOKEN_RE.test(cleanToken)) {
        throw Object.assign(new Error("Invalid page token"), { code: "VALIDATION_ERROR", status: 400 });
      }
      args.page_token = cleanToken;
    }
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.LIST_THREADS,
      argumentsObj: args,
      signal,
      retryable: true,
    });
    const rawThreads = Array.isArray(out.data?.threads) ? out.data.threads : [];
    const threads = rawThreads.slice(0, safeMax).map((t) => ({
      threadId: sanitizeControlChars(t?.id ?? t?.threadId ?? "", { preserveNewlines: false }).slice(0, 128),
      snippet: sanitizeControlChars(t?.snippet ?? "", { preserveNewlines: false }).slice(0, MAX_EXCERPT_CHARS),
    }));
    const nextPageToken = typeof out.data?.nextPageToken === "string" && PAGE_TOKEN_RE.test(out.data.nextPageToken)
      ? out.data.nextPageToken
      : null;
    return {
      count: threads.length,
      threads,
      nextPageToken,
      logId: out.logId,
    };
  }

  async function listDrafts(ownerId, {
    maxResults = DEFAULT_RESULTS_LIMIT,
    pageToken = "",
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const safeMax = clampInt(maxResults, DEFAULT_RESULTS_LIMIT, 1, MAX_RESULTS_LIMIT);
    const args = { user_id: "me", max_results: safeMax, verbose: true };
    if (pageToken) {
      const cleanToken = String(pageToken).trim();
      if (!PAGE_TOKEN_RE.test(cleanToken)) {
        throw Object.assign(new Error("Invalid page token"), { code: "VALIDATION_ERROR", status: 400 });
      }
      args.page_token = cleanToken;
    }
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.LIST_DRAFTS,
      argumentsObj: args,
      signal,
      retryable: true,
    });
    const rawDrafts = Array.isArray(out.data?.drafts) ? out.data.drafts : [];
    const drafts = rawDrafts.slice(0, safeMax).map((d) => ({
      draftId: sanitizeControlChars(d?.id ?? d?.draftId ?? "", { preserveNewlines: false }).slice(0, 128),
      message: d?.message ? sanitizeMessageSummary(d.message, { includeBody: false }) : null,
    }));
    return {
      count: drafts.length,
      drafts,
      logId: out.logId,
    };
  }

  async function listLabels(ownerId, { signal = undefined } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.LIST_LABELS,
      argumentsObj: { user_id: "me", include_details: false },
      signal,
      retryable: true,
    });
    const rawLabels = Array.isArray(out.data?.labels) ? out.data.labels : [];
    const labels = rawLabels.slice(0, 100).map((l) => ({
      id: sanitizeControlChars(l?.id ?? "", { preserveNewlines: false }).slice(0, 80),
      name: sanitizeControlChars(l?.name ?? "", { preserveNewlines: false }).slice(0, 120),
      type: sanitizeControlChars(l?.type ?? "", { preserveNewlines: false }).slice(0, 40),
    }));
    return {
      count: labels.length,
      labels,
      logId: out.logId,
    };
  }

  async function createDraft(ownerId, {
    recipientEmail,
    subject = "",
    body = "",
    cc = null,
    bcc = null,
    threadId = null,
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanRecipient = assertValidEmail(recipientEmail, "recipientEmail");
    const cleanSubject = sanitizeControlChars(subject, { preserveNewlines: false }).slice(0, MAX_SUBJECT_CHARS);
    const cleanBody = sanitizeControlChars(body, { preserveNewlines: true }).slice(0, MAX_BODY_CHARS);
    const cleanCc = normalizeEmailList(cc);
    const cleanBcc = normalizeEmailList(bcc);
    const args = {
      user_id: "me",
      recipient_email: cleanRecipient,
      subject: cleanSubject,
      body: cleanBody,
      is_html: false,
      cc: cleanCc,
      bcc: cleanBcc,
    };
    if (threadId) args.thread_id = assertValidThreadId(threadId);
    // Write tool: NEVER auto-retry to avoid duplicate drafts.
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.CREATE_DRAFT,
      argumentsObj: args,
      signal,
      retryable: false,
    });
    return {
      created: true,
      draftId: sanitizeControlChars(out.data?.id ?? out.data?.draft_id ?? "", { preserveNewlines: false }).slice(0, 128) || null,
      logId: out.logId,
    };
  }

  async function sendEmail(ownerId, {
    recipientEmail,
    subject = "",
    body = "",
    cc = null,
    bcc = null,
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanRecipient = assertValidEmail(recipientEmail, "recipientEmail");
    const cleanSubject = sanitizeControlChars(subject, { preserveNewlines: false }).slice(0, MAX_SUBJECT_CHARS);
    const cleanBody = sanitizeControlChars(body, { preserveNewlines: true }).slice(0, MAX_BODY_CHARS);
    const cleanCc = normalizeEmailList(cc);
    const cleanBcc = normalizeEmailList(bcc);
    const args = {
      user_id: "me",
      recipient_email: cleanRecipient,
      subject: cleanSubject,
      body: cleanBody,
      is_html: false,
      cc: cleanCc,
      bcc: cleanBcc,
    };
    // Write tool: NEVER auto-retry to avoid duplicate sends.
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.SEND_EMAIL,
      argumentsObj: args,
      signal,
      retryable: false,
    });
    return {
      sent: true,
      messageId: sanitizeControlChars(out.data?.id ?? out.data?.messageId ?? "", { preserveNewlines: false }).slice(0, 128) || null,
      threadId: sanitizeControlChars(out.data?.threadId ?? out.data?.thread_id ?? "", { preserveNewlines: false }).slice(0, 128) || null,
      logId: out.logId,
    };
  }

  async function replyToThread(ownerId, {
    threadId,
    recipientEmail = null,
    messageBody = "",
    cc = null,
    bcc = null,
    signal = undefined,
  } = {}) {
    const { ownerId: cleanOwnerId, record } = await requireConnectedRecord(ownerId);
    const cleanThreadId = assertValidThreadId(threadId);
    const cleanBody = sanitizeControlChars(messageBody, { preserveNewlines: true }).slice(0, MAX_BODY_CHARS);
    if (!cleanBody.trim()) {
      throw Object.assign(new Error("Reply body required"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const cleanCc = normalizeEmailList(cc);
    const cleanBcc = normalizeEmailList(bcc);
    const args = {
      user_id: "me",
      thread_id: cleanThreadId,
      message_body: cleanBody,
      is_html: false,
      cc: cleanCc,
      bcc: cleanBcc,
    };
    if (recipientEmail) {
      args.recipient_email = assertValidEmail(recipientEmail, "recipientEmail");
    }
    // Write tool: NEVER auto-retry to avoid duplicate replies.
    const out = await executeSessionToolRaw({
      ownerId: cleanOwnerId,
      composioSessionId: record.composioSessionId,
      connectedAccountId: record.connectedAccountId,
      toolSlug: COMPOSIO_GMAIL_TOOL_SLUGS.REPLY_TO_THREAD,
      argumentsObj: args,
      signal,
      retryable: false,
    });
    return {
      replied: true,
      messageId: sanitizeControlChars(out.data?.id ?? out.data?.messageId ?? "", { preserveNewlines: false }).slice(0, 128) || null,
      threadId: cleanThreadId,
      logId: out.logId,
    };
  }

  async function disconnectInternal(ownerId, { tombstone = false, signal = undefined } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      return { ok: true, status: "disconnected", connected: false, disconnected: true, remoteRevoked: false, cacheSyncPending: false };
    }

    const lockKey = sha256(`gmail-conn:${ownerId}`);
    let capturedAccountId = null;
    let capturedSessionId = null;
    let cacheSyncPending = false;
    const markerVersion = randomUUID();

    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      // P2-7: Capture IDs BEFORE adding owner to deletedOwners or purging local/durable state.
      let existingEnv = null;
      if (buildJobStore) {
        existingEnv = await buildJobStore.read(storeKey(ownerId)).catch(() => null);
      }
      if (!existingEnv && redis?.isReady && typeof redis.get === "function") {
        try {
          const cached = await redis.get(redisRecordKey(ownerId));
          if (cached && cached !== NONE_SENTINEL) existingEnv = JSON.parse(cached);
        } catch {}
      }
      if (!existingEnv && !hasPersistentStore()) {
        existingEnv = memoryRecords.get(ownerId) || null;
      }
      const record = decryptEnvelopeRecord(existingEnv, ownerId);
      capturedAccountId = record?.connectedAccountId || null;
      capturedSessionId = record?.composioSessionId || null;

      memoryRecords.delete(ownerId);
      if (tombstone) deletedOwners.add(ownerId);

      if (redis && typeof redis.set === "function") {
        if (!redis.isReady) {
          cacheSyncPending = true;
          recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
          console.warn("[ComposioGmail] Redis unavailable during disconnect; durable purge completed.");
        } else {
          try {
            await redis.set(redisRecordKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS });
          } catch (err) {
            cacheSyncPending = true;
            recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
            if (typeof redis.del === "function") {
              await redis.del(redisRecordKey(ownerId)).catch(() => {});
            }
            console.warn("[ComposioGmail] Redis cache sync failed during disconnect:", { name: err?.name, code: err?.code });
          }
        }
      }

      if (buildJobStore) {
        await buildJobStore.mutate(storeKey(ownerId), (current) => {
          if (!tombstone && isTombstone(current)) {
            return { value: current, result: true };
          }
          return {
            value: tombstone
              ? { _tombstone: true, deletedAt: new Date().toISOString() }
              : buildDisconnectedMarker(ownerId, { cacheSyncPending, version: markerVersion }),
            result: true,
          };
        });
      }
    }));

    let remoteRevoked = false;
    if (capturedAccountId) {
      remoteRevoked = await revokeConnectedAccountBestEffort(capturedAccountId, { signal });
      if (!remoteRevoked) {
        console.warn("[ComposioGmail] Remote connected account revocation failed (best-effort):", {
          ownerHash: sha256(ownerId).slice(0, 12),
          revokeFailed: true,
          tombstone,
        });
      }
    }
    if (capturedSessionId) {
      await deleteComposioSessionBestEffort(capturedSessionId, { signal });
    }

    return {
      ok: true,
      status: "disconnected",
      connected: false,
      disconnected: true,
      remoteRevoked,
      cacheSyncPending,
    };
  }

  return {
    isConfigured,
    getStatus,
    isConnected,
    saveOAuthState,
    consumeOAuthState,
    createConnectLink,
    verifyAndConnect,
    getProfile,
    fetchEmails,
    getMessage,
    getThread,
    listThreads,
    listDrafts,
    listLabels,
    createDraft,
    sendEmail,
    replyToThread,
    async disconnect(ownerId, { signal = undefined } = {}) {
      return disconnectInternal(ownerId, { tombstone: false, signal });
    },
    async deleteAllByOwner(ownerId) {
      return disconnectInternal(ownerId, { tombstone: true });
    },
  };
}
