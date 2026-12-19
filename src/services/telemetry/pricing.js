import { OPENAI_STANDARD_PRICING } from "../ai/responses-config.js";

export const USD_TO_AZN_RATE = 1.70;

// Read-only rates for historical records. Never use them for admission.
const HISTORICAL_PRICING = Object.freeze({
  "gpt-4o": { inputPerMillion: 2.50, outputPerMillion: 10.00 },
  "gpt-6.1-sol": { inputPerMillion: 2.00, outputPerMillion: 10.00 },
  get "gemini-4-carbon"() {
    return Date.now() < Date.UTC(2026, 11, 1) ? { inputPerMillion: 2.00, outputPerMillion: 10.00 } : { inputPerMillion: 4.00, outputPerMillion: 20.00 };
  },
  "gemini-4-hydrogen": { inputPerMillion: 1.50, outputPerMillion: 7.50 },
  "gemini-3.8-flash": { inputPerMillion: 0.20, outputPerMillion: 0.80 },
  "gemini-3.5-flash-lite": { inputPerMillion: 0.30, outputPerMillion: 2.50 },
  "gemini-decision-1": { inputPerMillion: 0.10, outputPerMillion: 0.00 },
  "gpt-5.6-luna": { inputPerMillion: 0.25, outputPerMillion: 1.00 },
  "gpt-5.6-terra": { inputPerMillion: 1.25, outputPerMillion: 5.00 },
  "gpt-6-sol": { inputPerMillion: 2.00, outputPerMillion: 10.00 },
});

// These earlier request aliases have no dedicated rate in the historical ledger.
const retiredAliases = new Set(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-3.8-flash-high", "gpt-4o-mini", "gpt-6.2-astra"]);

export function isHistoricalModel(model) {
  const id = String(model || "").trim().toLowerCase();
  return retiredAliases.has(id) || Object.hasOwn(HISTORICAL_PRICING, id);
}

function getEnvNumber(name, fallback) {
  const val = Number(process.env[name]);
  return Number.isFinite(val) ? val : fallback;
}

export function getPricingForModel(modelName = "") {
  const model = String(modelName || "").toLowerCase().trim();
  if (Object.hasOwn(OPENAI_STANDARD_PRICING, model)) {
    const { input, output } = OPENAI_STANDARD_PRICING[model];
    return { model, inputPerMillion: input, outputPerMillion: output };
  }
  const fallback = HISTORICAL_PRICING[model] || { inputPerMillion: 0.20, outputPerMillion: 0.80 };

  if (model.includes("luna")) {
    return {
      model,
      inputPerMillion: getEnvNumber("OPENAI_LUNA_INPUT_USD_PER_1M", fallback.inputPerMillion),
      outputPerMillion: getEnvNumber("OPENAI_LUNA_OUTPUT_USD_PER_1M", fallback.outputPerMillion),
    };
  }
  if (model.includes("terra")) {
    return {
      model,
      inputPerMillion: getEnvNumber("OPENAI_TERRA_INPUT_USD_PER_1M", fallback.inputPerMillion),
      outputPerMillion: getEnvNumber("OPENAI_TERRA_OUTPUT_USD_PER_1M", fallback.outputPerMillion),
    };
  }
  if (model === "gemini-decision-1" || model === "gemini-3.5-flash-lite") return { model, ...fallback };
  if (model === "gemini-4-hydrogen") {
    return {
      model,
      inputPerMillion: getEnvNumber("GEMINI_HYDROGEN_INPUT_USD_PER_1M", fallback.inputPerMillion),
      outputPerMillion: getEnvNumber("GEMINI_HYDROGEN_OUTPUT_USD_PER_1M", fallback.outputPerMillion),
    };
  }
  if (model === "gemini-4-carbon") {
    return {
      model,
      inputPerMillion: getEnvNumber("GEMINI_CARBON_INPUT_USD_PER_1M", fallback.inputPerMillion),
      outputPerMillion: getEnvNumber("GEMINI_CARBON_OUTPUT_USD_PER_1M", fallback.outputPerMillion),
    };
  }
  if (model === "gemini-helium") {
    return {
      model,
      inputPerMillion: getEnvNumber("GEMINI_HELIUM_INPUT_USD_PER_1M", 1.50),
      outputPerMillion: getEnvNumber("GEMINI_HELIUM_OUTPUT_USD_PER_1M", 7.50),
    };
  }
  if (model.includes("gemini") || model.includes("flash")) {
    return {
      model,
      inputPerMillion: getEnvNumber("GEMINI_FLASH_INPUT_USD_PER_1M", fallback.inputPerMillion),
      outputPerMillion: getEnvNumber("GEMINI_FLASH_OUTPUT_USD_PER_1M", fallback.outputPerMillion),
    };
  }
  return { model, ...fallback };
}

export function calculateEstimatedCost(modelName, inputTokens, outputTokens, usage = {}) {
  const input = Number.isFinite(Number(inputTokens)) ? Math.max(0, Number(inputTokens)) : 0;
  const output = Number.isFinite(Number(outputTokens)) ? Math.max(0, Number(outputTokens)) : 0;

  const model = String(modelName || "").toLowerCase().trim();
  if (!model) return { costUsd: null, costAzn: null, inputTokens: input, outputTokens: output, totalTokens: input + output };
  const responsesRates = Object.hasOwn(OPENAI_STANDARD_PRICING, model) ? OPENAI_STANDARD_PRICING[model]
    : model === "gpt-6.1-sol" ? OPENAI_STANDARD_PRICING["gpt-6.2-sol"] : null;
  const heliumRates = model === "gemini-helium" ? { cachedInput: 0.075, search: 0.014 } : null;
  const meteredRates = responsesRates || heliumRates;
  const searchCalls = meteredRates && Number.isSafeInteger(usage.searchCalls) ? Math.max(0, usage.searchCalls) : 0;
  if (input === 0 && output === 0 && searchCalls === 0) {
    return {
      costUsd: 0,
      costAzn: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
  }

  const rates = getPricingForModel(modelName);
  const cached = meteredRates ? Math.min(input, Math.max(0, Number(usage.cached_input_tokens ?? usage.cachedInputTokens) || 0)) : 0;
  const writes = meteredRates ? Math.min(input - cached, Math.max(0, Number(usage.cache_write_tokens ?? usage.cacheWriteTokens) || 0)) : 0;
  const inputMicros = (input - cached - writes) * rates.inputPerMillion +
    cached * (meteredRates?.cachedInput || 0) + writes * (meteredRates?.cacheWrite30m || 0);
  const costUsd = Number(((inputMicros + output * rates.outputPerMillion) / 1_000_000 + searchCalls * (meteredRates?.search || 0)).toFixed(6));
  const costAzn = Number((costUsd * USD_TO_AZN_RATE).toFixed(6));

  return {
    costUsd,
    costAzn,
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output,
    pricingSnapshot: rates,
  };
}
