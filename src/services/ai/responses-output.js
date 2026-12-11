import { sanitizeAskGroundingMetadata } from "./ask-grounding.js";

export const WEB_SEARCH_TOOL = Object.freeze({ type: "web_search", search_context_size: "low" });

export function responsesText(response) {
  if (!Array.isArray(response?.output)) return "";
  return response.output.flatMap(item => item.type === "message" ? (item.content || []) : [])
    .filter(part => part.type === "output_text" && typeof part.text === "string")
    .map(part => part.text).join("");
}

export function responsesFailure(code, status = 502) {
  return Object.assign(new Error(code), { code, status });
}

export function responsesRetryAfterMs(headers) {
  const get = name => headers?.get?.(name) ?? headers?.[name];
  const milliseconds = Number(get("retry-after-ms"));
  if (milliseconds > 0) return milliseconds;
  const value = get("retry-after");
  const seconds = Number(value);
  if (seconds > 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

export function responsesErrorFailure(errorInfo) {
  const code = String(errorInfo?.code || errorInfo?.type || "").toLowerCase();
  if (code === "insufficient_quota") return responsesFailure("AI_QUOTA_EXHAUSTED", 429);
  if (code === "rate_limit_exceeded" || code === "too_many_requests") return responsesFailure("AI_RATE_LIMITED", 429);
  if (code === "invalid_api_key" || code === "authentication_error") return responsesFailure("AI_AUTH_ERROR", 503);
  if (code === "model_not_found") return responsesFailure("AI_MODEL_UNAVAILABLE", 503);
  if (code === "timeout" || code === "request_timeout") return responsesFailure("AI_TIMEOUT", 504);
  if (/^(?:content_filter|content_policy|safety|moderation)/.test(code)) return responsesFailure("AI_SAFETY_BLOCKED", 400);
  return responsesFailure("AI_PROVIDER_UNAVAILABLE", 503);
}

export function assertResponsesComplete(response) {
  if (response?.status === "failed") {
    throw responsesErrorFailure(response.error);
  }
  if (!Array.isArray(response?.output)) throw responsesFailure("AI_INVALID_OUTPUT");
  const parts = response.output.flatMap(item => item.type === "message" && Array.isArray(item.content) ? item.content : []);
  if (parts.some(part => part.type === "refusal") || response?.incomplete_details?.reason === "content_filter") {
    throw responsesFailure("AI_SAFETY_BLOCKED", 400);
  }
  if (response?.status === "incomplete" && response.incomplete_details?.reason === "max_output_tokens") {
    throw responsesFailure("AI_MAX_TOKENS", 503);
  }
  if (response?.status !== "completed") throw responsesFailure("AI_INVALID_OUTPUT");
}

export function responsesWebEvidence(response) {
  const calls = [];
  const citations = [];
  for (const item of response?.output || []) {
    if (item.type === "web_search_call" && calls.length < 16 && typeof item.id === "string" &&
        /^ws_[A-Za-z0-9_-]{1,120}$/.test(item.id)) {
      calls.push({
        id: item.id,
        status: ["completed", "failed", "incomplete"].includes(item.status) ? item.status : "incomplete",
        ...(["search", "open_page", "find_in_page"].includes(item.action?.type) ? { action: item.action.type } : {}),
      });
    }
    if (item.type !== "message") continue;
    for (const part of item.content || []) {
      if (part.type !== "output_text") continue;
      for (const annotation of part.annotations || []) {
        if (annotation.type === "url_citation" && citations.length < 64) citations.push(annotation);
      }
    }
  }
  const grounded = calls.some(call => call.status === "completed");
  const metadata = grounded && citations.length ? sanitizeAskGroundingMetadata({
    groundingChunks: citations.map(citation => ({ web: { uri: citation.url, title: citation.title } })),
  }) : null;
  const urls = new Set(metadata?.groundingChunks?.map(chunk => chunk.web.uri));
  const verifiedCitations = citations.flatMap(citation => {
    let url;
    try { url = new URL(citation.url).href; } catch { return []; }
    if (!urls.has(url) || !Number.isInteger(citation.start_index) || !Number.isInteger(citation.end_index)) return [];
    return [{ url, start: citation.start_index, end: citation.end_index }];
  });
  return { calls, grounded, metadata: urls.size ? metadata : null, citations: verifiedCitations };
}

export function responsesUsage(response) {
  const usage = response?.usage;
  if (!usage) return null;
  return {
    prompt_tokens: usage.input_tokens,
    completion_tokens: usage.output_tokens,
    total_tokens: usage.total_tokens,
    cached_input_tokens: usage.input_tokens_details?.cached_tokens,
    cache_write_tokens: usage.input_tokens_details?.cache_write_tokens,
    thoughts_tokens: usage.output_tokens_details?.reasoning_tokens,
  };
}
