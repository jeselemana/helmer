import "dotenv/config";
import { startPaidApiTest } from "../src/services/security/paid-api-tests.js";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { buildRoutingEvaluation } from "./build-routing-evaluation.js";
import { buildRoutingHoldout } from "./build-routing-holdout.js";
import { buildRoutingFinalHoldout } from "./build-routing-final-holdout.js";
import { buildDecisionRequest, buildBenchmarkResponsesRequest, parseBuildDecision, parseBenchmarkResponsesRoute, validateBuildDecision } from "../src/services/ai/build-decision-router.js";
import { getOpenAIClient, getOpenAIBuildDecisionsClient } from "../src/services/ai/client.js";
import { BUILD_DECISIONS_PRICING } from "../src/services/ai/responses-config.js";
import { assertResponsesComplete, responsesText } from "../src/services/ai/responses-output.js";
import { AiPolicy } from "../src/services/security/ai-policy.js";
import { configureProviderPolicy } from "../src/services/security/provider-policy.js";
import { executionContext } from "../src/services/security/privacy-policy.js";

const paidBudget = startPaidApiTest("benchmark", workerData?.paidBudget);

const lunaResponsesPrices = { ...BUILD_DECISIONS_PRICING, output: 0.50 };
const budget = new AiPolicy({ env: { NODE_ENV: "development", AI_USER_DAILY_USD: "1", AI_PLATFORM_DAILY_USD: "1" } });
configureProviderPolicy(budget);

function listPrice(usage, prices) {
  const { input_tokens: input, output_tokens: output, input_tokens_details: details } = usage || {};
  const cached = details?.cached_tokens;
  const written = details?.cache_write_tokens;
  if (![input, output, cached, written].every(Number.isSafeInteger) || cached + written > input) return null;
  return ((input - cached - written) * prices.input + cached * prices.cachedInput + written * prices.cacheWrite30m + output * prices.output) / 1_000_000;
}

async function measure(entry, endpoint, cold) {
  const { id, family, split, acceptable, stage, search, input } = entry;
  const started = performance.now();
  const result = { id, family, split, acceptable, stage, expectedSearch: search, endpoint, cold, inputBytes: Buffer.byteLength(input) };
  try {
    const options = { maxRetries: 0, timeout: 25000, signal: AbortSignal.timeout(25000) };
    const { response, route } = await executionContext.run({ ownerId: "synthetic-build-benchmark", signal: options.signal }, async () => {
      if (endpoint === "decisions") {
        const response = await getOpenAIBuildDecisionsClient().decide(buildDecisionRequest(entry), options);
        const route = parseBuildDecision(response);
        if (!route) throw Object.assign(new Error("Invalid decision"), { code: "invalid_decision" });
        return { response, route: { ...route, profileProbabilities: response.answers.find(answer =>
          answer.name === "execution_profile")?.probabilities } };
      }
      const response = await getOpenAIClient().responses.create(buildBenchmarkResponsesRequest(entry), options);
      assertResponsesComplete(response);
      const parsed = parseBenchmarkResponsesRoute(responsesText(response));
      return { response, route: { profile: parsed.execution_profile, search: parsed.web_search === "SEARCH_REQUIRED" ? "required" : "off" } };
    });
    return { ...result, ...route, ms: performance.now() - started, usage: response.usage ?? null,
      estimatedUsd: listPrice(response.usage, endpoint === "decisions" ? BUILD_DECISIONS_PRICING : lunaResponsesPrices) };
  } catch (error) {
    return { ...result, ms: performance.now() - started, error: error.code || error.name, status: error.status ?? null };
  }
}

function measureCold(entry, endpoint) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { entry, endpoint, paidBudget } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => { if (code) reject(new Error(`Benchmark worker exit ${code}`)); });
  });
}

const ratio = (count, total) => total ? count / total : null;
function summarize(rows) {
  const valid = rows.filter(row => !row.error);
  const latencies = valid.map(row => row.ms).filter(Number.isFinite).sort((a, b) => a - b);
  const withSearch = valid.filter(row => row.search != null);
  const percentile = p => latencies.length ? Math.round(latencies[Math.ceil(latencies.length * p) - 1]) : null;
  const families = Map.groupBy(valid, row => row.family);
  let comparisons = 0, matches = 0, lengthInducedEscalations = 0, lengthComparisons = 0;
  for (const entries of families.values()) {
    for (const [index, first] of entries.entries()) {
      for (const second of entries.slice(index + 1)) {
        comparisons++;
        if (first.profile === second.profile) matches++;
      }
      const base = valid.find(row => row.id === first.id.replace(/:\d+$/, ":0"));
      const indexOf = profile => ["TERRA_NONE", "TERRA_LOW", "TERRA_MEDIUM", "SOL_LOW", "SOL_MEDIUM", "SOL_HIGH", "SOL_XHIGH", "SOL_MAX"].indexOf(profile);
      if (base && first.id.endsWith(":2")) {
        lengthComparisons++;
        if (indexOf(first.profile) > indexOf(base.profile)) lengthInducedEscalations++;
      }
    }
  }
  const priced = valid.filter(row => row.estimatedUsd != null);
  return {
    requests: rows.length, valid: valid.length, errors: rows.length - valid.length,
    p50Ms: percentile(0.50), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    profileAccuracy: ratio(valid.filter(row => row.acceptable.includes(row.profile)).length, valid.length),
    modelAccuracy: ratio(valid.filter(row => row.acceptable.some(profile => profile.split("_")[0] === row.profile.split("_")[0])).length, valid.length),
    searchAccuracy: ratio(withSearch.filter(row => row.expectedSearch === (row.search === "required")).length, withSearch.length),
    invariance: ratio(matches, comparisons), comparisons,
    lengthInducedEscalationRate: ratio(lengthInducedEscalations, lengthComparisons),
    terraUnderqualified: valid.filter(row => row.profile.startsWith("TERRA_") && row.acceptable.every(profile => profile.startsWith("SOL_"))).length,
    pricedRequests: priced.length, estimatedUsd: priced.length ? priced.reduce((total, row) => total + row.estimatedUsd, 0) : null,
    overFiveSeconds: latencies.length ? latencies.filter(ms => ms >= 5000).length : null,
  };
}

