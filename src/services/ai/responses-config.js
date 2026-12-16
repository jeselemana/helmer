export const ASK_RESPONSES_MODEL = "gpt-6.1-terra";
export const SOL_RESPONSES_MODEL = "gpt-6.2-sol";
export const BUILD_RESPONSES_MODEL = SOL_RESPONSES_MODEL;
export const BUILD_ASTRA_MODEL = "gpt-6.3-astra";
export const BUILD_NEON_MODEL = "gemini-4-neon";
export function requiresModelAuthentication(model) {
  const normalized = typeof model === "string" ? model.trim().toLowerCase() : "";
  return normalized === SOL_RESPONSES_MODEL || normalized === BUILD_ASTRA_MODEL || normalized === "gpt-6.2-astra" || normalized === BUILD_NEON_MODEL;
}
export const ASK_REASONING_LEVELS = Object.freeze(["none", "low", "medium", "high"]);
export const BUILD_REASONING_LEVELS = Object.freeze(["medium", "high", "xhigh"]);
export const BUILD_RESPONSES_OUTPUT_LIMIT = 32768;
export function resolveResponsesOutputLimit(model) {
  return [BUILD_RESPONSES_MODEL, BUILD_ASTRA_MODEL].includes(model) ? BUILD_RESPONSES_OUTPUT_LIMIT : 16384;
}
export const BUILD_TERRA_MODEL = ASK_RESPONSES_MODEL;
export const BUILD_ROUTER_MODEL = "gpt-6-luna";
export const BUILD_DECISIONS_PRICING = Object.freeze({
  input: 0.10, cachedInput: 0.01, cacheWrite30m: 0.125, output: 0, search: 0,
});

export const RESPONSES_STANDARD_PRICING = Object.freeze({
  [ASK_RESPONSES_MODEL]: Object.freeze({ input: 1, output: 5, cachedInput: 0.05, cacheWrite30m: 1.25, search: 0.01 }),
  [SOL_RESPONSES_MODEL]: Object.freeze({ input: 2, output: 10, cachedInput: 0.10, cacheWrite30m: 2.50, search: 0.01 }),
  [BUILD_ASTRA_MODEL]: Object.freeze({ input: 8, output: 40, cachedInput: 0.40, cacheWrite30m: 10, search: 0.01 }),
});

export const OPENAI_STANDARD_PRICING = Object.freeze({
  ...RESPONSES_STANDARD_PRICING,
  [BUILD_ROUTER_MODEL]: Object.freeze({ ...BUILD_DECISIONS_PRICING, output: 0.50, search: 0.01 }),
});
