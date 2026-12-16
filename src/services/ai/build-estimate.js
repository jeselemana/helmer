import { z } from "zod";

export const BuildEstimateRequestSchema = z.object({
  brief: z.string().trim().min(8).max(8000),
  buildMode: z.enum(["auto", "faster", "astra", "neon"]).optional(),
  fasterThinkingLevel: z.enum(["low", "medium", "high", "xhigh"]).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.buildMode === "neon" && value.fasterThinkingLevel === "xhigh") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fasterThinkingLevel"],
      message: "Gemini 4 Neon supports low, medium, or high thinking level only.",
    });
  } else if (value.buildMode !== "neon" && value.fasterThinkingLevel === "low") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fasterThinkingLevel"],
      message: "Low fasterThinkingLevel is only supported for Gemini 4 Neon.",
    });
  }
});

// Estimates are display guidance, never execution deadlines.
export function preparationEstimateForRoute(route = {}) {
  const targetModel = String(route?.target_model || route?.targetModel || "").toLowerCase();
  const level = String(route?.thinking_level || route?.thinkingLevel || "medium").toLowerCase();
  let minMinutes, baseMaxMinutes, bufferMinutes;

  if (targetModel === "gemini-4-neon") {
    if (level === "low") {
      minMinutes = 2;
      baseMaxMinutes = 4;
      bufferMinutes = 2;
    } else if (level === "high") {
      minMinutes = 6;
      baseMaxMinutes = 10;
      bufferMinutes = 3;
    } else {
      minMinutes = 4;
      baseMaxMinutes = 7;
      bufferMinutes = 3;
    }
  } else {
    if (level === "low") {
      minMinutes = 1;
      baseMaxMinutes = 2;
      bufferMinutes = 1;
    } else if (level === "high") {
      minMinutes = 3;
      baseMaxMinutes = 5;
      bufferMinutes = 2;
    } else if (level === "xhigh") {
      minMinutes = 4;
      baseMaxMinutes = 7;
      bufferMinutes = 3;
    } else {
      minMinutes = 2;
      baseMaxMinutes = 3;
      bufferMinutes = 2;
    }
  }

  if (route?.needs_search) {
    minMinutes += 1;
    baseMaxMinutes += 2;
  }
  return Object.freeze({ minMinutes, maxMinutes: baseMaxMinutes + bufferMinutes, bufferMinutes });
}

export function buildRoutingInput({ brief, answers = [], assumptions = [], buildMode = undefined, fasterThinkingLevel = undefined }) {
  const payload = { brief: brief.trim(), answers, assumptions };
  if (buildMode === "faster") {
    payload.buildMode = "faster";
    payload.fasterThinkingLevel = fasterThinkingLevel || "medium";
  } else if (buildMode === "neon") {
    payload.buildMode = "neon";
    if (fasterThinkingLevel) payload.fasterThinkingLevel = fasterThinkingLevel;
  }
  return JSON.stringify(payload);
}
