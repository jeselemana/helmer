import fs from "node:fs";
import { buildConfig } from "./build-config.js";
import { paidApiTestCredential, paidApiTestRequired } from "../security/paid-api-tests.js";
import { wrapProvider } from "../security/provider-policy.js";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { hasOpenAIConfiguration, hasGeminiConfiguration } from "./config.js";

let client;
let guardedOpenAI;
let geminiClient;
let buildDecisionsClient;

function getOpenAITransport() {
  if (!hasOpenAIConfiguration() && !(paidApiTestRequired() && process.env.PAID_API_TEST_OPENAI_API_KEY)) {
    const error = new Error("OpenAI is not configured.");
    error.code = "AI_NOT_CONFIGURED";
    throw error;
  }

  if (!client) {
    const test = paidApiTestRequired();
    const localLiveKey = process.env.NODE_ENV === "development" && !process.env.K_SERVICE && process.env.HELMER_LOCAL_RUNTIME === "true"
      ? process.env.HELMER_LOCAL_OPENAI_API_KEY?.trim()
      : "";
    const apiKey = test
      ? process.env.PAID_API_TEST_OPENAI_API_KEY?.trim() || "disabled-local-provider"
      : (localLiveKey || process.env.OPENAI_API_KEY);
    client = wrapProvider(new OpenAI({
      apiKey, timeout: 180000, maxRetries: 0,
      ...(test ? { baseURL: "https://api.openai.com/v1", organization: null, project: null } : {}),
    }), "openai", { realTransport: true, testCredential: () => paidApiTestCredential("openai") });
  }

  return client;
}

export function getOpenAIClient() {
  const transport = getOpenAITransport();
  guardedOpenAI ||= Object.freeze({
    responses: Object.freeze({ create: transport.responses.create, parse: transport.responses.parse }),
    chat: Object.freeze({ completions: Object.freeze({ create: transport.chat.completions.create }) }),
  });
  return guardedOpenAI;
}

export function getOpenAIBuildDecisionsClient() {
  if (!buildDecisionsClient) {
    const openAI = getOpenAITransport();
    // The pinned SDK predates the Decisions resource. Its SDK transport still
    // supplies the shared connection pool, credentials, timeout and signal.
    buildDecisionsClient = wrapProvider({
      decide: (body, options) => openAI.post("/decisions", { ...options, body }),
    }, "openai-decisions", { realTransport: true, testCredential: () => paidApiTestCredential("openai") });
  }
  return buildDecisionsClient;
}

export function resolveGeminiClientOptions(env = process.env, existsSync = fs.existsSync) {
  const credPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const hasValidCredFile = Boolean(credPath && existsSync(credPath));
  const apiKey = env.GEMINI_API_KEY?.trim();
  const isVertexKey = Boolean(apiKey?.startsWith("AQ."));
  const project = (env.GOOGLE_CLOUD_PROJECT || env.GCP_PROJECT)?.trim() || "";
  const location = (
    env.GOOGLE_CLOUD_LOCATION?.trim() ||
    env.GOOGLE_CLOUD_REGION?.trim() ||
    "global"
  ).toLowerCase();
  const hasServiceAccount = Boolean(hasValidCredFile || project);
  const isVertex = env.GEMINI_USE_VERTEX === "true" ||
    isVertexKey ||
    (!apiKey && hasServiceAccount);

  // Vertex AI with ADC / Service Account / GCP Project must not simultaneously pass a non-Vertex Developer API key
  const useVertexProjectAuth = Boolean(isVertex && !isVertexKey && hasServiceAccount);
  const passApiKey = Boolean(apiKey && !useVertexProjectAuth);
  const vertexBaseUrl = isVertex && !isVertexKey ? resolveVertexBaseUrl(location) : null;

  return {
    credPath,
    hasValidCredFile,
    options: {
      ...(passApiKey ? { apiKey } : {}),
      ...(isVertex ? { vertexai: true } : {}),
      ...(isVertex && !isVertexKey ? { location } : {}),
      ...(isVertex && !isVertexKey && project ? { project } : {}),
      httpOptions: {
        ...(vertexBaseUrl ? { baseUrl: vertexBaseUrl } : {}),
        timeout: 180000,
        retryOptions: { attempts: 1 },
      },
    },
  };
}

