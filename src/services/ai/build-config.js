// Build-only contract; other modes retain their existing provider configuration.
const primaryLocation = (process.env.BUILD_VERTEX_LOCATION || process.env.GOOGLE_CLOUD_BUILD_LOCATION || "us").trim() || "us";
const fallbackLocations = Object.freeze(["global", "us"].filter((loc) => loc !== primaryLocation));
const parsedScoutTimeoutMs = Number.parseInt(process.env.BUILD_SCOUT_TIMEOUT_MS || "35000", 10);

export const buildConfig = Object.freeze({
  routerModel: "gemini-4-hydrogen",
  strategistModel: "gemini-4-hydrogen",
  hydrogenModel: "gemini-4-hydrogen",
  carbonModel: "gemini-4-carbon",
  neonModel: "gemini-4-neon",
  neonLocation: "global",
  fasterModel: "gemini-4-hydrogen",
  buildModes: Object.freeze(["auto", "faster", "astra", "neon"]),
  fasterThinkingLevels: Object.freeze(["medium", "high"]),
  neonThinkingLevels: Object.freeze(["low", "medium", "high"]),
  hydrogenThinkingLevels: Object.freeze(["low", "medium", "high", "xhigh"]),
  carbonThinkingLevels: Object.freeze(["low", "medium", "high"]),
  location: primaryLocation,
  fallbackLocations,
  maxInputChars: 512000,
  maxOutputChars: 512000,
  routeCacheTtlMs: 300000,
  scoutCheckpointTtlMs: 300000,
  maxCachedRoutes: 512,
  estimateTimeoutMs: 30000,
  assessmentTimeoutMs: 60000,
  scoutTimeoutMs: Number.isFinite(parsedScoutTimeoutMs) && parsedScoutTimeoutMs >= 5000 ? parsedScoutTimeoutMs : 35000,
  finalTimeoutMs: Object.freeze({
    NONE: 180000,
    LOW: 180000,
    MEDIUM: 240000,
    HIGH: 360000,
    XHIGH: 420000,
    MAX: 420000,
  }),
  carbonTimeoutMs: Object.freeze({
    LOW: 240000,
    MEDIUM: 360000,
    HIGH: 450000,
  }),
  neonTimeoutMs: Object.freeze({
    LOW: 240000,
    MEDIUM: 360000,
    HIGH: 450000,
  }),
  astraTimeoutMs: Object.freeze({
    NONE: 240000,
    LOW: 300000,
    MEDIUM: 480000,
    HIGH: 540000,
    XHIGH: 540000,
    MAX: 540000,
  }),
  responsesFirstEventTimeoutMs: Object.freeze({
    NONE: 60000,
    LOW: 90000,
    MEDIUM: 120000,
    HIGH: 180000,
    XHIGH: 240000,
    MAX: 240000,
  }),
  astraFirstEventTimeoutMs: Object.freeze({
    NONE: 90000,
    LOW: 150000,
    MEDIUM: 300000,
    HIGH: 360000,
    XHIGH: 360000,
    MAX: 360000,
  }),
  responsesIdleTimeoutMs: 90000,
  responsesStreamIdleTimeoutMs: Object.freeze({
    NONE: 90000,
    LOW: 90000,
    MEDIUM: 90000,
    HIGH: 120000,
    XHIGH: 150000,
    MAX: 150000,
  }),
  astraStreamIdleTimeoutMs: Object.freeze({
    NONE: 90000,
    LOW: 120000,
    MEDIUM: 180000,
    HIGH: 180000,
    XHIGH: 180000,
    MAX: 180000,
  }),
  clientTimeoutMs: 540000,
  executionTimeoutMs: 600000,
  sseKeepaliveIntervalMs: 15000,
  maxScoutAttempts: 2,
  maxAssessmentAttempts: 2,
  maxFinalAttempts: 3,
  retryBaseDelayMs: 250,
  allowDeterministicRouteOnScoutFailure: true,
  searchEnabled: process.env.ENABLE_BUILD_SEARCH_GROUNDING !== "false",
});

export const BUILD_SAFETY_SETTINGS = Object.freeze([
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_LOW_AND_ABOVE" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_LOW_AND_ABOVE" },
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_MEDIUM_AND_ABOVE" },
].map((setting) => Object.freeze(setting)));

// Realistic admission reservations (including thinking tokens), distinct from model context capacity.
export const BUILD_OUTPUT_RESERVATIONS = Object.freeze({
  "gemini-4-hydrogen": 16384,
  "gemini-4-carbon": 32768,
  "gemini-4-neon": 32768,
});

export const BUILD_HYDROGEN_THINKING_RESERVATIONS = Object.freeze({
  LOW: 16384,
  MEDIUM: 16384,
  HIGH: 24576,
  XHIGH: 32768,
});

export const BUILD_CARBON_THINKING_RESERVATIONS = Object.freeze({
  LOW: 16384,
  MEDIUM: 24576,
  HIGH: 32768,
});

export const BUILD_NEON_THINKING_RESERVATIONS = Object.freeze({
  LOW: 16384,
  MEDIUM: 24576,
  HIGH: 32768,
});

export function resolveBuildOutputReservation(params) {
  const model = params?.model;
  if (!model || !Object.hasOwn(BUILD_OUTPUT_RESERVATIONS, model)) return undefined;
  const level = String(params?.config?.thinkingConfig?.thinkingLevel || "").toUpperCase();
  if (model === "gemini-4-hydrogen" && Object.hasOwn(BUILD_HYDROGEN_THINKING_RESERVATIONS, level)) {
    return BUILD_HYDROGEN_THINKING_RESERVATIONS[level];
  }
  if (model === "gemini-4-carbon" && Object.hasOwn(BUILD_CARBON_THINKING_RESERVATIONS, level)) {
    return BUILD_CARBON_THINKING_RESERVATIONS[level];
  }
  if (model === "gemini-4-neon" && Object.hasOwn(BUILD_NEON_THINKING_RESERVATIONS, level)) {
    return BUILD_NEON_THINKING_RESERVATIONS[level];
  }
  return BUILD_OUTPUT_RESERVATIONS[model];
}

