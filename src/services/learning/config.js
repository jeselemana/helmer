function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

export const learningConfig = Object.freeze({
  candidateThreshold: numberFromEnv("AI_LEARNING_CANDIDATE_THRESHOLD", 0.75),
  maxPromptChars: numberFromEnv("AI_LEARNING_MAX_PROMPT_CHARS", 20_000),
  maxResponseChars: numberFromEnv("AI_LEARNING_MAX_RESPONSE_CHARS", 80_000),
  weights: Object.freeze({
    baseline: numberFromEnv("AI_QUALITY_BASELINE", 0.5),
    explicitPositive: numberFromEnv("AI_QUALITY_EXPLICIT_POSITIVE", 0.5),
    explicitNegative: numberFromEnv("AI_QUALITY_EXPLICIT_NEGATIVE", -0.65),
    accepted: numberFromEnv("AI_QUALITY_ACCEPTED", 0.3),
    copied: numberFromEnv("AI_QUALITY_COPIED", 0.12),
    successfulFinalIteration: numberFromEnv("AI_QUALITY_FINAL_ITERATION", 0.22),
    regenerated: numberFromEnv("AI_QUALITY_REGENERATED", -0.25),
    edited: numberFromEnv("AI_QUALITY_EDITED", -0.12),
    correction: numberFromEnv("AI_QUALITY_CORRECTION", -0.08),
  }),
});