export function getGeminiClient() {
  if (!hasGeminiConfiguration() && !(paidApiTestRequired() && process.env.PAID_API_TEST_GOOGLE_API_KEY)) {
    const error = new Error("Gemini xidməti konfiqurasiya edilməyib. GEMINI_API_KEY və ya Vertex layihə ID-si əlavə edin.");
    error.code = "GEMINI_NOT_CONFIGURED";
    throw error;
  }

  if (!geminiClient) {
    const { credPath, hasValidCredFile, options } = resolveGeminiClientOptions(process.env, fs.existsSync);
    if (credPath && !hasValidCredFile) {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    }

    const savedProject = process.env.GOOGLE_CLOUD_PROJECT;
    const savedGcpProject = process.env.GCP_PROJECT;
    const savedLocation = process.env.GOOGLE_CLOUD_LOCATION;
    if (options.vertexai && options.apiKey) {
      delete process.env.GOOGLE_CLOUD_PROJECT;
      delete process.env.GCP_PROJECT;
      delete process.env.GOOGLE_CLOUD_LOCATION;
    }
    try {
      const testKey = paidApiTestRequired() && process.env.PAID_API_TEST_GOOGLE_API_KEY?.trim();
      const clientOptions = testKey ? {
        apiKey: testKey, vertexai: testKey.startsWith("AQ."),
        httpOptions: { timeout: 180000, retryOptions: { attempts: 1 } },
      } : options;
      geminiClient = googleClient(clientOptions, {
        realTransport: true,
        testCredential: testKey ? () => paidApiTestCredential("google") : null,
      });
    } finally {
      if (options.vertexai && options.apiKey) {
        if (savedProject !== undefined) process.env.GOOGLE_CLOUD_PROJECT = savedProject;
        if (savedGcpProject !== undefined) process.env.GCP_PROJECT = savedGcpProject;
        if (savedLocation !== undefined) process.env.GOOGLE_CLOUD_LOCATION = savedLocation;
      }
    }
  }

  return geminiClient;
}

export function resolveVertexBaseUrl(location = "us") {
  const normalized = String(location || "us").trim().toLowerCase();
  if (normalized === "global") return "https://aiplatform.googleapis.com";
  if (normalized === "us") return "https://aiplatform.us.rep.googleapis.com";
  if (normalized === "eu") return "https://aiplatform.eu.rep.googleapis.com";
  if (/^[a-z]+-[a-z]+\d+$/.test(normalized)) {
    return `https://${normalized}-aiplatform.googleapis.com`;
  }
  throw Object.assign(new Error("Invalid Vertex AI location."), { code: "AI_NOT_CONFIGURED", status: 503 });
}

// Build uses isolated Vertex AI clients and ADC/Cloud Run service identity.
// Explicit project/location override any ambient Gemini/Google API keys in the SDK.
const buildVertexClients = new Map();

function googleClient(options, guard) {
  const sdk = wrapProvider(new GoogleGenAI(options), "gemini", guard);
  if (!paidApiTestRequired()) return sdk;
  return { models: {
    generateContent: sdk.models.generateContent,
    generateContentStream: sdk.models.generateContentStream,
  } };
}

