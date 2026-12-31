import "./src/services/security/paid-api-tests.js";
import "dotenv/config";
import { LEGAL_REVISION } from "./public/legal-revision.js";
import { hasOpenAIConfiguration } from "./src/services/ai/config.js";
import { publicAskErrorCode } from './src/http/ask-errors.js';
import { sanitizeAskGroundingMetadata } from './src/services/ai/ask-grounding.js';
import { createAskHandler, createAskCancelHandler } from './src/http/ask-handler.js';
import { createAskRunStreamHandler } from './src/http/ask-run-stream.js';
import { createAskResponsesService } from './src/services/ai/ask-responses.js';
import { createAskRunManager } from './src/services/ai/ask-run-manager.js';
import { createAskWorker } from './src/services/ai/ask-worker.js';
import { readTenantObject } from "./src/http/r2-storage.js";
import { z } from "zod";
import { EmptyBodySchema } from "./src/domain/strategy.js";
import { isR2Configured, testR2Connection } from "./src/http/r2-storage.js";
import express from "express";
import { createHash } from "node:crypto";
import { maintenanceMiddleware } from "./src/http/maintenance.js";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { FileUserRepository } from "./src/repositories/file-user-repository.js";
import { FileAuthStore, RedisAuthStore } from "./src/auth/auth-store.js";
import { PasswordResetEmailService } from "./src/auth/email-service.js";
import { BuildCompletionEmails } from "./src/services/build-completion-emails.js";
import { createIdentityMiddleware, enforcePendingRegistrationGate, requireAuth } from "./src/http/auth-middleware.js";
import { hasVerifiedWorkspaceIdentity } from "./src/auth/workspace-identity.js";
import { guestSession, shouldIssueGuestCookie } from "./src/http/session.js";
import { authErrorHandler, createAuthRouter } from "./src/http/auth-router.js";
import {
  createStrategyRouter, readBuildGenerationExecution,
  strategyErrorHandler,
} from "./src/http/strategy-router.js";
import { FileStrategyRepository } from "./src/repositories/file-strategy-repository.js";
import { FileChatRepository } from "./src/repositories/file-chat-repository.js";
import { LegacyAccountData } from "./src/repositories/legacy-account-data.js";
import { FilePlannerRepository } from "./src/repositories/file-planner-repository.js";
import { createPlannerRouter } from "./src/http/planner-router.js";
import { getOpenAIClient } from "./src/services/ai/client.js";
import { buildAdaptiveRoutingEnabled } from "./src/services/ai/build-decision-router.js";
import { httpStatusOf, publicErrorCode, publicErrorMessage } from "./src/http/error-response.js";
import { geminiFileCache } from "./src/services/ai/gemini-file-cache.js";
import { FileAiLearningRepository } from "./src/repositories/file-ai-learning-repository.js";
import { LearningLoopService } from "./src/services/learning/learning-loop-service.js";
import { createAiLearningAdminRouter, createAiLearningSignalRouter } from "./src/http/ai-learning-router.js";
import { FileTelemetryRepository } from "./src/repositories/file-telemetry-repository.js";
import { TelemetryService } from "./src/services/telemetry/telemetry-service.js";
import { createTelemetryAdminRouter, createTelemetryClientRouter } from "./src/http/telemetry-router.js";
import { createAdminMfaRouter } from "./src/auth/admin-mfa.js";
import {
  validateSecurityConfig,
  ensureStartupRedisConnection,
  guestAskPerMinuteLimit,
  guestAskIpPerMinuteLimit,
  guestBuildPerMinuteLimit,
} from "./src/services/security/config.js";
import { AiPolicy, ASK_REQUESTS_PER_MINUTE, createReplayResourceCheck, normalizeClientIpToSubnet } from "./src/services/security/ai-policy.js";
import {
  createBackgroundExecutionLimiter,
  createBackgroundLimitStatusHandler,
} from "./src/services/security/background-execution-limits.js";
import { configureProviderPolicy } from "./src/services/security/provider-policy.js";
import { CleanupQueue } from "./src/services/security/cleanup-queue.js";
import { DurableStore } from "./src/services/security/durable-store.js";
import { createRedisPubSubHub } from "./src/services/security/redis-pubsub-hub.js";
import { PrivacyPolicy } from "./src/services/security/privacy-policy.js";
import { ResearchJobStore } from "./src/services/security/research-job-store.js";
import { createRequireAdmin } from "./src/http/admin-authorization.js";
import { createClient } from "redis";
import { ArtifactRepository } from "./src/repositories/artifact-repository.js";
import { createAskExecutionGuard } from "./src/http/ask-execution-guard.js";
import { DistributedResearchService as ResearchService } from "./src/services/ai/distributed-research.js";
import { createResearchRouter } from "./src/http/research-router.js";
import { createAgentService } from "./src/services/ai/agent-service.js";
import { createAgentRouter } from "./src/http/agent-router.js";
import { createCloudTasksService } from "./src/services/infra/cloud-tasks.js";
import { createMaintenance } from "./src/services/infra/maintenance.js";
import { createInternalTasksRouter } from "./src/http/internal-tasks-router.js";
import { coordinateServerShutdown } from "./src/services/infra/shutdown.js";
import { syncCoreStores } from "./src/services/infra/startup-sync.js";
import { createGitHubConnector } from "./src/services/connectors/github-connector.js";
import { createGoogleDriveConnector } from "./src/services/connectors/google-drive-connector.js";
import { createComposioConnector } from "./src/services/connectors/composio-connector.js";
import { createNotionConnector } from "./src/services/connectors/notion-connector.js";
import { createConnectorsRouter } from "./src/http/connectors-router.js";
import { createSplitViewRouter, guardSplitAsk } from "./src/http/split-view-router.js";
import { createSplitView } from "./src/services/ai/split-view.js";
import { LOCAL_ORIGIN } from "./src/services/security/local-runtime.js";
import { GuestRetention } from "./src/services/security/guest-retention.js";

validateSecurityConfig();

const isProduction = process.env.NODE_ENV === "production";
const localRuntime = process.env.NODE_ENV === "development" && process.env.HELMER_LOCAL_RUNTIME === "true" &&
  process.env.APP_URL === LOCAL_ORIGIN && process.env.PORT === "5050" && process.env.HELMER_LISTEN_HOST === "127.0.0.1";

// ES module üçün __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 🔥 REDIS (Cache & Session store)
const redis = process.env.REDIS_URL
  ? createClient({
      url: process.env.REDIS_URL,
      pingInterval: 30000,
      socket: {
        keepAlive: true,
        keepAliveInitialDelay: 15000,
        connectTimeout: 10000,
        reconnectStrategy: (retries) => Math.min(250 * 2 ** Math.min(retries, 6), 10000),
      },
    })
  : null;
const pubsubHub = createRedisPubSubHub(redis);

// Event listeners — createClient-dən SONRA gəlməlidir
redis?.on("connect", () => console.log("🔥 Redis connected"));
redis?.on("error", (err) => console.error("❌ Redis error:", { name: err?.name, code: err?.code }));

// İstehsal və ya REQUIRE_REDIS=true olduqda fail-closed Redis bağlantısı
await ensureStartupRedisConnection(redis, process.env);

const app = express();
app.disable("x-powered-by");
const cloudTasks = createCloudTasksService();
// Mount Cloud Tasks worker endpoints BEFORE session/auth, CORS, CSRF, public rate-limiter and aiPolicy.
let internalTasksHandler = null;
app.use("/internal/tasks", (req, res, next) => {
  if (!internalTasksHandler) {
    return res.status(503).json({ code: "INTERNAL_TASKS_NOT_READY" });
  }
  return internalTasksHandler(req, res, next);
});
const trustProxyHopsRaw = Number(process.env.TRUST_PROXY_HOPS);
const trustProxyHops = Number.isInteger(trustProxyHopsRaw) && trustProxyHopsRaw >= 0 && trustProxyHopsRaw <= 5 ? trustProxyHopsRaw : 1;
app.set("trust proxy", localRuntime ? false : trustProxyHops);
if (localRuntime) {
  app.use((req, res, next) => {
    if (req.get("Host")?.toLowerCase() !== new URL(LOCAL_ORIGIN).host) {
      return res.status(421).json({ code: "INVALID_LOCAL_HOST" });
    }
    // Loopback is directly exposed to the browser, with no trusted proxy.
    for (const name of ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "forwarded"]) delete req.headers[name];
    next();
  });
}
// Operational timings contain no account identifiers, prompts or outputs.
app.use((req, res, next) => {
  if (req.method === "POST" && req.path === "/api/ask") {
    req.askTimings = { startedAt: Date.now() };
    res.once("finish", () => {
      const { startedAt, ...timings } = req.askTimings;
      console.log("[Ask timing]", JSON.stringify({ ...timings, authenticated: Boolean(req.user), status: res.statusCode, totalMs: Date.now() - startedAt }));
    });
  }
  next();
});

