const BUILD_COMPLEXITY_KEYWORD_RE = /\b(?:architecture|multi-?year|unit\s+economics|compliance|regulatory|marketplace|enterprise|fintech|go-?to-?market|roadmap|pricing|competitor|scale|migration|arxitektura|maliyy[əe]|t[əe]nziml[əe]m[əe]|r[əe]qab[əe]t|miqyas|korporativ|strategiya)\b/gi;

export function deterministicBuildFallbackRoute({
  prompt = "",
  messages = [],
  hasExistingBrief = false,
  existingBriefSummary = "",
  fallbackReason = "decision_unavailable",
  latencyMs = 0,
} = {}) {
  const promptText = typeof prompt === "string" ? prompt.trim() : "";
  const lastUserMsg = !promptText && Array.isArray(messages)
    ? String(messages.filter((m) => m && m.role === "user").at(-1)?.content || "").trim()
    : "";
  const primaryText = promptText || lastUserMsg;
  const combined = `${primaryText}\n${String(existingBriefSummary || "").trim()}`.trim();
  const clauseCount = primaryText ? primaryText.split(/[\n.;!?]+/).filter((part) => part.trim().length > 8).length : 0;
  const keywordHits = (combined.match(BUILD_COMPLEXITY_KEYWORD_RE) || []).length;
  const isHighComplexity =
    primaryText.length >= 420 ||
    clauseCount >= 4 ||
    (primaryText.length >= 160 && keywordHits >= 2) ||
    combined.length >= 800;
  const thinkingLevel = isHighComplexity ? "HIGH" : "MEDIUM";
  return {
    briefAction: hasExistingBrief ? "refine_brief" : "draft_brief",
    briefDepth: isHighComplexity ? 2 : 1,
    needsMarketSearch: false,
    hasEnoughContext: true,
    routeTier: "standard",
    thinkingLevel,
    routerSource: "local_rules",
    fallbackReason,
    confidence: 0.5,
    latencyMs,
  };
}
