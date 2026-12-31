import { createHash } from "node:crypto";
import { GoogleAuth } from "google-auth-library";

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/;
const LOCATION_RE = /^[a-z0-9-]+$/;
const QUEUE_RE = /^[A-Za-z0-9_-]{1,100}$/;
const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]{1,500}$/;
const MAX_TASK_ID_LENGTH = 500;
const MAX_PAYLOAD_BYTES = 1024;
const MIN_DEADLINE_SECONDS = 15;
const MAX_DEADLINE_SECONDS = 1800;
const ASK_DISPATCH_DEADLINE_SECONDS = 300;

const FORBIDDEN_PAYLOAD_KEYS = new Set([
  "prompt",
  "messages",
  "history",
  "brief",
  "strategy",
  "token",
  "secret",
  "password",
  "fileContent",
  "file_content",
  "apiKey",
  "api_key",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "authorization",
]);

function sha256Short(value, length = 16) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, length);
}

function isProductionEnv(env = process.env) {
  return env?.NODE_ENV === "production" || Boolean(env?.K_SERVICE);
}

function isLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function parseDeadlineSeconds(raw, fallback, minAllowed, name) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const text = String(raw).trim();
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw Object.assign(new Error(`${name} must be a positive integer`), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < Math.max(MIN_DEADLINE_SECONDS, minAllowed) || num > MAX_DEADLINE_SECONDS) {
    throw Object.assign(new Error(`${name} must be between ${Math.max(MIN_DEADLINE_SECONDS, minAllowed)} and ${MAX_DEADLINE_SECONDS} seconds`), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  return num;
}

function parseMaxAttempts(raw, fallback = 3) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const text = String(raw).trim();
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw Object.assign(new Error("INTERNAL_TASK_MAX_ATTEMPTS must be a positive integer"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < 1 || num > 20) {
    throw Object.assign(new Error("INTERNAL_TASK_MAX_ATTEMPTS must be between 1 and 20"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  return num;
}

export function normalizeTaskUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    throw Object.assign(new Error("Task URL is empty"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error("Task URL must not contain credentials"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  if (parsed.search || parsed.hash) {
    throw Object.assign(new Error("Task URL must not contain query string or fragment"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function buildAllowedOidcAudiences({ baseUrl, oidcAudience = null, routePath = "" } = {}) {
  const rawBase = String(oidcAudience || baseUrl || "").trim();
  if (!rawBase) return null;
  let canonicalBase;
  try {
    canonicalBase = normalizeTaskUrl(rawBase);
  } catch {
    return null;
  }
  const rawRoute = String(routePath || "").trim().replace(/\/+$/, "");
  const cleanRoute = rawRoute && rawRoute !== "/"
    ? (rawRoute.startsWith("/") ? rawRoute : `/${rawRoute}`)
    : "";
  const canonicalSet = new Set([canonicalBase]);
  if (cleanRoute) {
    canonicalSet.add(`${canonicalBase}${cleanRoute}`);
  }
  const canonical = [...canonicalSet];
  const verifySet = new Set();
  for (const aud of canonical) {
    verifySet.add(aud);
    verifySet.add(`${aud}/`);
  }
  return {
    canonicalBase,
    canonical,
    verify: [...verifySet],
  };
}

export function resolveCloudTasksConfig(env = process.env) {
  const enabled = String(env?.CLOUD_TASKS_ENABLED || "").trim().toLowerCase() === "true";
  if (!enabled) {
    return Object.freeze({ enabled: false });
  }

  const missing = [];
  const invalid = [];

  const projectId = String(env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || "").trim();
  if (!projectId) missing.push("GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT");
  else if (!PROJECT_ID_RE.test(projectId) && !/^[a-z0-9-]+$/.test(projectId)) invalid.push("GOOGLE_CLOUD_PROJECT");

  const location = String(env.CLOUD_TASKS_LOCATION || "").trim();
  if (!location) missing.push("CLOUD_TASKS_LOCATION");
  else if (!LOCATION_RE.test(location)) invalid.push("CLOUD_TASKS_LOCATION");

  const queue = String(env.CLOUD_TASKS_QUEUE || "").trim();
  if (!queue) missing.push("CLOUD_TASKS_QUEUE");
  else if (!QUEUE_RE.test(queue)) invalid.push("CLOUD_TASKS_QUEUE");

  const rawBaseUrl = String(env.INTERNAL_TASK_BASE_URL || "").trim();
  let baseUrl = "";
  if (!rawBaseUrl) {
    missing.push("INTERNAL_TASK_BASE_URL");
  } else {
    try {
      const normalized = normalizeTaskUrl(rawBaseUrl);
      const parsed = new URL(normalized);
      const isHttps = parsed.protocol === "https:";
      const isLocalHttp = !isProductionEnv(env) && parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
      if (!isHttps && !isLocalHttp) {
        invalid.push("INTERNAL_TASK_BASE_URL");
      } else {
        baseUrl = normalized;
      }
    } catch {
      invalid.push("INTERNAL_TASK_BASE_URL");
    }
  }

  const oidcEmail = String(env.INTERNAL_TASK_OIDC_EMAIL || "").trim();
  if (!oidcEmail) missing.push("INTERNAL_TASK_OIDC_EMAIL");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(oidcEmail)) invalid.push("INTERNAL_TASK_OIDC_EMAIL");

  if (missing.length > 0 || invalid.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
    if (invalid.length > 0) parts.push(`invalid: ${invalid.join(", ")}`);
    throw Object.assign(
      new Error(`Cloud Tasks is enabled but configuration is incomplete (${parts.join("; ")})`),
      { code: "CLOUD_TASKS_CONFIG_ERROR", status: 500 },
    );
  }

  const rawAudience = String(env.INTERNAL_TASK_OIDC_AUDIENCE || baseUrl).trim();
  let oidcAudience = baseUrl;
  try {
    const normalizedAud = normalizeTaskUrl(rawAudience);
    const parsedAud = new URL(normalizedAud);
    if (parsedAud.protocol !== "https:" && (isProductionEnv(env) || !isLoopbackHost(parsedAud.hostname))) {
      throw new Error("Invalid audience protocol");
    }
    oidcAudience = normalizedAud;
  } catch {
    throw Object.assign(new Error("Invalid INTERNAL_TASK_OIDC_AUDIENCE"), {
      code: "CLOUD_TASKS_CONFIG_ERROR",
      status: 500,
    });
  }

  const taskSecret = String(env.INTERNAL_TASK_SECRET || "").trim() || null;
  const maxAttempts = parseMaxAttempts(env.INTERNAL_TASK_MAX_ATTEMPTS, 3);
  const agentDeadlineSeconds = parseDeadlineSeconds(env.CLOUD_TASKS_AGENT_DEADLINE_SECONDS, 720, 600, "CLOUD_TASKS_AGENT_DEADLINE_SECONDS");
  const researchDeadlineSeconds = parseDeadlineSeconds(env.CLOUD_TASKS_RESEARCH_DEADLINE_SECONDS, 1200, 720, "CLOUD_TASKS_RESEARCH_DEADLINE_SECONDS");
  const buildDeadlineSeconds = parseDeadlineSeconds(env.CLOUD_TASKS_BUILD_DEADLINE_SECONDS, 900, 720, "CLOUD_TASKS_BUILD_DEADLINE_SECONDS");

  return Object.freeze({
    enabled: true,
    projectId,
    location,
    queue,
    baseUrl,
    oidcEmail,
    oidcAudience,
    taskSecret,
    maxAttempts,
    agentDeadlineSeconds,
    researchDeadlineSeconds,
    buildDeadlineSeconds,
  });
}

export function validateCloudTasksConfig(env = process.env) {
  return resolveCloudTasksConfig(env);
}

export function buildSafeTaskId(parts) {
  const rawParts = Array.isArray(parts) ? parts : [parts];
  const rawJoined = rawParts.map((p) => String(p ?? "")).filter(Boolean).join("-");
  if (SAFE_TASK_ID_RE.test(rawJoined)) {
    return rawJoined;
  }
  const sanitized = rawParts
    .map((p) => String(p ?? "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, ""))
    .filter(Boolean)
    .join("-");
  const digest = sha256Short(rawJoined || "task", 12);
  const base = sanitized || "task";
  if (base.length + 1 + digest.length <= MAX_TASK_ID_LENGTH) {
    return `${base}-${digest}`;
  }
  return `${base.slice(0, MAX_TASK_ID_LENGTH - 1 - digest.length)}-${digest}`;
}

export function isAlreadyExistsError(err) {
  if (!err || typeof err !== "object") return false;
  if (err.code === 6 || err.code === "ALREADY_EXISTS") return true;
  if (err.grpcStatus === "ALREADY_EXISTS") return true;
  if (err.status === 409 || err.statusCode === 409) return true;
  if (err.response?.status === 409) return true;
  if (err.response?.data?.error?.status === "ALREADY_EXISTS") return true;
  return false;
}

function assertMinimalPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(new Error("Cloud Tasks payload must be a plain object"), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  const checkObject = (obj) => {
    for (const key of Object.keys(obj)) {
      if (FORBIDDEN_PAYLOAD_KEYS.has(key)) {
        throw Object.assign(new Error(`Forbidden field in Cloud Tasks payload: ${key}`), {
          code: "CLOUD_TASKS_FORBIDDEN_PAYLOAD",
          status: 400,
        });
      }
      const value = obj[key];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        checkObject(value);
      }
    }
  };
  checkObject(payload);
  const bodyJson = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(bodyJson, "utf8");
  if (byteLength > MAX_PAYLOAD_BYTES) {
    throw Object.assign(new Error(`Cloud Tasks payload exceeds ${MAX_PAYLOAD_BYTES} bytes (${byteLength})`), {
      code: "CLOUD_TASKS_PAYLOAD_TOO_LARGE",
      status: 400,
    });
  }
  return bodyJson;
}

export function createRestTasksClient({
  auth = null,
  apiOrigin = "https://cloudtasks.googleapis.com",
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalizedOrigin = String(apiOrigin || "https://cloudtasks.googleapis.com").trim().replace(/\/+$/, "");
  let googleAuth = auth;

  const getAccessToken = async () => {
    if (!googleAuth) {
      googleAuth = new GoogleAuth({
        scopes: ["https://www.googleapis.com/auth/cloud-platform"],
      });
    }
    const token = await googleAuth.getAccessToken();
    if (!token || typeof token !== "string") {
      throw Object.assign(new Error("Unable to acquire GCP access token for Cloud Tasks"), {
        code: "CLOUD_TASKS_AUTH_ERROR",
        status: 503,
      });
    }
    return token;
  };

  return {
    async createTask({ parent, task }) {
      if (typeof fetchImpl !== "function") {
        throw Object.assign(new Error("Fetch implementation unavailable for Cloud Tasks"), {
          code: "CLOUD_TASKS_ENQUEUE_FAILED",
          status: 503,
        });
      }
      const accessToken = await getAccessToken();
      const restTask = {
        ...task,
        httpRequest: { ...task.httpRequest },
      };
      if (restTask.dispatchDeadline && typeof restTask.dispatchDeadline === "object" && Number.isFinite(restTask.dispatchDeadline.seconds)) {
        restTask.dispatchDeadline = `${Math.floor(restTask.dispatchDeadline.seconds)}s`;
      }
      const url = `${normalizedOrigin}/v2/${parent}/tasks`;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ task: restTask }),
        signal: AbortSignal.timeout(15_000),
      });

      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        return [data];
      }

      const errorBody = await response.json().catch(() => null);
      const grpcStatus = errorBody?.error?.status || null;
      if (response.status === 409 || grpcStatus === "ALREADY_EXISTS") {
        throw Object.assign(new Error("Cloud Task already exists"), {
          code: 6,
          status: 409,
          grpcStatus: "ALREADY_EXISTS",
        });
      }
      const safeDetail = typeof errorBody?.error?.message === "string"
        ? errorBody.error.message.slice(0, 200)
        : `HTTP ${response.status}`;
      throw Object.assign(new Error(`Cloud Tasks API error: ${safeDetail}`), {
        code: "CLOUD_TASKS_ENQUEUE_FAILED",
        status: response.status >= 400 && response.status < 600 ? response.status : 503,
        grpcStatus,
      });
    },
  };
}

export function createCloudTasksService({
  env = process.env,
  tasksClient = null,
  auth = null,
  apiOrigin = undefined,
  fetchImpl = undefined,
} = {}) {
  let cachedClient = tasksClient;

  const getClient = () => {
    if (!cachedClient) {
      cachedClient = createRestTasksClient({ auth, apiOrigin, fetchImpl });
    }
    return cachedClient;
  };

  const requireConfig = () => {
    const cfg = resolveCloudTasksConfig(env);
    if (!cfg.enabled) {
      throw Object.assign(new Error("Cloud Tasks is disabled"), {
        code: "CLOUD_TASKS_DISABLED",
        status: 503,
      });
    }
    return cfg;
  };

  const isEnabled = () => {
    if (String(env?.CLOUD_TASKS_ENABLED || "").trim().toLowerCase() !== "true") {
      return false;
    }
    // Fail-closed: if CLOUD_TASKS_ENABLED=true, validate all required config and throw on gaps.
    resolveCloudTasksConfig(env);
    return true;
  };

  const enqueueTask = async ({ path, taskId, payload, dispatchDeadlineSeconds }) => {
    const cfg = requireConfig();
    const rawPath = String(path || "").trim().replace(/\/+$/, "");
    const safePath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const safeTaskId = buildSafeTaskId(taskId);
    const bodyJson = assertMinimalPayload(payload);
    const seconds = Math.max(
      MIN_DEADLINE_SECONDS,
      Math.min(MAX_DEADLINE_SECONDS, Math.floor(Number(dispatchDeadlineSeconds) || 720)),
    );

    const parent = `projects/${cfg.projectId}/locations/${cfg.location}/queues/${cfg.queue}`;
    const taskName = `${parent}/tasks/${safeTaskId}`;
    const headers = { "Content-Type": "application/json" };
    if (cfg.taskSecret) {
      headers["X-Helmer-Task-Secret"] = cfg.taskSecret;
    }

    // dispatchDeadline MUST be top-level on `task`, never inside `httpRequest`.
    const task = {
      name: taskName,
      dispatchDeadline: { seconds },
      httpRequest: {
        httpMethod: "POST",
        url: `${cfg.baseUrl}${safePath}`,
        headers,
        body: Buffer.from(bodyJson, "utf8").toString("base64"),
        oidcToken: {
          serviceAccountEmail: cfg.oidcEmail,
          audience: cfg.oidcAudience,
        },
      },
    };

    try {
      const client = getClient();
      await client.createTask({ parent, task });
      return { ok: true, deduplicated: false, taskName, taskId: safeTaskId };
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        return { ok: true, deduplicated: true, taskName, taskId: safeTaskId };
      }
      throw Object.assign(new Error("Failed to enqueue Cloud Task"), {
        code: "CLOUD_TASKS_ENQUEUE_FAILED",
        status: 503,
        cause: err,
      });
    }
  };

  const enqueueAgentTask = async ({ ownerId, runId, mode = "start", approvalKey = null } = {}) => {
    const cfg = requireConfig();
    if (!ownerId || !runId) {
      throw Object.assign(new Error("ownerId and runId are required"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const normalizedMode = mode === "resume" ? "resume" : "start";
    if (normalizedMode === "resume" && (!approvalKey || !String(approvalKey).trim())) {
      throw Object.assign(new Error("approvalKey is required for agent resume tasks"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const cleanApprovalKey = approvalKey ? String(approvalKey).trim() : null;
    const taskId = normalizedMode === "start"
      ? ["agent", runId, "start"]
      : ["agent", runId, "resume", cleanApprovalKey];
    const payload = {
      ownerId: String(ownerId),
      runId: String(runId),
      mode: normalizedMode,
      ...(cleanApprovalKey ? { approvalKey: cleanApprovalKey } : {}),
      dispatchedAt: Date.now(),
    };
    return enqueueTask({
      path: "/internal/tasks/agent-run",
      taskId,
      payload,
      dispatchDeadlineSeconds: cfg.agentDeadlineSeconds,
    });
  };

  const enqueueResearchTask = async ({ ownerId, jobId, mode = "start", revisionKey = null } = {}) => {
    const cfg = requireConfig();
    if (!ownerId || !jobId) {
      throw Object.assign(new Error("ownerId and jobId are required"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const normalizedMode = mode === "resume" ? "resume" : "start";
    const cleanRev = revisionKey ? String(revisionKey).trim() : null;
    const taskId = cleanRev
      ? ["research", jobId, normalizedMode, cleanRev]
      : ["research", jobId, normalizedMode];
    const payload = {
      ownerId: String(ownerId),
      jobId: String(jobId),
      mode: normalizedMode,
      ...(cleanRev ? { revisionKey: cleanRev } : {}),
      dispatchedAt: Date.now(),
    };
    return enqueueTask({
      path: "/internal/tasks/research-run",
      taskId,
      payload,
      dispatchDeadlineSeconds: cfg.researchDeadlineSeconds,
    });
  };

  const enqueueBuildTask = async ({ ownerId, buildId, jobType = "generate", revisionKey = "v1" } = {}) => {
    const cfg = requireConfig();
    if (!ownerId || !buildId) {
      throw Object.assign(new Error("ownerId and buildId are required"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const normalizedType = jobType === "refine" ? "refine" : "generate";
    const cleanRev = String(revisionKey || "v1").trim();
    const taskId = ["build", buildId, normalizedType, cleanRev];
    const payload = {
      ownerId: String(ownerId),
      buildId: String(buildId),
      jobType: normalizedType,
      revisionKey: cleanRev,
      dispatchedAt: Date.now(),
    };
    return enqueueTask({
      path: "/internal/tasks/build-run",
      taskId,
      payload,
      dispatchDeadlineSeconds: cfg.buildDeadlineSeconds,
    });
  };

  const enqueueAskTask = async ({ ownerId, runId, chatId = null } = {}) => {
    const cfg = requireConfig();
    if (!ownerId || !runId) {
      throw Object.assign(new Error("ownerId and runId are required"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const cleanChatId = chatId ? String(chatId).trim() : null;
    const taskId = ["ask", runId, "start"];
    const payload = {
      ownerId: String(ownerId),
      runId: String(runId),
      ...(cleanChatId ? { chatId: cleanChatId } : {}),
      dispatchedAt: Date.now(),
    };
    return enqueueTask({
      path: "/internal/tasks/ask-run",
      taskId,
      payload,
      dispatchDeadlineSeconds: ASK_DISPATCH_DEADLINE_SECONDS,
    });
  };

  const enqueueMaintenanceTask = async ({ windowId } = {}) => enqueueTask({
    path: "/internal/tasks/maintenance-run",
    taskId: ["maintenance", windowId],
    payload: { ownerId: "system-maintenance", windowId: String(windowId), dispatchedAt: Date.now() },
    dispatchDeadlineSeconds: 600,
  });

  return {
    isEnabled,
    getConfig: () => resolveCloudTasksConfig(env),
    enqueueTask,
    enqueueAgentTask,
    enqueueResearchTask,
    enqueueBuildTask,
    enqueueAskTask,
    enqueueMaintenanceTask,
  };
}

let defaultService = null;
function getDefaultCloudTasksService() {
  if (!defaultService) defaultService = createCloudTasksService();
  return defaultService;
}

export function enqueueAgentTask(args, options = {}) {
  return (options.cloudTasks || getDefaultCloudTasksService()).enqueueAgentTask(args);
}

export function enqueueResearchTask(args, options = {}) {
  return (options.cloudTasks || getDefaultCloudTasksService()).enqueueResearchTask(args);
}

export function enqueueBuildTask(args, options = {}) {
  return (options.cloudTasks || getDefaultCloudTasksService()).enqueueBuildTask(args);
}

export function enqueueAskTask(args, options = {}) {
  return (options.cloudTasks || getDefaultCloudTasksService()).enqueueAskTask(args);
}