const APP_PORT = process.env.PORT || 8080;
const APP_URL = process.env.APP_URL || `http://localhost:${APP_PORT}`;

function normalizeOrigin(value) {
  try {
    return new URL(String(value || '').trim()).origin;
  } catch {
    return String(value || '').trim().replace(/\/+$/, '');
  }
}

const configuredOrigins = [
  ...String(process.env.ALLOWED_ORIGINS || '').split(','),
  ...String(process.env.TRUSTED_ORIGINS || '').split(','),
].map(normalizeOrigin).filter(Boolean);

let appOrigin = '';
try {
  appOrigin = normalizeOrigin(new URL(APP_URL).origin);
} catch {}

const defaultOrigins = [
  appOrigin,
  'https://helmeros.com',
  'https://www.helmeros.com',
].filter(Boolean);

const trustedOrigins = new Set([...defaultOrigins, ...configuredOrigins]);

function isTrustedRequestOrigin(req, origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  if (process.env.NODE_ENV === "development" && localRuntime) return normalized === LOCAL_ORIGIN;
  if (process.env.NODE_ENV === 'production' && !normalized.startsWith('https://')) return false;
  if (process.env.NODE_ENV !== 'production' && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(normalized)) {
    return true;
  }
  return trustedOrigins.has(normalized);
}

app.use((req, res, next) => {
  res.set({
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com https://www.gstatic.com https://challenges.cloudflare.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style https://apis.google.com; img-src 'self' data: https://*.googleusercontent.com https://lh3.googleusercontent.com https://*.gstatic.com; connect-src 'self' https://accounts.google.com https://apis.google.com https://docs.google.com https://www.googleapis.com https://challenges.cloudflare.com https://cloudflareinsights.com; font-src 'self' data: https://fonts.gstatic.com; frame-src https://accounts.google.com https://docs.google.com https://drive.google.com https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  });
  next();
});
app.use(maintenanceMiddleware);
app.use(cors((req, callback) => {
  const origin = req.get("Origin");
  const exposedHeaders = ["X-Helmer-Ask-Run-Id", "X-Helmer-Ask-Chat-Id"];
  if (!origin || isTrustedRequestOrigin(req, origin)) {
    return callback(null, { credentials: true, origin: origin || false, exposedHeaders });
  }
  return callback(null, { credentials: false, origin: false });
}));
app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const secFetchSite = req.get("sec-fetch-site");
  if (secFetchSite && ["cross-site"].includes(secFetchSite.toLowerCase())) {
    return res.status(403).json({ error: "Kənar domen sorğusu rədd edildi.", code: "CSRF_CROSS_SITE_REJECTED" });
  }
  const source = req.get("Origin") || (() => {
    try { return new URL(req.get("Referer")).origin; } catch { return ""; }
  })();
  if (source && isTrustedRequestOrigin(req, source)) return next();
  if (!source && process.env.NODE_ENV !== "production") return next();
  return res.status(403).json({ error: "Sorğunun mənbəyi təsdiqlənmədi.", code: "CSRF_ORIGIN_REJECTED" });
});



// 🔍 SEO & Webmaster Discovery Endpoints
app.get("/robots.txt", (req, res) => {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  return res.sendFile(path.join(__dirname, "public", "robots.txt"));
});

app.get("/sitemap.xml", (req, res) => {
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  return res.sendFile(path.join(__dirname, "public", "sitemap.xml"));
});

app.get("/manifest.json", (req, res) => {
  res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  return res.sendFile(path.join(__dirname, "public", "manifest.json"));
});

// 🩺 Health & Readiness Diagnostics
let shuttingDown = false;
const healthHandler = (req, res) => {
  const redisRequired = Boolean(process.env.REDIS_URL || process.env.REQUIRE_REDIS === "true");
  if (shuttingDown) {
    return res.status(503).json({
      status: "shutting_down",
      app: "Helmer",
      timestamp: new Date().toISOString(),
    });
  }
  const unavailable = process.env.NODE_ENV === "production" && redisRequired && !redis?.isReady;
  if (unavailable) res.status(503);
  return res.json({
    status: unavailable ? "unavailable" : "ok",
    app: "Helmer",
    storage: {
      r2Configured: isR2Configured(),
      redisReady: Boolean(redis?.isReady),
    },
    decisionRouter: { configured: false, active: false, mode: "disabled" },
    timestamp: new Date().toISOString(),
  });
};
const liveHandler = (req, res) => {
  if (shuttingDown) {
    return res.status(503).json({
      status: "shutting_down",
      app: "Helmer",
      timestamp: new Date().toISOString(),
    });
  }
  return res.json({
    status: "alive",
    app: "Helmer",
    timestamp: new Date().toISOString(),
  });
};
app.get("/live", liveHandler);
app.get("/api/health", healthHandler);
app.get("/ready", healthHandler);

app.get(["/favicon.ico", "/favicon.png", "/MarketifyAINewFavicon.png", "/MarketifyAIpwaicon.png", "/pwa-icon.png"], (req, res) => {
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  return res.sendFile(path.join(__dirname, "public", "MarketifyAINewFavicon.png"));
});

// Protect direct static access to admin template and assets
const PROTECTED_ADMIN_ASSETS = new Set(["/index_admin.html", "/admin.js", "/admin.css", "/admin-mfa.html", "/admin-mfa.js"]);
const publicStaticHandler = express.static("public", {
  index: false,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    } else if (filePath.endsWith(".css") || filePath.endsWith(".js")) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    }
  },
});

app.use((req, res, next) => {
  let staticPath;
  try { staticPath = path.posix.normalize(decodeURIComponent(req.path).replaceAll("\\", "/")).toLowerCase(); }
  catch { return res.status(400).end(); }
  if (PROTECTED_ADMIN_ASSETS.has(staticPath)) {
    // Skip public static serving; guarded by requireAdmin routes downstream
    return next();
  }
  return publicStaticHandler(req, res, next);
});

const openai = hasOpenAIConfiguration() ? getOpenAIClient() : null;

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const STRATEGIES_PATH = path.join(DATA_DIR, "strategies.json");
const CHATS_PATH = path.join(DATA_DIR, "chats.json");
const PLANNER_PATH = path.join(DATA_DIR, "planner.json");
const USERS_PATH = path.join(DATA_DIR, "users.json");
const AUTH_STORE_PATH = path.join(DATA_DIR, "auth-store.json");
const LEGAL_REPORTS_PATH = path.join(DATA_DIR, "legal_reports.json");
const AI_LEARNING_PATH = path.join(DATA_DIR, "ai-learning-v1.json");
const TELEMETRY_PATH = path.join(DATA_DIR, "telemetry.json");
const strategyRepository = new FileStrategyRepository(STRATEGIES_PATH, redis);
const chatRepository = new FileChatRepository(CHATS_PATH, redis);
const askRunManager = createAskRunManager({ redis, pubsubHub });
const durableStore = new DurableStore(path.join(DATA_DIR, 'security-v4'));
const buildJobStore = new DurableStore(path.join(DATA_DIR, 'build-jobs-v1'), { prefix: 'build-jobs-v1', scoped: true });
const researchJobStore = new ResearchJobStore(path.join(DATA_DIR, 'research-jobs-v1'));
const artifactRepository = new ArtifactRepository(path.join(DATA_DIR, "artifacts"), redis);
chatRepository.artifactRepository = artifactRepository;
geminiFileCache.redis = redis;
const cleanupQueue = new CleanupQueue(durableStore, artifactRepository, geminiFileCache, researchJobStore, redis);
chatRepository.cleanupQueue = cleanupQueue;
const plannerRepository = new FilePlannerRepository(PLANNER_PATH, redis);
const legacyAccountData = new LegacyAccountData(DATA_DIR);
const guestRetention = new GuestRetention([
  { repo: strategyRepository, prefix: 'strategies-v1', directory: path.join(DATA_DIR, 'strategies') },
  { repo: chatRepository, prefix: 'chats-v1', directory: path.join(DATA_DIR, 'chats'), chats: true },
  { repo: plannerRepository, prefix: 'planner-v1', directory: path.join(DATA_DIR, 'planner') },
]);
const userRepository = new FileUserRepository(USERS_PATH, redis);
/** @type {FileAuthStore | (RedisAuthStore & Partial<Pick<FileAuthStore, "read" | "syncFromR2">>)} */
const authStore = redis?.isReady ? new RedisAuthStore(redis) : new FileAuthStore(AUTH_STORE_PATH);
const aiLearningRepository = new FileAiLearningRepository(AI_LEARNING_PATH, redis);
const privacyPolicy = new PrivacyPolicy(userRepository, authStore);
const learningLoop = new LearningLoopService(aiLearningRepository, undefined, privacyPolicy);
const telemetryRepository = new FileTelemetryRepository(TELEMETRY_PATH, redis);
const telemetryService = new TelemetryService(telemetryRepository, privacyPolicy, { strategyRepository });
const emailService = new PasswordResetEmailService({ dataDir: DATA_DIR });
const buildCompletionEmails = new BuildCompletionEmails({
  store: buildJobStore, users: userRepository, strategies: strategyRepository, email: emailService, appUrl: APP_URL,
});
const staticAdminIds = new Set(
  String(process.env.ADMIN_USER_IDS || '').split(',').map(value => value.trim()).filter(Boolean)
);
const resolvedAdminUserIds = new Set();
const adminUsernames = new Set([
  ...staticAdminIds,
]);

