import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { responsesHarness } from './helpers/build-routing-fixture.js';
import { responseEvents } from './helpers/responses-fixture.js';
import { strategyFixture } from './helpers/build-fixtures.js';
import { buildConfig } from '../src/services/ai/build-config.js';
import { BUILD_EXECUTION_PROFILES } from '../src/services/ai/build-decision-router.js';
import { deterministicBuildFallbackRoute } from '../src/services/ai/decision-router.js';
import { executionContext } from '../src/services/security/privacy-policy.js';

const config = { ...buildConfig, retryBaseDelayMs: 5 };
const text = JSON.stringify(strategyFixture());
const adaptive = route => ({ adaptiveRouter: async () => route, adaptiveRoutingEnabled: () => true });

for (const [profile, { model, effort }] of Object.entries(BUILD_EXECUTION_PROFILES)) {
  test('Build honors the selected profile and disables denied tools: ' + profile, async () => {
    const f = responsesHarness(adaptive({ model, effort, search: 'off' }));
    const result = await f.execute({ webSearch: false });
    assert.equal(f.calls.length, 1);
    const { params, options } = f.calls[0];
    assert.equal(params.model, model);
    assert.equal(params.reasoning.effort, effort);
    assert.equal(params.max_output_tokens, profile.startsWith('TERRA') ? 16384 : 32768);
    assert.equal(params.tools, undefined);
    assert.equal(params.store, false);
    assert.ok(options.timeout > 0 && options.timeout <= 600000);
    assert.equal(result.orchestration.generatorModel, model);
    assert.equal(result.orchestration.searchGrounded, false);
    assert.equal(f.chunks.at(-1).finishReason, 'STOP');
    assert.equal(f.stages.find(s => s.event === 'execution_summary').executionAttempts, 1);
  });
}
for (const effort of ['medium', 'high', 'xhigh']) {
  test('Manual Sol bypasses routing and honors effort ' + effort, async () => {
    const f = responsesHarness({ adaptiveRoutingEnabled: () => true, adaptiveRouter: () => assert.fail('unexpected route') });
    await f.execute({ buildMode: 'faster', fasterThinkingLevel: effort, input: 'No live search required.' });
    assert.equal(f.calls[0].params.reasoning.effort, effort);
    assert.equal(f.calls[0].params.model, 'gpt-6.2-sol');
    assert.equal(f.calls[0].params.tools, undefined);
  });
}
for (const effort of ['low', 'high', 'max']) {
  test('Guest Auto cannot inherit premium routing at ' + effort, async () => {
    const f = responsesHarness(adaptive({ model: 'gpt-6.2-sol', effort, search: 'off' }));
    await f.execute({ ownerId: 'guest_test' });
    assert.equal(f.calls[0].params.model, 'gpt-6.1-terra');
    assert.equal(f.calls[0].params.reasoning.effort, effort === 'low' ? 'low' : 'medium');
  });
}
for (const [status, code, attempts, providerCode] of [
  [400, 'AI_PROVIDER_CONFIG_ERROR', 1], [401, 'AI_AUTH_ERROR', 1], [403, 'AI_AUTH_ERROR', 1],
  [404, 'AI_MODEL_UNAVAILABLE', 1], [408, 'AI_TIMEOUT', 1], [429, 'AI_QUOTA_EXHAUSTED', 1, 'insufficient_quota'],
  [429, 'AI_RATE_LIMITED', 2], [503, 'AI_PROVIDER_UNAVAILABLE', 2], [400, 'AI_CONTENT_BLOCKED', 1, 'safety'],
]) {
  test('Build limits retries and sanitizes provider errors: ' + code + ' ' + status, async () => {
    const f = responsesHarness({ config, create() {
      throw Object.assign(new Error('secret-key /private/credentials.json project-account'), { status, code: providerCode });
    } });
    await assert.rejects(f.execute(), (/** @type {NodeJS.ErrnoException} */ error) => error.code === code && !/secret-key|credentials|project-account/.test(error.message));
    assert.equal(f.calls.length, attempts);
    assert.ok(f.calls.every(({ params }) => params.model === 'gpt-6.2-sol'));
    assert.doesNotMatch(JSON.stringify([f.logs, f.stages]), /secret-key|credentials|project-account/);
    assert.equal(f.stages.find(s => s.event === 'execution_summary').estimatedUsdMicros, null);
    assert.equal(f.chunks.length, 0);
  });
}
for (const [reason, expected] of [['max_output_tokens', 'AI_MAX_TOKENS'], ['content_filter', 'AI_CONTENT_BLOCKED']]) {
  test('Incomplete Build cannot be silently repaired or rerouted: ' + reason, async () => {
    const f = responsesHarness({ async *create() {
      yield { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason }, output: [] } };
    } });
    await assert.rejects(f.execute(), { code: expected });
    assert.equal(f.calls.length, 1);
    assert.equal(f.chunks.length, 0);
  });
}
for (const invalid of ['{', '{}', 'null', '["untrusted"]']) {
  test('Short malformed strategy never reaches the client: ' + invalid, async () => {
    const f = responsesHarness({ create: params => responseEvents(params, [{ text: invalid }]) });
    await assert.rejects(f.execute(), { code: 'AI_INVALID_OUTPUT' });
    assert.equal(f.calls.length, 1);
    assert.equal(f.chunks.length, 0);
  });
}
test('Build requires evidence of hosted tool execution when search is mandatory', async () => {
  const route = adaptive({ model: 'gpt-6.2-sol', search: 'required', effort: 'medium' });
  const missing = responsesHarness(route);
  await assert.rejects(missing.execute(), { code: 'AI_INVALID_OUTPUT', failureReason: 'required_grounding_missing' });
  assert.equal(missing.calls.length, 1);
  const links = [{ title: 'Report', url: 'https://reuters.com/report' }, { title: 'Unsafe', url: 'javascript:evil()' }];
  const verified = responsesHarness({ ...route, create: params => responseEvents(params, [{ text, links }]) });
  const { orchestration } = await verified.execute();
  assert.equal(verified.calls[0].params.max_tool_calls, 2);
  assert.equal(verified.calls[0].params.tool_choice.type, 'web_search');
  assert.equal(orchestration.searchGrounded, true);
  assert.deepEqual(orchestration.sources.map(s => s.url), [links[0].url]);
  assert.equal(verified.stages.find(s => s.event === 'execution_usage').completedSearches, 1);
});
test('Build retry releases abort listeners and never estimates missing first-attempt cost', async () => {
  const { signal } = new AbortController();
  const f = responsesHarness({ config, create(params, options, attempt) {
    if (attempt === 1) throw Object.assign(new Error(), { status: 503 });
    return responseEvents(params, [{ text }]);
  } });
  await f.execute({ signal });
  assert.deepEqual(f.calls.map(c => c.options.helmerAttempt), [1, 2]);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  assert.equal(f.stages.find(s => s.event === 'execution_summary').estimatedUsdMicros, null);
});
test('Stop during retry cancels the delay without opening a second provider stream', async () => {
  const controller = new AbortController();
  const f = responsesHarness({ config, create() { throw Object.assign(new Error(), { status: 503 }); } });
  await assert.rejects(f.execute({ signal: controller.signal, onProgress(stage) {
    if (stage === 'retrying') setImmediate(() => controller.abort());
  } }), { name: 'AbortError' });
  assert.equal(f.calls.length, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
test('A broken stream after visible output cannot be restarted on a different model', async () => {
  const f = responsesHarness({ config, async *create() {
    yield { type: 'response.output_text.delta', delta: text.repeat(12) };
    throw Object.assign(new Error(), { status: 503 });
  } });
  await assert.rejects(f.execute(), { code: 'AI_PROVIDER_UNAVAILABLE' });
  assert.ok(f.chunks.length && !f.chunks.some(chunk => chunk.finishReason));
  assert.equal(f.calls.length, 1);
});
test('Revocation before publication suppresses the strategy and blocks retries', async () => {
  let revoked = false;
  const f = responsesHarness({ create(params) { revoked = true; return responseEvents(params, [{ text }]); } });
  const context = { ownerId: 'owner', assertAuthorized: async () => {
    if (revoked) throw Object.assign(new Error(), { code: 'EXECUTION_REVOKED' });
  } };
  await assert.rejects(executionContext.run(context, () => f.execute()), { code: 'EXECUTION_REVOKED' });
  assert.equal(f.calls.length, 1);
  assert.ok(!f.chunks.some(chunk => chunk.finishReason));
});
for (const fallbackReason of ['timeout', 'decision_unavailable', 'invalid_output', 'low_confidence']) {
  test('Local brief fallback stays deterministic and independent of providers: ' + fallbackReason, () => {
    for (const [prompt, level] of [['Simple launch', 'MEDIUM'], ['Enterprise strategy '.repeat(30), 'HIGH']]) {
      const result = deterministicBuildFallbackRoute({ prompt, fallbackReason, hasExistingBrief: true });
      assert.equal(result.thinkingLevel, level);
      assert.equal(result.briefAction, 'refine_brief');
      assert.equal(result.needsMarketSearch, false);
      assert.equal(result.fallbackReason, fallbackReason);
      assert.equal(result.routerSource, 'local_rules');
    }
  });
}
