import os from "node:os";
import path from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSign,
  randomBytes,
} from "node:crypto";
import { TenantLockManager } from "../../repositories/tenant-lock.js";

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_OAUTH_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_USER_AGENT = "Helmer-Agent";
const GITHUB_REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_MARGIN_MS = 120_000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILE_CHARS_LIMIT = 24_000;
const DEFAULT_FILE_CHARS = 16_000;
const MAX_TREE_ENTRIES = 250;
const DEFAULT_TREE_ENTRIES = 200;
const MAX_PER_PAGE = 50;
const DEFAULT_PER_PAGE = 20;
const MAX_ALLOWLIST_PAGES = 3;
const ENVELOPE_CACHE_TTL_SECONDS = 300;
const TOKEN_CACHE_MAX_TTL_SECONDS = 45 * 60;
const REPOS_CACHE_TTL_SECONDS = 120;
const TREE_CACHE_TTL_SECONDS = 180;
const EPOCH_CACHE_TTL_SECONDS = 24 * 60 * 60;
const NONE_SENTINEL = "__HELMER_NONE__";

const APP_ID_RE = /^\d{1,20}$/;
const APP_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,100}$/;
const INSTALLATION_ID_RE = /^\d{1,20}$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,200}$/;
const LABEL_FILTER_RE = /^[A-Za-z0-9._:,\-\s]{1,200}$/;
const VALID_STATES = new Set(["open", "closed", "all"]);

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || Boolean(env.K_SERVICE);
}