async function refreshAdminIdentities(preloadedStore = null) {
  const candidateNames = new Set(
    String(process.env.ADMIN_USERNAMES || '')
      .split(',')
      .map(v => v.trim().toLowerCase().replace(/^@+/, ''))
      .filter(Boolean)
  );
  if (candidateNames.size === 0) return;
  try {
    const store = Array.isArray(preloadedStore?.users)
      ? preloadedStore
      : await userRepository.readStore({ force: true });
    const { users } = store;
    const nextResolvedIds = new Set();
    for (const u of users || []) {
      const uName = (u.username || '').toLowerCase().replace(/^@+/, '');
      const uEmail = (u.email || '').toLowerCase();
      if (candidateNames.has(uName) || candidateNames.has(uEmail)) {
        if (u.emailVerifiedAt && (!u.status || u.status === 'active') && !u.scheduledDeletionAt) {
          nextResolvedIds.add(u.id);
        }
      }
    }
    for (const prevId of resolvedAdminUserIds) {
      if (!nextResolvedIds.has(prevId) && !staticAdminIds.has(prevId)) {
        adminUsernames.delete(prevId);
      }
    }
    resolvedAdminUserIds.clear();
    for (const id of nextResolvedIds) {
      resolvedAdminUserIds.add(id);
      adminUsernames.add(id);
    }
  } catch {}
}

async function syncAllStores() {
  return syncCoreStores({
    r2Configured: isR2Configured(),
    isProduction,
    userRepository,
    authStore,
    strategyRepository,
    chatRepository,
    plannerRepository,
    aiLearningRepository,
    telemetryRepository,
    refreshAdminIdentities,
  });
}

// Hourly expiry and retention work, leader-locked across replicas.
const maintenance = createMaintenance({
  redis,
  cloudTasks,
  steps: [
    () => refreshAdminIdentities(),
    () => userRepository.purgeExpiredAccounts({ strategyRepository, chatRepository, plannerRepository, legacyAccountData, aiLearningRepository, telemetryRepository, authStore, cleanupQueue, researchJobStore, agentService: agentAccountCleanup }),
    () => guestRetention.prune(),
    () => strategyRepository.pruneInactiveGroundedData(),
    () => chatRepository.pruneInactiveGroundedData(),
    () => cleanupQueue.process({ scheduled: true }),
    () => buildCompletionEmails.run(),
  ],
});
// Cloud Tasks runs this on user activity instead: idle instances have no CPU for timers.
const hourlyMaintenanceTimer = cloudTasks.isEnabled() ? null : setInterval(() => {
  void maintenance.run().catch(() => {});
}, 60 * 60 * 1000);
hourlyMaintenanceTimer?.unref();

// Keep ADMIN_USERNAMES allowlist synchronized across running replicas (every 5 minutes)
const adminRefreshTimer = setInterval(() => {
  refreshAdminIdentities().catch(() => {});
}, 5 * 60 * 1000);
adminRefreshTimer.unref();

const BUILD_BACKGROUND_EXECUTION_ENABLED = true;
const backgroundExecutionLimiter = createBackgroundExecutionLimiter({ redis });
const requireAdmin = createRequireAdmin(adminUsernames);
const allowParallelAskChats = true;
const aiPolicy = new AiPolicy({
  redis, allowParallelAskChats, allowParallelBuildAndResearch: BUILD_BACKGROUND_EXECUTION_ENABLED,
  canReplay: createReplayResourceCheck({
    chatRepository, strategyRepository,
    getResearchJob: (jobId, ownerId) => researchService.getJob(jobId, ownerId),
  }),
});
configureProviderPolicy(aiPolicy);