export function resolveBuildVertexClientOptions(env = process.env, existsSync = fs.existsSync, locationOverride = null) {
  const credentialPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const project = (env.GOOGLE_CLOUD_PROJECT || env.GCP_PROJECT || "").trim();
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project) ||
      (credentialPath && !existsSync(credentialPath)) ||
      (env.NODE_ENV === "production" && credentialPath)) {
    throw Object.assign(new Error("Build AI service is not configured."), { code: "AI_NOT_CONFIGURED", status: 503 });
  }
  const location = (locationOverride || env.BUILD_VERTEX_LOCATION || env.GOOGLE_CLOUD_BUILD_LOCATION || buildConfig.location || "us").trim().toLowerCase();
  const baseUrl = resolveVertexBaseUrl(location);
  return {
    vertexai: true,
    project,
    location,
    httpOptions: {
      baseUrl,
      apiVersion: "v1beta1",
      timeout: buildConfig.clientTimeoutMs,
      retryOptions: { attempts: 1 },
    },
  };
}

export function getBuildVertexClient(location = null) {
  const defaultLoc = (process.env.BUILD_VERTEX_LOCATION || process.env.GOOGLE_CLOUD_BUILD_LOCATION || buildConfig.location || "us").trim().toLowerCase();
  const targetLoc = (location || defaultLoc).trim().toLowerCase();

  if (!buildVertexClients.has(defaultLoc)) {
    const primaryOptions = resolveBuildVertexClientOptions(process.env, fs.existsSync, defaultLoc);
    buildVertexClients.set(defaultLoc, googleClient(primaryOptions, { buildVertex: true, realTransport: true }));
  }

  const primaryClient = buildVertexClients.get(defaultLoc);
  if (targetLoc === defaultLoc) {
    return primaryClient;
  }

  // If unit tests mocked methods on the primary client, route fallback calls through the mocked client.
  if (primaryClient?.models?.generateContent?.mock || primaryClient?.models?.generateContentStream?.mock) {
    return primaryClient;
  }

  if (!buildVertexClients.has(targetLoc)) {
    const targetOptions = resolveBuildVertexClientOptions(process.env, fs.existsSync, targetLoc);
    buildVertexClients.set(targetLoc, googleClient(targetOptions, { buildVertex: true, realTransport: true }));
  }

  return buildVertexClients.get(targetLoc);
}

const decisionVertexClients = new Map();

export function resolveDecisionApiKey(env = process.env) {
  const decisionKey = (env?.GEMINI_DECISION_API_KEY || env?.DECISIONS_API_KEY || "").trim();
  if (decisionKey) return decisionKey;
  const apiKey = env?.GEMINI_API_KEY?.trim() || "";
  return apiKey && !apiKey.startsWith("AQ.") ? apiKey : "";
}

export function getDecisionsApiStatus(env = process.env) {
  const dedicatedKey = (env?.GEMINI_DECISION_API_KEY || "").trim();
  const aliasKey = (env?.DECISIONS_API_KEY || "").trim();
  const resolved = resolveDecisionApiKey(env);
  return {
    model: "gemini-decision-1",
    fallbackModel: "gemini-3.5-flash-lite",
    configured: Boolean(resolved),
    keySource: dedicatedKey
      ? "GEMINI_DECISION_API_KEY"
      : aliasKey
        ? "DECISIONS_API_KEY"
        : (resolved ? "GEMINI_API_KEY" : "none"),
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
  };
}

export function hasDecisionApiConfiguration(env = process.env) {
  return Boolean(resolveDecisionApiKey(env));
}