export function isValidBuildOutputReservation(modelKey, reservationValue) {
  if (!Number.isSafeInteger(reservationValue) || reservationValue <= 0) return false;
  if (modelKey === "gemini-4-hydrogen") {
    return Object.values(BUILD_HYDROGEN_THINKING_RESERVATIONS).includes(reservationValue) ||
      reservationValue === BUILD_OUTPUT_RESERVATIONS["gemini-4-hydrogen"];
  }
  if (modelKey === "gemini-4-carbon") {
    return Object.values(BUILD_CARBON_THINKING_RESERVATIONS).includes(reservationValue) ||
      reservationValue === BUILD_OUTPUT_RESERVATIONS["gemini-4-carbon"];
  }
  if (modelKey === "gemini-4-neon") {
    return Object.values(BUILD_NEON_THINKING_RESERVATIONS).includes(reservationValue) ||
      reservationValue === BUILD_OUTPUT_RESERVATIONS["gemini-4-neon"];
  }
  return false;
}

export function resolveBuildStageTimeoutMs({ phase = "final", thinkingLevel = "HIGH", model, config = buildConfig, astraModel = "gpt-6.3-astra" } = {}) {
  if (phase === "estimate") return config.estimateTimeoutMs || buildConfig.estimateTimeoutMs;
  if (phase === "assessment") return config.assessmentTimeoutMs || buildConfig.assessmentTimeoutMs;
  if (phase === "scout") return config.scoutTimeoutMs || buildConfig.scoutTimeoutMs;
  const levelKey = String(thinkingLevel || "HIGH").toUpperCase();
  const hasCustomFinalTimeouts = Boolean(config.finalTimeoutMs && config.finalTimeoutMs !== buildConfig.finalTimeoutMs);
  if (!hasCustomFinalTimeouts && model === (config.carbonModel || buildConfig.carbonModel) && config.carbonTimeoutMs?.[levelKey]) {
    return config.carbonTimeoutMs[levelKey];
  }
  if (!hasCustomFinalTimeouts && model === (config.neonModel || buildConfig.neonModel) && config.neonTimeoutMs?.[levelKey]) {
    return config.neonTimeoutMs[levelKey];
  }
  if (!hasCustomFinalTimeouts && model === (config.astraModel || astraModel) && config.astraTimeoutMs?.[levelKey]) {
    return config.astraTimeoutMs[levelKey];
  }
  const finalTimeouts = config.finalTimeoutMs || buildConfig.finalTimeoutMs;
  return finalTimeouts[levelKey] || 240000;
}

export function resolveBuildResponsesTimeouts({ model, effort = "medium", phase = "final", stageTimeoutMs, config = buildConfig, astraModel = "gpt-6.3-astra" } = {}) {
  const levelKey = String(effort || "MEDIUM").toUpperCase();
  const effectiveStageTimeoutMs = Number.isFinite(stageTimeoutMs) && stageTimeoutMs > 0
    ? stageTimeoutMs
    : resolveBuildStageTimeoutMs({ phase, thinkingLevel: levelKey, model, config, astraModel });
  const isAstra = model === (config.astraModel || astraModel);
  const hasCustomFirstEvent = Boolean(
    config.responsesFirstEventTimeoutMs &&
    config.responsesFirstEventTimeoutMs !== buildConfig.responsesFirstEventTimeoutMs
  );
  const hasCustomIdle = config.responsesIdleTimeoutMs !== undefined &&
    config.responsesIdleTimeoutMs !== buildConfig.responsesIdleTimeoutMs;

  const rawFirstEventMs = !hasCustomFirstEvent && isAstra && config.astraFirstEventTimeoutMs?.[levelKey]
    ? config.astraFirstEventTimeoutMs[levelKey]
    : (config.responsesFirstEventTimeoutMs?.[levelKey] ||
      config.responsesFirstEventTimeoutMs?.MEDIUM ||
      buildConfig.responsesFirstEventTimeoutMs[levelKey] ||
      120000);

  const rawStreamIdleMs = hasCustomIdle
    ? config.responsesIdleTimeoutMs
    : (isAstra && config.astraStreamIdleTimeoutMs?.[levelKey]
      ? config.astraStreamIdleTimeoutMs[levelKey]
      : (config.responsesStreamIdleTimeoutMs?.[levelKey] ||
        config.responsesIdleTimeoutMs ||
        buildConfig.responsesIdleTimeoutMs));

  const firstEventTimeoutMs = Math.min(rawFirstEventMs, effectiveStageTimeoutMs);
  const streamIdleTimeoutMs = Math.min(rawStreamIdleMs, effectiveStageTimeoutMs);
  const reasoningIdleTimeoutMs = Math.min(Math.max(streamIdleTimeoutMs, firstEventTimeoutMs), effectiveStageTimeoutMs);
  const executionTimeoutMs = Math.max(
    config.executionTimeoutMs || buildConfig.executionTimeoutMs,
    effectiveStageTimeoutMs
  );

  return Object.freeze({
    stageTimeoutMs: effectiveStageTimeoutMs,
    firstEventTimeoutMs,
    reasoningIdleTimeoutMs,
    streamIdleTimeoutMs,
    executionTimeoutMs,
  });
}