app.use((req, res, next) => guestSession(req, res, next, { issueCookie: shouldIssueGuestCookie(req) }));
app.use(createIdentityMiddleware({ authStore, userRepository }));
app.use(enforcePendingRegistrationGate);
app.use(privacyPolicy.middleware());
app.use(maintenance.middleware);
app.use((req, res, next) => {
  const rawPath = String(req.path || "");
  const normalizedPath = rawPath.replace(/\/{2,}/g, "/");
  if (/^\/api(?:\/|$)/i.test(normalizedPath) && rawPath.includes("//")) {
    return res.status(400).json({ code: "VALIDATION_ERROR", error: "Sorğu yolu düzgün deyil." });
  }
  return next();
});
app.use(['/api/ask', '/api/strategy', '/api/agent', '/api/connectors'], (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
app.use('/api/auth', express.json({ limit: '64kb' }));
const askResearchJsonParser = express.json({ limit: '64kb' });
const askGuestJsonParser = express.json({ limit: '512kb' });
const askAuthJsonParser = express.json({ limit: '25mb' });
const preParseAskWindows = new Map();
const preParseCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, history] of preParseAskWindows.entries()) {
    const valid = history.filter((ts) => now - ts < 60000);
    if (valid.length === 0) preParseAskWindows.delete(key);
    else preParseAskWindows.set(key, valid);
  }
}, 5 * 60 * 1000);
preParseCleanupTimer.unref();
async function askPreParseLoadGuard(req, res, next) {
  const isResearchSubpath = Boolean(req.baseUrl?.endsWith('/research')) || req.path === '/research' || req.path.startsWith('/research/');
  const maxBytes = isResearchSubpath
    ? 64 * 1024
    : (hasVerifiedWorkspaceIdentity(req.user) ? 25 * 1024 * 1024 : 512 * 1024);
  const contentLength = Number.parseInt(req.headers['content-length'] || '', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', error: 'Sorğu həcmi icazə verilən limiti aşır.' });
  }
  const isCreatePost = req.path === '/' || req.path === '/research' || req.path === '/research/';
  if (req.method === 'POST' && (isCreatePost || isResearchSubpath)) {
    if (isCreatePost && req.ownerId && typeof researchService?.hasActiveJobForOwner === 'function' && researchService.hasActiveJobForOwner(req.ownerId)) {
      return res.status(429).json({
        code: 'EXECUTION_BUSY',
        ...(isResearchSubpath ? { limitReason: 'RESEARCH_ALREADY_RUNNING' } : {}),
        error: 'Hazırda başqa tapşırıq icra olunur. Bir az sonra yenidən cəhd edin.',
        retryable: true,
      });
    }
    const actor = req.user?.id ? `user:${req.user.id}` : `ip:${getClientIp(req)}`;
    const preLimit = req.user?.id ? 60 : Math.max(guestAskIpPerMinuteLimit(), 25);
    const now = Date.now();
    if (redis?.isReady && typeof redis.eval === 'function') {
      try {
        const bucket = Math.floor(now / 60000);
        const rlKey = `ask:preparse:${createHash('sha256').update(actor).digest('hex').slice(0, 32)}:${bucket}`;
        const count = Number(await redis.eval(
          "local c = redis.call('incr', KEYS[1]); if tonumber(c) == 1 then redis.call('pexpire', KEYS[1], ARGV[1]); end; return c",
          { keys: [rlKey], arguments: ['60000'] },
        ));
        if (Number.isFinite(count) && count > preLimit) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(((bucket + 1) * 60000 - now) / 1000))));
          return res.status(429).json({ code: 'RATE_LIMITED', error: 'Hazırda çox sayda Ask sorğusu göndərilib. Zəhmət olmasa bir neçə dəqiqə sonra yenidən cəhd edin.' });
        }
        if (Number.isSafeInteger(count) && count > 0) return next();
      } catch {
        // Use the local rolling window if Redis fails before parsing.
      }
    }
    const history = (preParseAskWindows.get(actor) || []).filter((ts) => now - ts < 60000);
    if (history.length >= preLimit) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((history[0] + 60000 - now) / 1000))));
      return res.status(429).json({ code: 'RATE_LIMITED', error: 'Hazırda çox sayda Ask sorğusu göndərilib. Zəhmət olmasa bir neçə dəqiqə sonra yenidən cəhd edin.' });
    }
    history.push(now);
    preParseAskWindows.set(actor, history);
  }
  return next();
}
app.use('/api/ask/research', askPreParseLoadGuard, askResearchJsonParser);
app.use('/api/ask', (req, res, next) => {
  if (req.path === '/research' || req.path.startsWith('/research/')) return next();
  return askPreParseLoadGuard(req, res, (err) => {
    if (err) return next(err);
    return hasVerifiedWorkspaceIdentity(req.user) ? askAuthJsonParser(req, res, next) : askGuestJsonParser(req, res, next);
  });
});
app.post('/api/strategy/export/pdf', express.json({ limit: 1_500_000 }));
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ limit: '64kb', extended: false }));
const MAX_JSON_ARRAY_LENGTH = 250;
const MAX_JSON_OBJECT_KEYS = 250;
const MAX_JSON_DEPTH = 14;
const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function hasOversizedJsonCollection(value, depth = 0) {
  if (!value || typeof value !== 'object') return false;
  if (depth > MAX_JSON_DEPTH) return true;
  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_ARRAY_LENGTH) return true;
    for (let i = 0; i < value.length; i += 1) {
      if (hasOversizedJsonCollection(value[i], depth + 1)) return true;
    }
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_JSON_OBJECT_KEYS) return true;
  for (let i = 0; i < keys.length; i += 1) {
    if (DANGEROUS_JSON_KEYS.has(keys[i])) return true;
    if (hasOversizedJsonCollection(value[keys[i]], depth + 1)) return true;
  }
  return false;
}
app.use((req, res, next) => {
  if (req.body && typeof req.body === 'object' && hasOversizedJsonCollection(req.body)) {
    return res.status(400).json({ error: 'Sorğu parametrləri həddi aşır.', code: 'VALIDATION_ERROR' });
  }
  next();
});
const splitView = createSplitView({
  enabled: process.env.HELMER_SPLIT_VIEW === "true",
  redis, pubsubHub, chats: chatRepository, strategies: strategyRepository, linkedGroundedAsk: true,
  recoverGeneration: (ownerId, idempotencyKey) => readBuildGenerationExecution(strategyRepository, { ownerId, idempotencyKey, redis }),
  requireRedis: process.env.NODE_ENV === "production",
});
app.post("/api/ask", guardSplitAsk(splitView));
app.use(aiPolicy.middleware());
app.use("/api/split-view", createSplitViewRouter(splitView, { rateLimit: askRateLimit(48, 60_000, "split-view") }));
// Durable Build background execution restored with Redis + R2 checkpoints, dispatch-intent fencing, and shutdown grace.

app.get('/api/security/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    guest: !req.user,
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || null,
    guestAskPerMinuteLimit: guestAskPerMinuteLimit(),
    guestBuildPerMinuteLimit: guestBuildPerMinuteLimit(),
    guestRetentionDays: 7,
    buildBackgroundExecutionEnabled: BUILD_BACKGROUND_EXECUTION_ENABLED,
  });
});
app.get(
  "/api/background-limits/status",
  requireAuth,
  askRateLimit(120, 60_000, "bg-limits-status"),
  createBackgroundLimitStatusHandler({ backgroundExecutionLimiter }),
);
const agentAccountCleanup = {
  disconnectAllForOwner: async (ownerId) => {
    await Promise.allSettled([
      agentService?.abortAllRunsForOwner?.(ownerId),
      githubConnector?.disconnect?.(ownerId),
      googleDriveConnector?.disconnect?.(ownerId),
      composioConnector?.disconnect?.(ownerId),
      notionConnector?.disconnect?.(ownerId),
    ]);
  },
  deleteAllByOwner: async (ownerId) => {
    await Promise.allSettled([
      agentService?.deleteAllByOwner?.(ownerId),
      githubConnector?.deleteAllByOwner?.(ownerId),
      googleDriveConnector?.deleteAllByOwner?.(ownerId),
      composioConnector?.deleteAllByOwner?.(ownerId),
      notionConnector?.deleteAllByOwner?.(ownerId),
    ]);
  },
};
app.use("/api/auth", createAuthRouter({
  userRepository,
  authStore,
  emailService,
  strategyRepository,
  chatRepository,
  plannerRepository,
  aiLearningRepository,
  legacyAccountData,
  appUrl: APP_URL,
  telemetryService,
  cleanupQueue,
  researchJobStore,
  agentService: agentAccountCleanup,
  hasActiveJobForOwner: ownerId => researchService.hasActiveJobForOwner(ownerId),
}));

app.use("/api/auth/admin-mfa", createAdminMfaRouter({
  users: userRepository,
  store: authStore,
  adminIds: adminUsernames,
  audit: async (actorId, action, details) => {
    try {
      console.log(`[Admin MFA Audit] actor=${actorId} action=${action} time=${new Date().toISOString()}`);
    } catch {}
  },
}));
const strategyRouter = createStrategyRouter(strategyRepository, learningLoop, {
  telemetryService, redis, pubsubHub, buildJobStore, splitView,
  buildCompletionEmails,
  backgroundExecutionLimiter,
  cloudTasks,
  userRepository,
  detachBuildOnDisconnect: BUILD_BACKGROUND_EXECUTION_ENABLED,
  preflightProviderCheck: true,
  hasActiveJobForOwner: ownerId => researchService.hasActiveJobForOwner(ownerId),
});
app.use("/api/strategy", strategyRouter);
const crudRateWindows = new Map();
function createCrudRateLimit(scope, maxRequests, windowSeconds) {
  const windowMs = windowSeconds * 1000;
  return async (req, res, next) => {
    const actor = req.ownerId || normalizeClientIpToSubnet(req.ip || req.socket?.remoteAddress || "127.0.0.1");
    const key = `${scope}:${actor}`;
    if (redis?.isReady) {
      try {
        const redisKey = `helmer:rate:crud:${createHash("sha256").update(key).digest("hex")}`;
        const [, rawCount] = await redis.multi()
          .set(redisKey, "0", { NX: true, EX: windowSeconds })
          .incr(redisKey)
          .exec();
        if (Number(rawCount) > maxRequests) {
          res.setHeader("Retry-After", String(windowSeconds));
          return res.status(429).json({ error: "Çox sayda sorğu göndərildi. Bir az sonra yenidən cəhd edin.", code: "RATE_LIMITED" });
        }
        return next();
      } catch {
        // Fallback to local window on transient Redis error
      }
    }
    const now = Date.now();
    const record = crudRateWindows.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > record.resetAt) {
      record.count = 0;
      record.resetAt = now + windowMs;
    }
    record.count += 1;
    crudRateWindows.set(key, record);
    if (crudRateWindows.size > 5000) {
      for (const [k, v] of crudRateWindows.entries()) {
        if (now > v.resetAt) crudRateWindows.delete(k);
      }
    }
    if (record.count > maxRequests) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((record.resetAt - now) / 1000))));
      return res.status(429).json({ error: "Çox sayda sorğu göndərildi. Bir az sonra yenidən cəhd edin.", code: "RATE_LIMITED" });
    }
    return next();
  };
}