function sanitizeControlChars(value, { preserveNewlines = true } = {}) {
  const str = String(value ?? "");
  if (preserveNewlines) {
    return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  }
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function validateCallbackUrl(rawUrl, env = process.env) {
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

function normalizePem(rawBase64) {
  if (typeof rawBase64 !== "string" || !rawBase64.trim()) return "";
  try {
    const decoded = Buffer.from(rawBase64.trim(), "base64").toString("utf8");
    return decoded.replace(/\r\n/g, "\n").trim();
  } catch {
    return "";
  }
}

function deriveEncryptionKey(env = process.env) {
  const secret =
    env.GITHUB_TOKEN_ENCRYPTION_KEY ||
    env.AUTH_SECRET ||
    env.SESSION_SECRET ||
    (isProductionRuntime(env) ? "" : "local-dev-github-connector-key");
  if (!secret) {
    throw new Error("GITHUB_TOKEN_ENCRYPTION_KEY, AUTH_SECRET, or SESSION_SECRET is required in production.");
  }
  return createHash("sha256").update(`helmer:github-connector:v1:${secret}`).digest();
}

function encryptPayload(payloadObj, ownerId, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(ownerId, "utf8"));
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((buf) => buf.toString("base64")).join(".");
}

function decryptPayload(ciphertext, ownerId, key) {
  if (typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(".");
  if (parts.length !== 3) return null;
  const [iv, tag, body] = parts.map((part) => Buffer.from(part, "base64"));
  if (iv.length !== 12 || tag.length !== 16) return null;
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(ownerId, "utf8"));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(body), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

export function createGitHubAppJwt({ appId, privateKeyPem, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const cleanAppId = String(appId || "").trim();
  if (!APP_ID_RE.test(cleanAppId)) {
    throw Object.assign(new Error("Invalid GitHub App ID"), { code: "GITHUB_NOT_CONFIGURED", status: 503 });
  }
  if (typeof privateKeyPem !== "string" || !privateKeyPem.includes("PRIVATE KEY")) {
    throw Object.assign(new Error("Invalid GitHub App private key"), { code: "GITHUB_NOT_CONFIGURED", status: 503 });
  }
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify({
    iat: nowSeconds - 60,
    exp: nowSeconds + 540,
    iss: cleanAppId,
  }));
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem, "base64url");
  return `${signingInput}.${signature}`;
}

function assertValidOwner(owner) {
  const clean = String(owner || "").trim();
  if (!OWNER_RE.test(clean)) {
    throw Object.assign(new Error("Invalid repository owner"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

function assertValidRepo(repo) {
  const clean = String(repo || "").trim();
  if (!REPO_RE.test(clean) || clean === "." || clean === "..") {
    throw Object.assign(new Error("Invalid repository name"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

function assertValidRef(ref) {
  const clean = String(ref || "").trim();
  if (!clean) return null;
  if (
    !REF_RE.test(clean) ||
    clean.startsWith("/") ||
    clean.endsWith("/") ||
    clean.includes("..") ||
    clean.includes("//") ||
    clean.endsWith(".lock")
  ) {
    throw Object.assign(new Error("Invalid git ref"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return clean;
}

function sanitizeRepoPath(rawPath, { allowEmpty = true } = {}) {
  const trimmed = String(rawPath ?? "").trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) {
    if (allowEmpty) return "";
    throw Object.assign(new Error("File path is required"), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (trimmed.length > 500 || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    throw Object.assign(new Error("Invalid file path"), { code: "VALIDATION_ERROR", status: 400 });
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw Object.assign(new Error("Invalid path segment"), { code: "VALIDATION_ERROR", status: 400 });
    }
  }
  return segments.join("/");
}

function encodeRepoPath(cleanPath) {
  if (!cleanPath) return "";
  return cleanPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function buildTimedSignal(externalSignal, timeoutMs = GITHUB_REQUEST_TIMEOUT_MS) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(Object.assign(new Error("GitHub API timeout"), { code: "GITHUB_TIMEOUT", status: 504 }));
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

function isTombstone(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && val._tombstone === true);
}

function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function createGitHubConnector({
  buildJobStore = null,
  redis = null,
  env = process.env,
  fetchFn = globalThis.fetch,
  encryptionKey = null,
  lockDir = null,
} = {}) {
  const appId = String(env.GITHUB_APP_ID || "").trim();
  const appSlug = String(env.GITHUB_APP_SLUG || "").trim();
  const clientId = String(env.GITHUB_APP_CLIENT_ID || "").trim();
  const clientSecret = String(env.GITHUB_APP_CLIENT_SECRET || "").trim();
  const callbackUrl = validateCallbackUrl(env.GITHUB_CALLBACK_URL || "", env);
  const privateKeyPem = normalizePem(env.GITHUB_APP_PRIVATE_KEY_BASE64 || "");
  const resolvedKey = encryptionKey || deriveEncryptionKey(env);

  const lockManager = new TenantLockManager(
    lockDir || buildJobStore?.directory || path.join(os.tmpdir(), "helmer-github-connector-locks")
  );
  const ownerQueues = new Map();
  const memoryRecords = new Map(); // Used ONLY when no persistent store (buildJobStore or redis) is configured
  const tokenCache = new Map(); // ownerId -> { token, expiresAt, installationId }
  const inFlightTokenRefreshes = new Map(); // ownerId -> Promise<string>
  const inFlightReposFetches = new Map(); // ownerId -> Promise<{ totalCount, repositories }>
  const deletedOwners = new Set();

  const hasPersistentStore = () => Boolean(buildJobStore || (redis && typeof redis.get === "function"));
  const storeKey = (ownerId) => `github-connectors/${sha256(ownerId)}`;
  const redisKey = (ownerId) => `helmer:github-connector:v1:${sha256(ownerId)}`;
  const redisTokenKey = (ownerId) => `helmer:gh:inst-token:v1:${sha256(ownerId)}`;
  const redisEpochKey = (ownerId) => `helmer:gh:cache-epoch:v1:${sha256(ownerId)}`;
  const redisReposKey = (ownerId, epoch = "0") =>
    epoch && epoch !== "0"
      ? `helmer:gh:repos:v1:${sha256(`${ownerId}:${epoch}`)}`
      : `helmer:gh:repos:v1:${sha256(ownerId)}`;
  const redisTreeKey = (ownerId, owner, repo, ref, recursive, epoch = "0") =>
    epoch && epoch !== "0"
      ? `helmer:gh:tree:v1:${sha256(`${ownerId}:${owner.toLowerCase()}/${repo.toLowerCase()}:${ref}:${recursive ? 1 : 0}:${epoch}`)}`
      : `helmer:gh:tree:v1:${sha256(`${ownerId}:${owner.toLowerCase()}/${repo.toLowerCase()}:${ref}:${recursive ? 1 : 0}`)}`;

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

  async function invalidateGitHubCaches(ownerId, { throwOnError = false } = {}) {
    tokenCache.delete(ownerId);
    if (!redis || typeof redis.set !== "function") return;
    if (!redis.isReady) {
      if (throwOnError) {
        throw Object.assign(new Error("Redis unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503 });
      }
      return;
    }
    const prevEpoch = await getCacheEpoch(ownerId);
    try {
      const tasks = [];
      if (typeof redis.del === "function") {
        tasks.push(redis.del(redisTokenKey(ownerId)));
        tasks.push(redis.del(redisReposKey(ownerId, prevEpoch)));
        if (prevEpoch !== "0") tasks.push(redis.del(redisReposKey(ownerId, "0")));
      }
      tasks.push(bumpCacheEpoch(ownerId, { throwOnError }));
      await Promise.all(tasks);
    } catch (err) {
      if (throwOnError) {
        throw Object.assign(new Error("Redis unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503, cause: err });
      }
    }
  }

  async function cacheInstallationToken(ownerId, installationId, token, expiresAt) {
    tokenCache.set(ownerId, { token, expiresAt, installationId });
    if (redis?.isReady && typeof redis.set === "function") {
      const remainingSec = Math.floor((expiresAt - Date.now() - TOKEN_REFRESH_MARGIN_MS) / 1000);
      const ttlSeconds = Math.max(30, Math.min(remainingSec, TOKEN_CACHE_MAX_TTL_SECONDS));
      const encrypted = encryptPayload({ token, expiresAt, installationId }, `gh-inst-token:${ownerId}`, resolvedKey);
      await redis.set(redisTokenKey(ownerId), encrypted, { EX: ttlSeconds }).catch(() => {});
    }
  }

  async function readCachedInstallationToken(ownerId, installationId) {
    const cached = tokenCache.get(ownerId);
    if (
      cached &&
      cached.installationId === installationId &&
      cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()
    ) {
      return cached.token;
    }
    if (redis?.isReady && typeof redis.get === "function") {
      const encrypted = await redis.get(redisTokenKey(ownerId)).catch(() => null);
      if (encrypted) {
        try {
          const decoded = decryptPayload(encrypted, `gh-inst-token:${ownerId}`, resolvedKey);
          if (
            decoded &&
            decoded.installationId === installationId &&
            typeof decoded.token === "string" &&
            decoded.token &&
            Number(decoded.expiresAt) - TOKEN_REFRESH_MARGIN_MS > Date.now()
          ) {
            tokenCache.set(ownerId, {
              token: decoded.token,
              expiresAt: Number(decoded.expiresAt),
              installationId,
            });
            return decoded.token;
          }
        } catch {}
      }
    }
    return null;
  }

  async function deleteCachedTokenIfMatches(ownerId, staleToken) {
    if (!ownerId) return;
    const cached = tokenCache.get(ownerId);
    if (cached && (!staleToken || cached.token === staleToken)) {
      tokenCache.delete(ownerId);
    }
    if (redis?.isReady && typeof redis.get === "function" && typeof redis.del === "function") {
      if (!staleToken) {
        await redis.del(redisTokenKey(ownerId)).catch(() => {});
        return;
      }
      const encrypted = await redis.get(redisTokenKey(ownerId)).catch(() => null);
      if (!encrypted) return;
      try {
        const decoded = decryptPayload(encrypted, `gh-inst-token:${ownerId}`, resolvedKey);
        if (decoded?.token === staleToken) {
          await redis.del(redisTokenKey(ownerId)).catch(() => {});
        }
      } catch {
        await redis.del(redisTokenKey(ownerId)).catch(() => {});
      }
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
    if (!APP_ID_RE.test(appId)) return false;
    if (!APP_SLUG_RE.test(appSlug)) return false;
    if (!clientId || !clientSecret) return false;
    if (!privateKeyPem.includes("PRIVATE KEY")) return false;
    if (!callbackUrl) return false;
    return true;
  }

  function getConfigSummary() {
    return {
      configured: isConfigured(),
      appSlug: APP_SLUG_RE.test(appSlug) ? appSlug : null,
      hasCallbackUrl: Boolean(callbackUrl),
    };
  }

  function assertConfigured() {
    if (!isConfigured()) {
      throw Object.assign(new Error("GitHub connector is not configured"), {
        code: "GITHUB_NOT_CONFIGURED",
        status: 503,
      });
    }
  }

  function getInstallUrl(state) {
    assertConfigured();
    const url = new URL(`https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`);
    if (state) url.searchParams.set("state", String(state));
    return url.toString();
  }

  function getOAuthAuthorizeUrl(state, { codeChallenge = null } = {}) {
    assertConfigured();
    const url = new URL(GITHUB_OAUTH_AUTHORIZE_URL);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", String(state));
    if (typeof codeChallenge === "string" && codeChallenge.trim()) {
      url.searchParams.set("code_challenge", codeChallenge.trim());
      url.searchParams.set("code_challenge_method", "S256");
    }
    return url.toString();
  }

  async function readStoredEnvelope(ownerId) {
    if (!ownerId || typeof ownerId !== "string" || deletedOwners.has(ownerId)) return null;

    // 1. Redis-first lookup (including negative sentinel cache)
    if (redis?.isReady && typeof redis.get === "function") {
      try {
        const raw = await redis.get(redisKey(ownerId));
        if (raw === NONE_SENTINEL) return null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ownerId === ownerId && typeof parsed.encrypted === "string") {
            return parsed;
          }
        }
      } catch {}
    }

    // 2. Durable store fallback on Redis miss (populates Redis + negative sentinel)
    if (buildJobStore) {
      try {
        const stored = await buildJobStore.read(storeKey(ownerId));
        if (isTombstone(stored) || stored === null || stored === undefined) {
          if (redis?.isReady && typeof redis.set === "function") {
            await redis.set(redisKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
          }
          return null;
        }
        if (stored && stored.ownerId === ownerId && typeof stored.encrypted === "string") {
          if (redis?.isReady && typeof redis.set === "function") {
            await redis.set(redisKey(ownerId), JSON.stringify(stored), { NX: true, EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
          }
          return stored;
        }
        return null;
      } catch {
        return null;
      }
    }

    // 3. In-memory fallback ONLY when no persistent store (buildJobStore or redis) exists
    if (!hasPersistentStore()) {
      const mem = memoryRecords.get(ownerId);
      if (mem && mem.ownerId === ownerId && typeof mem.encrypted === "string") {
        return mem;
      }
    }
    return null;
  }

  function decryptEnvelope(envelope, ownerId) {
    if (!envelope || isTombstone(envelope) || envelope.ownerId !== ownerId || typeof envelope.encrypted !== "string") {
      return null;
    }
    try {
      const data = decryptPayload(envelope.encrypted, ownerId, resolvedKey);
      if (!data || !INSTALLATION_ID_RE.test(String(data.installationId || ""))) {
        return null;
      }
      const status = envelope.status === "needs_reauth" ? "needs_reauth" : "connected";
      return {
        status,
        installationId: String(data.installationId),
        accountLogin: typeof data.accountLogin === "string" ? sanitizeControlChars(data.accountLogin, { preserveNewlines: false }).slice(0, 120) : "",
        accountId: Number.isFinite(Number(data.accountId)) ? Number(data.accountId) : null,
        accountType: typeof data.accountType === "string" ? data.accountType.slice(0, 40) : "",
        repositorySelection: typeof data.repositorySelection === "string" ? data.repositorySelection.slice(0, 40) : "",
        connectedAt: typeof envelope.connectedAt === "string" ? envelope.connectedAt : null,
      };
    } catch {
      return null;
    }
  }

  async function readDecryptedInstallation(ownerId) {
    const envelope = await readStoredEnvelope(ownerId);
    return decryptEnvelope(envelope, ownerId);
  }

  function buildEnvelope(ownerId, { status = "connected", installationData, connectedAt = undefined }) {
    const nowIso = connectedAt || new Date().toISOString();
    const safePayload = {
      installationId: String(installationData.installationId),
      accountLogin: String(installationData.accountLogin || "").slice(0, 120),
      accountId: Number.isFinite(Number(installationData.accountId)) ? Number(installationData.accountId) : null,
      accountType: String(installationData.accountType || "").slice(0, 40),
      repositorySelection: String(installationData.repositorySelection || "").slice(0, 40),
    };
    const envelope = {
      ownerId,
      version: 1,
      status: status === "needs_reauth" ? "needs_reauth" : "connected",
      encrypted: encryptPayload(safePayload, ownerId, resolvedKey),
      connectedAt: nowIso,
      updatedAt: Date.now(),
    };
    return { safePayload, nowIso, envelope };
  }

  async function mutateEnvelope(ownerId, updater) {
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
      await redis.set(redisKey(ownerId), JSON.stringify(outcome.envelope), { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
    }
    return outcome;
  }

  async function saveInstallation(ownerId, installationData) {
    if (deletedOwners.has(ownerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }
    const lockKey = sha256(`github-conn:${ownerId}`);
    return withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      const { result } = await mutateEnvelope(ownerId, (current) => {
        if (isTombstone(current)) {
          return {
            error: Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 }),
          };
        }
        const { safePayload, nowIso, envelope } = buildEnvelope(ownerId, {
          status: "connected",
          installationData,
        });
        return {
          value: envelope,
          result: {
            status: "connected",
            connected: true,
            accountLogin: safePayload.accountLogin,
            accountType: safePayload.accountType,
            repositorySelection: safePayload.repositorySelection,
            connectedAt: nowIso,
          },
        };
      });
      await invalidateGitHubCaches(ownerId);
      return result;
    }));
  }

  async function markNeedsReauth(ownerId) {
    if (!ownerId || deletedOwners.has(ownerId)) return;
    await invalidateGitHubCaches(ownerId);
    const lockKey = sha256(`github-conn:${ownerId}`);
    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      await mutateEnvelope(ownerId, (current) => {
        if (isTombstone(current) || !current) {
          return { skip: true, result: false };
        }
        const decrypted = decryptEnvelope(current, ownerId);
        if (!decrypted) return { skip: true, result: false };
        const { envelope } = buildEnvelope(ownerId, {
          status: "needs_reauth",
          installationData: decrypted,
          connectedAt: decrypted.connectedAt || undefined,
        });
        return { value: envelope, result: true };
      });
    }));
  }

  async function clearInstallation(ownerId, { tombstone = false } = {}) {
    if (!ownerId || typeof ownerId !== "string") return false;
    if (tombstone) deletedOwners.add(ownerId);
    if (!tombstone && redis && typeof redis.set === "function" && !redis.isReady) {
      throw Object.assign(new Error("Redis unavailable during disconnect"), {
        code: "EXECUTION_UNAVAILABLE",
        status: 503,
      });
    }
    const lockKey = sha256(`github-conn:${ownerId}`);
    return withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      memoryRecords.delete(ownerId);
      tokenCache.delete(ownerId);

      if (buildJobStore) {
        await buildJobStore.mutate(storeKey(ownerId), (current) => {
          if (!tombstone && isTombstone(current)) {
            return { value: current, result: true };
          }
          return {
            value: tombstone
              ? { _tombstone: true, deletedAt: new Date().toISOString() }
              : null,
            result: true,
          };
        });
      }

      if (!tombstone) {
        if (redis && typeof redis.set === "function") {
          if (!redis.isReady) {
            throw Object.assign(new Error("Redis unavailable during disconnect"), {
              code: "EXECUTION_UNAVAILABLE",
              status: 503,
            });
          }
          try {
            await redis.set(redisKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS });
          } catch (err) {
            throw Object.assign(new Error("Redis unavailable during disconnect"), {
              code: "EXECUTION_UNAVAILABLE",
              status: 503,
              cause: err,
            });
          }
        }
        await invalidateGitHubCaches(ownerId, { throwOnError: true });
      } else {
        if (redis?.isReady && typeof redis.set === "function") {
          await redis.set(redisKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
        }
        await invalidateGitHubCaches(ownerId, { throwOnError: false });
      }
      return true;
    }));
  }

  async function callGitHubJson(url, { method = "GET", headers = {}, body = undefined, signal = undefined } = {}) {
    const { signal: timedSignal, cleanup } = buildTimedSignal(signal);
    try {
      const response = await fetchFn(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": GITHUB_API_VERSION,
          "User-Agent": GITHUB_USER_AGENT,
          ...headers,
        },
        ...(body !== undefined ? { body } : {}),
        redirect: "error",
        signal: timedSignal,
      });
      const text = await response.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      return { ok: response.ok, status: response.status, data };
    } catch (err) {
      if (signal?.aborted) {
        if (signal.reason instanceof Error) throw signal.reason;
        throw err;
      }
      if (timedSignal.aborted || err?.code === "GITHUB_TIMEOUT") {
        throw Object.assign(new Error("GitHub API timeout"), { code: "GITHUB_TIMEOUT", status: 504 });
      }
      if (err?.code === "AGENT_CANCELLED" || err?.code === "ACCOUNT_DELETED") {
        throw err;
      }
      if (err?.name === "AbortError") {
        throw Object.assign(new Error("GitHub API timeout"), { code: "GITHUB_TIMEOUT", status: 504 });
      }
      throw Object.assign(new Error("GitHub API unavailable"), { code: "GITHUB_API_ERROR", status: 502 });
    } finally {
      cleanup();
    }
  }

  async function verifyAndConnectFromCode({
    ownerId,
    code,
    codeVerifier = null,
    requestedInstallationId = null,
    signal = undefined,
  }) {
    assertConfigured();
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }
    const cleanCode = String(code || "").trim();
    if (!cleanCode || cleanCode.length > 512) {
      throw Object.assign(new Error("Invalid OAuth code"), { code: "GITHUB_OAUTH_FAILED", status: 400 });
    }
    let cleanVerifier = null;
    if (codeVerifier !== null && codeVerifier !== undefined) {
      cleanVerifier = String(codeVerifier).trim();
      if (!cleanVerifier || cleanVerifier.length < 43 || cleanVerifier.length > 128) {
        throw Object.assign(new Error("Invalid PKCE code verifier"), { code: "GITHUB_OAUTH_FAILED", status: 400 });
      }
    }
    const cleanRequestedId = requestedInstallationId !== null && requestedInstallationId !== undefined && String(requestedInstallationId).trim() !== ""
      ? String(requestedInstallationId).trim()
      : null;
    if (cleanRequestedId && !INSTALLATION_ID_RE.test(cleanRequestedId)) {
      throw Object.assign(new Error("Invalid installation ID"), { code: "VALIDATION_ERROR", status: 400 });
    }

    // 1. Exchange code for temporary GitHub user access token (never persisted or logged)
    const tokenBody = {
      client_id: clientId,
      client_secret: clientSecret,
      code: cleanCode,
      redirect_uri: callbackUrl,
      ...(cleanVerifier ? { code_verifier: cleanVerifier } : {}),
    };
    const tokenRes = await callGitHubJson(GITHUB_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(tokenBody),
      signal,
    });
    const userAccessToken = tokenRes.ok && typeof tokenRes.data?.access_token === "string"
      ? tokenRes.data.access_token
      : null;
    if (!userAccessToken) {
      throw Object.assign(new Error("GitHub OAuth token exchange failed"), { code: "GITHUB_OAUTH_FAILED", status: 403 });
    }

    // 2. Verify installation ownership strictly via /user/installations
    const installsRes = await callGitHubJson(`${GITHUB_API_ORIGIN}/user/installations?per_page=100`, {
      method: "GET",
      headers: { Authorization: `Bearer ${userAccessToken}` },
      signal,
    });
    if (!installsRes.ok || !Array.isArray(installsRes.data?.installations)) {
      throw Object.assign(new Error("Unable to verify GitHub installations"), { code: "GITHUB_OAUTH_FAILED", status: 403 });
    }

    const numericAppId = Number(appId);
    const appInstallations = installsRes.data.installations.filter(
      (item) => item && Number(item.app_id) === numericAppId && INSTALLATION_ID_RE.test(String(item.id || ""))
    );
    if (appInstallations.length === 0) {
      throw Object.assign(new Error("No matching GitHub App installation found"), {
        code: "GITHUB_INSTALLATION_NOT_FOUND",
        status: 403,
      });
    }

    let chosen = null;
    if (cleanRequestedId) {
      chosen = appInstallations.find((item) => String(item.id) === cleanRequestedId) || null;
      if (!chosen) {
        // Blocks ?installation_id=<victim> IDOR hijacking
        throw Object.assign(new Error("GitHub installation does not belong to this user"), {
          code: "GITHUB_INSTALLATION_FORBIDDEN",
          status: 403,
        });
      }
    } else {
      chosen = appInstallations[0];
    }

    return saveInstallation(ownerId, {
      installationId: String(chosen.id),
      accountLogin: chosen.account?.login || "",
      accountId: chosen.account?.id ?? null,
      accountType: chosen.account?.type || "",
      repositorySelection: chosen.repository_selection || "",
    });
  }

  async function getInstallationAccessToken(ownerId, { forceRefresh = false, signal = undefined } = {}) {
    assertConfigured();
    if (!ownerId || typeof ownerId !== "string") {
      throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
    }

    const installation = await readDecryptedInstallation(ownerId);
    if (!installation) {
      tokenCache.delete(ownerId);
      throw Object.assign(new Error("GitHub connector is not connected"), {
        code: "GITHUB_NOT_CONNECTED",
        status: 403,
      });
    }
    if (installation.status === "needs_reauth") {
      tokenCache.delete(ownerId);
      throw Object.assign(new Error("GitHub installation access revoked"), {
        code: "GITHUB_INSTALLATION_REVOKED",
        status: 403,
      });
    }

    if (!forceRefresh) {
      const cachedToken = await readCachedInstallationToken(ownerId, installation.installationId);
      if (cachedToken) return cachedToken;
    }

    const existingPromise = inFlightTokenRefreshes.get(ownerId);
    if (existingPromise) {
      if (!signal) return existingPromise;
      return Promise.race([
        existingPromise,
        new Promise((_resolve, reject) => {
          if (signal.aborted) return reject(signal.reason || Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED" }));
          signal.addEventListener("abort", () => reject(signal.reason || Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED" })), { once: true });
        }),
      ]);
    }

    const refreshPromise = (async () => {
      const jwt = createGitHubAppJwt({ appId, privateKeyPem });
      const res = await callGitHubJson(
        `${GITHUB_API_ORIGIN}/app/installations/${encodeURIComponent(installation.installationId)}/access_tokens`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${jwt}` },
          signal,
        }
      );

      if (res.status === 401 || res.status === 404) {
        await markNeedsReauth(ownerId);
        throw Object.assign(new Error("GitHub installation access revoked"), {
          code: "GITHUB_INSTALLATION_REVOKED",
          status: 403,
        });
      }
      if (!res.ok || typeof res.data?.token !== "string") {
        throw Object.assign(new Error("Failed to obtain GitHub installation token"), {
          code: "GITHUB_API_ERROR",
          status: 502,
        });
      }

      const parsedExpiry = Date.parse(res.data.expires_at || "");
      const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 50 * 60 * 1000;
      await cacheInstallationToken(ownerId, installation.installationId, res.data.token, expiresAt);
      return res.data.token;
    })();

    inFlightTokenRefreshes.set(ownerId, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      if (inFlightTokenRefreshes.get(ownerId) === refreshPromise) {
        inFlightTokenRefreshes.delete(ownerId);
      }
    }
  }

  async function githubGet(ownerId, apiPath, { signal = undefined } = {}) {
    if (!apiPath.startsWith("/")) {
      throw Object.assign(new Error("Invalid GitHub API path"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const url = `${GITHUB_API_ORIGIN}${apiPath}`;
    let token = await getInstallationAccessToken(ownerId, { forceRefresh: false, signal });
    let res = await callGitHubJson(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (res.status === 401) {
      await deleteCachedTokenIfMatches(ownerId, token);
      token = await getInstallationAccessToken(ownerId, { forceRefresh: true, signal });
      res = await callGitHubJson(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (res.status === 401) {
        await markNeedsReauth(ownerId);
        throw Object.assign(new Error("GitHub installation access revoked"), {
          code: "GITHUB_INSTALLATION_REVOKED",
          status: 403,
        });
      }
    }
    if (res.status === 404) {
      throw Object.assign(new Error("GitHub resource not found"), { code: "NOT_FOUND", status: 404 });
    }
    if (res.status === 403) {
      throw Object.assign(new Error("GitHub resource access denied"), { code: "GITHUB_FORBIDDEN", status: 403 });
    }
    if (res.status === 429) {
      throw Object.assign(new Error("GitHub API rate limit exceeded"), { code: "RATE_LIMITED", status: 429 });
    }
    if (!res.ok) {
      throw Object.assign(new Error("GitHub API request failed"), { code: "GITHUB_API_ERROR", status: 502 });
    }
    return res.data;
  }

  async function getStatus(ownerId) {
    const configured = isConfigured();
    if (!ownerId) {
      return {
        configured,
        status: "disconnected",
        connected: false,
        accountLogin: null,
        accountType: null,
        repositorySelection: null,
        connectedAt: null,
      };
    }
    const installation = await readDecryptedInstallation(ownerId);
    if (!installation) {
      return {
        configured,
        status: "disconnected",
        connected: false,
        accountLogin: null,
        accountType: null,
        repositorySelection: null,
        connectedAt: null,
      };
    }
    const status = installation.status === "needs_reauth" ? "needs_reauth" : "connected";
    return {
      configured,
      status,
      connected: status === "connected",
      accountLogin: installation.accountLogin || null,
      accountType: installation.accountType || null,
      repositorySelection: installation.repositorySelection || null,
      connectedAt: installation.connectedAt || null,
    };
  }

  async function isConnected(ownerId) {
    if (!ownerId) return false;
    const installation = await readDecryptedInstallation(ownerId);
    return Boolean(installation && installation.status === "connected");
  }

  async function disconnect(ownerId) {
    return clearInstallation(ownerId, { tombstone: false });
  }

  async function deleteAllByOwner(ownerId) {
    return clearInstallation(ownerId, { tombstone: true });
  }

  async function readCachedRepos(ownerId, epoch = null) {
    if (!ownerId || !redis?.isReady || typeof redis.get !== "function") return null;
    try {
      const activeEpoch = epoch !== null ? epoch : await getCacheEpoch(ownerId);
      const encrypted = await redis.get(redisReposKey(ownerId, activeEpoch));
      if (!encrypted) return null;
      const decoded = decryptPayload(encrypted, `gh-repos:${ownerId}`, resolvedKey);
      if (decoded && Array.isArray(decoded.repositories)) {
        return {
          totalCount: Number.isFinite(Number(decoded.totalCount)) ? Number(decoded.totalCount) : decoded.repositories.length,
          repositories: decoded.repositories,
        };
      }
    } catch {}
    return null;
  }

  async function getCachedRepos(ownerId) {
    const cached = await readCachedRepos(ownerId);
    return cached ? cached.repositories : [];
  }

  async function fetchAuthorizedRepos(ownerId, { signal = undefined, bypassCache = false } = {}) {
    const epoch = await getCacheEpoch(ownerId);
    if (!bypassCache) {
      const cached = await readCachedRepos(ownerId, epoch);
      if (cached) return cached;
      const inFlight = inFlightReposFetches.get(ownerId);
      if (inFlight) return inFlight;
    }

    const fetchPromise = (async () => {
      const repos = [];
      let totalCount = 0;
      for (let page = 1; page <= MAX_ALLOWLIST_PAGES; page += 1) {
        const data = await githubGet(ownerId, `/installation/repositories?page=${page}&per_page=100`, { signal });
        const batch = Array.isArray(data?.repositories) ? data.repositories : [];
        if (page === 1) {
          totalCount = Number.isFinite(Number(data?.total_count)) ? Number(data.total_count) : batch.length;
        }
        for (const r of batch) {
          if (!r || !r.owner?.login || !r.name) continue;
          repos.push({
            owner: String(r.owner.login),
            name: String(r.name),
            fullName: String(r.full_name || `${r.owner.login}/${r.name}`),
            private: Boolean(r.private),
            defaultBranch: String(r.default_branch || "main"),
            description: r.description ? sanitizeControlChars(r.description, { preserveNewlines: false }).slice(0, 240) : null,
            language: r.language ? String(r.language).slice(0, 60) : null,
            updatedAt: r.updated_at || null,
            url: sanitizeHttpUrl(r.html_url),
          });
        }
        if (batch.length < 100 || repos.length >= totalCount) break;
      }
      const result = { totalCount: Math.max(totalCount, repos.length), repositories: repos };
      if (redis?.isReady && typeof redis.set === "function" && (await getCacheEpoch(ownerId)) === epoch) {
        const encrypted = encryptPayload(result, `gh-repos:${ownerId}`, resolvedKey);
        await redis.set(redisReposKey(ownerId, epoch), encrypted, { EX: REPOS_CACHE_TTL_SECONDS }).catch(() => {});
      }
      return result;
    })();

    inFlightReposFetches.set(ownerId, fetchPromise);
    try {
      return await fetchPromise;
    } finally {
      if (inFlightReposFetches.get(ownerId) === fetchPromise) {
        inFlightReposFetches.delete(ownerId);
      }
    }
  }

  async function assertAuthorizedRepo(ownerId, owner, repo, { signal = undefined } = {}) {
    const { repositories } = await fetchAuthorizedRepos(ownerId, { signal });
    const wanted = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
    const match = repositories.find((r) => `${r.owner.toLowerCase()}/${r.name.toLowerCase()}` === wanted);
    if (!match) {
      throw Object.assign(new Error("GitHub repository is not authorized"), {
        code: "GITHUB_REPO_NOT_AUTHORIZED",
        status: 403,
      });
    }
    return match;
  }

  // ── 6 Strictly Read-Only GitHub Helpers ──────────────────────────────────

  async function listRepos(ownerId, { page = 1, perPage = 30, query = "", signal = undefined } = {}) {
    const safePage = clampInt(page, 1, 1, 100);
    const safePerPage = clampInt(perPage, 30, 1, MAX_PER_PAGE);
    const cleanQuery = String(query || "").trim().toLowerCase().slice(0, 120);
    const { totalCount, repositories } = await fetchAuthorizedRepos(ownerId, { signal });
    const filtered = cleanQuery
      ? repositories.filter((r) => {
          const hay = `${r.fullName || ""} ${r.name || ""} ${r.description || ""}`.toLowerCase();
          return hay.includes(cleanQuery);
        })
      : repositories;
    const start = (safePage - 1) * safePerPage;
    return {
      totalCount: cleanQuery ? filtered.length : totalCount,
      page: safePage,
      perPage: safePerPage,
      repositories: filtered.slice(start, start + safePerPage),
    };
  }

  async function getRepoTree(ownerId, { owner = "", repo = "", ref = null, path: pathPrefix = "", recursive = true, maxEntries = DEFAULT_TREE_ENTRIES, signal = undefined } = {}) {
    const safeOwner = assertValidOwner(owner);
    const safeRepo = assertValidRepo(repo);
    let safeRef = assertValidRef(ref);
    const safePrefix = sanitizeRepoPath(pathPrefix, { allowEmpty: true });
    const safeMax = clampInt(maxEntries, DEFAULT_TREE_ENTRIES, 1, MAX_TREE_ENTRIES);

    const authorizedRepo = await assertAuthorizedRepo(ownerId, safeOwner, safeRepo, { signal });
    if (!safeRef) {
      safeRef = assertValidRef(authorizedRepo.defaultBranch || "main") || "main";
    }

    const epoch = await getCacheEpoch(ownerId);
    const treeCacheKey = redisTreeKey(ownerId, safeOwner, safeRepo, safeRef, recursive, epoch);
    let data = null;
    if (redis?.isReady && typeof redis.get === "function") {
      try {
        const encrypted = await redis.get(treeCacheKey);
        if (encrypted) {
          const decoded = decryptPayload(encrypted, `gh-tree:${ownerId}`, resolvedKey);
          if (decoded && Array.isArray(decoded.tree)) data = decoded;
        }
      } catch {}
    }

    if (!data) {
      const encodedRef = encodeURIComponent(safeRef);
      const querySuffix = recursive ? "?recursive=1" : "";
      data = await githubGet(
        ownerId,
        `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/git/trees/${encodedRef}${querySuffix}`,
        { signal }
      );
      if (redis?.isReady && typeof redis.set === "function" && Array.isArray(data?.tree) && (await getCacheEpoch(ownerId)) === epoch) {
        const trimmedCachePayload = {
          truncated: Boolean(data.truncated),
          tree: data.tree.slice(0, 2000).map((item) => ({
            path: String(item?.path || ""),
            type: String(item?.type || ""),
            size: Number.isFinite(Number(item?.size)) ? Number(item.size) : null,
          })),
        };
        const encrypted = encryptPayload(trimmedCachePayload, `gh-tree:${ownerId}`, resolvedKey);
        await redis.set(treeCacheKey, encrypted, { EX: TREE_CACHE_TTL_SECONDS }).catch(() => {});
      }
    }
    const rawTree = Array.isArray(data?.tree) ? data.tree : [];
    const prefixWithSlash = safePrefix ? `${safePrefix}/` : "";
    const filtered = safePrefix
      ? rawTree.filter((item) => item?.path === safePrefix || String(item?.path || "").startsWith(prefixWithSlash))
      : rawTree;

    const entries = filtered.slice(0, safeMax).map((item) => ({
      path: String(item.path || ""),
      type: item.type === "tree" ? "dir" : (item.type === "blob" ? "file" : String(item.type || "")),
      size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
    }));

    return {
      owner: safeOwner,
      repo: safeRepo,
      ref: safeRef,
      path: safePrefix || "",
      truncated: Boolean(data?.truncated) || filtered.length > safeMax,
      totalMatched: filtered.length,
      entries,
    };
  }

  async function readFile(ownerId, { owner = "", repo = "", path: filePath = "", ref = null, maxChars = DEFAULT_FILE_CHARS, signal = undefined } = {}) {
    const safeOwner = assertValidOwner(owner);
    const safeRepo = assertValidRepo(repo);
    const safePath = sanitizeRepoPath(filePath, { allowEmpty: false });
    const safeRef = assertValidRef(ref);
    const safeMaxChars = clampInt(maxChars, DEFAULT_FILE_CHARS, 200, MAX_FILE_CHARS_LIMIT);

    await assertAuthorizedRepo(ownerId, safeOwner, safeRepo, { signal });

    const encodedPath = encodeRepoPath(safePath);
    const query = safeRef ? `?ref=${encodeURIComponent(safeRef)}` : "";
    const data = await githubGet(
      ownerId,
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/contents/${encodedPath}${query}`,
      { signal }
    );

    if (Array.isArray(data)) {
      return {
        owner: safeOwner,
        repo: safeRepo,
        path: safePath,
        type: "dir",
        entries: data.slice(0, 100).map((item) => ({
          name: String(item.name || ""),
          path: String(item.path || ""),
          type: item.type === "dir" ? "dir" : "file",
          size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
        })),
      };
    }

    if (data?.type !== "file") {
      throw Object.assign(new Error("Unsupported GitHub content type"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const sizeBytes = Number(data.size || 0);
    if (sizeBytes > MAX_FILE_BYTES) {
      throw Object.assign(new Error("File exceeds maximum readable size"), { code: "FILE_TOO_LARGE", status: 413 });
    }
    if (data.encoding !== "base64" || typeof data.content !== "string") {
      throw Object.assign(new Error("Binary or unencoded file cannot be read"), { code: "UNSUPPORTED_FILE_TYPE", status: 415 });
    }

    const buf = Buffer.from(data.content.replace(/\s+/g, ""), "base64");
    if (buf.length > MAX_FILE_BYTES) {
      throw Object.assign(new Error("File exceeds maximum readable size"), { code: "FILE_TOO_LARGE", status: 413 });
    }
    if (buf.includes(0)) {
      throw Object.assign(new Error("Binary file cannot be read as text"), { code: "UNSUPPORTED_FILE_TYPE", status: 415 });
    }

    const fullText = sanitizeControlChars(buf.toString("utf8"), { preserveNewlines: true });
    const truncated = fullText.length > safeMaxChars;
    return {
      owner: safeOwner,
      repo: safeRepo,
      path: String(data.path || safePath),
      type: "file",
      sha: String(data.sha || ""),
      size: sizeBytes,
      truncated,
      content: truncated ? fullText.slice(0, safeMaxChars) : fullText,
      url: sanitizeHttpUrl(data.html_url),
    };
  }

  async function listCommits(ownerId, { owner = "", repo = "", sha = null, path: filePath = "", perPage = DEFAULT_PER_PAGE, page = 1, signal = undefined } = {}) {
    const safeOwner = assertValidOwner(owner);
    const safeRepo = assertValidRepo(repo);
    const safeSha = assertValidRef(sha);
    const safePath = sanitizeRepoPath(filePath, { allowEmpty: true });
    const safePage = clampInt(page, 1, 1, 100);
    const safePerPage = clampInt(perPage, DEFAULT_PER_PAGE, 1, MAX_PER_PAGE);

    await assertAuthorizedRepo(ownerId, safeOwner, safeRepo, { signal });

    const params = new URLSearchParams({
      page: String(safePage),
      per_page: String(safePerPage),
    });
    if (safeSha) params.set("sha", safeSha);
    if (safePath) params.set("path", safePath);

    const data = await githubGet(
      ownerId,
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/commits?${params.toString()}`,
      { signal }
    );
    const list = Array.isArray(data) ? data : [];
    return {
      owner: safeOwner,
      repo: safeRepo,
      page: safePage,
      perPage: safePerPage,
      commits: list.slice(0, safePerPage).map((c) => ({
        sha: String(c.sha || "").slice(0, 40),
        shortSha: String(c.sha || "").slice(0, 7),
        message: sanitizeControlChars(c.commit?.message || "", { preserveNewlines: true }).slice(0, 500),
        author: sanitizeControlChars(c.commit?.author?.name || c.author?.login || "", { preserveNewlines: false }).slice(0, 120),
        date: c.commit?.author?.date || null,
        url: sanitizeHttpUrl(c.html_url),
      })),
    };
  }

  async function listIssues(ownerId, { owner = "", repo = "", state = "open", labels = "", perPage = DEFAULT_PER_PAGE, page = 1, signal = undefined } = {}) {
    const safeOwner = assertValidOwner(owner);
    const safeRepo = assertValidRepo(repo);
    const safeState = VALID_STATES.has(state) ? state : "open";
    const safePage = clampInt(page, 1, 1, 100);
    const safePerPage = clampInt(perPage, DEFAULT_PER_PAGE, 1, MAX_PER_PAGE);
    const cleanLabels = String(labels || "").trim();

    await assertAuthorizedRepo(ownerId, safeOwner, safeRepo, { signal });

    const params = new URLSearchParams({
      state: safeState,
      page: String(safePage),
      per_page: String(safePerPage),
    });
    if (cleanLabels && LABEL_FILTER_RE.test(cleanLabels)) {
      params.set("labels", cleanLabels);
    }

    const data = await githubGet(
      ownerId,
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/issues?${params.toString()}`,
      { signal }
    );
    const list = Array.isArray(data) ? data : [];
    const issuesOnly = list.filter((item) => item && !item.pull_request);
    return {
      owner: safeOwner,
      repo: safeRepo,
      state: safeState,
      page: safePage,
      perPage: safePerPage,
      issues: issuesOnly.slice(0, safePerPage).map((i) => ({
        number: Number(i.number),
        title: sanitizeControlChars(i.title || "", { preserveNewlines: false }).slice(0, 240),
        state: String(i.state || ""),
        author: sanitizeControlChars(i.user?.login || "", { preserveNewlines: false }).slice(0, 120),
        labels: Array.isArray(i.labels)
          ? i.labels.map((l) => sanitizeControlChars(typeof l === "string" ? l : (l?.name || ""), { preserveNewlines: false })).filter(Boolean).slice(0, 10)
          : [],
        comments: Number(i.comments || 0),
        createdAt: i.created_at || null,
        updatedAt: i.updated_at || null,
        bodySnippet: i.body ? sanitizeControlChars(i.body, { preserveNewlines: true }).slice(0, 500) : null,
        url: sanitizeHttpUrl(i.html_url),
      })),
    };
  }

  async function listPullRequests(ownerId, { owner = "", repo = "", state = "open", perPage = DEFAULT_PER_PAGE, page = 1, signal = undefined } = {}) {
    const safeOwner = assertValidOwner(owner);
    const safeRepo = assertValidRepo(repo);
    const safeState = VALID_STATES.has(state) ? state : "open";
    const safePage = clampInt(page, 1, 1, 100);
    const safePerPage = clampInt(perPage, DEFAULT_PER_PAGE, 1, MAX_PER_PAGE);

    await assertAuthorizedRepo(ownerId, safeOwner, safeRepo, { signal });

    const params = new URLSearchParams({
      state: safeState,
      page: String(safePage),
      per_page: String(safePerPage),
    });
    const data = await githubGet(
      ownerId,
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/pulls?${params.toString()}`,
      { signal }
    );
    const list = Array.isArray(data) ? data : [];
    return {
      owner: safeOwner,
      repo: safeRepo,
      state: safeState,
      page: safePage,
      perPage: safePerPage,
      pullRequests: list.slice(0, safePerPage).map((pr) => ({
        number: Number(pr.number),
        title: sanitizeControlChars(pr.title || "", { preserveNewlines: false }).slice(0, 240),
        state: String(pr.state || ""),
        draft: Boolean(pr.draft),
        author: sanitizeControlChars(pr.user?.login || "", { preserveNewlines: false }).slice(0, 120),
        head: sanitizeControlChars(pr.head?.ref || "", { preserveNewlines: false }).slice(0, 120),
        base: sanitizeControlChars(pr.base?.ref || "", { preserveNewlines: false }).slice(0, 120),
        createdAt: pr.created_at || null,
        updatedAt: pr.updated_at || null,
        mergedAt: pr.merged_at || null,
        bodySnippet: pr.body ? sanitizeControlChars(pr.body, { preserveNewlines: true }).slice(0, 500) : null,
        url: sanitizeHttpUrl(pr.html_url),
      })),
    };
  }

  return {
    isConfigured,
    getConfigSummary,
    getInstallUrl,
    getOAuthAuthorizeUrl,
    verifyAndConnectFromCode,
    getInstallationAccessToken,
    getStatus,
    isConnected,
    getCachedRepos,
    disconnect,
    deleteAllByOwner,
    listRepos,
    getRepoTree,
    readFile,
    listCommits,
    listIssues,
    listPullRequests,
  };
}
