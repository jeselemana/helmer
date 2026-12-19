import { getAstraDispatchPermit } from "./astra-build-admission.js";
import { parseResponse } from "openai/lib/ResponsesParser.mjs";
import { beginProviderCost, estimateProviderCostMicros } from '../telemetry/provider-cost.js';
import { paidApiTestRequired, reservePaidApiTest, startPaidApiTest, stopPaidApiTest } from './paid-api-tests.js';
import { BUILD_DECISIONS_PRICING, OPENAI_STANDARD_PRICING } from '../ai/responses-config.js';
import { CONCURRENT_PAUSE_CHECK_SYMBOL, resolveEffectiveModelPricing } from './ai-policy.js';
import { executionContext } from './privacy-policy.js';
import { providerUsage } from './provider-usage.js';
import { isValidBuildOutputReservation, resolveBuildOutputReservation } from "../ai/build-config.js";
import { resolveResponsesOutputLimit } from "../ai/responses-config.js";
import { ASK_HELIUM_DEFAULT_MAX_OUTPUT_TOKENS, ASK_HELIUM_MODEL } from "../ai/ask-helium.js";
let policy;
export function configureProviderPolicy(value) { policy = value; }
export async function assertPlatformEnabled(options) { await policy?.assertEnabled?.(options); }
/**
 * @param {object} client
 * @param {string} kind
 * @param {{buildVertex?: boolean, realTransport?: boolean | ((options: object) => boolean), testCredential?: () => unknown, costLog?: (record: object) => void}} [options]
 */