app.use("/api/planner", createCrudRateLimit("planner-crud", 120, 60), createPlannerRouter(plannerRepository, { strategyRepository, telemetryService }));
app.use("/api/learning/signals", createAiLearningSignalRouter(learningLoop));
app.use("/api/telemetry", createTelemetryClientRouter(telemetryService, { redis }));
app.use("/admin/api/telemetry", requireAuth, requireAdmin, createTelemetryAdminRouter(telemetryService));
app.use("/admin/api/ai-learning", requireAuth, requireAdmin, createAiLearningAdminRouter(learningLoop));
app.get("/admin/api/storage-status", requireAuth, requireAdmin, async (req, res) => {
  const r2Test = await testR2Connection();
  const userStore = await userRepository.readStore();
  const authData = typeof authStore.read === "function" ? await authStore.read() : null;
  return res.json({
    r2: r2Test,
    redis: {
      configured: Boolean(process.env.REDIS_URL),
      isReady: Boolean(redis?.isReady),
    },
    decisionRouter: { configured: false, active: false, mode: "disabled" },
    counts: {
      users: userStore?.users?.length || 0,
      activeSessions: Object.keys(authData?.sessions || {}).length,
    },
    buildAdaptiveRouting: { enabled: buildAdaptiveRoutingEnabled() },
    timestamp: new Date().toISOString(),
  });
});

const legalReportRateMap = new Map();
async function isLegalReportRateLimited(key) {
  if (redis?.isReady) {
    try {
      const redisKey = `helmer:rate:legal-report:${key}`;
      const [, rawCount] = await redis.multi()
        .set(redisKey, "0", { NX: true, EX: 600 })
        .incr(redisKey)
        .exec();
      const count = Number(rawCount);
      return count > 5;
    } catch {
      // Fallback to in-memory rate limiting on Redis error
    }
  }
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxAttempts = 5;
  const record = legalReportRateMap.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 0;
    record.resetAt = now + windowMs;
  }
  record.count += 1;
  legalReportRateMap.set(key, record);
  return record.count > maxAttempts;
}

// Periodic cleanup for legalReportRateMap to prevent memory leaks
const legalReportCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of legalReportRateMap.entries()) {
    if (now > record.resetAt) {
      legalReportRateMap.delete(key);
    }
  }
}, 5 * 60 * 1000);
legalReportCleanupTimer.unref();

async function mutateLegalReports(operation) {
  return durableStore.mutate('legal-reports', async current => {
    let reports = current;
    if (!reports) {
      if (isR2Configured()) reports = (await readTenantObject('legal_reports.json')).record || [];
      else {
        try { reports = JSON.parse(await fs.promises.readFile(LEGAL_REPORTS_PATH, 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; reports = []; }
      }
    }
    if (!Array.isArray(reports)) throw new Error('Invalid legal report store');
    const result = await operation(reports);
    return { value: reports, result };
  });
}
async function loadLegalReportsFromStore() { return mutateLegalReports(reports => reports); }

const LegalReportSchema = z.object({ issueType: z.string().trim().min(1).max(150), description: z.string().trim().min(5).max(5000), userEmail: z.union([z.string().email().max(254).refine((v) => !/[?&\u0000-\u001f\u007f]/.test(v)), z.literal('')]).optional(), messageContent: z.string().max(15000).optional(), model: z.string().max(100).optional() }).strict();
app.post("/api/legal-report", async (req, res) => {
  try {
    const ip = req.ip || req.socket?.remoteAddress || "127.0.0.1";
    const rateKey = `legal-report:${normalizeClientIpToSubnet(ip)}`;
    if (await isLegalReportRateLimited(rateKey)) {
      return res.status(429).json({
        error: "Çox sayda bildiriş göndərildi. Zəhmət olmasa bir az sonra yenidən cəhd edin.",
        code: "RATE_LIMITED",
      });
    }

    const parsed = LegalReportSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ code: 'VALIDATION_ERROR' });
    const { issueType, description, userEmail, messageContent, model } = parsed.data;

    if (!issueType || typeof issueType !== "string" || !issueType.trim()) {
      return res.status(400).json({ error: "Zəhmət olmasa problem növünü seçin.", code: "INVALID_ISSUE_TYPE" });
    }

    if (!description || typeof description !== "string" || description.trim().length < 5) {
      return res.status(400).json({
        error: "Zəhmət olmasa problem haqqında ən azı 5 simvoldan ibarət ətraflı məlumat daxil edin.",
        code: "INVALID_DESCRIPTION",
      });
    }

    if (description.trim().length > 5000) {
      return res.status(400).json({
        error: "Təsvir mətni 5000 simvoldan çox ola bilməz.",
        code: "DESCRIPTION_TOO_LONG",
      });
    }

    let cleanEmail = "";
    if (userEmail && typeof userEmail === "string" && userEmail.trim()) {
      cleanEmail = userEmail.trim();
      const emailRegex = /^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/;
      if (!emailRegex.test(cleanEmail) || cleanEmail.length > 254) {
        return res.status(400).json({
          error: "Düzgün bir e-poçt ünvanı daxil edin və ya boş buraxın.",
          code: "INVALID_EMAIL",
        });
      }
    } else if (req.user?.email) {
      cleanEmail = req.user.email;
    }

    const cleanIssueType = String(issueType).trim().slice(0, 150);
    const cleanDescription = String(description).trim().slice(0, 5000);
    const cleanMessageContent = messageContent ? String(messageContent).trim().slice(0, 15000) : "";
    const cleanModel = model ? String(model).trim().slice(0, 100) : "";
    const userName = req.user?.fullName || req.user?.username || (cleanEmail ? cleanEmail.split("@")[0] : "Anonim istifadəçi");
    const userId = req.user?.id || req.ownerId || "Qonaq";
    const userAgent = req.get("user-agent") || "";
    const timestamp = new Date().toISOString();

    // 1. Notify the configured legal-report recipient.
    try {
      await emailService.sendLegalReportEmail({
        language: req.user?.settings?.language || req.get("x-helmer-language"),
        issueType: cleanIssueType,
        description: cleanDescription,
        userEmail: cleanEmail,
        userName: req.user?.fullName || req.user?.username || (cleanEmail ? cleanEmail.split("@")[0] : undefined),
        userId: req.user?.id || req.ownerId,
        model: cleanModel,
        messageContent: cleanMessageContent,
        timestamp,
        userAgent,
        ip,
      });
    } catch {
      console.warn("⚠️ Legal report email dispatch failed");
    }

    // 2. Persist audit record in local data store & Cloudflare R2
    const MAX_LEGAL_REPORTS = 2000;
    try {
      await mutateLegalReports((reports) => {
        reports.unshift({
          id: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          issueType: cleanIssueType,
          description: cleanDescription,
          userEmail: cleanEmail,
          userName,
          userId,
          model: cleanModel,
          messageContent: cleanMessageContent,
          createdAt: timestamp,
          ip,
          userAgent,
          status: "received", // "received" | "in_review" | "resolved"
        });
        if (reports.length > MAX_LEGAL_REPORTS) {
          reports.length = MAX_LEGAL_REPORTS;
        }
      });
    } catch (saveErr) {
      throw saveErr;
    }

    return res.json({
      success: true,
      message: "Hüquqi probleminizlə bağlı müraciət qəbul edildi. Təşəkkür edirik!",
    });
  } catch (error) {
    console.error("❌ Legal report error:", { name: error?.name, code: error?.code });
    return res.status(500).json({
      error: "Müraciət göndərilərkən xəta baş verdi. Zəhmət olmasa bir az sonra yenidən cəhd edin.",
      code: "REPORT_FAILED",
    });
  }
});


