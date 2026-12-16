import { ASK_RESPONSES_MODEL } from "./responses-config.js";

export const aiConfig = Object.freeze({
  enableBuildSearchGrounding: process.env.ENABLE_BUILD_SEARCH_GROUNDING !== "false",
  askModel: ASK_RESPONSES_MODEL,
  maxClarificationRounds: Number.parseInt(process.env.MAX_CLARIFICATION_ROUNDS || "2", 10),
  plannerSummaryModel: process.env.OPENAI_PLANNER_SUMMARY_MODEL || "gpt-6-luna",
  plannerPriorityModel: process.env.OPENAI_PLANNER_PRIORITY_MODEL || "gpt-6-luna",
});

export function hasOpenAIConfiguration() {
  const testKey = process.env.PAID_API_TEST_OPENAI_API_KEY?.trim();
  const localKey = process.env.HELMER_LOCAL_OPENAI_API_KEY?.trim();
  const deploymentKey = process.env.OPENAI_API_KEY?.trim();
  const paidTestConfigured = process.env.NODE_ENV !== "production" && process.env.ALLOW_PAID_API_TESTS === "true" &&
    process.argv.includes("--allow-paid-api-tests") && testKey && testKey !== deploymentKey;
  if (process.env.NODE_ENV === "development" && !process.env.K_SERVICE && process.env.HELMER_LOCAL_RUNTIME === "true") {
    const localLiveConfigured = process.env.HELMER_LOCAL_LIVE_AI === "true" &&
      process.env.ALLOW_PAID_API_TESTS !== "true" &&
      Boolean(localKey || deploymentKey);
    return Boolean(paidTestConfigured || localLiveConfigured);
  }
  return Boolean(deploymentKey || paidTestConfigured);
}
