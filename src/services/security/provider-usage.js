export function responseWebToolUsage(response) {
  const calls = (response?.output || []).filter(item => item.type === 'web_search_call');
  return {
    webToolCalls: calls.length,
    searchCalls: calls.filter(item => !item.action?.type || item.action.type === 'search').length,
    unknownWebToolCalls: calls.filter(item => !item.action?.type).length,
  };
}

export function providerUsage(value, type) {
  const source = value?.response || value;
  const gemini = source?.usageMetadata;
  const usage = gemini || source?.usage;
  if (!usage) return null;
  const inputTokens = gemini ? usage.promptTokenCount : usage.input_tokens ?? usage.prompt_tokens;
  const outputTokens = gemini ? (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0) :
    usage.output_tokens ?? usage.completion_tokens ?? (type === 'openai-decisions' ? 0 : undefined);
  if (![inputTokens, outputTokens].every(number => Number.isSafeInteger(number) && number >= 0)) return null;
  const inputDetails = usage.input_tokens_details ?? usage.prompt_tokens_details;
  const outputDetails = usage.output_tokens_details ?? usage.completion_tokens_details;
  const optionalCounts = {
    cachedInputTokens: inputDetails?.cached_tokens ?? gemini?.cachedContentTokenCount,
    cacheWriteTokens: inputDetails?.cache_write_tokens,
    reasoningTokens: outputDetails?.reasoning_tokens ?? gemini?.thoughtsTokenCount,
  };
  const { searchCalls, webToolCalls, unknownWebToolCalls } = responseWebToolUsage(source);
  return {
    inputTokens, outputTokens, searchCalls,
    ...(webToolCalls ? { webToolCalls, unknownWebToolCalls } : {}),
    ...Object.fromEntries(Object.entries(optionalCounts).filter(([, count]) => Number.isSafeInteger(count) && count >= 0)),
  };
}