app.get("/api/usage/stats", async (req, res, next) => {
  try {
    const result = await authStore.hitRateLimit(`usage:${aiPolicy.ipKey(req)}`, 60, 600);
    if (!result.allowed) return res.status(429).json({ code: "RATE_LIMITED" });
    res.set("Cache-Control", "no-store");
    next();
  } catch (error) { next(error); }
}, async (req, res) => {
  try {
    const [strategies, rawChats, tasks] = await Promise.all([
      strategyRepository.readAll(req.ownerId).catch(() => []),
      chatRepository.readAll(req.ownerId).catch(() => []),
      plannerRepository.list(req.ownerId).catch(() => []),
    ]);
    const chats = (rawChats || []).filter((c) => (c?.scope || "ask") !== "agent");

    const rawTzOffset = Number.parseInt(req.query.tzOffset, 10);
    const tzOffsetMinutes = Number.isFinite(rawTzOffset) ? Math.max(-840, Math.min(840, rawTzOffset)) : 0;
    const now = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;

    // Calculate local midnight in user's timezone:
    const localNow = new Date(now - tzOffsetMinutes * 60 * 1000);
    const localYear = localNow.getUTCFullYear();
    const localMonth = localNow.getUTCMonth();
    const localDate = localNow.getUTCDate();
    const todayStartUtc = Date.UTC(localYear, localMonth, localDate) + tzOffsetMinutes * 60 * 1000;

    const periods = {
      today: { start: todayStartUtc },
      "7d": { start: todayStartUtc - 6 * DAY_MS },
      "14d": { start: todayStartUtc - 13 * DAY_MS },
      "30d": { start: todayStartUtc - 29 * DAY_MS },
    };

    const buildEvents = [];
    for (const strat of (strategies || [])) {
      const stratCreated = new Date(strat.createdAt || strat.updatedAt || Date.now()).getTime();
      buildEvents.push({ type: "strategy_create", timestamp: stratCreated });

      if (Array.isArray(strat.versions)) {
        for (let i = 1; i < strat.versions.length; i++) {
          const v = strat.versions[i];
          const vCreated = new Date(v.createdAt || strat.updatedAt || Date.now()).getTime();
          buildEvents.push({ type: "strategy_refine", timestamp: vCreated });
        }
      }
    }

    const askEvents = [];
    for (const chat of (chats || [])) {
      if (Array.isArray(chat.messages)) {
        for (const msg of chat.messages) {
          const msgTime = new Date(msg.createdAt || chat.createdAt || Date.now()).getTime();
          if (msg.role === "user") {
            askEvents.push({ type: "ask_question", timestamp: msgTime });
          } else if (msg.role === "assistant") {
            askEvents.push({ type: "ask_response", timestamp: msgTime });
          }
        }
      }
    }

    const statsByPeriod = {};
    for (const [key, { start }] of Object.entries(periods)) {
      const pBuildEvents = buildEvents.filter((e) => e.timestamp >= start);
      const pAskEvents = askEvents.filter((e) => e.timestamp >= start);

      const strategiesCreated = pBuildEvents.filter((e) => e.type === "strategy_create").length;
      const strategyRefinements = pBuildEvents.filter((e) => e.type === "strategy_refine").length;
      const totalBuild = strategiesCreated + strategyRefinements;

      const askQuestions = pAskEvents.filter((e) => e.type === "ask_question").length;
      const askResponses = pAskEvents.filter((e) => e.type === "ask_response").length;
      const totalAsk = askQuestions + askResponses;

      statsByPeriod[key] = {
        totalOps: totalBuild + totalAsk,
        build: {
          total: totalBuild,
          strategiesCreated,
          refinements: strategyRefinements,
        },
        ask: {
          total: totalAsk,
          questions: askQuestions,
          responses: askResponses,
          activeChats: (chats || []).filter((c) => new Date(c.updatedAt || c.createdAt || 0).getTime() >= start).length,
        },
        activeProjects: (strategies || []).length,
        plannerTasksCount: (tasks || []).length,
      };
    }

    const dailyBreakdown = [];
    for (let i = 29; i >= 0; i--) {
      const dayStart = todayStartUtc - i * DAY_MS;
      const dayEnd = dayStart + DAY_MS;
      const dayDate = new Date(dayStart - tzOffsetMinutes * 60 * 1000);

      const dayBuild = buildEvents.filter((e) => e.timestamp >= dayStart && e.timestamp < dayEnd).length;
      const dayAsk = askEvents.filter((e) => e.timestamp >= dayStart && e.timestamp < dayEnd).length;

      const dateStr = dayDate.toLocaleDateString("az-AZ", { month: "short", day: "numeric", timeZone: "UTC" });
      const isoDate = dayDate.toISOString().slice(0, 10);

      dailyBreakdown.push({
        date: isoDate,
        label: i === 0 ? "Bugün" : dateStr,
        build: dayBuild,
        ask: dayAsk,
        total: dayBuild + dayAsk,
      });
    }

    return res.json({
      plan: {
        isUnlimited: true,
        planTitle: "Limitsiz İstifadə Planı",
        statusText: "Bütün AI Modelləri Aktivdir",
        badge: "Limitsiz Plan",
        accessLevel: "Məhdudiyyətsiz Tam Giriş",
        models: [
          {
            name: "Strateji Zəka Mühərriki",
            mode: "Build",
            status: "Limitsiz",
            description: "Dərin bazar, brendinq və satış strategiyalarının tam avtomatlaşdırılmış generasiyası.",
          },
          {
            name: "İnteraktiv AI Məsləhətçi",
            mode: "Ask",
            status: "Limitsiz",
            description: "Marketinq, böyümə və biznes suallarına real vaxt rejimində ekspert cavabları.",
          },
          {
            name: "Analitik Planlaşdırıcı & Eksport",
            mode: "Workspace",
            status: "Limitsiz",
            description: "PDF və elektron cədvəl eksportları, tapşırıq planlaması və limitsiz layihə yaddaşı.",
          },
        ],
      },
      statsByPeriod,
      dailyBreakdown,
      totals: {
        allTimeStrategies: (strategies || []).length,
        allTimeChats: (chats || []).length,
        allTimeTasks: (tasks || []).length,
      },
    });
  } catch (error) {
    console.error("Usage stats error:", { name: error?.name, code: error?.code });
    return res.status(500).json({ error: "İstifadə statistikasını əldə etmək mümkün olmadı." });
  }
});

app.use("/api/ask/chats", createCrudRateLimit("ask-chats-crud", 120, 60));
app.get("/api/ask/chats", async (req, res) => {
  try {
    const chats = await chatRepository.list(req.ownerId);
    return res.json({ chats });
  } catch (error) {
    console.error("Ask chats list error:", { code: publicAskErrorCode(error) });
    return res.status(500).json({ error: "Söhbətləri yükləmək mümkün olmadı." });
  }
});

app.get("/api/ask/chats/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(400).json({ error: "Söhbət ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
    }
    const [chat, activeRun, latestRun] = await Promise.all([
      chatRepository.getById(id, req.ownerId, { scope: "ask" }),
      askRunManager.getActiveRunForChat(req.ownerId, id),
      askRunManager.getLatestTerminalRunForChat?.(req.ownerId, id) || Promise.resolve(null),
    ]);
    if (!chat && !activeRun && !latestRun) return res.status(404).json({ error: "Söhbət tapılmadı." });
    return res.json({ chat: chat || null, activeRun: activeRun || null, latestRun: latestRun || null });
  } catch (error) {
    console.error("Ask chat get error:", { code: publicAskErrorCode(error) });
    return res.status(500).json({ error: "Söhbəti yükləmək mümkün olmadı." });
  }
});

app.delete("/api/ask/chats/:id", async (req, res) => {
  if (!EmptyBodySchema.safeParse(req.body ?? {}).success) return res.status(400).json({ code: "VALIDATION_ERROR" });
  try {
    const { id } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(400).json({ error: "Söhbət ID-si düzgün deyil.", code: "VALIDATION_ERROR" });
    }
    const ok = await chatRepository.delete(id, req.ownerId, { scope: "ask" });
    return res.json({ ok, cleanupPending: ok && await cleanupQueue.pending(req.ownerId, id) });
  } catch (error) {
    console.error("Ask chat delete error:", { code: publicAskErrorCode(error) });
    return res.status(500).json({ error: "Söhbəti silmək mümkün olmadı." });
  }
});

function getClientIp(req) {
  return normalizeClientIpToSubnet(req.ip || req.socket?.remoteAddress || "127.0.0.1");
}

const askRequestWindows = new Map();

// Periodic cleanup for askRequestWindows to prevent memory leaks
const askRateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, history] of askRequestWindows.entries()) {
    const valid = (history || []).filter((timestamp) => now - timestamp < 10 * 60 * 1000);
    if (valid.length === 0) {
      askRequestWindows.delete(key);
    } else {
      askRequestWindows.set(key, valid);
    }
  }
}, 5 * 60 * 1000);
askRateCleanupTimer.unref();

