import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { TenantLockManager } from "../../repositories/tenant-lock.js";
import {
  LARGE_SOURCE_THRESHOLDS,
  isNoisePath,
  normalizeResponseHeaders,
  parseRetryAfterMs,
  summarizeTextProgressively,
  withRetry,
} from "./reader-utils.js";

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const FILE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export const OAUTH_STATE_TTL_SECONDS = 600;
export const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_AUTHORIZED_FILES = 100;
export const MAX_FILES_PER_ADD = 20;
export const DEFAULT_READ_CHARS = 16_000;
export const MAX_READ_CHARS = 24_000;
export const MAX_PROGRESSIVE_READ_CHARS = 2_000_000;
export const TOKEN_REFRESH_MARGIN_SECONDS = 120;

const PDF_WORKER_MAX_TIMEOUT_MS = 15_000;
const PDF_WORKER_MAX_WAITING = 6;
const REVOKE_TIMEOUT_MS = 10_000;
const ENVELOPE_CACHE_TTL_SECONDS = 60;
const META_CACHE_TTL_SECONDS = 45;
const CONTENT_CACHE_TTL_SECONDS = 600;
const CONTENT_CACHE_MAX_CHARS = 200_000;
const EPOCH_CACHE_TTL_SECONDS = 24 * 60 * 60;
const ADD_FILES_CONCURRENCY = 5;
const FOLDER_READ_CONCURRENCY = 4;
const MAX_FOLDER_READ_FILES = 100;
const MAX_FOLDER_CUMULATIVE_CHARS = 500_000;
const MAX_FOLDER_SKIPPED_ITEMS = 200;
const MAX_FOLDER_PAGES = 100;
const MAX_FOLDER_ITEMS = 10_000;
const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
const NONE_SENTINEL = "__HELMER_NONE__";

function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || Boolean(env.K_SERVICE);
}

const GOOGLE_OAUTH_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_OAUTH_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_DRIVE_API_ORIGIN = "https://www.googleapis.com/drive/v3";

export const ALLOWED_DRIVE_MIME_TYPES = Object.freeze({
  "application/vnd.google-apps.document": Object.freeze({
    kind: "export",
    exportMime: "text/plain",
    maxBytes: 5 * 1024 * 1024,
  }),
  "application/vnd.google-apps.spreadsheet": Object.freeze({
    kind: "export",
    exportMime: "text/csv",
    maxBytes: 5 * 1024 * 1024,
  }),
  "application/pdf": Object.freeze({
    kind: "pdf",
    maxBytes: 5 * 1024 * 1024,
  }),
  "text/plain": Object.freeze({
    kind: "text",
    maxBytes: 2 * 1024 * 1024,
  }),
  "text/csv": Object.freeze({
    kind: "text",
    maxBytes: 2 * 1024 * 1024,
  }),
  "text/markdown": Object.freeze({
    kind: "text",
    maxBytes: 2 * 1024 * 1024,
  }),
  "application/vnd.google-apps.folder": Object.freeze({
    kind: "folder",
    maxBytes: 0,
  }),
});

const REAUTH_OAUTH_ERRORS = new Set([
  "invalid_grant",
  "unauthorized_client",
  "invalid_token",
]);

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

function isTombstone(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && val._tombstone === true);
}

