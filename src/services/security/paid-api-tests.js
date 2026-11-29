import { isMainThread } from "node:worker_threads";
import { LOCAL_ORIGIN } from "./local-runtime.js";
import {
  BUILD_DECISIONS_PRICING, OPENAI_STANDARD_PRICING,
} from "../ai/responses-config.js";

const denied = code => Object.assign(new Error(code), { code, status: 503 });
// The server imports this before dotenv to keep a local .env from opting
// into deployment credentials. The watch command is always a local run.
const productionProviderMode = process.env.NODE_ENV === "production" && process.env.npm_lifecycle_event !== "dev";
const standardTest = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test";
let run;

export function paidApiTestRequired() {
  if (standardTest || Boolean(run)) return true;
  if (
    !productionProviderMode &&
    process.env.NODE_ENV === "development" &&
    !process.env.K_SERVICE &&
    process.env.HELMER_LOCAL_RUNTIME === "true" &&
    process.env.HELMER_LOCAL_LIVE_AI === "true" &&
    process.env.APP_URL === LOCAL_ORIGIN &&
    process.env.HELMER_LISTEN_HOST === "127.0.0.1" &&
    process.env.ALLOW_PAID_API_TESTS !== "true"
  ) {
    return false;
  }
  return !productionProviderMode;
}

export function startPaidApiTest(origin = run?.origin || "development", sharedBudget, env = process.env) {
  if (standardTest || env.ALLOW_PAID_API_TESTS !== "true" ||
      (!run && !(sharedBudget instanceof SharedArrayBuffer) && !process.argv.includes("--allow-paid-api-tests"))) {
    throw denied("PAID_API_TESTS_DISABLED");
  }
  if (run) {
    if (run.origin !== origin) throw denied("PAID_API_TESTS_DISABLED");
    return run.state.buffer;
  }
  const limits = ["PAID_API_MAX_CALLS", "PAID_API_MAX_TOKENS", "PAID_API_MAX_USD_MICROS"]
    .map(name => Number(env[name]));
  if (limits.some(value => !Number.isSafeInteger(value) || value <= 0 || value > 2 ** 31 - 1) ||
      (!isMainThread && !(sharedBudget instanceof SharedArrayBuffer))) {
    throw denied("PAID_API_TEST_LIMITS_REQUIRED");
  }
  const state = new Int32Array(sharedBudget || new SharedArrayBuffer(8 * Int32Array.BYTES_PER_ELEMENT));
  if (state.length !== 8 || (sharedBudget && limits.some((value, index) => Atomics.load(state, index + 5) !== value))) {
    throw denied("PAID_API_TEST_LIMITS_REQUIRED");
  }
  if (!sharedBudget) limits.forEach((value, index) => Atomics.store(state, index + 5, value));
  run = { origin, limits, state };
  return state.buffer;
}

export function paidApiOrigin() {
  return run?.origin || (productionProviderMode ? "production" : "development");
}

export function paidApiTestCredential(provider) {
  const openAI = provider === "openai";
  const key = process.env[openAI ? "PAID_API_TEST_OPENAI_API_KEY" : "PAID_API_TEST_GOOGLE_API_KEY"]?.trim();
  const existing = openAI ? [process.env.OPENAI_API_KEY] : [process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY,
    process.env.GEMINI_DECISION_API_KEY, process.env.DECISIONS_API_KEY];
  if (!key || existing.some(value => value?.trim() === key)) throw denied("PAID_API_TEST_CREDENTIAL_REQUIRED");
  return key;
}

// Reserve the worst case before dispatch. Keep reservations for failed calls too.
export function reservePaidApiTest(type, params) {
  if (!paidApiTestRequired()) return;
  startPaidApiTest(run?.origin || "development");
  const openAI = ["responses", "chat", "openai-decisions"].includes(type);
  const decisions = type === "openai-decisions";
  const prices = decisions ? BUILD_DECISIONS_PRICING : OPENAI_STANDARD_PRICING[params.model];
  const geminiProbe = type === "gemini" && params.model === "gemini-4-hydrogen" &&
    params.config?.thinkingConfig?.thinkingLevel === "LOW";
  const rates = prices || (geminiProbe ? { input: 1.5, output: 7.5 } : null);
  const serialized = JSON.stringify(params);
  const tools = params.tools || params.config?.tools || [];
  // Only dispatch payloads for which a text/token and cost ceiling can be reserved.
  if (!rates || (params.service_tier && !["auto", "default"].includes(params.service_tier)) ||
      /"(input_file|input_image|inlineData|fileData|image_url|previous_response_id|conversation)"\s*[:,]/.test(serialized) ||
      (tools.length && (type !== "responses" || tools.some(tool => tool.type !== "web_search") ||
        !Number.isSafeInteger(params.max_tool_calls) || params.max_tool_calls < 1))) {
    throw denied("PAID_API_TEST_UNBOUNDED_REQUEST");
  }
  const searches = tools.length ? params.max_tool_calls : 0;
  // Reserve a full model context for each hosted search round, including context
  // the provider adds internally. The supported GPT models have <= 1.05M context.
  const input = Buffer.byteLength(serialized) + 1024 + searches * 1_050_000;
  const output = decisions ? 0 : (params.max_output_tokens ?? params.max_completion_tokens ??
    params.max_tokens ?? params.config?.maxOutputTokens);
  if (!Number.isSafeInteger(output) || output < 0 || (!decisions && output === 0)) {
    throw denied("PAID_API_TEST_UNBOUNDED_REQUEST");
  }
  // Standard global rates, plus cache write and potential long-context premiums.
  const inputRate = Math.max(2 * (rates.cacheWrite30m || 0), rates.input) * (openAI && input > 272_000 ? 2 : 1);
  const outputRate = rates.output * (openAI && input > 272_000 ? 1.5 : 1);
  const micros = Math.ceil(input * inputRate + output * outputRate + searches * (rates.search || 0) * 1_000_000);
  return applyPaidApiTestCharge(run.state, run.limits, [1, input + output, micros]);
}

export function applyPaidApiTestCharge(state, limits, charge) {
  while (Atomics.compareExchange(state, 0, 0, 1) !== 0) {
    // A worker that died while reserving can only cause a fail-closed stop.
    if (Atomics.wait(state, 0, 1, 100) === "timed-out") throw denied("PAID_API_TEST_BUDGET_BUSY");
  }
  try {
    if (state[4]) throw denied("PAID_API_TEST_RUN_STOPPED");
    if (charge.some((value, index) => state[index + 1] + value > limits[index])) {
      Atomics.store(state, 4, 1);
      throw denied("PAID_API_TEST_BUDGET_EXCEEDED");
    }
    charge.forEach((value, index) => { state[index + 1] += value; });
  } finally {
    Atomics.store(state, 0, 0);
    Atomics.notify(state, 0);
  }
}

export function stopPaidApiTest() {
  if (run) Atomics.store(run.state, 4, 1);
}
