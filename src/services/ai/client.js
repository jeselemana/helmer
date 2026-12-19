import fs from "node:fs";
import { buildConfig } from "./build-config.js";
import { paidApiTestCredential, paidApiTestRequired } from "../security/paid-api-tests.js";
import { wrapProvider } from "../security/provider-policy.js";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { createAskConfig } from "./ask-config.js";
import { hasOpenAIConfiguration } from "./config.js";

let client;
let guardedOpenAI;
let buildDecisionsClient;

function getOpenAITransport() {
  if (!hasOpenAIConfiguration() && !(paidApiTestRequired() && process.env.PAID_API_TEST_OPENAI_API_KEY)) {
    const error = Object.assign(new Error("OpenAI is not configured."), {
      code: "AI_NOT_CONFIGURED",
    });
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

// Ask uses its own isolated Vertex AI clients (defaulting to global) and never
// inherits BUILD_VERTEX_LOCATION or GOOGLE_CLOUD_LOCATION.
const askVertexClients = new Map();

export function resolveAskVertexClientOptions(env = process.env, existsSync = fs.existsSync, locationOverride = null) {
  const credentialPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const project = (env.GOOGLE_CLOUD_PROJECT || env.GCP_PROJECT || "").trim();
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project) ||
      (credentialPath && !existsSync(credentialPath)) ||
      (env.NODE_ENV === "production" && credentialPath)) {
    throw Object.assign(new Error("Ask Vertex AI service is not configured."), { code: "AI_NOT_CONFIGURED", status: 503 });
  }
  const location = (locationOverride || env.ASK_HELIUM_VERTEX_LOCATION || env.ASK_VERTEX_LOCATION || "global").trim().toLowerCase();
  const baseUrl = resolveVertexBaseUrl(location);
  return {
    vertexai: true,
    project,
    location,
    httpOptions: {
      baseUrl,
      apiVersion: "v1beta1",
      timeout: createAskConfig(env).requestTimeoutMs,
      retryOptions: { attempts: 1 },
    },
  };
}

export function hasAskVertexConfiguration(env = process.env, existsSync = fs.existsSync) {
  try {
    resolveAskVertexClientOptions(env, existsSync);
    return true;
  } catch {
    return false;
  }
}

export function getAskVertexClient(location = null) {
  const defaultLoc = (process.env.ASK_HELIUM_VERTEX_LOCATION || process.env.ASK_VERTEX_LOCATION || "global").trim().toLowerCase();
  const targetLoc = (location || defaultLoc).trim().toLowerCase();

  if (!askVertexClients.has(defaultLoc)) {
    const primaryOptions = resolveAskVertexClientOptions(process.env, fs.existsSync, defaultLoc);
    askVertexClients.set(defaultLoc, googleClient(primaryOptions, { realTransport: true }));
  }

  const primaryClient = askVertexClients.get(defaultLoc);
  if (targetLoc === defaultLoc) {
    return primaryClient;
  }

  // If unit tests mocked methods on the primary client, route calls through the mocked client.
  if (primaryClient?.models?.generateContent?.mock || primaryClient?.models?.generateContentStream?.mock) {
    return primaryClient;
  }

  if (!askVertexClients.has(targetLoc)) {
    const targetOptions = resolveAskVertexClientOptions(process.env, fs.existsSync, targetLoc);
    askVertexClients.set(targetLoc, googleClient(targetOptions, { realTransport: true }));
  }

  return askVertexClients.get(targetLoc);
}