function deriveEncryptionKey(env = process.env) {
  const secret =
    env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY ||
    env.AUTH_SECRET ||
    env.SESSION_SECRET ||
    (isProductionRuntime(env) ? "" : "local-dev-google-drive-connector-key");
  if (!secret) {
    throw new Error("GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY, AUTH_SECRET, or SESSION_SECRET is required in production.");
  }
  return createHash("sha256").update(`helmer:google-drive-connector:v1:${secret}`).digest();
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

function validateRedirectUri(rawUri, env = process.env) {
  const clean = String(rawUri || "").trim();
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

function deriveAppId(clientId, explicitAppId) {
  const cleanExplicit = String(explicitAppId || "").trim();
  if (/^\d{1,25}$/.test(cleanExplicit)) return cleanExplicit;
  const prefix = String(clientId || "").trim().split("-")[0];
  return /^\d{1,25}$/.test(prefix) ? prefix : null;
}

function sanitizeControlChars(value, { preserveNewlines = true } = {}) {
  const str = String(value ?? "");
  if (preserveNewlines) {
    return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  }
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeFileName(rawName, fallback = "Untitled") {
  const clean = sanitizeControlChars(rawName, { preserveNewlines: false }).slice(0, 255);
  return clean || fallback;
}

function sanitizeAccountEmail(rawEmail) {
  const clean = sanitizeControlChars(rawEmail, { preserveNewlines: false }).slice(0, 254);
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return null;
  return clean;
}

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function buildTimedSignal(externalSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(Object.assign(new Error("Google Drive API timeout"), {
      code: "GOOGLE_DRIVE_TIMEOUT",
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

async function readBoundedBytes(response, maxBytes) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== "") {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw Object.assign(new Error("File exceeds maximum allowed size"), {
        code: "FILE_TOO_LARGE",
        status: 413,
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
          throw Object.assign(new Error("File exceeds maximum allowed size"), {
            code: "FILE_TOO_LARGE",
            status: 413,
          });
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks);
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  if (typeof response.arrayBuffer === "function") {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw Object.assign(new Error("File exceeds maximum allowed size"), {
        code: "FILE_TOO_LARGE",
        status: 413,
      });
    }
    return buf;
  }

  const text = typeof response.text === "function" ? await response.text() : "";
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength > maxBytes) {
    throw Object.assign(new Error("File exceeds maximum allowed size"), {
      code: "FILE_TOO_LARGE",
      status: 413,
    });
  }
  return buf;
}

export function generatePkcePair() {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

let pdfWorkerWaiting = 0;
let pdfWorkerQueue = Promise.resolve();

export async function extractTextFromPdfBuffer(
  buffer,
  {
    maxChars = DEFAULT_READ_CHARS,
    timeoutMs = PDF_WORKER_MAX_TIMEOUT_MS,
    maxInflatedBytes = 10 * 1024 * 1024,
    progressive = false,
    signal = undefined,
  } = {}
) {
  const pdfBytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const maxPdfBytes = ALLOWED_DRIVE_MIME_TYPES["application/pdf"].maxBytes;
  if (pdfBytes.length > maxPdfBytes) {
    throw Object.assign(new Error("File exceeds maximum allowed size"), {
      code: "FILE_TOO_LARGE",
      status: 413,
    });
  }
  if (pdfBytes.length < 5 || pdfBytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw Object.assign(new Error("Unsupported or invalid PDF file"), {
      code: "UNSUPPORTED_FILE_TYPE",
      status: 415,
    });
  }

  const maxAllowedChars = progressive ? MAX_PROGRESSIVE_READ_CHARS : MAX_READ_CHARS;
  const safeMaxChars = clampInt(maxChars, progressive ? MAX_PROGRESSIVE_READ_CHARS : DEFAULT_READ_CHARS, 200, maxAllowedChars);
  const safeTimeoutMs = clampInt(timeoutMs, PDF_WORKER_MAX_TIMEOUT_MS, 50, PDF_WORKER_MAX_TIMEOUT_MS);

  if (pdfWorkerWaiting >= PDF_WORKER_MAX_WAITING) {
    throw Object.assign(new Error("PDF processing queue full"), {
      code: "EXECUTION_BUSY",
      status: 429,
    });
  }

  pdfWorkerWaiting += 1;
  const deadline = Date.now() + safeTimeoutMs;
  const operation = pdfWorkerQueue.then(() => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error("PDF processing cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return reject(Object.assign(new Error("PDF processing timed out"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 }));
    }

    const worker = new Worker(new URL("./drive-pdf-worker.js", import.meta.url), {
      workerData: {
        bytes: pdfBytes,
        maxChars: safeMaxChars,
        maxInflatedBytes,
        progressive: Boolean(progressive),
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 32,
        codeRangeSizeMb: 24,
        stackSizeMb: 4,
      },
    });

    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      if (err) reject(err);
      else resolve(value);
    };

    const onAbort = () => {
      finish(signal.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error("PDF processing cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
    };

    const timer = setTimeout(() => {
      finish(Object.assign(new Error("PDF processing timed out"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 }));
    }, remaining);
    timer.unref?.();

    signal?.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (msg) => {
      if (msg?.error) {
        const code = typeof msg.error.code === "string" ? msg.error.code : "UNSUPPORTED_FILE_TYPE";
        const status = Number.isInteger(Number(msg.error.status)) ? Number(msg.error.status) : 415;
        finish(Object.assign(new Error(msg.error.message || "PDF extraction failed"), { code, status }));
        return;
      }
      finish(null, msg?.result);
    });
    worker.once("error", () => {
      finish(Object.assign(new Error("PDF extraction failed"), { code: "UNSUPPORTED_FILE_TYPE", status: 415 }));
    });
    worker.once("exit", (code) => {
      if (!settled) {
        finish(Object.assign(new Error(code === 0 ? "PDF worker exited early" : "PDF worker crashed"), {
          code: "UNSUPPORTED_FILE_TYPE",
          status: 415,
        }));
      }
    });
  }));
  pdfWorkerQueue = operation.catch(() => {});
  return operation.finally(() => {
    pdfWorkerWaiting -= 1;
  });
}

export function createGoogleDriveConnector({
  buildJobStore = null,
  redis = null,
  authStore = null,
  env = process.env,
  fetchFn = globalThis.fetch,
  encryptionKey = null,
  lockDir = null,
  retryOptions = null,
} = {}) {
  const resolvedRetryOptions = {
    maxRetries: Number.isFinite(Number(retryOptions?.maxRetries)) ? Math.max(0, Math.trunc(Number(retryOptions.maxRetries))) : 3,
    baseDelayMs: Number.isFinite(Number(retryOptions?.baseDelayMs)) ? Math.max(0, Number(retryOptions.baseDelayMs)) : 250,
    maxDelayMs: Number.isFinite(Number(retryOptions?.maxDelayMs)) ? Math.max(0, Number(retryOptions.maxDelayMs)) : 4000,
  };
  const clientId = String(env.GOOGLE_DRIVE_CLIENT_ID || "").trim();
  const clientSecret = String(env.GOOGLE_DRIVE_CLIENT_SECRET || "").trim();
  const redirectUri = validateRedirectUri(env.GOOGLE_DRIVE_REDIRECT_URI, env);
  const pickerApiKey = String(env.GOOGLE_PICKER_API_KEY || "").trim();
  const derivedAppId = deriveAppId(clientId, env.GOOGLE_DRIVE_APP_ID);
  const resolvedKey = encryptionKey || deriveEncryptionKey(env);

  const lockManager = new TenantLockManager(
    lockDir || buildJobStore?.directory || path.join(os.tmpdir(), "helmer-gdrive-connector-locks")
  );
  const ownerQueues = new Map();
  const memoryRecords = new Map(); // Used ONLY when no persistent store (buildJobStore or redis) is configured
  const recentDisconnects = new Map(); // ownerId -> expiresAt (skip stale Redis reads after cacheSyncPending)
  const isRecentDisconnect = (ownerId) => {
    const exp = recentDisconnects.get(ownerId);
    if (!exp) return false;
    if (exp <= Date.now()) {
      recentDisconnects.delete(ownerId);
      return false;
    }
    return true;
  };
  const memoryAccessTokenCache = new Map(); // non-production / no-Redis fallback only (never written to disk)
  const inFlightRefreshes = new Map(); // ownerId -> Promise<{ accessToken, expiresIn }>
  const deletedOwners = new Set();

  const hasPersistentStore = () => Boolean(buildJobStore || (redis && typeof redis.get === "function"));
  const storeKey = (ownerId) => `google-drive-connectors/${sha256(ownerId)}`;
  const redisRecordKey = (ownerId) => `helmer:gdrive-connector:v1:${sha256(ownerId)}`;
  const redisAccessTokenKey = (ownerId) => `helmer:gdrive:access-token:v1:${sha256(ownerId)}`;
  const redisOAuthStateKey = (state) => `helmer:gdrive:oauth-state:v1:${sha256(state)}`;
  const redisEpochKey = (ownerId) => `helmer:gdrive:cache-epoch:v1:${sha256(ownerId)}`;
  const redisMetaKey = (ownerId, fileId, epoch = "0") =>
    epoch && epoch !== "0"
      ? `helmer:gdrive:meta:v1:${sha256(`${ownerId}:${fileId}:${epoch}`)}`
      : `helmer:gdrive:meta:v1:${sha256(`${ownerId}:${fileId}`)}`;
  const redisContentKey = (ownerId, fileId, modifiedTime, epoch = "0") =>
    epoch && epoch !== "0"
      ? `helmer:gdrive:content:v1:${sha256(`${ownerId}:${fileId}:${modifiedTime}:${epoch}`)}`
      : `helmer:gdrive:content:v1:${sha256(`${ownerId}:${fileId}:${modifiedTime}`)}`;

  async function getCacheEpoch(ownerId) {
    if (!ownerId || !redis?.isReady || typeof redis.get !== "function") return "0";
    try {
      const raw = await redis.get(redisEpochKey(ownerId));
      return typeof raw === "string" && raw ? raw : "0";
    } catch {
      return "0";
    }
  }

  async function bumpCacheEpoch(ownerId, { throwOnError = false } = {}) {
    if (!ownerId) return "0";
    if (!redis || typeof redis.set !== "function") return "0";
    if (!redis.isReady) {
      if (throwOnError) {
        throw Object.assign(new Error("Redis unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
      }
      return "0";
    }
    const nextEpoch = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
    try {
      await redis.set(redisEpochKey(ownerId), nextEpoch, { EX: EPOCH_CACHE_TTL_SECONDS });
      return nextEpoch;
    } catch (err) {
      if (throwOnError) {
        throw Object.assign(new Error("Redis unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503, cause: err });
      }
      return "0";
    }
  }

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
    return Boolean(clientId && clientSecret && redirectUri);
  }

  function isPickerConfigured() {
    return Boolean(isConfigured() && pickerApiKey);
  }

  function assertConfigured() {
    if (!isConfigured()) {
      throw Object.assign(new Error("Google Drive connector is not configured"), {
        code: "GOOGLE_DRIVE_NOT_CONFIGURED",
        status: 503,
      });
    }
  }

  function assertPickerConfigured() {
    if (!isPickerConfigured()) {
      throw Object.assign(new Error("Google Picker is not configured"), {
        code: "GOOGLE_DRIVE_NOT_CONFIGURED",
        status: 503,
      });
    }
  }

  async function saveOAuthState({ state, userId, codeVerifier, sessionId = null, authVersion = 1, returnToChat = false }) {
    if (!state || !userId || !codeVerifier) {
      throw Object.assign(new Error("Invalid OAuth state parameters"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const payload = {
      purpose: "google-drive-connector-state",
      userId,
      codeVerifier,
      sessionId: sessionId || null,
      authVersion: Number(authVersion) || 1,
      returnToChat: Boolean(returnToChat),
    };
    if (redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisOAuthStateKey(state), JSON.stringify(payload), { EX: OAUTH_STATE_TTL_SECONDS });
      return;
    }
    if (authStore?.createResetToken) {
      await authStore.createResetToken(`gdrive-oauth:${sha256(state)}`, userId, OAUTH_STATE_TTL_SECONDS, payload);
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
      const record = await authStore.consumeResetToken(`gdrive-oauth:${sha256(state)}`);
      return record && typeof record === "object" ? record : null;
    }
    return null;
  }

  function getAuthorizeUrl({ state, codeChallenge }) {
    assertConfigured();
    const url = new URL(GOOGLE_OAUTH_AUTHORIZE_URL);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GOOGLE_DRIVE_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", String(state));
    url.searchParams.set("code_challenge", String(codeChallenge));
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async function cacheAccessToken(ownerId, accessToken, expiresInSeconds) {
    const ttlSeconds = Math.max(30, clampInt(expiresInSeconds, 3600, 60, 86_400) - TOKEN_REFRESH_MARGIN_SECONDS);
    const expiresAt = Date.now() + ttlSeconds * 1000;
    const encrypted = encryptPayload({ accessToken, expiresAt }, `access-token:${ownerId}`, resolvedKey);
    if (redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisAccessTokenKey(ownerId), encrypted, { EX: ttlSeconds }).catch(() => {});
      memoryAccessTokenCache.delete(ownerId);
      return;
    }
    if (!isProductionRuntime(env)) {
      memoryAccessTokenCache.set(ownerId, { encrypted, expiresAt });
    }
  }

  async function readCachedAccessToken(ownerId) {
    let encrypted = null;
    if (redis?.isReady && typeof redis.get === "function") {
      encrypted = await redis.get(redisAccessTokenKey(ownerId)).catch(() => null);
    } else if (!isProductionRuntime(env)) {
      const mem = memoryAccessTokenCache.get(ownerId);
      if (mem && mem.expiresAt > Date.now()) encrypted = mem.encrypted;
      else if (mem) memoryAccessTokenCache.delete(ownerId);
    }
    if (!encrypted) return null;
    try {
      const decoded = decryptPayload(encrypted, `access-token:${ownerId}`, resolvedKey);
      if (!decoded || typeof decoded.accessToken !== "string" || !decoded.accessToken) return null;
      if (Number.isFinite(decoded.expiresAt) && decoded.expiresAt <= Date.now()) return null;
      return {
        accessToken: decoded.accessToken,
        expiresIn: Math.max(1, Math.floor((decoded.expiresAt - Date.now()) / 1000)),
      };
    } catch {
      return null;
    }
  }

  async function deleteCachedAccessToken(ownerId) {
    memoryAccessTokenCache.delete(ownerId);
    if (redis?.isReady && typeof redis.del === "function") {
      await redis.del(redisAccessTokenKey(ownerId)).catch(() => {});
    }
  }

  async function deleteCachedAccessTokenIfMatches(ownerId, staleToken) {
    if (!staleToken) {
      await deleteCachedAccessToken(ownerId);
      return;
    }
    const cached = await readCachedAccessToken(ownerId);
    if (!cached) return;
    if (cached.accessToken === staleToken) {
      await deleteCachedAccessToken(ownerId);
    }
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
      if (typeof redis.del === "function") {
        await redis.del(redisAccessTokenKey(ownerId)).catch(() => {});
      }
      synced = true;
    } catch {
      if (typeof redis.del === "function") {
        try {
          await redis.del(redisRecordKey(ownerId));
          await redis.del(redisAccessTokenKey(ownerId)).catch(() => {});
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
    if (!ownerId || typeof ownerId !== "string" || deletedOwners.has(ownerId)) return null;

    // 1. Authoritative durable store check first when available (P1-4 multi-replica disconnect sync)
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
                const raw = await redis.get(redisRecordKey(ownerId));
                if (raw && raw !== NONE_SENTINEL) {
                  const parsed = JSON.parse(raw);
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

    // 2. Redis lookup (when no durable store is configured, or key never existed in this durable store instance)
    if (!isRecentDisconnect(ownerId) && redis?.isReady && typeof redis.get === "function") {
      try {
        const raw = await redis.get(redisRecordKey(ownerId));
        if (raw === NONE_SENTINEL) return null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && !isTombstone(parsed) && !isDisconnectedMarker(parsed) && parsed.ownerId === ownerId && typeof parsed.encrypted === "string") {
            return parsed;
          }
        }
      } catch {}
    }

    // 3. In-memory fallback ONLY when no persistent store (buildJobStore or redis) exists
    if (!hasPersistentStore()) {
      const mem = memoryRecords.get(ownerId);
      if (mem && !isDisconnectedMarker(mem) && mem.ownerId === ownerId && typeof mem.encrypted === "string") {
        return mem;
      }
    }
    return null;
  }

  function normalizeAuthorizedFileEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const fileId = String(raw.fileId || "").trim();
    const mimeType = String(raw.mimeType || "").trim();
    if (!FILE_ID_RE.test(fileId) || !Object.hasOwn(ALLOWED_DRIVE_MIME_TYPES, mimeType)) return null;
    const name = sanitizeFileName(raw.name || "Untitled");
    const sizeBytes = Number.isFinite(Number(raw.sizeBytes)) && Number(raw.sizeBytes) >= 0 ? Math.trunc(Number(raw.sizeBytes)) : null;
    const addedAt = typeof raw.addedAt === "string" ? raw.addedAt : null;
    const modifiedTime = typeof raw.modifiedTime === "string" ? raw.modifiedTime : null;
    return { fileId, name, mimeType, sizeBytes, addedAt, modifiedTime };
  }

  function decryptEnvelopeRecord(envelope, ownerId) {
    if (!envelope || isTombstone(envelope) || envelope.ownerId !== ownerId || typeof envelope.encrypted !== "string") {
      return null;
    }
    try {
      const data = decryptPayload(envelope.encrypted, ownerId, resolvedKey);
      if (!data || typeof data !== "object") return null;
      const status = envelope.status === "needs_reauth" ? "needs_reauth" : "connected";
      const files = Array.isArray(data.files)
        ? data.files.map(normalizeAuthorizedFileEntry).filter(Boolean).slice(0, MAX_AUTHORIZED_FILES)
        : [];
      return {
        status,
        connectionVersion: typeof envelope.connectionVersion === "string" && envelope.connectionVersion ? envelope.connectionVersion : null,
        refreshToken: typeof data.refreshToken === "string" && data.refreshToken ? data.refreshToken : null,
        accountEmail: sanitizeAccountEmail(data.accountEmail),
        scope: typeof data.scope === "string" ? data.scope : GOOGLE_DRIVE_SCOPE,
        connectedAt: typeof envelope.connectedAt === "string" ? envelope.connectedAt : null,
        files,
      };
    } catch {
      return null;
    }
  }

  async function readDecryptedRecord(ownerId) {
    const envelope = await readStoredEnvelope(ownerId);
    return decryptEnvelopeRecord(envelope, ownerId);
  }

  function buildEnvelope(ownerId, { status, refreshToken, accountEmail, scope, connectedAt, files, connectionVersion = null }) {
    const safeFiles = Array.isArray(files)
      ? files.map(normalizeAuthorizedFileEntry).filter(Boolean).slice(0, MAX_AUTHORIZED_FILES)
      : [];
    const safePayload = {
      refreshToken: status === "needs_reauth" ? null : (refreshToken || null),
      accountEmail: sanitizeAccountEmail(accountEmail),
      scope: scope || GOOGLE_DRIVE_SCOPE,
      files: safeFiles,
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
    await deleteCachedAccessToken(ownerId);
    await bumpCacheEpoch(ownerId, { throwOnError: false });
    const lockKey = sha256(`gdrive-conn:${ownerId}`);
    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      await mutateRecord(ownerId, (current) => {
        if (isTombstone(current) || isDisconnectedMarker(current) || !current) {
          return { skip: true, result: false };
        }
        const decrypted = decryptEnvelopeRecord(current, ownerId);
        if (!decrypted) return { skip: true, result: false };
        const envelope = buildEnvelope(ownerId, {
          status: "needs_reauth",
          refreshToken: null,
          accountEmail: decrypted.accountEmail,
          scope: decrypted.scope,
          connectedAt: decrypted.connectedAt,
          files: decrypted.files,
          connectionVersion: decrypted.connectionVersion,
        });
        return { value: envelope, result: true };
      });
    }));
  }

  async function callTokenEndpoint(formParams, { signal = undefined } = {}) {
    const { signal: timedSignal, cleanup } = buildTimedSignal(signal);
    try {
      const response = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams(formParams).toString(),
        redirect: "error",
        signal: timedSignal,
      });
      const text = await response.text();
      let data = null;
      if (text) {
        try { data = JSON.parse(text); } catch { data = null; }
      }
      return { ok: response.ok, status: response.status, data };
    } catch (err) {
      if (signal?.aborted) {
        if (signal.reason instanceof Error) throw signal.reason;
        throw err;
      }
      if (timedSignal.aborted || err?.code === "GOOGLE_DRIVE_TIMEOUT") {
        throw Object.assign(new Error("Google OAuth timeout"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 });
      }
      if (err?.code === "AGENT_CANCELLED" || err?.code === "ACCOUNT_DELETED") {
        throw err;
      }
      if (err?.name === "AbortError") {
        throw Object.assign(new Error("Google OAuth timeout"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 });
      }
      throw Object.assign(new Error("Google OAuth unavailable"), { code: "GOOGLE_DRIVE_API_ERROR", status: 502 });
    } finally {
      cleanup();
    }
  }

  async function fetchAccountEmailWithToken(accessToken, { signal = undefined } = {}) {
    const { signal: timedSignal, cleanup } = buildTimedSignal(signal);
    try {
      const response = await fetchFn(`${GOOGLE_DRIVE_API_ORIGIN}/about?fields=user(emailAddress,displayName)`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        redirect: "error",
        signal: timedSignal,
      });
      if (!response.ok) return null;
      const bytes = await readBoundedBytes(response, 64 * 1024);
      const data = JSON.parse(bytes.toString("utf8"));
      return sanitizeAccountEmail(data?.user?.emailAddress);
    } catch {
      return null;
    } finally {
      cleanup();
    }
  }

  async function exchangeCodeAndConnect({ ownerId, code, codeVerifier, signal = undefined }) {
    assertConfigured();
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const cleanCode = String(code || "").trim();
    const cleanVerifier = String(codeVerifier || "").trim();
    if (!cleanCode || cleanCode.length > 1024 || !cleanVerifier || cleanVerifier.length < 43 || cleanVerifier.length > 128) {
      throw Object.assign(new Error("Invalid OAuth authorization code"), { code: "GOOGLE_DRIVE_OAUTH_FAILED", status: 400 });
    }

    const tokenRes = await callTokenEndpoint({
      grant_type: "authorization_code",
      code: cleanCode,
      code_verifier: cleanVerifier,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
    }, { signal });

    if (!tokenRes.ok || typeof tokenRes.data?.access_token !== "string" || !tokenRes.data.access_token) {
      throw Object.assign(new Error("Google OAuth token exchange failed"), {
        code: "GOOGLE_DRIVE_OAUTH_FAILED",
        status: 403,
        oauthError: typeof tokenRes.data?.error === "string" ? tokenRes.data.error.slice(0, 80) : null,
        httpStatus: tokenRes.status,
      });
    }

    const grantedScope = String(tokenRes.data.scope || "");
    const grantedScopes = grantedScope.split(/\s+/).filter(Boolean);
    if (grantedScopes.length !== 1 || grantedScopes[0] !== GOOGLE_DRIVE_SCOPE) {
      throw Object.assign(new Error("Exact drive.file scope is required"), {
        code: "GOOGLE_DRIVE_SCOPE_MISSING",
        status: 403,
      });
    }

    const accessToken = tokenRes.data.access_token;
    const expiresIn = clampInt(tokenRes.data.expires_in, 3600, 60, 86_400);
    const incomingRefreshToken = typeof tokenRes.data.refresh_token === "string" && tokenRes.data.refresh_token.trim()
      ? tokenRes.data.refresh_token.trim()
      : null;

    const accountEmail = await fetchAccountEmailWithToken(accessToken, { signal });
    if (deletedOwners.has(ownerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }

    const lockKey = sha256(`gdrive-conn:${ownerId}`);
    const { result: connectResult } = await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, () =>
      mutateRecord(ownerId, (current) => {
        if (isTombstone(current)) {
          return {
            error: Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 }),
          };
        }
        const existing = decryptEnvelopeRecord(current, ownerId);
        const sameAccount = Boolean(
          existing &&
          existing.accountEmail &&
          accountEmail &&
          existing.accountEmail.toLowerCase() === accountEmail.toLowerCase()
        );
        const finalRefreshToken = incomingRefreshToken || (
          sameAccount && existing?.status === "connected" && existing?.refreshToken
            ? existing.refreshToken
            : null
        );
        if (!finalRefreshToken) {
          return {
            error: Object.assign(new Error("Offline refresh token missing"), {
              code: "GOOGLE_DRIVE_OAUTH_FAILED",
              status: 403,
            }),
          };
        }
        const nextFiles = sameAccount && Array.isArray(existing?.files) ? existing.files : [];
        const nowIso = new Date().toISOString();
        const envelope = buildEnvelope(ownerId, {
          status: "connected",
          refreshToken: finalRefreshToken,
          accountEmail,
          scope: GOOGLE_DRIVE_SCOPE,
          connectedAt: nowIso,
          files: nextFiles,
          connectionVersion: randomUUID(),
        });
        return {
          value: envelope,
          result: { connectedAt: nowIso, switchedAccount: Boolean(existing && !sameAccount) },
        };
      })
    ));

    if (connectResult.switchedAccount) {
      await bumpCacheEpoch(ownerId, { throwOnError: false });
    }
    recentDisconnects.delete(ownerId);
    await cacheAccessToken(ownerId, accessToken, expiresIn);
    return {
      configured: isConfigured(),
      pickerConfigured: isPickerConfigured(),
      status: "connected",
      connected: true,
      connectedAt: connectResult.connectedAt,
      accountEmail,
    };
  }

  async function getStatus(ownerId) {
    const configured = isConfigured();
    const pickerConfigured = isPickerConfigured();
    if (!ownerId) {
      return {
        configured,
        pickerConfigured,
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
        pickerConfigured,
        status: "disconnected",
        connected: false,
        connectedAt: null,
        accountEmail: null,
      };
    }
    const status = record.status === "needs_reauth"
      ? "needs_reauth"
      : (record.refreshToken ? "connected" : "needs_reauth");
    return {
      configured,
      pickerConfigured,
      status,
      connected: status === "connected",
      connectedAt: record.connectedAt || null,
      accountEmail: record.accountEmail || null,
    };
  }

  async function getAccessToken(ownerId, { forceRefresh = false, signal = undefined, existingRecord = null } = {}) {
    assertConfigured();
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const record = existingRecord || await readDecryptedRecord(ownerId);
    if (!record) {
      await deleteCachedAccessToken(ownerId);
      throw Object.assign(new Error("Google Drive connector is not connected"), {
        code: "GOOGLE_DRIVE_NOT_CONNECTED",
        status: 403,
      });
    }
    if (record.status === "needs_reauth" || !record.refreshToken) {
      await deleteCachedAccessToken(ownerId);
      throw Object.assign(new Error("Google Drive requires re-authorization"), {
        code: "GOOGLE_DRIVE_NEEDS_REAUTH",
        status: 403,
      });
    }

    if (!forceRefresh) {
      const cached = await readCachedAccessToken(ownerId);
      if (cached?.accessToken) {
        return cached;
      }
    }

    const inFlight = inFlightRefreshes.get(ownerId);
    if (inFlight) {
      if (!signal) return inFlight;
      return Promise.race([
        inFlight,
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            return reject(signal.reason instanceof Error
              ? signal.reason
              : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
          }
          signal.addEventListener("abort", () => {
            reject(signal.reason instanceof Error
              ? signal.reason
              : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
          }, { once: true });
        }),
      ]);
    }

    const refreshPromise = (async () => {
      const tokenRes = await callTokenEndpoint({
        grant_type: "refresh_token",
        refresh_token: record.refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      });

      if (!tokenRes.ok || typeof tokenRes.data?.access_token !== "string" || !tokenRes.data.access_token) {
        const oauthErr = String(tokenRes.data?.error || "").toLowerCase();
        if (REAUTH_OAUTH_ERRORS.has(oauthErr) || tokenRes.status === 401 || tokenRes.status === 400) {
          await markNeedsReauth(ownerId);
          throw Object.assign(new Error("Google Drive requires re-authorization"), {
            code: "GOOGLE_DRIVE_NEEDS_REAUTH",
            status: 403,
          });
        }
        throw Object.assign(new Error("Google Drive token refresh failed"), {
          code: "GOOGLE_DRIVE_API_ERROR",
          status: 502,
        });
      }

      const rotatedRefreshToken = typeof tokenRes.data.refresh_token === "string" && tokenRes.data.refresh_token.trim()
        ? tokenRes.data.refresh_token.trim()
        : null;
      if (rotatedRefreshToken && rotatedRefreshToken !== record.refreshToken) {
        const lockKey = sha256(`gdrive-conn:${ownerId}`);
        await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, () =>
          mutateRecord(ownerId, (current) => {
            if (isTombstone(current) || isDisconnectedMarker(current) || !current) return { skip: true, result: false };
            const latest = decryptEnvelopeRecord(current, ownerId);
            if (!latest || latest.status === "needs_reauth") return { skip: true, result: false };
            const envelope = buildEnvelope(ownerId, {
              status: latest.status,
              refreshToken: rotatedRefreshToken,
              accountEmail: latest.accountEmail,
              scope: latest.scope,
              connectedAt: latest.connectedAt,
              files: latest.files,
              connectionVersion: latest.connectionVersion,
            });
            return { value: envelope, result: true };
          })
        ));
      }

      const accessToken = tokenRes.data.access_token;
      const expiresIn = clampInt(tokenRes.data.expires_in, 3600, 60, 86_400);
      await cacheAccessToken(ownerId, accessToken, expiresIn);
      return { accessToken, expiresIn };
    })();

    inFlightRefreshes.set(ownerId, refreshPromise);
    try {
      if (!signal) return await refreshPromise;
      return await Promise.race([
        refreshPromise,
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            return reject(signal.reason instanceof Error
              ? signal.reason
              : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
          }
          signal.addEventListener("abort", () => {
            reject(signal.reason instanceof Error
              ? signal.reason
              : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 }));
          }, { once: true });
        }),
      ]);
    } finally {
      if (inFlightRefreshes.get(ownerId) === refreshPromise) {
        inFlightRefreshes.delete(ownerId);
      }
    }
  }

  async function getPickerToken(ownerId, { signal = undefined } = {}) {
    assertPickerConfigured();
    const { accessToken, expiresIn } = await getAccessToken(ownerId, { signal });
    return {
      accessToken,
      expiresIn,
      developerKey: pickerApiKey,
      clientId,
      appId: derivedAppId,
    };
  }

  async function driveFetch(ownerId, pathAndQuery, { signal = undefined, maxBytes = 5 * 1024 * 1024, existingRecord = null } = {}) {
    if (typeof pathAndQuery !== "string" || !pathAndQuery.startsWith("/")) {
      throw Object.assign(new Error("Invalid Google Drive API path"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const url = `${GOOGLE_DRIVE_API_ORIGIN}${pathAndQuery}`;

    const perform = async (forceRefresh) => {
      const { accessToken } = await getAccessToken(ownerId, { forceRefresh, signal, existingRecord });
      const { signal: timedSignal, cleanup } = buildTimedSignal(signal);
      try {
        const response = await fetchFn(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          redirect: "error",
          signal: timedSignal,
        });
        const headers = normalizeResponseHeaders(response.headers);
        if (response.status === 401) {
          try { await response.body?.cancel?.(); } catch {}
          return { unauthorized: true, usedToken: accessToken, status: 401, ok: false, bytes: null, headers };
        }
        if (!response.ok) {
          try { await response.body?.cancel?.(); } catch {}
          return { unauthorized: false, usedToken: accessToken, status: response.status, ok: false, bytes: null, headers };
        }
        const bytes = await readBoundedBytes(response, maxBytes);
        return { unauthorized: false, usedToken: accessToken, status: response.status, ok: true, bytes, headers };
      } catch (err) {
        if (err?.code === "FILE_TOO_LARGE") throw err;
        if (signal?.aborted) {
          if (signal.reason instanceof Error) throw signal.reason;
          throw err;
        }
        if (timedSignal.aborted || err?.code === "GOOGLE_DRIVE_TIMEOUT") {
          throw Object.assign(new Error("Google Drive API timeout"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 });
        }
        if (err?.code === "AGENT_CANCELLED" || err?.code === "ACCOUNT_DELETED") {
          throw err;
        }
        if (err?.name === "AbortError") {
          throw Object.assign(new Error("Google Drive API timeout"), { code: "GOOGLE_DRIVE_TIMEOUT", status: 504 });
        }
        throw Object.assign(new Error("Google Drive API unavailable"), { code: "GOOGLE_DRIVE_API_ERROR", status: 502 });
      } finally {
        cleanup();
      }
    };

    return withRetry(async () => {
      let result = await perform(false);
      if (result.unauthorized) {
        await deleteCachedAccessTokenIfMatches(ownerId, result.usedToken);
        result = await perform(true);
        if (result.unauthorized) {
          await markNeedsReauth(ownerId);
          throw Object.assign(new Error("Google Drive requires re-authorization"), {
            code: "GOOGLE_DRIVE_NEEDS_REAUTH",
            status: 403,
          });
        }
      }
      if (result.status === 429) {
        const retryAfterMs = parseRetryAfterMs(result.headers, { maxDelayMs: resolvedRetryOptions.maxDelayMs });
        throw Object.assign(new Error("Google Drive rate limit exceeded"), {
          code: "RATE_LIMITED",
          status: 429,
          headers: result.headers,
          ...(retryAfterMs !== null ? { retryAfterMs } : {}),
        });
      }
      if (result.status >= 500 && result.status <= 504) {
        throw Object.assign(new Error("Google Drive API unavailable"), {
          code: "GOOGLE_DRIVE_API_ERROR",
          status: result.status,
          headers: result.headers,
        });
      }
      return result;
    }, { signal, ...resolvedRetryOptions }).catch((err) => {
      if (err?.code === "RATE_LIMITED") {
        return { unauthorized: false, usedToken: null, status: 429, ok: false, bytes: null, headers: err.headers || {} };
      }
      if (err?.code === "GOOGLE_DRIVE_API_ERROR" && Number(err?.status) >= 500 && Number(err?.status) <= 504) {
        return { unauthorized: false, usedToken: null, status: Number(err.status), ok: false, bytes: null, headers: err.headers || {} };
      }
      throw err;
    });
  }

  async function fetchFileMetadata(ownerId, fileId, { signal = undefined, existingRecord = null, bypassCache = false, cacheEpoch = null } = {}) {
    const epoch = cacheEpoch !== null ? cacheEpoch : await getCacheEpoch(ownerId);
    if (!bypassCache && redis?.isReady && typeof redis.get === "function") {
      try {
        const encrypted = await redis.get(redisMetaKey(ownerId, fileId, epoch));
        if (encrypted) {
          const decoded = decryptPayload(encrypted, `gdrive-meta:${ownerId}:${fileId}`, resolvedKey);
          if (decoded && decoded.fileId === fileId) return decoded;
        }
      } catch {}
    }

    const query = "/files/" + encodeURIComponent(fileId) + "?fields=id,name,mimeType,size,trashed,modifiedTime&supportsAllDrives=true";
    const res = await driveFetch(ownerId, query, { signal, maxBytes: 128 * 1024, existingRecord });
    if (res.status === 403 || res.status === 404) {
      throw Object.assign(new Error("Access to Google Drive file denied"), {
        code: "GOOGLE_DRIVE_FILE_ACCESS_DENIED",
        status: 403,
      });
    }
    if (res.status === 429) {
      throw Object.assign(new Error("Google Drive rate limit exceeded"), { code: "RATE_LIMITED", status: 429 });
    }
    if (!res.ok || !res.bytes) {
      throw Object.assign(new Error("Failed to read Google Drive file metadata"), {
        code: "GOOGLE_DRIVE_API_ERROR",
        status: 502,
      });
    }
    let meta = null;
    try {
      meta = JSON.parse(res.bytes.toString("utf8"));
    } catch {
      meta = null;
    }
    if (!meta || meta.id !== fileId) {
      throw Object.assign(new Error("Access to Google Drive file denied"), {
        code: "GOOGLE_DRIVE_FILE_ACCESS_DENIED",
        status: 403,
      });
    }
    if (meta.trashed === true) {
      throw Object.assign(new Error("Trashed files cannot be authorized"), {
        code: "GOOGLE_DRIVE_FILE_ACCESS_DENIED",
        status: 403,
      });
    }
    if (!Object.hasOwn(ALLOWED_DRIVE_MIME_TYPES, meta.mimeType)) {
      throw Object.assign(new Error("Unsupported Google Drive file type"), {
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
      });
    }
    const spec = ALLOWED_DRIVE_MIME_TYPES[meta.mimeType];
    const parsedSize = meta.size !== undefined && meta.size !== null && meta.size !== "" ? Number(meta.size) : null;
    if (spec.kind !== "folder" && Number.isFinite(parsedSize) && parsedSize > spec.maxBytes) {
      throw Object.assign(new Error("File exceeds maximum allowed size"), {
        code: "FILE_TOO_LARGE",
        status: 413,
      });
    }
    const result = {
      fileId: meta.id,
      name: sanitizeFileName(meta.name || "Untitled"),
      mimeType: meta.mimeType,
      sizeBytes: Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.trunc(parsedSize) : null,
      modifiedTime: typeof meta.modifiedTime === "string" ? meta.modifiedTime : null,
    };
    if (redis?.isReady && typeof redis.set === "function" && (await getCacheEpoch(ownerId)) === epoch) {
      const encrypted = encryptPayload(result, `gdrive-meta:${ownerId}:${fileId}`, resolvedKey);
      await redis.set(redisMetaKey(ownerId, fileId, epoch), encrypted, { EX: META_CACHE_TTL_SECONDS }).catch(() => {});
    }
    return result;
  }

  async function addAuthorizedFiles(ownerId, rawFiles, { signal = undefined } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > MAX_FILES_PER_ADD) {
      throw Object.assign(new Error("Invalid files list"), { code: "VALIDATION_ERROR", status: 400 });
    }

    const candidates = [];
    const seenIds = new Set();
    for (const raw of rawFiles) {
      const fileId = String(raw?.fileId || "").trim();
      const clientMime = String(raw?.mimeType || "").trim();
      const clientName = sanitizeFileName(raw?.name || "", "");
      if (!FILE_ID_RE.test(fileId) || !clientName || !Object.hasOwn(ALLOWED_DRIVE_MIME_TYPES, clientMime)) {
        throw Object.assign(new Error("Invalid file entry"), { code: "VALIDATION_ERROR", status: 400 });
      }
      if (seenIds.has(fileId)) continue;
      seenIds.add(fileId);
      candidates.push(fileId);
    }

    // Read record and warm access token ONCE before bounded-parallel metadata checks.
    const existingRecord = await readDecryptedRecord(ownerId);
    if (!existingRecord) {
      throw Object.assign(new Error("Google Drive connector is not connected"), {
        code: "GOOGLE_DRIVE_NOT_CONNECTED",
        status: 403,
      });
    }
    if (existingRecord.status === "needs_reauth" || !existingRecord.refreshToken) {
      throw Object.assign(new Error("Google Drive requires re-authorization"), {
        code: "GOOGLE_DRIVE_NEEDS_REAUTH",
        status: 403,
      });
    }
    await getAccessToken(ownerId, { existingRecord, signal });

    // Bounded concurrency (5) preserving deterministic order.
    const verifiedEntries = new Array(candidates.length);
    for (let i = 0; i < candidates.length; i += ADD_FILES_CONCURRENCY) {
      const batch = candidates.slice(i, i + ADD_FILES_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (fileId) => {
          const authoritative = await fetchFileMetadata(ownerId, fileId, {
            signal,
            existingRecord,
            bypassCache: true,
          });
          return {
            ...authoritative,
            addedAt: new Date().toISOString(),
          };
        })
      );
      for (let j = 0; j < results.length; j += 1) {
        verifiedEntries[i + j] = results[j];
      }
    }

    const lockKey = sha256(`gdrive-conn:${ownerId}`);
    const { result } = await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, () =>
      mutateRecord(ownerId, (current) => {
        if (isTombstone(current) || !current) {
          return {
            error: Object.assign(new Error("Google Drive connector is not connected"), {
              code: "GOOGLE_DRIVE_NOT_CONNECTED",
              status: 403,
            }),
          };
        }
        const decrypted = decryptEnvelopeRecord(current, ownerId);
        if (!decrypted) {
          return {
            error: Object.assign(new Error("Google Drive connector is not connected"), {
              code: "GOOGLE_DRIVE_NOT_CONNECTED",
              status: 403,
            }),
          };
        }
        if (decrypted.status === "needs_reauth") {
          return {
            error: Object.assign(new Error("Google Drive requires re-authorization"), {
              code: "GOOGLE_DRIVE_NEEDS_REAUTH",
              status: 403,
            }),
          };
        }
        const byId = new Map(decrypted.files.map((f) => [f.fileId, f]));
        for (const entry of verifiedEntries) {
          byId.set(entry.fileId, entry);
        }
        const nextFiles = [...byId.values()].slice(-MAX_AUTHORIZED_FILES);
        const envelope = buildEnvelope(ownerId, {
          status: decrypted.status,
          refreshToken: decrypted.refreshToken,
          accountEmail: decrypted.accountEmail,
          scope: decrypted.scope,
          connectedAt: decrypted.connectedAt,
          files: nextFiles,
          connectionVersion: decrypted.connectionVersion,
        });
        return {
          value: envelope,
          result: {
            added: verifiedEntries,
            files: nextFiles,
          },
        };
      })
    ));
    return result;
  }

  async function listAuthorizedFiles(ownerId, { query = "", requireConnected = false } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const record = await readDecryptedRecord(ownerId);
    if (!record) {
      if (requireConnected) {
        throw Object.assign(new Error("Google Drive connector is not connected"), {
          code: "GOOGLE_DRIVE_NOT_CONNECTED",
          status: 403,
        });
      }
      return { count: 0, files: [] };
    }
    if (requireConnected && (record.status === "needs_reauth" || !record.refreshToken)) {
      throw Object.assign(new Error("Google Drive requires re-authorization"), {
        code: "GOOGLE_DRIVE_NEEDS_REAUTH",
        status: 403,
      });
    }
    const cleanQuery = String(query || "").trim().toLowerCase().slice(0, 120);
    const filtered = cleanQuery
      ? record.files.filter((f) => `${f.name} ${f.mimeType}`.toLowerCase().includes(cleanQuery))
      : record.files;
    return {
      count: filtered.length,
      files: filtered,
    };
  }

  async function removeAuthorizedFile(ownerId, fileId) {
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const cleanId = String(fileId || "").trim();
    if (!FILE_ID_RE.test(cleanId)) {
      throw Object.assign(new Error("Invalid file ID"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const lockKey = sha256(`gdrive-conn:${ownerId}`);
    const { result } = await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      const prevEpoch = await getCacheEpoch(ownerId);
      const outcome = await mutateRecord(ownerId, (current) => {
        if (isTombstone(current) || isDisconnectedMarker(current) || !current) {
          return { skip: true, result: { removed: false, fileId: cleanId, files: [] } };
        }
        const decrypted = decryptEnvelopeRecord(current, ownerId);
        if (!decrypted) {
          return { skip: true, result: { removed: false, fileId: cleanId, files: [] } };
        }
        const nextFiles = decrypted.files.filter((f) => f.fileId !== cleanId);
        const removed = nextFiles.length !== decrypted.files.length;
        if (!removed) {
          return { skip: true, result: { removed: false, fileId: cleanId, files: nextFiles } };
        }
        const envelope = buildEnvelope(ownerId, {
          status: decrypted.status,
          refreshToken: decrypted.refreshToken,
          accountEmail: decrypted.accountEmail,
          scope: decrypted.scope,
          connectedAt: decrypted.connectedAt,
          files: nextFiles,
          connectionVersion: decrypted.connectionVersion,
        });
        return {
          value: envelope,
          result: { removed: true, fileId: cleanId, files: nextFiles },
        };
      });
      if (outcome?.result?.removed && redis?.isReady) {
        if (typeof redis.del === "function") {
          await redis.del(redisMetaKey(ownerId, cleanId, prevEpoch)).catch(() => {});
          if (prevEpoch !== "0") {
            await redis.del(redisMetaKey(ownerId, cleanId, "0")).catch(() => {});
          }
        }
        await bumpCacheEpoch(ownerId, { throwOnError: false });
      }
      return outcome;
    }));
    return result;
  }

  async function readSingleDriveFile(ownerId, cleanId, meta, {
    record,
    epoch,
    maxChars = null,
    chunkIndex = null,
    signal = undefined,
    onLargeSource = null,
    enforceExplicitMaxChars = false,
  }) {
    const spec = ALLOWED_DRIVE_MIME_TYPES[meta.mimeType];
    if (!spec || spec.kind === "folder") {
      throw Object.assign(new Error("Unsupported Google Drive file type"), {
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
      });
    }
    const parsedChunkIndex = Number.isInteger(Number(chunkIndex)) && Number(chunkIndex) >= 1
      ? Math.trunc(Number(chunkIndex))
      : null;

    const contentCacheKey = meta.modifiedTime ? redisContentKey(ownerId, cleanId, meta.modifiedTime, epoch) : null;
    if (contentCacheKey && parsedChunkIndex === null && redis?.isReady && typeof redis.get === "function") {
      try {
        const encryptedContent = await redis.get(contentCacheKey);
        if (encryptedContent) {
          const cached = decryptPayload(encryptedContent, `gdrive-content:${ownerId}:${cleanId}`, resolvedKey);
          const isCappedCache = cached?.mode === "capped";
          if (cached && typeof cached.content === "string" && (enforceExplicitMaxChars || !isCappedCache)) {
            const totalChars = Number.isFinite(Number(cached.totalChars)) ? Number(cached.totalChars) : cached.content.length;
            const isLargeSource = Boolean(cached.isLargeSource) || totalChars >= LARGE_SOURCE_THRESHOLDS.DRIVE_SINGLE_FILE_CHARS;
            if (isLargeSource) {
              try { onLargeSource?.({ source: "google-drive", reason: "large_file", totalChars }); } catch {}
            }
            if (enforceExplicitMaxChars && Number.isFinite(Number(maxChars))) {
              const safeMaxChars = clampInt(maxChars, DEFAULT_READ_CHARS, 200, MAX_READ_CHARS);
              const truncated = Boolean(cached.truncated) || cached.content.length > safeMaxChars;
              return {
                fileId: meta.fileId,
                name: meta.name,
                mimeType: meta.mimeType,
                exportedAs: cached.exportedAs || meta.mimeType,
                sizeBytes: Number.isFinite(Number(cached.sizeBytes)) ? Number(cached.sizeBytes) : 0,
                chunked: Boolean(cached.chunked),
                totalChunks: Number.isFinite(Number(cached.totalChunks)) ? Number(cached.totalChunks) : 1,
                chunksRead: Number.isFinite(Number(cached.chunksRead)) ? Number(cached.chunksRead) : 1,
                totalChars,
                isLargeSource,
                truncated,
                untrustedExternalData: true,
                content: cached.content.length > safeMaxChars ? cached.content.slice(0, safeMaxChars) : cached.content,
              };
            }
            return {
              fileId: meta.fileId,
              name: meta.name,
              mimeType: meta.mimeType,
              exportedAs: cached.exportedAs || meta.mimeType,
              sizeBytes: Number.isFinite(Number(cached.sizeBytes)) ? Number(cached.sizeBytes) : 0,
              chunked: Boolean(cached.chunked),
              totalChunks: Number.isFinite(Number(cached.totalChunks)) ? Number(cached.totalChunks) : 1,
              chunksRead: Number.isFinite(Number(cached.chunksRead)) ? Number(cached.chunksRead) : 1,
              totalChars,
              isLargeSource,
              truncated: Boolean(cached.truncated),
              untrustedExternalData: true,
              content: cached.content,
            };
          }
        }
      } catch {}
    }

    let apiPath;
    let exportedAs = meta.mimeType;
    if (spec.kind === "export") {
      apiPath = `/files/${encodeURIComponent(cleanId)}/export?mimeType=${encodeURIComponent(spec.exportMime)}`;
      exportedAs = spec.exportMime;
    } else {
      apiPath = `/files/${encodeURIComponent(cleanId)}?alt=media&supportsAllDrives=true`;
    }

    const res = await driveFetch(ownerId, apiPath, { signal, maxBytes: spec.maxBytes, existingRecord: null });
    if (res.status === 403 || res.status === 404) {
      throw Object.assign(new Error("Access to Google Drive file denied"), {
        code: "GOOGLE_DRIVE_FILE_ACCESS_DENIED",
        status: 403,
      });
    }
    if (res.status === 429) {
      throw Object.assign(new Error("Google Drive rate limit exceeded"), { code: "RATE_LIMITED", status: 429 });
    }
    if (!res.ok || !res.bytes) {
      throw Object.assign(new Error("Failed to read Google Drive file content"), {
        code: "GOOGLE_DRIVE_API_ERROR",
        status: 502,
      });
    }

    let fullText = "";
    let pdfTruncated = false;
    let pageCount = null;
    if (spec.kind === "pdf") {
      const extracted = await extractTextFromPdfBuffer(res.bytes, {
        maxChars: MAX_PROGRESSIVE_READ_CHARS,
        progressive: true,
        signal,
      });
      fullText = extracted.text;
      pdfTruncated = Boolean(extracted.truncated);
      pageCount = Number.isFinite(Number(extracted.pageCount)) ? Number(extracted.pageCount) : null;
      exportedAs = "text/plain";
      if (pageCount !== null && pageCount > LARGE_SOURCE_THRESHOLDS.DRIVE_PDF_PAGES) {
        try { onLargeSource?.({ source: "google-drive", reason: "large_pdf", pageCount }); } catch {}
      }
    } else {
      if (res.bytes.includes(0)) {
        throw Object.assign(new Error("Binary file cannot be read as text"), {
          code: "UNSUPPORTED_FILE_TYPE",
          status: 415,
        });
      }
      fullText = sanitizeControlChars(res.bytes.toString("utf8"), { preserveNewlines: true });
    }

    const isLargeSource = Boolean(
      fullText.length >= LARGE_SOURCE_THRESHOLDS.DRIVE_SINGLE_FILE_CHARS ||
      (pageCount !== null && pageCount > LARGE_SOURCE_THRESHOLDS.DRIVE_PDF_PAGES)
    );
    if (isLargeSource) {
      try { onLargeSource?.({ source: "google-drive", reason: pageCount && pageCount > LARGE_SOURCE_THRESHOLDS.DRIVE_PDF_PAGES ? "large_pdf" : "large_file", totalChars: fullText.length }); } catch {}
    }

    if (enforceExplicitMaxChars && parsedChunkIndex === null) {
      const safeMaxChars = clampInt(maxChars, DEFAULT_READ_CHARS, 200, MAX_READ_CHARS);
      const truncated = pdfTruncated || fullText.length > safeMaxChars;
      const content = truncated ? fullText.slice(0, safeMaxChars) : fullText;
      if (contentCacheKey && content.length <= CONTENT_CACHE_MAX_CHARS && redis?.isReady && typeof redis.set === "function" && (await getCacheEpoch(ownerId)) === epoch) {
        let keepExistingProgressive = false;
        if (typeof redis.get === "function") {
          try {
            const existingRaw = await redis.get(contentCacheKey);
            if (existingRaw) {
              const existingParsed = decryptPayload(existingRaw, `gdrive-content:${ownerId}:${cleanId}`, resolvedKey);
              if (existingParsed && existingParsed.mode === "progressive") {
                keepExistingProgressive = true;
              }
            }
          } catch {}
        }
        if (!keepExistingProgressive) {
          const encryptedContent = encryptPayload(
            {
              mode: "capped",
              content,
              truncated,
              exportedAs,
              sizeBytes: res.bytes.byteLength,
              chunked: false,
              totalChunks: 1,
              chunksRead: 1,
              totalChars: fullText.length,
              isLargeSource,
            },
            `gdrive-content:${ownerId}:${cleanId}`,
            resolvedKey
          );
          await redis.set(contentCacheKey, encryptedContent, { EX: CONTENT_CACHE_TTL_SECONDS }).catch(() => {});
        }
      }
      return {
        fileId: meta.fileId,
        name: meta.name,
        mimeType: meta.mimeType,
        exportedAs,
        sizeBytes: res.bytes.byteLength,
        chunked: false,
        totalChunks: 1,
        chunksRead: 1,
        totalChars: fullText.length,
        ...(pageCount !== null ? { pageCount } : {}),
        isLargeSource,
        truncated,
        untrustedExternalData: true,
        content,
      };
    }

    const progressive = summarizeTextProgressively(fullText, {
      chunkChars: 12_000,
      singleChunkMaxChars: DEFAULT_READ_CHARS,
      maxOutputChars: 18_000,
      chunkIndex: parsedChunkIndex,
    });

    if (contentCacheKey && parsedChunkIndex === null && progressive.content.length <= CONTENT_CACHE_MAX_CHARS && redis?.isReady && typeof redis.set === "function" && (await getCacheEpoch(ownerId)) === epoch) {
      const encryptedContent = encryptPayload(
        {
          mode: "progressive",
          content: progressive.content,
          truncated: pdfTruncated,
          exportedAs,
          sizeBytes: res.bytes.byteLength,
          chunked: progressive.chunked,
          totalChunks: progressive.totalChunks,
          chunksRead: progressive.chunksRead,
          totalChars: progressive.totalChars,
          isLargeSource,
        },
        `gdrive-content:${ownerId}:${cleanId}`,
        resolvedKey
      );
      await redis.set(contentCacheKey, encryptedContent, { EX: CONTENT_CACHE_TTL_SECONDS }).catch(() => {});
    }

    return {
      fileId: meta.fileId,
      name: meta.name,
      mimeType: meta.mimeType,
      exportedAs,
      sizeBytes: res.bytes.byteLength,
      chunked: progressive.chunked,
      ...(progressive.chunkIndex !== undefined ? { chunkIndex: progressive.chunkIndex } : {}),
      totalChunks: progressive.totalChunks,
      chunksRead: progressive.chunksRead,
      totalChars: progressive.totalChars,
      ...(pageCount !== null ? { pageCount } : {}),
      isLargeSource,
      truncated: pdfTruncated,
      untrustedExternalData: true,
      content: progressive.content,
    };
  }

  async function listFolderFiles(ownerId, folderId, {
    recursive = true,
    includeNoise = false,
    signal = undefined,
    onLargeSource = null,
  } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const cleanId = String(folderId || "").trim();
    if (!FILE_ID_RE.test(cleanId)) {
      throw Object.assign(new Error("Invalid folder ID"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const record = await readDecryptedRecord(ownerId);
    if (!record) {
      throw Object.assign(new Error("Google Drive connector is not connected"), {
        code: "GOOGLE_DRIVE_NOT_CONNECTED",
        status: 403,
      });
    }
    if (record.status === "needs_reauth" || !record.refreshToken) {
      throw Object.assign(new Error("Google Drive requires re-authorization"), {
        code: "GOOGLE_DRIVE_NEEDS_REAUTH",
        status: 403,
      });
    }
    // Strict IDOR defense BEFORE any outbound Google API call
    if (!record.files.some((f) => f.fileId === cleanId)) {
      throw Object.assign(new Error("Folder is not authorized by this user"), {
        code: "GOOGLE_DRIVE_FILE_NOT_AUTHORIZED",
        status: 403,
      });
    }

    const queue = [{ id: cleanId, pathPrefix: "" }];
    const visitedFolders = new Set([cleanId]);
    const files = [];
    const skippedItems = [];
    let pagesFetched = 0;
    let totalBytes = 0;
    let skippedNoiseCount = 0;
    let notifiedLarge = false;
    const emitLarge = (reason) => {
      if (notifiedLarge) return;
      notifiedLarge = true;
      try {
        onLargeSource?.({
          source: "google-drive",
          reason,
          fileCount: files.length,
          pagesFetched,
          totalBytes,
        });
      } catch {}
    };

    while (queue.length > 0 && pagesFetched < MAX_FOLDER_PAGES && files.length < MAX_FOLDER_ITEMS) {
      const currentFolder = queue.shift();
      let pageToken = null;
      const seenPageTokens = new Set();
      do {
        pagesFetched += 1;
        if (pagesFetched >= LARGE_SOURCE_THRESHOLDS.DRIVE_PAGINATION_PAGES) {
          emitLarge("large_pagination");
        }
        const safeParent = currentFolder.id.replace(/['\\]/g, "");
        const q = `'${safeParent}' in parents and trashed = false`;
        const params = new URLSearchParams({
          q,
          pageSize: "100",
          fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,trashed)",
          supportsAllDrives: "true",
          includeItemsFromAllDrives: "true",
        });
        if (pageToken) params.set("pageToken", pageToken);

        let res;
        try {
          // Re-check live connection state on every pagination call so mid-run disconnect stops immediately.
          const freshRecord = await readDecryptedRecord(ownerId);
          if (!freshRecord) {
            throw Object.assign(new Error("Google Drive connector is not connected"), {
              code: "GOOGLE_DRIVE_NOT_CONNECTED",
              status: 403,
            });
          }
          if (freshRecord.status === "needs_reauth" || !freshRecord.refreshToken) {
            throw Object.assign(new Error("Google Drive requires re-authorization"), {
              code: "GOOGLE_DRIVE_NEEDS_REAUTH",
              status: 403,
            });
          }
          res = await driveFetch(ownerId, `/files?${params.toString()}`, {
            signal,
            maxBytes: 2 * 1024 * 1024,
            existingRecord: null,
          });
        } catch (err) {
          if (
            signal?.aborted ||
            err?.name === "AbortError" ||
            err?.code === "AGENT_CANCELLED" ||
            err?.code === "ACCOUNT_DELETED" ||
            err?.code === "GOOGLE_DRIVE_NEEDS_REAUTH" ||
            err?.code === "GOOGLE_DRIVE_NOT_CONNECTED"
          ) {
            throw err;
          }
          skippedItems.push({ fileId: currentFolder.id, name: currentFolder.pathPrefix || cleanId, code: err?.code || "GOOGLE_DRIVE_API_ERROR" });
          break;
        }

        if (!res.ok || !res.bytes) {
          skippedItems.push({
            fileId: currentFolder.id,
            name: currentFolder.pathPrefix || cleanId,
            code: res.status === 429 ? "RATE_LIMITED" : (res.status === 403 || res.status === 404 ? "GOOGLE_DRIVE_FILE_ACCESS_DENIED" : "GOOGLE_DRIVE_API_ERROR"),
          });
          break;
        }

        let payload = null;
        try {
          payload = JSON.parse(res.bytes.toString("utf8"));
        } catch {
          payload = null;
        }
        const batch = Array.isArray(payload?.files) ? payload.files : [];
        for (const item of batch) {
          if (!item || !FILE_ID_RE.test(String(item.id || "")) || item.trashed === true) continue;
          const itemId = String(item.id);
          const itemName = sanitizeFileName(item.name || "Untitled");
          const relPath = currentFolder.pathPrefix ? `${currentFolder.pathPrefix}/${itemName}` : itemName;
          const itemMime = String(item.mimeType || "").trim();

          if (!includeNoise && isNoisePath(relPath, { allowPdf: true })) {
            skippedNoiseCount += 1;
            continue;
          }

          if (itemMime === GOOGLE_FOLDER_MIME) {
            if (recursive && !visitedFolders.has(itemId)) {
              visitedFolders.add(itemId);
              queue.push({ id: itemId, pathPrefix: relPath });
            }
            continue;
          }

          if (!Object.hasOwn(ALLOWED_DRIVE_MIME_TYPES, itemMime)) {
            skippedNoiseCount += 1;
            continue;
          }

          const parsedSize = item.size !== undefined && item.size !== null && item.size !== "" ? Number(item.size) : null;
          const sizeBytes = Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.trunc(parsedSize) : null;
          if (sizeBytes) totalBytes += sizeBytes;
          files.push({
            fileId: itemId,
            name: itemName,
            path: relPath,
            mimeType: itemMime,
            sizeBytes,
            modifiedTime: typeof item.modifiedTime === "string" ? item.modifiedTime : null,
          });
          if (files.length >= LARGE_SOURCE_THRESHOLDS.DRIVE_FILE_COUNT) {
            emitLarge("large_file_count");
          } else if (totalBytes >= LARGE_SOURCE_THRESHOLDS.DRIVE_TOTAL_BYTES) {
            emitLarge("large_bytes");
          }
          if (files.length >= MAX_FOLDER_ITEMS) break;
        }

        const nextToken = typeof payload?.nextPageToken === "string" && payload.nextPageToken.trim()
          ? payload.nextPageToken.trim()
          : null;
        if (nextToken && seenPageTokens.has(nextToken)) {
          pageToken = null;
        } else {
          if (nextToken) seenPageTokens.add(nextToken);
          pageToken = nextToken;
        }
      } while (pageToken && pagesFetched < MAX_FOLDER_PAGES && files.length < MAX_FOLDER_ITEMS);
    }

    const isLargeSource = Boolean(
      files.length >= LARGE_SOURCE_THRESHOLDS.DRIVE_FILE_COUNT ||
      pagesFetched >= LARGE_SOURCE_THRESHOLDS.DRIVE_PAGINATION_PAGES ||
      totalBytes >= LARGE_SOURCE_THRESHOLDS.DRIVE_TOTAL_BYTES
    );
    if (isLargeSource) {
      emitLarge(pagesFetched >= LARGE_SOURCE_THRESHOLDS.DRIVE_PAGINATION_PAGES ? "large_pagination" : (totalBytes >= LARGE_SOURCE_THRESHOLDS.DRIVE_TOTAL_BYTES ? "large_bytes" : "large_file_count"));
    }

    return {
      folderId: cleanId,
      pagesFetched,
      totalFiles: files.length,
      totalBytes,
      skippedNoiseCount,
      skippedItems,
      isLargeSource,
      files,
    };
  }

  async function readFolderContents(ownerId, folderId, {
    includeNoise = false,
    maxReadFiles = MAX_FOLDER_READ_FILES,
    signal = undefined,
    onLargeSource = null,
  } = {}) {
    const listing = await listFolderFiles(ownerId, folderId, {
      recursive: true,
      includeNoise,
      signal,
      onLargeSource,
    });
    const record = await readDecryptedRecord(ownerId);
    const folderEntry = record?.files?.find((f) => f.fileId === listing.folderId);
    const folderName = sanitizeFileName(folderEntry?.name || listing.folderId);
    const epoch = await getCacheEpoch(ownerId);
    const safeMaxReadFiles = clampInt(maxReadFiles, MAX_FOLDER_READ_FILES, 1, 200);
    const filesToRead = listing.files.slice(0, safeMaxReadFiles);

    const skippedFiles = listing.skippedItems.slice(0, MAX_FOLDER_SKIPPED_ITEMS).map((s) => ({
      fileId: s.fileId,
      name: s.name,
      code: s.code,
    }));
    const sections = [];
    let filesRead = 0;
    let totalChars = 0;
    let cumulativeCapHit = false;
    let processedCount = 0;

    for (let i = 0; i < filesToRead.length; i += FOLDER_READ_CONCURRENCY) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 });
      }
      if (totalChars >= MAX_FOLDER_CUMULATIVE_CHARS) {
        cumulativeCapHit = true;
        break;
      }
      // Re-check live connection state before each file batch so mid-run disconnect halts immediately.
      const freshBatchRecord = await readDecryptedRecord(ownerId);
      if (!freshBatchRecord) {
        throw Object.assign(new Error("Google Drive connector is not connected"), {
          code: "GOOGLE_DRIVE_NOT_CONNECTED",
          status: 403,
        });
      }
      if (freshBatchRecord.status === "needs_reauth" || !freshBatchRecord.refreshToken) {
        throw Object.assign(new Error("Google Drive requires re-authorization"), {
          code: "GOOGLE_DRIVE_NEEDS_REAUTH",
          status: 403,
        });
      }
      const slice = filesToRead.slice(i, i + FOLDER_READ_CONCURRENCY);
      const settled = await Promise.allSettled(
        slice.map(async (entry) => {
          const spec = ALLOWED_DRIVE_MIME_TYPES[entry.mimeType];
          if (spec && spec.maxBytes > 0 && entry.sizeBytes !== null && entry.sizeBytes > spec.maxBytes) {
            throw Object.assign(new Error("File exceeds maximum allowed size"), {
              code: "FILE_TOO_LARGE",
              status: 413,
            });
          }
          return readSingleDriveFile(ownerId, entry.fileId, entry, {
            record: null,
            epoch,
            signal,
            onLargeSource,
          });
        })
      );

      for (let j = 0; j < settled.length; j += 1) {
        processedCount += 1;
        const outcome = settled[j];
        const entry = slice[j];
        if (outcome.status === "rejected") {
          const err = outcome.reason;
          if (
            signal?.aborted ||
            err?.name === "AbortError" ||
            err?.code === "AGENT_CANCELLED" ||
            err?.code === "ACCOUNT_DELETED" ||
            err?.code === "GOOGLE_DRIVE_NEEDS_REAUTH" ||
            err?.code === "GOOGLE_DRIVE_NOT_CONNECTED"
          ) {
            throw err;
          }
          if (skippedFiles.length < MAX_FOLDER_SKIPPED_ITEMS) {
            skippedFiles.push({
              fileId: entry.fileId,
              name: entry.path || entry.name,
              code: typeof err?.code === "string" ? err.code : "GOOGLE_DRIVE_API_ERROR",
            });
          }
          continue;
        }
        const doc = outcome.value;
        filesRead += 1;
        totalChars += Number(doc.totalChars || doc.content?.length || 0);
        sections.push({
          fileId: entry.fileId,
          path: entry.path || entry.name,
          mimeType: entry.mimeType,
          chunked: Boolean(doc.chunked),
          totalChunks: doc.totalChunks || 1,
          totalChars: doc.totalChars || (doc.content ? doc.content.length : 0),
          content: doc.content || "",
        });
      }
    }

    const unreadFilesCount = Math.max(0, listing.files.length - processedCount);
    const combinedText = sections
      .map((s) => `=== File: ${s.path} (${s.totalChars} chars) ===\n${s.content}`)
      .join("\n\n");
    const progressiveFolder = summarizeTextProgressively(combinedText, {
      chunkChars: 12_000,
      singleChunkMaxChars: 36_000,
      maxOutputChars: 42_000,
    });
    const isLargeSource = Boolean(
      listing.isLargeSource ||
      unreadFilesCount > 0 ||
      cumulativeCapHit ||
      totalChars >= LARGE_SOURCE_THRESHOLDS.DRIVE_SINGLE_FILE_CHARS
    );
    if (isLargeSource) {
      try {
        onLargeSource?.({
          source: "google-drive",
          reason: listing.isLargeSource || unreadFilesCount > 0 ? "large_folder" : "large_file",
          fileCount: listing.totalFiles,
          pagesFetched: listing.pagesFetched,
          totalChars,
        });
      } catch {}
    }

    return {
      fileId: listing.folderId,
      name: folderName,
      mimeType: GOOGLE_FOLDER_MIME,
      type: "folder",
      pagesFetched: listing.pagesFetched,
      totalFiles: listing.totalFiles,
      filesRead,
      unreadFilesCount,
      skippedFiles,
      skippedNoiseCount: listing.skippedNoiseCount,
      totalBytes: listing.totalBytes,
      totalChars,
      chunked: progressiveFolder.chunked,
      totalChunks: progressiveFolder.totalChunks,
      chunksRead: progressiveFolder.chunksRead,
      isLargeSource,
      truncated: unreadFilesCount > 0 || cumulativeCapHit,
      untrustedExternalData: true,
      content: progressiveFolder.content,
    };
  }

  async function readDriveFileContent(ownerId, fileId, {
    maxChars = null,
    chunkIndex = null,
    includeNoise = false,
    signal = undefined,
    onLargeSource = null,
  } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const cleanId = String(fileId || "").trim();
    if (!FILE_ID_RE.test(cleanId)) {
      throw Object.assign(new Error("Invalid file ID"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const record = await readDecryptedRecord(ownerId);
    if (!record) {
      throw Object.assign(new Error("Google Drive connector is not connected"), {
        code: "GOOGLE_DRIVE_NOT_CONNECTED",
        status: 403,
      });
    }
    if (record.status === "needs_reauth" || !record.refreshToken) {
      throw Object.assign(new Error("Google Drive requires re-authorization"), {
        code: "GOOGLE_DRIVE_NEEDS_REAUTH",
        status: 403,
      });
    }
    // Strict IDOR defense: check authorized list BEFORE any outbound Google API call
    if (!record.files.some((f) => f.fileId === cleanId)) {
      throw Object.assign(new Error("File is not authorized by this user"), {
        code: "GOOGLE_DRIVE_FILE_NOT_AUTHORIZED",
        status: 403,
      });
    }

    const epoch = await getCacheEpoch(ownerId);
    const meta = await fetchFileMetadata(ownerId, cleanId, { signal, existingRecord: record, cacheEpoch: epoch });
    if (meta.mimeType === GOOGLE_FOLDER_MIME) {
      return readFolderContents(ownerId, cleanId, { includeNoise, signal, onLargeSource });
    }
    const enforceExplicitMaxChars = maxChars !== null && maxChars !== undefined && Number.isFinite(Number(maxChars));
    return readSingleDriveFile(ownerId, cleanId, meta, {
      record,
      epoch,
      maxChars,
      chunkIndex,
      signal,
      onLargeSource,
      enforceExplicitMaxChars,
    });
  }

  async function revokeTokenBestEffort(token, { signal = undefined } = {}) {
    if (!token || typeof token !== "string") return false;
    const { signal: timedSignal, cleanup } = buildTimedSignal(signal, REVOKE_TIMEOUT_MS);
    try {
      const response = await fetchFn(GOOGLE_OAUTH_REVOKE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ token }).toString(),
        redirect: "error",
        signal: timedSignal,
      });
      try { await response.body?.cancel?.(); } catch {}
      return response.ok;
    } catch {
      return false;
    } finally {
      cleanup();
    }
  }

  async function clearConnection(ownerId, { tombstone = false, signal = undefined } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      return { ok: true, status: "disconnected", connected: false, disconnected: true, remoteRevoked: false, cacheSyncPending: false };
    }

    const lockKey = sha256(`gdrive-conn:${ownerId}`);
    let tokenToRevoke = null;
    let recordFiles = [];
    let cacheSyncPending = false;
    const markerVersion = randomUUID();

    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      // P2-7: Capture tokens BEFORE adding owner to deletedOwners or purging local/durable state.
      let existingEnv = null;
      if (buildJobStore) {
        existingEnv = await buildJobStore.read(storeKey(ownerId)).catch(() => null);
      }
      if (!existingEnv && redis?.isReady && typeof redis.get === "function") {
        try {
          const raw = await redis.get(redisRecordKey(ownerId));
          if (raw && raw !== NONE_SENTINEL) existingEnv = JSON.parse(raw);
        } catch {}
      }
      if (!existingEnv && !hasPersistentStore()) {
        existingEnv = memoryRecords.get(ownerId) || null;
      }
      const record = decryptEnvelopeRecord(existingEnv, ownerId);
      recordFiles = Array.isArray(record?.files) ? record.files : [];
      const cachedToken = await readCachedAccessToken(ownerId).catch(() => null);
      tokenToRevoke = record?.refreshToken || cachedToken?.accessToken || null;

      const prevEpoch = await getCacheEpoch(ownerId);
      memoryAccessTokenCache.delete(ownerId);
      memoryRecords.delete(ownerId);
      if (tombstone) deletedOwners.add(ownerId);

      if (redis && typeof redis.set === "function") {
        if (!redis.isReady) {
          cacheSyncPending = true;
          recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
          console.warn("[GoogleDriveConnector] Redis unavailable during disconnect; durable purge completed.");
        } else {
          try {
            const ops = [
              redis.set(redisRecordKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS }),
            ];
            if (typeof redis.del === "function") {
              ops.push(redis.del(redisAccessTokenKey(ownerId)));
              for (const f of recordFiles) {
                if (f?.fileId) {
                  ops.push(redis.del(redisMetaKey(ownerId, f.fileId, prevEpoch)));
                  if (prevEpoch !== "0") ops.push(redis.del(redisMetaKey(ownerId, f.fileId, "0")));
                  if (f.modifiedTime) {
                    ops.push(redis.del(redisContentKey(ownerId, f.fileId, f.modifiedTime, prevEpoch)));
                    if (prevEpoch !== "0") ops.push(redis.del(redisContentKey(ownerId, f.fileId, f.modifiedTime, "0")));
                  }
                }
              }
            }
            ops.push(bumpCacheEpoch(ownerId, { throwOnError: true }));
            await Promise.all(ops);
          } catch (err) {
            cacheSyncPending = true;
            recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
            if (typeof redis.del === "function") {
              await redis.del(redisRecordKey(ownerId)).catch(() => {});
              await redis.del(redisAccessTokenKey(ownerId)).catch(() => {});
            }
            console.warn("[GoogleDriveConnector] Redis cache sync failed during disconnect:", { name: err?.name, code: err?.code });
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
    if (tokenToRevoke) {
      remoteRevoked = Boolean(await revokeTokenBestEffort(tokenToRevoke, { signal }));
      if (!remoteRevoked) {
        console.warn("[GoogleDriveConnector] Remote token revocation failed (best-effort):", {
          ownerHash: sha256(ownerId).slice(0, 12),
          revokeFailed: true,
          tombstone,
        });
      }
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
    isPickerConfigured,
    saveOAuthState,
    consumeOAuthState,
    getAuthorizeUrl,
    exchangeCodeAndConnect,
    getStatus,
    getAccessToken,
    getPickerToken,
    addAuthorizedFiles,
    listAuthorizedFiles,
    removeAuthorizedFile,
    listFolderFiles,
    readFolderContents,
    readDriveFileContent,
    async isConnected(ownerId) {
      if (!ownerId) return false;
      const st = await getStatus(ownerId);
      return st.status === "connected";
    },
    async disconnect(ownerId, { signal = undefined } = {}) {
      return clearConnection(ownerId, { tombstone: false, signal });
    },
    async deleteAllByOwner(ownerId) {
      return clearConnection(ownerId, { tombstone: true });
    },
  };
}