export function resolveDecisionVertexConfig(env = process.env, existsSync = fs.existsSync, locationOverride = null) {
  const location = (
    locationOverride ||
    env?.BUILD_VERTEX_LOCATION ||
    env?.GOOGLE_CLOUD_LOCATION ||
    env?.GOOGLE_CLOUD_BUILD_LOCATION ||
    buildConfig.location ||
    "us"
  ).trim().toLowerCase();

  const project = (env?.GOOGLE_CLOUD_PROJECT || env?.GCP_PROJECT || "").trim();
  const credentialPath = env?.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const apiKey = env?.GEMINI_API_KEY?.trim() || "";
  const isVertexKey = apiKey.startsWith("AQ.");

  if (/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project) &&
      (!credentialPath || existsSync(credentialPath)) &&
      !(env?.NODE_ENV === "production" && credentialPath)) {
    const baseUrl = resolveVertexBaseUrl(location);
    return {
      vertexai: true,
      project,
      location,
      httpOptions: {
        baseUrl,
        apiVersion: "v1beta1",
        timeout: 10000,
        retryOptions: { attempts: 1 },
      },
    };
  }

  if (isVertexKey || env?.GEMINI_USE_VERTEX === "true" || hasGeminiConfiguration(env)) {
    const { options } = resolveGeminiClientOptions(env, existsSync);
    const vertexBaseUrl = options.vertexai && !isVertexKey ? resolveVertexBaseUrl(location) : null;
    return {
      ...options,
      vertexai: true,
      ...(options.vertexai && !isVertexKey ? { location } : {}),
      httpOptions: {
        ...(options.httpOptions || {}),
        ...(vertexBaseUrl ? { baseUrl: vertexBaseUrl } : {}),
        timeout: 10000,
      },
    };
  }

  throw Object.assign(new Error("Decision Vertex fallback service is not configured."), {
    code: "AI_NOT_CONFIGURED",
    status: 503,
  });
}

export function getDecisionVertexClient(location = null, env = process.env) {
  const options = resolveDecisionVertexConfig(env, fs.existsSync, location);
  const cacheKey = `${options.location || "default"}|${options.project || ""}|${options.apiKey ? "key" : "adc"}`;
  if (!decisionVertexClients.has(cacheKey)) {
    decisionVertexClients.set(cacheKey, googleClient(options, { realTransport: true }));
  }
  return decisionVertexClients.get(cacheKey);
}

const SAFETY_BLOCK_PATTERN = /(?:safety|content_blocked|prohibited_content|blocklist|blocked)/i;

export async function callDecisionsApi({
  model = "gemini-decision-1",
  input,
  questions,
  signal,
  fetcher = fetch,
  env = process.env,
} = {}) {
  const apiKey = resolveDecisionApiKey(env);
  if (!apiKey) {
    throw Object.assign(new Error("Decisions API developer key is not configured."), {
      code: "AI_NOT_CONFIGURED",
      status: 503,
    });
  }

  return decisionsClient.decide({ model, input, questions }, { apiKey, signal, fetcher });
}

const decisionsClient = wrapProvider({
  decide: requestDecision,
}, "decision", { realTransport: options => !process.env.NODE_TEST_CONTEXT || options?.fetcher === fetch });

async function requestDecision(params, { apiKey, signal, fetcher }) {
  const response = await fetcher("https://generativelanguage.googleapis.com/v1beta/decisions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(params),
    signal,
  });

  const rawText = await response.text();
  let payload = null;
  if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const errObj = payload?.error && typeof payload.error === "object" ? payload.error : {};
    const statusText = `${errObj.status || ""} ${errObj.code || ""} ${errObj.message || ""} ${rawText}`.trim();
    const isSafetyBlock = response.status === 400 && SAFETY_BLOCK_PATTERN.test(statusText);
    if (isSafetyBlock) {
      throw Object.assign(new Error("Decision request blocked by safety policy."), {
        code: "AI_CONTENT_BLOCKED",
        status: 400,
        isSafetyBlock: true,
        providerCode: errObj.status || "CONTENT_BLOCKED",
      });
    }
    throw Object.assign(
      new Error(`Decisions API request failed with status ${response.status}.`),
      {
        code: response.status === 429 ? "RATE_LIMITED" : "DECISION_API_ERROR",
        status: response.status,
      }
    );
  }

  if (!payload || typeof payload !== "object") {
    throw Object.assign(new Error("Decisions API returned invalid JSON payload."), {
      code: "DECISION_API_INVALID_RESPONSE",
      status: 502,
    });
  }

  return payload;
}
