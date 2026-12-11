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

function isLikelyJsonText(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("```");
}

function messageItemText(item) {
  if (!item || item.type !== "message" || !Array.isArray(item.content)) return "";
  return item.content
    .filter(part => part?.type === "output_text" && typeof part.text === "string")
    .map(part => part.text)
    .join("");
}

/**
 * Accumulates OpenAI Responses SSE item/part events and web_search metadata
 * so Build can safely diagnose stream termination, recover explicitly finalized
 * output items if `response.completed` is dropped on the wire, and avoid
 * false positives on multi-message search streams.
 */
export function createResponsesStreamAccumulator({ maxStreamChars = 1024000 } = {}) {
  const webSearchItems = new Map();
  const completedMessageItems = [];
  const completedMessageIds = new Set();
  const doneParts = new Map();
  const deltaParts = new Map();
  const partAnnotations = new Map();

  let eventCount = 0;
  let lastEventType = null;
  let terminalEventType = null;
  let deltaEvents = 0;
  let streamDeltaChars = 0;
  let sawRefusal = false;
  let sawCompletedMessageItem = false;
  let sawIncompleteMessageItem = false;
  let sawContentPartDone = false;
  let sawOutputTextDone = false;
  let lastEventAt = null;

  const partKeyOf = (event) => {
    const itemId = typeof event?.item_id === "string" && event.item_id
      ? event.item_id
      : Number.isInteger(event?.output_index)
        ? `out:${event.output_index}`
        : "default";
    const contentIdx = Number.isInteger(event?.content_index) ? event.content_index : 0;
    return `${itemId}:${contentIdx}`;
  };

  const upsertWebSearchItem = (item, fallbackStatus) => {
    if (!item || typeof item.id !== "string" || !item.id) return;
    const prev = webSearchItems.get(item.id) || { id: item.id, type: "web_search_call" };
    webSearchItems.set(item.id, {
      ...prev,
      ...item,
      type: "web_search_call",
      status: item.status || prev.status || fallbackStatus || "incomplete",
    });
  };

  const checkPartsForRefusal = (parts) => {
    if (!Array.isArray(parts)) return;
    if (parts.some(part => part?.type === "refusal")) {
      sawRefusal = true;
    }
  };

  const observe = (event) => {
    if (!event || typeof event !== "object") return;
    eventCount += 1;
    lastEventAt = Date.now();
    const type = typeof event.type === "string" ? event.type : null;
    if (type) lastEventType = type;

    if (["response.completed", "response.incomplete", "response.failed", "response.cancelled", "response.done"].includes(type)) {
      terminalEventType = type;
      const respOutput = event.response?.output;
      if (Array.isArray(respOutput)) {
        for (const item of respOutput) {
          if (item?.type === "web_search_call") upsertWebSearchItem(item);
          if (item?.type === "message") checkPartsForRefusal(item.content);
        }
      }
      return;
    }

    if (type === "response.output_item.added" && event.item) {
      if (event.item.type === "web_search_call") {
        upsertWebSearchItem(event.item, "in_progress");
      } else if (event.item.type === "message") {
        checkPartsForRefusal(event.item.content);
      }
      return;
    }

    if (type === "response.output_item.done" && event.item) {
      const item = event.item;
      if (item.type === "web_search_call") {
        upsertWebSearchItem(item, "completed");
        return;
      }
      if (item.type === "message") {
        checkPartsForRefusal(item.content);
        if (item.status === "incomplete" || item.status === "failed") {
          sawIncompleteMessageItem = true;
          return;
        }
        if (messageItemText(item).trim().length > 0 && (item.status === "completed" || !item.status)) {
          sawCompletedMessageItem = true;
          const id = typeof item.id === "string" && item.id ? item.id : `done:${completedMessageItems.length}`;
          if (!completedMessageIds.has(id)) {
            completedMessageIds.add(id);
            completedMessageItems.push(item);
          }
        }
      }
      return;
    }

    if (type?.startsWith("response.web_search_call.") && typeof event.item_id === "string") {
      const status = type.endsWith(".completed")
        ? "completed"
        : type.endsWith(".failed")
          ? "failed"
          : type.endsWith(".searching") || type.endsWith(".in_progress")
            ? "searching"
            : undefined;
      upsertWebSearchItem({ id: event.item_id, type: "web_search_call", ...(status ? { status } : {}) }, status);
      return;
    }

    if (type === "response.output_text.delta" && typeof event.delta === "string") {
      deltaEvents += 1;
      streamDeltaChars += event.delta.length;
      if (Number.isFinite(maxStreamChars) && maxStreamChars > 0 && streamDeltaChars > maxStreamChars) {
        throw Object.assign(responsesFailure("AI_MAX_TOKENS", 503), {
          failureReason: "output_char_limit_exceeded",
          outputChars: streamDeltaChars,
          maxOutputChars: maxStreamChars,
        });
      }
      const key = partKeyOf(event);
      deltaParts.set(key, (deltaParts.get(key) || "") + event.delta);
      return;
    }

    if (type === "response.output_text.annotation.added" && event.annotation && typeof event.annotation === "object") {
      const key = partKeyOf(event);
      const list = partAnnotations.get(key) || [];
      if (list.length < 64) {
        list.push(event.annotation);
        partAnnotations.set(key, list);
      }
      return;
    }

    if (type === "response.output_text.done" && typeof event.text === "string") {
      if (event.text.trim().length > 0) sawOutputTextDone = true;
      const key = partKeyOf(event);
      const existing = doneParts.get(key);
      doneParts.set(key, {
        text: event.text,
        annotations: Array.isArray(event.annotations) && event.annotations.length
          ? event.annotations
          : existing?.annotations || partAnnotations.get(key) || [],
      });
      return;
    }

    if (type === "response.content_part.added" && event.part?.type === "refusal") {
      sawRefusal = true;
      return;
    }

    if (type === "response.content_part.done" && event.part) {
      if (event.part.type === "refusal") {
        sawRefusal = true;
        return;
      }
      if (event.part.type === "output_text" && typeof event.part.text === "string" && event.part.text.trim().length > 0) {
        sawContentPartDone = true;
        const key = partKeyOf(event);
        const existing = doneParts.get(key);
        doneParts.set(key, {
          text: event.part.text,
          annotations: Array.isArray(event.part.annotations) && event.part.annotations.length
            ? event.part.annotations
            : existing?.annotations || partAnnotations.get(key) || [],
        });
      }
    }
  };

  const canRecoverCompletedOutput = () => Boolean(
    !sawRefusal &&
    !sawIncompleteMessageItem &&
    (sawCompletedMessageItem || sawContentPartDone || sawOutputTextDone)
  );

  const recoverySource = () => {
    if (sawCompletedMessageItem) return "output_item.done";
    if (sawContentPartDone) return "content_part.done";
    if (sawOutputTextDone) return "output_text.done";
    return null;
  };

  const buildSynthesizedResponse = () => {
    const searchOutputs = [...webSearchItems.values()];
    if (completedMessageItems.length > 0) {
      return { status: "completed", output: [...searchOutputs, ...completedMessageItems] };
    }
    const doneContent = [...doneParts.values()]
      .filter(part => typeof part.text === "string" && part.text.trim().length > 0)
      .map(part => ({ type: "output_text", text: part.text, annotations: part.annotations || [] }));
    return {
      status: "completed",
      output: [...searchOutputs, ...(doneContent.length ? [{ type: "message", status: "completed", content: doneContent }] : [])],
    };
  };

  const diagnostics = (extra = {}) => {
    let completedSearchCalls = 0;
    for (const item of webSearchItems.values()) {
      if (item.status === "completed") completedSearchCalls += 1;
    }
    return {
      eventCount,
      lastEventType,
      terminalEventType,
      deltaEvents,
      outputChars: streamDeltaChars,
      sawCompletedMessageItem,
      sawIncompleteMessageItem,
      sawContentPartDone,
      sawOutputTextDone,
      sawRefusal,
      observedSearchCalls: webSearchItems.size,
      completedSearchCalls,
      ...extra,
    };
  };

  return {
    observe,
    canRecoverCompletedOutput,
    recoverySource,
    buildSynthesizedResponse,
    diagnostics,
    get streamDeltaChars() { return streamDeltaChars; },
    get sawRefusal() { return sawRefusal; },
    get sawIncompleteMessageItem() { return sawIncompleteMessageItem; },
  };
}

export function extractStructuredResponsesText(response, accumulator = null) {
  const messages = Array.isArray(response?.output)
    ? response.output.filter(item => item?.type === "message")
    : [];
  const messageTexts = messages.map(messageItemText).filter(text => text.trim().length > 0);
  if (messageTexts.length === 1) {
    return messageTexts[0];
  }
  if (messageTexts.length > 1) {
    for (let i = messageTexts.length - 1; i >= 0; i -= 1) {
      if (isLikelyJsonText(messageTexts[i])) return messageTexts[i];
    }
  }
  const direct = responsesText(response);
  if (direct.trim().length > 0) return direct;
  if (response?.status === "completed" && accumulator?.canRecoverCompletedOutput?.()) {
    const recovered = extractStructuredResponsesText(accumulator.buildSynthesizedResponse(), null);
    if (recovered.trim().length > 0) return recovered;
  }
  return direct;
}