function askRateLimit(limit = 60, windowMs = 10 * 60 * 1000, scope = "ask") {
  const applyLocalRateLimit = (req, res, next) => {
    const now = Date.now();
    const clientIp = getClientIp(req);
    const identifier = req.user?.id ? `user:${req.user.id}` : `ip:${clientIp}`;
    const key = `${scope}:${identifier}`;
    const history = (askRequestWindows.get(key) || []).filter((timestamp) => now - timestamp < windowMs);
    if (history.length >= limit) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((history[0] + windowMs - now) / 1000))));
      return res.status(429).json({
        code: "RATE_LIMITED",
        error: "Hazırda çox sayda Ask sorğusu göndərilib. Zəhmət olmasa bir neçə dəqiqə sonra yenidən cəhd edin.",
      });
    }
    history.push(now);
    askRequestWindows.set(key, history);
    return next();
  };

  return (req, res, next) => {
    if (!redis?.isReady) {
      return applyLocalRateLimit(req, res, next);
    }
    const now = Date.now();
    const clientIp = getClientIp(req);
    const identifier = req.user?.id ? `user:${req.user.id}` : `ip:${clientIp}`;
    const actorDigest = createHash("sha256").update(`${scope}:${identifier}`).digest("hex").slice(0, 32);
    const windowBucket = Math.floor(now / windowMs);
    const redisKey = `ask:rl:${scope}:${actorDigest}:${windowBucket}`;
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
              code: "RATE_LIMITED",
              error: "Hazırda çox sayda Ask sorğusu göndərilib. Zəhmət olmasa bir neçə dəqiqə sonra yenidən cəhd edin.",
            });
          }
          return next();
        }
      } catch {
        // Fallback to process-local rate window on transient Redis failure
      }
      return applyLocalRateLimit(req, res, next);
    })().catch(next);
  };
}

const localForegroundAskRateLimit = askRateLimit(ASK_REQUESTS_PER_MINUTE, 60000, "ask-minute");
const localGuestAskRateLimit = askRateLimit(guestAskPerMinuteLimit(), 60000, "guest-ask-minute");
const standardAskRateLimit = askRateLimit(60);
function foregroundAskRateLimit(req, res, next) {
  if (allowParallelAskChats && req.user && req.body?.mode !== "research") {
    if (redis?.isReady) return next();
    return localForegroundAskRateLimit(req, res, next);
  }
  if (!req.user) {
    if (redis?.isReady) return next();
    return localGuestAskRateLimit(req, res, next);
  }
  return standardAskRateLimit(req, res, next);
}

const generateAsk = createAskResponsesService();
const askWorker = createAskWorker({
  chatRepository,
  learningLoop,
  telemetryService,
  generateAsk,
  sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
  askRunManager,
  redis,
  userRepository,
  aiPolicy,
  cleanupQueue,
});

const researchService = new ResearchService({
  jobStore: researchJobStore, redis, pubsubHub, userRepository, authStore,
  backgroundExecutionLimiter,
  cloudTasks,
  acceptNewJobs: Boolean(openai),
  openAIClient: openai,
  chatRepository,
  strategyRepository,
  plannerRepository,
  learningLoop,
  telemetryService,
  artifactRepository,
});
researchService.resumeOrphanedJobs().catch(() => {});
app.use("/api/ask/research", requireAuth, createResearchRouter({
  researchService, chatRepository, strategyRepository, plannerRepository, authStore, redis,
  rateLimit: askRateLimit(20),
  readRateLimit: askRateLimit(120, 60000, "research-read"),
}));
const githubConnector = createGitHubConnector({
  buildJobStore,
  redis,
});
const googleDriveConnector = createGoogleDriveConnector({
  buildJobStore,
  redis,
  authStore,
});
const composioConnector = createComposioConnector({
  buildJobStore,
  redis,
  authStore,
  appUrl: APP_URL,
});
const notionConnector = createNotionConnector({
  buildJobStore,
  redis,
  authStore,
  appUrl: APP_URL,
});
const agentService = createAgentService({
  buildJobStore,
  chatRepository,
  plannerRepository,
  strategyRepository,
  researchService,
  githubConnector,
  googleDriveConnector,
  gmailConnector: composioConnector,
  notionConnector,
  redis,
  pubsubHub,
  privacyPolicy,
  aiPolicy,
  learningLoop,
  telemetryService,
  cloudTasks,
  userRepository,
  onRunProfile: (profile) => {
    console.log(JSON.stringify({
      event: "agent_run_profile",
      runId: profile?.runId || null,
      status: profile?.status || null,
      modelPlanMs: Number(profile?.modelPlanMs) || 0,
      searchApiMs: Number(profile?.searchApiMs) || 0,
      modelSynthesizeMs: Number(profile?.modelSynthesizeMs) || 0,
      toolLoopCount: Number(profile?.toolLoopCount) || 0,
      route: {
        model: profile?.route?.model || null,
        vertexThinkingLevel: profile?.route?.vertexThinkingLevel ?? null,
      },
      routeReason: profile?.routeReason || null,
      effectiveLocation: profile?.effectiveLocation || null,
      timeoutTriggered: Boolean(profile?.timeoutTriggered),
      totalMs: Number(profile?.totalMs) || 0,
    }));
  },
});
internalTasksHandler = createInternalTasksRouter({
  redis,
  agentService,
  researchService,
  buildWorker: strategyRouter.buildWorker,
  askWorker,
  maintenance,
  isShuttingDown: () => shuttingDown,
});
app.use("/api/agent", createAgentRouter({
  agentService,
  authStore,
  userRepository,
  redis,
  readRateLimit: createCrudRateLimit("agent-read", 120, 60),
  writeRateLimit: createCrudRateLimit("agent-write", 60, 60),
  runRateLimit: askRateLimit(30, 10 * 60 * 1000, "agent-run"),
}));
app.use("/api/connectors", createConnectorsRouter({
  githubConnector,
  googleDriveConnector,
  gmailConnector: composioConnector,
  notionConnector,
  agentService,
  authStore,
  readRateLimit: createCrudRateLimit("connectors-read", 120, 60),
  writeRateLimit: createCrudRateLimit("connectors-write", 30, 60),
}));
app.get("/api/ask/runs/active", askRateLimit(120, 60000, "ask-runs-read"), async (req, res) => {
  try {
    const runs = await askRunManager.listActiveRuns(req.ownerId);
    return res.json({ runs });
  } catch (error) {
    console.error("Ask active runs error:", { code: publicAskErrorCode(error) });
    return res.status(500).json({ error: "Aktiv sorğuları yoxlamaq mümkün olmadı." });
  }
});
app.get("/api/ask/runs/:runId/stream", askRateLimit(120, 60000, "ask-runs-stream"), createAskRunStreamHandler({
  askRunManager, chatRepository, authStore, userRepository,
}));

app.post("/api/ask/cancel", askRateLimit(60, 60000, "ask-cancel"), createAskCancelHandler({ askRunManager }));

app.post("/api/ask", createAskExecutionGuard({ redis, allowGuest: true, allowParallelChats: allowParallelAskChats, hasActiveJobForOwner: ownerId => researchService.hasActiveJobForOwner(ownerId) }), foregroundAskRateLimit, createAskHandler({
  chatRepository, strategyRepository, plannerRepository, researchService, learningLoop, telemetryService,
  sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
  generateAsk,
  cleanupQueue,
  askRunManager,
  cloudTasks,
  askWorker,
  redis,
}));

// 🧠 ADMIN PANEL – YALNIZ SƏNİN ÜÇÜN
//

// ⚖️ Hüquqi Müraciətlər (Legal Reports)
app.get("/admin/api/legal-reports", requireAuth, requireAdmin, async (req, res) => {
  try {
    const reports = await loadLegalReportsFromStore();
    const total = reports.length;
    const pending = reports.filter((r) => !r.status || r.status === "received").length;
    const inReview = reports.filter((r) => r.status === "in_review").length;
    const resolved = reports.filter((r) => r.status === "resolved").length;
    res.json({
      reports,
      stats: { total, pending, inReview, resolved },
    });
  } catch (err) {
    console.error("Admin legal-reports xətası:", { name: err?.name, code: err?.code });
    res.status(500).json({ error: "Hüquqi müraciətlər alınmadı" });
  }
});