export function wrapProvider(client, kind, { buildVertex = false, realTransport = false, testCredential, costLog } = {}) {
  if (client.__helmerProtected) return client;
  function protect(target, method, type) {
    if (typeof target?.[method] !== 'function') return;
    const original = target[method].bind(target);
    target[method] = async (params, options) => {
      if (type === 'responses' && params && typeof params === 'object') {
        if (params.store === true) {
          throw Object.assign(new Error('OpenAI Responses storage must be disabled'), { code: 'PROVIDER_STORE_FORBIDDEN', status: 500 });
        }
        if (params.store !== false) {
          params = { ...params, store: false };
        }
      }
      const real = typeof realTransport === 'function' ? realTransport(options) : realTransport;
      const paidTest = real && paidApiTestRequired();
      if (paidTest) {
        startPaidApiTest(undefined);
        if (!testCredential) throw Object.assign(new Error('Test credentials not supported'), { code: 'PAID_API_TEST_CREDENTIAL_REQUIRED', status: 503 });
        testCredential();
      }
      const outputTokenReservation = buildVertex ? resolveBuildOutputReservation(params) : undefined;
      if (buildVertex && (!isValidBuildOutputReservation(params.model, outputTokenReservation) || params.config?.maxOutputTokens !== undefined ||
          (params.config?.tools && (!Array.isArray(params.config.tools) || params.config.tools.length > 1 || params.config.tools.some(tool =>
            !tool?.googleSearch || Object.keys(tool).length !== 1 || Object.keys(tool.googleSearch).length !== 0))))) {
        throw Object.assign(new Error('Invalid Build provider configuration'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
      }
      if (!policy) {
        if (real) throw Object.assign(new Error('Provider policy unavailable'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
        return original(params, options);
      }
      const context = executionContext.getStore();
      if (!context?.ownerId) throw Object.assign(new Error('Missing execution identity'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
      const astraPermit = getAstraDispatchPermit(params.model, context);
      const measure = async (name, operation) => {
        const startedAt = Date.now();
        try { return await operation(); }
        finally {
          if (context.timings) {
            context.timings[name] = (context.timings[name] || 0) + Date.now() - startedAt;
            context.timings[`${name}Checks`] = (context.timings[`${name}Checks`] || 0) + 1;
          }
        }
      };
      const authorize = options => measure('authorizationMs', () => context.assertAuthorized?.(options));
      const enabled = options => measure('platformMs', () => assertPlatformEnabled(options));
      context.signal?.throwIfAborted();
      const decisions = type === 'decision' || type === 'openai-decisions';
      const reserveOptions = {
        ...(buildVertex ? { outputTokenReservation } : {}),
        ...(type === 'openai-decisions' ? { openAIDecisions: true } : {}),
        [CONCURRENT_PAUSE_CHECK_SYMBOL]: true,
      };
      const [enabledResult, authResult, reserveResult] = await Promise.allSettled([
        enabled(),
        authorize(),
        policy.reserveProvider(context, params, reserveOptions),
      ]);
      if (enabledResult.status === 'rejected' || authResult.status === 'rejected') {
        if (reserveResult.status === 'fulfilled' && reserveResult.value) {
          await reserveResult.value.refund?.().catch(() => {});
          await reserveResult.value().catch(() => {});
        }
        if (enabledResult.status === 'rejected') throw enabledResult.reason;
        if (authResult.status === 'rejected') throw authResult.reason;
      }
      if (reserveResult.status === 'rejected') throw reserveResult.reason;
      const release = reserveResult.value;
      let checking = false;
      const authorizationTimer = setInterval(async () => {
        if (checking) return;
        checking = true;
        const timerOptions = { maxStaleMs: 2500 };
        try { await Promise.all([enabled(), authorize(timerOptions)]); }
        catch (error) { context.controller?.abort(error); }
        finally { checking = false; }
      }, 1000);
      authorizationTimer?.unref();
      let lastUsage, released = false, groundedSearchUsed = false, observedOutputBytes = 0, completedSuccessfully = false, sawTerminalFinish = false;
      const searchToolRequested = Boolean(
        (params?.tools || params?.config?.tools || []).some(
          (tool) => tool?.googleSearch || /web_search/.test(tool?.type || '')
        )
      );
      const searchIds = new Set();
      const geminiSearchQueries = new Set();
      let observation, terminalStatus, requestSignal, upstreamStatus;
      const observe = value => {
        const measured = providerUsage(value, type);
        if (value?.response || !value?.[Symbol.asyncIterator]) observation?.firstEvent();
        const response = value?.response ?? value;
        if (["completed", "incomplete", "failed", "cancelled"].includes(response?.status)) terminalStatus = response.status;
        for (const item of response?.output || []) {
          if (item.type === 'web_search_call' && item.id) searchIds.add(item.id);
        }
        if (value?.item?.type === 'web_search_call' && value.item.id) searchIds.add(value.item.id);
        if (value?.type?.startsWith('response.web_search_call.') && value.item_id) searchIds.add(value.item_id);
        lastUsage = measured || lastUsage;
        const gm = value?.candidates?.[0]?.groundingMetadata || value?.groundingMetadata;
        if (params.model === ASK_HELIUM_MODEL && Array.isArray(gm?.webSearchQueries)) {
          for (const query of gm.webSearchQueries) {
            if (typeof query === 'string' && query.trim()) geminiSearchQueries.add(query.trim());
          }
        }
        if (gm && (gm.webSearchQueries?.length || gm.groundingChunks?.length || gm.groundingSupports?.length || gm.searchEntryPoint)) {
          groundedSearchUsed = true;
        }
        if (
          value?.item?.type === 'web_search_call' ||
          (typeof value?.type === 'string' && value.type.startsWith('response.web_search_call.')) ||
          (Array.isArray(value?.output) && value.output.some((item) => item?.type === 'web_search_call'))
        ) {
          groundedSearchUsed = true;
        }
        if (value?.candidates?.[0]?.finishReason || value?.status === 'completed' || value?.type === 'response.completed') {
          sawTerminalFinish = true;
        }
        if (typeof value?.text === 'string' && value.text.length > 0) {
          observedOutputBytes += Buffer.byteLength(value.text);
        } else if (Array.isArray(value?.candidates?.[0]?.content?.parts)) {
          for (const part of value.candidates[0].content.parts) {
            if (typeof part?.text === 'string' && part.text.length > 0) {
              observedOutputBytes += Buffer.byteLength(part.text);
            }
          }
        } else if (typeof value?.output_text === 'string' && value.output_text.length > 0) {
          observedOutputBytes += Buffer.byteLength(value.output_text);
        } else if (typeof value?.delta === 'string' && value.delta.length > 0) {
          observedOutputBytes += Buffer.byteLength(value.delta);
        }
      };
      const resolveSearchSettlement = (baseSearchCalls = 0) => {
        if (type === 'responses' && terminalStatus && lastUsage) {
          return { searchCalls: baseSearchCalls, searchUsageKnown: true, searchSettlementEvidence: 'provider_terminal' };
        }
        if (!searchToolRequested && !groundedSearchUsed && baseSearchCalls === 0) {
          return { searchCalls: 0, searchUsageKnown: true, searchSettlementEvidence: 'no_search_tool' };
        }
        if (groundedSearchUsed || baseSearchCalls > 0) {
          return {
            searchCalls: Math.max(1, baseSearchCalls || 0, searchIds.size, params.model === ASK_HELIUM_MODEL ? geminiSearchQueries.size : 0),
            searchUsageKnown: type === 'gemini' || Boolean(terminalStatus && lastUsage),
            searchSettlementEvidence: groundedSearchUsed ? 'provider_grounding_metadata' : 'provider_usage_search_calls',
          };
        }
        if (type === 'gemini' && (completedSuccessfully || sawTerminalFinish)) {
          return { searchCalls: 0, searchUsageKnown: true, searchSettlementEvidence: 'completed_without_grounding' };
        }
        if (type !== 'gemini' && completedSuccessfully) {
          return { searchCalls: baseSearchCalls, searchUsageKnown: true, searchSettlementEvidence: 'provider_usage_completed' };
        }
        return { searchCalls: 0, searchUsageKnown: false, searchSettlementEvidence: 'unknown_incomplete_stream' };
      };
      let decisionDispatched = false;
      let providerDispatched = false;
      const finish = async () => {
        if (released) return;
        released = true;
        clearInterval(authorizationTimer);
        const status = terminalStatus || (requestSignal?.aborted ? 'cancelled' : completedSuccessfully ? 'completed' : 'failed');
        if (paidTest && providerDispatched && status !== 'completed') stopPaidApiTest();
        const searchSettlement = resolveSearchSettlement(lastUsage?.searchCalls || 0);
        if (observation) {
          const rates = type === 'openai-decisions' ? BUILD_DECISIONS_PRICING :
            OPENAI_STANDARD_PRICING[params.model] ?? resolveEffectiveModelPricing(params.model);
          const measured = lastUsage && { ...lastUsage, ...searchSettlement };
          const estimatedUsdMicros = measured && searchSettlement.searchUsageKnown ? estimateProviderCostMicros(rates, measured) : null;
          const estimatedWebSearchUsdMicros = searchSettlement.searchUsageKnown && rates && type !== 'gemini'
            ? Math.round(searchSettlement.searchCalls * (rates.search ?? 0) * 1_000_000) : null;
          observation.finish(status, measured, estimatedUsdMicros, estimatedWebSearchUsdMicros,
            Math.max(lastUsage?.webToolCalls || 0, searchIds.size, groundedSearchUsed ? 1 : 0));
        }
        try {
          if (astraPermit && providerDispatched && (terminalStatus || [400, 401, 403, 404, 422, 429].includes(upstreamStatus))) {
            await astraPermit.settleDispatch();
          }
          if (lastUsage) {
            const searchSettlement = resolveSearchSettlement(lastUsage.searchCalls || 0);
            const usageToRecord = {
              ...lastUsage,
              ...searchSettlement,
            };
            await release.recordUsage?.(usageToRecord);
            await context.onProviderUsage?.({ provider: kind, model: params.model, ...usageToRecord });
          } else if (observedOutputBytes > 0 || groundedSearchUsed || decisionDispatched) {
            const rawInput = typeof params?.contents === 'string' ? params.contents : JSON.stringify(params?.contents || params?.input || params?.messages || '');
            const inputTokens = decisionDispatched
              ? Buffer.byteLength(JSON.stringify(params))
              : Math.max(1, Math.ceil(Buffer.byteLength(rawInput) / 4));
            const searchSettlement = resolveSearchSettlement(groundedSearchUsed ? 1 : 0);
            const estimatedUsage = {
              inputTokens,
              outputTokens: observedOutputBytes > 0 ? Math.max(1, Math.ceil(observedOutputBytes / 4)) : 0,
              ...searchSettlement,
              estimated: true,
              ...(observedOutputBytes === 0 && groundedSearchUsed && !completedSuccessfully ? { partialSearchOnly: true } : {}),
            };
            await release.recordUsage?.(estimatedUsage);
            await context.onProviderUsage?.({ provider: kind, model: params.model, ...estimatedUsage });
          } else if (!providerDispatched) {
            await release.refund?.();
          }
        } catch (error) {
          const failure = /^EXECUTION_/.test(error.code || '') ? error : Object.assign(new Error('Usage settlement unavailable'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
          context.controller?.abort(failure);
          throw failure;
        } finally { await release({ retainReservation: providerDispatched }); }
      };
      try {
        context.signal?.throwIfAborted();
        const signals = [context.signal, type === 'gemini' ? params.config?.abortSignal : options?.signal].filter(Boolean);
        const signal = requestSignal = signals.length ? AbortSignal.any(signals) : undefined;
        let payload;
        if (type === 'gemini') {
          const rawThinking = params.config?.thinkingConfig;
          const sanitizedThinking = (rawThinking && rawThinking.thinkingLevel && rawThinking.thinkingBudget !== undefined)
            ? { thinkingLevel: rawThinking.thinkingLevel }
            : rawThinking;
          const maxGeminiOutput = params.model === ASK_HELIUM_MODEL ? ASK_HELIUM_DEFAULT_MAX_OUTPUT_TOKENS : 16384;
          payload = {
            ...params,
            config: {
              ...params.config,
              ...(sanitizedThinking ? { thinkingConfig: sanitizedThinking } : {}),
              ...(buildVertex ? {} : { maxOutputTokens: Math.min(params.config?.maxOutputTokens || maxGeminiOutput, maxGeminiOutput) }),
              abortSignal: signal,
            },
          };
        }
        else if (decisions) payload = params;
        else if (type === 'chat') payload = { ...params, store: false, ...(params.max_completion_tokens ? { max_completion_tokens: Math.min(params.max_completion_tokens, 16384) } : { max_tokens: Math.min(params.max_tokens || 16384, 16384) }) };
        else {
          const maxOutput = resolveResponsesOutputLimit(params.model);
          payload = { ...params, store: false, max_output_tokens: Math.min(params.max_output_tokens || maxOutput, maxOutput) };
          if (context.guest && searchToolRequested) payload.max_tool_calls = 1;
        }
        signal?.throwIfAborted();
        if (paidTest) reservePaidApiTest(type, payload);
        const { helmerStage, helmerAttempt, ...transportOptions } = options || {};
        const attempts = context.providerStageAttempts ||= new Map();
        const stage = helmerStage || type;
        const attempt = helmerAttempt || (attempts.get(stage) || 0) + 1;
        attempts.set(stage, attempt);
        if (astraPermit) {
          await astraPermit.beforeDispatch();
          if (signal?.aborted) {
            await astraPermit.cancelUndispatched();
            signal.throwIfAborted();
          }
        }
        if ((real && !process.env.NODE_TEST_CONTEXT) || costLog) {
          observation = beginProviderCost(context, { params: payload, type, kind, stage: helmerStage, attempt }, costLog);
        }
        providerDispatched = true;
        decisionDispatched = decisions;
        context.providerStarted = true;
        if (context.timings) context.timings.providerRequestMs = Date.now() - context.timings.startedAt;
        const value = await original(payload, type === 'gemini' ? undefined : { ...transportOptions, signal, ...(paidTest ? { maxRetries: 0 } : {}) });
        observe(value);
        if (value?.[Symbol.asyncIterator]) return (async function* () {
          // Grounded Ask keeps this prelude private until its source and fresh
          // authorization gate pass. Validate every event, but let independent
          // checks overlap so source metadata is not trapped behind cloud I/O.
          let bufferPrelude = type === 'gemini' && options?.bufferGroundingPrelude === true &&
            params.config?.tools?.some(tool => tool.googleSearch);
          let prelude = [];
          const validate = async (event, { streamChunk = false } = {}) => {
            observe(event);
            signal?.throwIfAborted();
            const checkOptions = streamChunk ? { maxStaleMs: 2500 } : undefined;
            await Promise.all([enabled(checkOptions), authorize(checkOptions)]);
          };
          const drain = async function* () {
            const batch = prelude;
            prelude = [];
            const results = await Promise.all(batch.map(item => item.validation));
            const failure = results.find(result => result.error);
            if (failure) throw failure.error;
            for (const item of batch) {
              signal?.throwIfAborted();
              yield item.event;
            }
          };
          try {
            for await (const event of value) {
              observation?.firstEvent();
              if (context.timings && context.timings.firstProviderEventMs === undefined) {
                context.timings.firstProviderEventMs = Date.now() - context.timings.startedAt;
              }
              if (bufferPrelude) {
                // Attach a rejection handler immediately, even while the next
                // provider event is pending. Failed checks never publish data.
                const validation = validate(event, { streamChunk: true }).then(() => ({}), error => {
                  context.controller?.abort(error);
                  return { error };
                });
                prelude.push({ event, validation });
                const hasSources = Boolean((event.candidates?.[0]?.groundingMetadata || event.groundingMetadata)?.groundingChunks?.length);
                if (hasSources || prelude.length >= 16) yield* drain();
                if (hasSources) bufferPrelude = false;
              } else {
                await validate(event, { streamChunk: true });
                yield event;
              }
            }
            if (prelude.length) yield* drain();
            completedSuccessfully = type !== 'responses' || sawTerminalFinish;
          }
          finally { await finish(); }
        })();
        const postCheckOptions = decisions ? { maxStaleMs: 2500 } : undefined;
        await Promise.all([enabled(postCheckOptions), authorize(postCheckOptions)]);
        completedSuccessfully = true;
        await finish(); return value;
      } catch (error) {
        upstreamStatus = error?.status;
        if (/^EXECUTION_/.test(error.code || '')) context.controller?.abort(error);
        try { await finish(); } catch {}
        throw error;
      }
    };
  }
  if (kind === 'gemini') {
    protect(client.models, 'generateContent', 'gemini');
    protect(client.models, 'generateContentStream', 'gemini');
    // Explicit caching creates an additional billable operation and persistent
    // provider data. Use bounded local context until it has its own admission.
    if (client.caches?.create) client.caches.create = async () => { throw Object.assign(new Error('Provider context caching disabled'), { code: 'CACHE_DISABLED' }); };
  } else if (kind === 'decision' || kind === 'openai-decisions') {
    protect(client, 'decide', kind);
  } else {
    protect(client.responses, 'create', 'responses');
    if (client.responses?.parse) client.responses.parse = async (params, options) => parseResponse(await client.responses.create(params, options), params);
    protect(client.chat?.completions, 'create', 'chat');
  }
  Object.defineProperty(client, '__helmerProtected', { value: true });
  return client;
}