function evaluateConfidencePolicy(samples) {
  const calibration = samples.filter(row => row.split === "calibration" && !row.error);
  const holdout = samples.filter(row => row.split === "holdout" && !row.error);
  const adjust = (rows, confidencePolicy) => rows.map(row => ({ ...row, profile: validateBuildDecision(row, {
    searchAllowed: true, explicitSearch: false, confidencePolicy,
  }).profile }));
  const grades = (before, after) => ({
    underqualified: after.filter(row => row.profile.startsWith("TERRA_") && row.acceptable.every(profile => profile.startsWith("SOL_"))).length,
    lostEligibleTerra: before.filter((row, index) => row.profile.startsWith("TERRA_") && row.acceptable.includes(row.profile) &&
      !after[index].profile.startsWith("TERRA_")).length,
    mismatches: after.filter(row => !row.acceptable.includes(row.profile)).length,
  });
  let best = { policy: null, ...grades(calibration, calibration) };
  for (let confidence = 5; confidence <= 100; confidence += 5) {
    for (let lead = 0; lead <= 100; lead += 5) {
      const policy = { terraConfidence: confidence / 100, terraLead: lead / 100 };
      const scores = grades(calibration, adjust(calibration, policy));
      if (scores.underqualified < best.underqualified ||
          (scores.underqualified === best.underqualified && scores.lostEligibleTerra < best.lostEligibleTerra) ||
          (scores.underqualified === best.underqualified && scores.lostEligibleTerra === best.lostEligibleTerra && scores.mismatches < best.mismatches)) {
        best = { policy, ...scores };
      }
    }
  }
  return {
    candidate: best.policy,
    calibration: { before: summarize(calibration), after: summarize(adjust(calibration, best.policy)) },
    holdout: { before: summarize(holdout), after: summarize(adjust(holdout, best.policy)) },
  };
}

if (!isMainThread) {
  parentPort.postMessage(await measure(workerData.entry, workerData.endpoint, true));
} else {
  const finalHoldout = process.argv.includes("--final-holdout");
  const isHoldout = finalHoldout || process.argv.includes("--holdout");
  const dataset = finalHoldout ? buildRoutingFinalHoldout : isHoldout ? buildRoutingHoldout : buildRoutingEvaluation;
  const endpoints = isHoldout ? ["decisions"] : ["decisions", "responses_none"];
  const rows = [];
  // Six fresh connection pools per endpoint. The same cases are also measured on reused connections.
  for (const entry of (isHoldout ? [] : dataset.filter((_, index) => index % 20 === 0))) {
    rows.push(...await Promise.all(endpoints.map(endpoint => measureCold(entry, endpoint))));
  }
  for (let index = 0; index < dataset.length; index += 4) {
    const batch = dataset.slice(index, index + 4);
    rows.push(...await Promise.all(batch.flatMap(entry => endpoints.map(endpoint => measure(entry, endpoint, false)))));
  }
  console.log(JSON.stringify({
    cloudRunRegion: process.env.K_SERVICE && process.env.GOOGLE_CLOUD_REGION || null,
    syntheticCases: dataset.length,
    summaries: Object.fromEntries(endpoints.map(endpoint => {
      const samples = rows.filter(row => row.endpoint === endpoint && !row.cold);
      return [endpoint, {
        warm: summarize(samples),
        cold: summarize(rows.filter(row => row.endpoint === endpoint && row.cold)),
        shorter: summarize(samples.filter(row => row.inputBytes < 300)),
        longer: summarize(samples.filter(row => row.inputBytes >= 300)),
      }];
    })),
    baseline: summarize(dataset.map(({ id, family, acceptable }) => ({ id, family, acceptable, profile: "SOL_MEDIUM" }))),
    ...(!isHoldout ? { confidence: evaluateConfidencePolicy(rows.filter(row => row.endpoint === "decisions" && !row.cold)) } : {}),
    samples: rows,
  }, null, 2));
}