// Update legal report status
app.post("/admin/api/legal-reports/status", requireAuth, requireAdmin, async (req, res) => {
  try {
    const parsed = z.object({ id: z.string().regex(/^rep_[a-zA-Z0-9_-]+$/).max(100), status: z.enum(['received','in_review','resolved']) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ code: 'VALIDATION_ERROR' });
    const { id, status } = parsed.data;
    if (!id || !status) {
      return res.status(400).json({ error: "id və status tələb olunur" });
    }
    const validStatuses = ["received", "in_review", "resolved"];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: "Yanlış status növü" });
    }
    const target = await mutateLegalReports(reports => {
      const target = reports.find(r => r.id === id);
      if (target) { target.status = status; target.updatedAt = new Date().toISOString(); }
      return target;
    });
    if (!target) return res.status(404).json({ code: 'NOT_FOUND' });
    res.json({ success: true, report: target });
  } catch (err) {
    console.error("Admin legal report status xətası:", { name: err?.name, code: err?.code });
    res.status(500).json({ error: "Status yenilənmədi" });
  }
});

// Delete legal report
app.post("/admin/api/legal-reports/delete", requireAuth, requireAdmin, async (req, res) => {
  try {
    const parsed = z.object({ id: z.string().regex(/^rep_[a-zA-Z0-9_-]+$/).max(100) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ code: 'VALIDATION_ERROR' });
    const { id } = parsed.data;
    if (!id) {
      return res.status(400).json({ error: "id tələb olunur" });
    }
    const removed = await mutateLegalReports(reports => {
      const index = reports.findIndex(r => r.id === id);
      if (index < 0) return false;
      reports.splice(index, 1); return true;
    });
    if (!removed) return res.status(404).json({ code: 'NOT_FOUND' });
    res.json({ success: true });
  } catch (err) {
    console.error("Admin delete legal report xətası:", { name: err?.name, code: err?.code });
    res.status(500).json({ error: "Müraciət silinmədi" });
  }
});

// Admin UI & Protected Assets
app.get("/admin-mfa", requireAuth, (req, res) => {
  if (!adminUsernames.has(req.user.id)) return res.status(404).end();
  res.set("Cache-Control", "no-store");
  return res.sendFile(path.join(__dirname, "public", "admin-mfa.html"));
});
app.get("/admin-mfa.html", requireAuth, (req, res) => {
  if (!adminUsernames.has(req.user.id)) return res.status(404).end();
  res.set("Cache-Control", "no-store");
  return res.redirect(301, "/admin-mfa");
});
app.get("/admin-mfa.js", requireAuth, (req, res) => {
  if (!adminUsernames.has(req.user.id)) return res.status(404).end();
  res.set("Cache-Control", "private, no-store");
  return res.sendFile(path.join(__dirname, "public", "admin-mfa.js"));
});
app.get("/admin.js", requireAdmin, (req, res) => { res.set("Cache-Control", "private, no-store"); res.sendFile(path.join(__dirname, "public", "admin.js")); });
app.get("/admin.css", requireAdmin, (req, res) => { res.set("Cache-Control", "private, no-store"); res.sendFile(path.join(__dirname, "public", "admin.css")); });
app.get("/index_admin.html", requireAdmin, (req, res) => res.redirect(301, "/admin"));
app.get(["/admin", "/admin/"], requireAdmin, (req, res) => {
  return res.sendFile(path.join(__dirname, "public", "index_admin.html"));
});

app.use(authErrorHandler);
app.use(strategyErrorHandler);
app.get("/api/legal/release", (req, res) => {
  const value = process.env.HELMER_LEGAL_V2_PUBLISHED_ON || "2026-12-29";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  const publishedOn = date && Number.isFinite(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value ? value : null;
  res.set("Cache-Control", "no-store");
  return res.json({ revision: LEGAL_REVISION, publishedOn });
});

app.use("/api", (req, res) => res.status(404).json({ error: "API yolu tapılmadı.", code: "NOT_FOUND" }));

// 📜 Standalone Legal & Product Pages
app.get(["/about", "/haqqimizda"], (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  return res.sendFile(path.join(__dirname, "public", "about.html"));
});

app.get(["/privacy", "/privacy-policy"], (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.sendFile(path.join(__dirname, "public", "privacy.html"));
});

app.get(["/terms", "/terms-of-service"], (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.sendFile(path.join(__dirname, "public", "terms.html"));
});

app.get(["/faq", "/suallar"], (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.sendFile(path.join(__dirname, "public", "faq.html"));
});

// 🌐 Frontend üçün fallback
app.get("*", (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Last-resort handler: never fall through to Express' default handler, which
// renders stack traces as HTML outside production.
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = httpStatusOf(error);
  if (status >= 500) console.error("Unhandled request error", { method: req.method, path: req.path, name: error?.name, code: error?.code });
  return res.status(status).json({
    error: publicErrorMessage(error, "Sorğunu tamamlamaq mümkün olmadı."),
    code: publicErrorCode(error, "INTERNAL_ERROR"),
  });
});

const PORT = APP_PORT;

async function startServer() {
  try {
    await syncAllStores();
  } catch (err) {
    if (isProduction) throw err;
    console.error("Initial storage initialization failed", { code: err.code });
  }

  const server = app.listen(PORT, process.env.HELMER_LISTEN_HOST || "0.0.0.0", () => {
    buildCompletionEmails.start();
    console.log(`✅ Helmer is live on port ${PORT}`);
  });
  // Node 24 defaults requestTimeout to 300s (5m); raise above Cloud Tasks HTTP max (1800s).
  server.requestTimeout = 1_920_000;
  server.timeout = 0;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 61_000;

  // Keep-alive self-ping is disabled on Cloud Run (K_SERVICE) and local runtime.
  const keepAlive = (localRuntime || process.env.K_SERVICE) ? null : setInterval(() => {
    fetch(process.env.APP_URL || "https://helmeros.com").catch(() =>
      console.log("⚠️ Keep-alive ping alınmadı")
    );
  }, 10 * 60 * 1000);
  keepAlive?.unref();

  let exitStarted = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`🛑 ${signal} received, draining connections...`);
    clearInterval(keepAlive);
    clearInterval(hourlyMaintenanceTimer);
    clearInterval(adminRefreshTimer);
    clearInterval(preParseCleanupTimer);
    clearInterval(legalReportCleanupTimer);
    clearInterval(askRateCleanupTimer);
    cleanupQueue.stop?.();
    buildCompletionEmails.stop();
    geminiFileCache.stop?.();

    const askShutdown = askRunManager.shutdown({ drainMs: 3500 }).catch(error => console.error('Ask shutdown failed', { code: error?.code }));
    const strategyShutdown = strategyRouter.shutdown?.({ commitGraceMs: 4500, abortGraceMs: 3000 }).catch(error => console.error('Strategy shutdown failed', { code: error?.code })) || Promise.resolve();
    const researchShutdown = researchService.shutdown({ drainMs: 4500 }).catch(error => console.error('Research shutdown failed', { code: error?.code }));
    const agentShutdown = agentService.shutdown({ drainMs: 3500 }).catch(error => console.error('Agent shutdown failed', { code: error?.code }));
    const internalTasksDrain = internalTasksHandler?.drain?.({ drainMs: 4500 }).catch(error => console.error('Internal tasks drain failed', { code: error?.code })) || Promise.resolve();
    const splitShutdown = Promise.resolve().then(() => splitView.shutdown?.()).catch(() => {});
    const cleanupShutdown = cleanupQueue.shutdown?.({ drainMs: 1500 }).catch(() => {}) || Promise.resolve();
    const emailShutdown = emailService.drain?.(1500).catch(() => {}) || Promise.resolve();

    let shutdownCoordinator = null;
    const finishExit = async () => {
      if (exitStarted) return;
      exitStarted = true;
      shutdownCoordinator?.clearTimers?.();
      await Promise.allSettled([askShutdown, strategyShutdown, researchShutdown, agentShutdown, internalTasksDrain, splitShutdown, cleanupShutdown, emailShutdown]);
      await pubsubHub.shutdown().catch(() => {});
      if (redis?.isOpen) {
        await Promise.race([
          redis.quit().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 1000).unref?.()),
        ]);
      }
      process.exit(0);
    };
    shutdownCoordinator = coordinateServerShutdown({
      server,
      drains: [askShutdown, strategyShutdown, researchShutdown, agentShutdown, internalTasksDrain],
      postDrainCloseDelayMs: 100,
      closeAllBackstopMs: 5_500,
      hardExitBackstopMs: 8_500,
      finishExit,
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

process.on("unhandledRejection", (/** @type {NodeJS.ErrnoException} */ reason) => {
  console.error("Unhandled promise rejection:", reason?.name || "Error", reason?.code || "", "Unhandled operation failure");
});

startServer();
