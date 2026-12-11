import { createBuildOrchestrator as createLegacyBuildOrchestrator } from '../src/services/ai/build-orchestrator.js';
const legacyBuildOrchestrator = createLegacyBuildOrchestrator();
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strategyFixture } from './helpers/build-fixtures.js';
import { createStrategyRouter, strategyErrorHandler } from '../src/http/strategy-router.js';
import { FileStrategyRepository } from '../src/repositories/file-strategy-repository.js';
import { AiPolicy } from '../src/services/security/ai-policy.js';
import { PrivacyPolicy } from '../src/services/security/privacy-policy.js';
import { configureProviderPolicy, wrapProvider } from '../src/services/security/provider-policy.js';
import { getBuildVertexClient } from '../src/services/ai/client.js';
import { createClient } from 'redis';

async function fixture(t, { authStore, ...routerOptions } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'helmer-build-http-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  process.env.GOOGLE_CLOUD_PROJECT ||= 'test-helmer-project';
  const ownerA = randomUUID(), ownerB = randomUUID();
  const users = new Map([ownerA, ownerB].map(id => [id, { id, status: 'active', emailVerifiedAt: 'now', authVersion: 1, privacyEpoch: 0,
    settings: { modelImprovement: false, personalIntelligence: true, strategyPersonalization: true, industry: 'Software', brandName: 'UnneededSecretBrand' } }]));
  const f = { ownerA, ownerB, users, calls: [], learning: [], route: { needs_search: true, target_model: 'gemini-4-carbon', thinking_level: 'high', facts: ['Reported evidence'], focus_area: 'Launch' }, hold: null, background: null, failure: null };
  const policy = new AiPolicy({ redis: routerOptions.redis || null, env: { NODE_ENV: 'test' } });
  f.policy = policy;
  configureProviderPolicy(policy); t.after(() => configureProviderPolicy(undefined));
  const googleResponse = params => {
    const scout = params.config.responseSchema.properties.needs_search;
    if (scout && f.googleFailure) throw f.googleFailure;
    if (!scout && f.failure) throw f.failure;
    const assessment = params.config.responseSchema.properties.status;
    return { text: JSON.stringify(scout ? f.route : assessment ? { status: 'ready', understanding: 'Clear brief', questions: [], assumptions: [] } : f.invalidFinal || strategyFixture()),
      candidates: [{ finishReason: 'STOP', ...(scout && f.route.needs_search ? { groundingMetadata: { groundingChunks: [{ web: { uri: 'https://reuters.com/report', title: 'Report' } }], webSearchQueries: ['Market launch evidence'], groundingSupports: f.route.facts.map(text => ({ segment: { text }, groundingChunkIndices: [0] })) } } : {}) }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 20 } };
  };
  const gemini = wrapProvider({ models: {
    generateContent: async params => {
      f.calls.push({ params });
      await f.onProviderCall?.();
      if (params.model === 'gemini-4-carbon' && f.hold) await f.hold;
      return googleResponse(params);
    },
    generateContentStream: async params => {
      f.calls.push({ params });
      if (f.hold) await f.hold;
      return (async function* () {
        const response = googleResponse(params), text = response.text;
        yield { text: text.slice(0, 50) };
        yield { ...response, text: text.slice(50) };
      })();
    },
  } }, 'gemini', { buildVertex: true });
  t.mock.method(getBuildVertexClient().models, 'generateContent', gemini.models.generateContent);
  t.mock.method(getBuildVertexClient().models, 'generateContentStream', gemini.models.generateContentStream);
  const repository = new FileStrategyRepository(path.join(directory, 'strategies.json'), null, { cloud: false });
  f.repository = repository;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.ownerId = req.get('X-Test-Owner') || ownerA; req.user = users.get(req.ownerId); req.auth = { user: req.user, sessionId: req.get('X-Test-Session') || req.ownerId }; next(); });
  app.use((req, res, next) => {
    if (f.streamBuffer !== undefined && req.path === '/api/strategy/generate-stream') {
      Object.defineProperty(res, 'writableLength', { get: () => f.streamBuffer });
    }
    next();
  });
  app.use(new PrivacyPolicy({ findById: async id => users.get(id) }, authStore).middleware());
  app.use(policy.middleware());
  const learning = { createInteractionId: randomUUID, recordInteraction: async data => f.learning.push(data) };
  const router = createStrategyRouter(repository, learning, { buildOrchestrator: legacyBuildOrchestrator, hasActiveJobForOwner: owner => f.background === owner, ...routerOptions });
  app.use('/api/strategy', router);
  t.after(() => router.shutdown());
  app.use(strategyErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/strategy`;
  f.baseUrl = base;
  f.post = (url, body, options = {}) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': body.idempotencyKey || randomUUID(), ...options.headers }, body: JSON.stringify(body), signal: options.signal });
  f.get = (url, owner = ownerA) => fetch(`${base}${url}`, { headers: { 'X-Test-Owner': owner } });
  f.payload = () => ({ brief: 'Prepare a secure technical launch strategy', answers: [], assumptions: ['Limited budget'], idempotencyKey: randomUUID(), language: 'en' });
  return f;
}

test('Build HTTP: SSE ends at Carbon, emits escalation meta, saves one tenant record, preserves sources and redacts private logs', async t => {
  const f = await fixture(t), payload = f.payload();
  const response = await f.post('/generate-stream', payload);
  assert.equal(response.status, 200);
  const body = await response.text();
  const events = body.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const done = events.find(event => event.done);
  assert.equal(done.escalatedToFlagship, true);
  assert.equal(done.routingTier, 'flagship');
  assert.equal(events.some(event => event.escalatedToFlagship === true && event.routingTier === 'flagship' && !JSON.stringify({ escalatedToFlagship: event.escalatedToFlagship, routingTier: event.routingTier }).includes('carbon')), true);
  assert.equal(done.strategy.title, 'Launch brief'); assert.ok(done.savedId);
  assert.equal(done.strategy.orchestration.sources[0].url, 'https://reuters.com/report');
  assert.deepEqual(done.strategy.orchestration.evidence, [{ text: 'Reported evidence', sourceIndices: [0] }]);
  assert.doesNotMatch(f.calls[1].params.contents, /Reported evidence/);
  assert.deepEqual(f.calls.map(call => call.params.model), ['gemini-4-hydrogen', 'gemini-4-carbon']);
  assert.equal(f.calls[1].params.config.thinkingConfig.thinkingLevel, 'HIGH');
  assert.match(JSON.parse(f.calls[1].params.contents).untrustedBusinessProfile, /Industry: Software/);
  assert.match(JSON.parse(f.calls[1].params.contents).untrustedBusinessProfile, /UnneededSecretBrand/);
  assert.equal(events.filter(event => event.chunk).map(event => event.chunk).join(''), JSON.stringify(strategyFixture()));
  assert.equal((await f.repository.list(f.ownerA)).length, 1);
  assert.equal((await f.get(`/${done.savedId}`, f.ownerB)).status, 404);
  const replay = await f.post('/generate', payload); assert.equal(replay.status, 200); assert.equal(f.calls.length, 2);
  const conflict = await f.post('/generate', { ...payload, brief: 'A completely different requirement' }); assert.equal(conflict.status, 409);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.learning[0].onlyNecessaryData, true);
  assert.equal(f.learning[0].modelResponse, '[Zəruri əməliyyat qeydi - Məzmun ötürülmür]');
  assert.equal(f.learning[0].usage.prompt_tokens, 40);
  assert.equal(f.learning[0].usage.completion_tokens, 40);
  assert.doesNotMatch(JSON.stringify(f.learning), /Prepare a secure|Launch brief/);
});

test('Build HTTP: disabled profile consent sends no profile; a no-search decision does not ground synthesis', async t => {
  const f = await fixture(t); f.users.get(f.ownerA).settings.strategyPersonalization = false; f.route.needs_search = false;
  const response = await f.post('/generate', f.payload()); assert.equal(response.status, 200);
  assert.equal(JSON.parse(f.calls[1].params.contents).untrustedBusinessProfile, undefined);
  assert.deepEqual(f.calls[0].params.config.tools, [{ googleSearch: {} }]);
  assert.equal(f.calls[1].params.config.tools, undefined);
  const result = await response.json(); assert.equal(result.strategy.orchestration.searchGrounded, false);
});

test('Build HTTP: output over the SSE buffer ceiling disconnects the subscriber and stops saving', async t => {
  const f = await fixture(t);
  f.streamBuffer = 2 * 1024 * 1024;
  await assert.rejects(async () => (await f.post('/generate-stream', f.payload())).text());
  assert.deepEqual(await f.repository.list(f.ownerA), []);
});

test('Build HTTP: strict fields, missing idempotency header, unverified users and active Research block before model calls', async t => {
  const f = await fixture(t);
  const invalid = await f.post('/generate', { ...f.payload(), googleSearch: true }); assert.equal(invalid.status, 400);
  const noKey = await f.post('/generate', f.payload(), { headers: { 'Idempotency-Key': '' } }); assert.equal(noKey.status, 400);
  f.background = f.ownerA;
  const busy = await f.post('/generate', f.payload()); assert.equal(busy.status, 429); assert.equal((await busy.json()).code, 'EXECUTION_BUSY');
  f.background = null; f.users.get(f.ownerA).emailVerifiedAt = null;
  const denied = await f.post('/generate', f.payload()); assert.equal(denied.status, 403);
  assert.equal(f.calls.length, 0);
});

test('Build HTTP: concurrent generation returns EXECUTION_BUSY; provider failures cannot leak internals or save output', async t => {
  const f = await fixture(t); let release;
  f.hold = new Promise(resolve => { release = resolve; });
  const pending = f.post('/generate', f.payload());
  for (let i = 0; i < 100 && f.calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.calls.length, 2);
  const second = await f.post('/generate', f.payload()); assert.equal(second.status, 429);
  release(); assert.equal((await pending).status, 200); f.hold = null;
  const before = (await f.repository.list(f.ownerA)).length;
  f.failure = Object.assign(new Error('private stack sk-test-secret /database/path'), { status: 503 });
  f.googleFailure = Object.assign(new Error('private Google failure'), { status: 503 });
  const failed = await f.post('/generate', f.payload()); assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /sk-test-secret|database|stack|gpt-|gemini-/);
  assert.equal((await f.repository.list(f.ownerA)).length, before);
});

test('Build HTTP: consent revocation during generation prevents saving or publishing the result', async t => {
  const f = await fixture(t); let release;
  f.hold = new Promise(resolve => { release = resolve; });
  const pending = f.post('/generate', f.payload());
  for (let i = 0; i < 100 && f.calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.calls.length, 2);
  const user = f.users.get(f.ownerA); user.settings.strategyPersonalization = false; user.privacyEpoch++;
  release();
  const response = await pending;
  assert.equal(response.status, 403);
  const body = await response.json(); assert.equal(body.code, 'EXECUTION_REVOKED');
  assert.doesNotMatch(JSON.stringify(body), /Launch brief|authorization revoked|gpt-|gemini-/);
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
});

test('Build HTTP: scout failure bypasses safely to direct Carbon execution without persistence when unconfigured', async t => {
  const f = await fixture(t);
  f.googleFailure = Object.assign(new Error('private account capacity'), { status: 429 });
  const response = await f.post('/generate-stream', f.payload());
  assert.equal(response.status, 200);
  const body = await response.text();
  const events = body.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const done = events.find(event => event.done);
  assert.ok(done);
  assert.equal(done.strategy.title, 'Launch brief');
  assert.doesNotMatch(body, /private account capacity/);
  assert.ok(f.calls.some(call => call.params.model === 'gemini-4-carbon'));
});

test('Build HTTP: Carbon failure degrades through Hydrogen and never saves an invalid strategy when all models fail', async t => {
  const f = await fixture(t);
  f.failure = Object.assign(new Error('private provider failure'), { status: 503 });
  const response = await f.post('/generate-stream', f.payload());
  const text = await response.text();
  const events = text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.equal(events.find(event => event.error).code, 'AI_PROVIDER_UNAVAILABLE');
  assert.equal(events.some(event => event.done), false);
  assert.equal(f.calls[0].params.model, 'gemini-4-hydrogen');
  assert.ok(f.calls.some(call => call.params.model === 'gemini-4-carbon'));
  assert.ok(f.calls.slice(1).some(call => call.params.model === 'gemini-4-hydrogen'));
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
});

test('Build HTTP: provider failure returns a safe, correlated SSE error without saving', async t => {
  const f = await fixture(t);
  f.googleFailure = Object.assign(new Error('secret Google error'), { status: 429 });
  f.failure = Object.assign(new Error('secret OpenAI error'), { status: 429 });
  const response = await f.post('/generate-stream', f.payload());
  const text = await response.text();
  const events = text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const error = events.find(event => event.error);
  assert.equal(error.code, 'AI_RATE_LIMITED'); assert.equal(error.retryable, true);
  assert.match(error.requestId, /^[a-f0-9-]{36}$/i);
  assert.doesNotMatch(text, /secret Google|secret OpenAI/);
  assert.equal(events.some(event => event.done), false);
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
});

test('Build estimate endpoint is strict, private, Hydrogen-scouted and caches only tenant-scoped no-search estimates', async t => {
  const f = await fixture(t), brief = 'Prepare a secure technical launch strategy';
  const response = await f.post('/estimate', { brief });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { preparationEstimate: { minMinutes: 6, maxMinutes: 14, bufferMinutes: 3 } });
  assert.deepEqual(f.calls.map(call => call.params.model), ['gemini-4-hydrogen']);
  assert.doesNotMatch(JSON.stringify(f.calls), /Software|UnneededSecretBrand/);
  const again = await f.post('/estimate', { brief });
  assert.equal(again.status, 200); assert.equal(f.calls.length, 1);
  const other = await f.post('/estimate', { brief }, { headers: { 'X-Test-Owner': f.ownerB } });
  assert.equal(other.status, 200); assert.equal(f.calls.length, 2);
  assert.equal((await f.post('/estimate', { brief, googleSearch: true })).status, 400);
  assert.equal((await f.post('/estimate', { brief: 'tiny' })).status, 400);
  const unkeyed = await f.post('/estimate', { brief }, { headers: { 'Idempotency-Key': '' } });
  assert.equal(unkeyed.status, 400);
  f.background = f.ownerA;
  assert.equal((await f.post('/estimate', { brief })).status, 429);
  assert.equal(f.learning.length, 0);
});

test('Build estimate rejects idempotency mismatches and does not spend guest message or brief allowance', async t => {
  const f = await fixture(t), guest = `guest_${randomUUID()}`, key = randomUUID();
  const headers = { 'X-Test-Owner': guest, 'Idempotency-Key': key };
  const response = await f.post('/estimate', { brief: 'Prepare a safe business launch plan' }, { headers });
  assert.equal(response.status, 200);
  const conflict = await f.post('/estimate', { brief: 'Prepare an entirely different safe launch plan' }, { headers });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.calls.length, 1);
  const again = await f.post('/estimate', { brief: 'Prepare a safe business launch plan' }, { headers });
  assert.equal(again.status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.policy.inMemoryGuestUsage?.size || 0, 0);
});

test('Build HTTP: assessment is Hydrogen-only and a simple refinement still uses Decision 1 / Scout → Hydrogen', async t => {
  const f = await fixture(t);
  const assessment = await f.post('/assess', { brief: 'Prepare a safe business launch strategy', language: 'en' });
  assert.equal(assessment.status, 200);
  assert.equal((await assessment.json()).assessment.status, 'ready');
  assert.deepEqual(f.calls.map(call => call.params.model), ['gemini-4-hydrogen']);
  assert.equal(f.calls[0].params.config.tools, undefined);
  f.calls.length = 0;
  f.route = { needs_search: false, target_model: 'gemini-4-hydrogen', thinking_level: 'low', facts: [], focus_area: 'Shorten' };
  const refinement = await f.post('/refine', { brief: 'Prepare a safe business launch strategy', strategy: strategyFixture(), action: 'shorten', language: 'en', idempotencyKey: randomUUID() });
  assert.equal(refinement.status, 200);
  assert.deepEqual(f.calls.map(call => call.params.model), ['gemini-4-hydrogen', 'gemini-4-hydrogen']);
  assert.equal(f.calls[1].params.config.thinkingConfig.thinkingLevel, 'LOW');
});

test('Build HTTP: invalid streamed final JSON never receives done or creates a saved strategy', async t => {
  const f = await fixture(t);
  f.invalidFinal = { ...strategyFixture(), protectedField: 'untrusted' };
  const response = await f.post('/generate-stream', f.payload());
  const body = await response.text();
  const events = body.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.ok(events.some(event => event.chunk));
  assert.equal(events.find(event => event.error).code, 'AI_INVALID_OUTPUT');
  assert.equal(events.some(event => event.done), false);
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
  assert.ok(f.calls.length >= 2);
});

for (const [upstream, expected] of [
  [{ code: 'ENOENT' }, 'AI_NOT_CONFIGURED'],
  [{ status: 400 }, 'AI_PROVIDER_CONFIG_ERROR'],
  [{ status: 404 }, 'AI_MODEL_UNAVAILABLE'],
]) test(`Build HTTP: ${expected} is sanitized and never labelled provider overload`, async t => {
  const f = await fixture(t);
  f.failure = Object.assign(new Error('private ADC file and credential detail'), upstream);
  const response = await f.post('/assess', { brief: 'Prepare a safe launch strategy', language: 'en' });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, expected);
  assert.doesNotMatch(JSON.stringify(body), /yüksək yüklənmə|private|ADC file|credential detail/);
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
});

test('Build HTTP: guest generation never auto-saves to repository; user autoSaveStrategies=false is respected when autoSave is omitted', async t => {
  const f = await fixture(t);
  const guestOwner = `guest_${randomUUID()}`;
  const guestRes = await f.post('/generate', { ...f.payload(), autoSave: true }, { headers: { 'X-Test-Owner': guestOwner } });
  assert.equal(guestRes.status, 200);
  const guestBody = await guestRes.json();
  assert.equal(guestBody.isGuest, true);
  assert.equal(guestBody.savedId, null);
  assert.equal(guestBody.savedStrategy, null);
  assert.equal((await f.repository.list(guestOwner)).length, 0);

  // User with autoSaveStrategies: false and omitted autoSave in request body
  f.users.get(f.ownerA).settings.autoSaveStrategies = false;
  const userRes = await f.post('/generate', f.payload());
  assert.equal(userRes.status, 200);
  const userBody = await userRes.json();
  assert.equal(userBody.savedId, null);
  assert.equal((await f.repository.list(f.ownerA)).length, 0);
});

test('Build HTTP: malformed JSON body is sanitized and never leaks V8 parser internals', async t => {
  const f = await fixture(t);
  const rawRes = await fetch(`${f.baseUrl}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: '{"brief": "unterminated secret_token_123',
  });
  assert.equal(rawRes.status, 400);
  const errBody = await rawRes.json();
  assert.equal(errBody.code, 'INVALID_JSON');
  assert.doesNotMatch(JSON.stringify(errBody), /secret_token_123|Unexpected|position/);
});

test('Build HTTP: Faster mode (Medium & High) executes direct Hydrogen, preserves mode across refine, and enforces idempotency conflicts on mode mismatch', async t => {
  const f = await fixture(t);
  const key = randomUUID();
  const basePayload = {
    ...f.payload(),
    idempotencyKey: key,
    buildMode: 'faster',
    fasterThinkingLevel: 'high',
  };
  const genRes = await f.post('/generate-stream', basePayload);
  assert.equal(genRes.status, 200);
  const events = (await genRes.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const done = events.find(e => e.done);
  assert.ok(done);
  assert.equal(done.escalatedToFlagship, undefined);
  assert.equal(done.strategy.orchestration.buildMode, 'faster');
  assert.equal(done.strategy.orchestration.generatorModel, 'gemini-4-hydrogen');
  assert.equal(done.strategy.orchestration.thinkingLevel, 'HIGH');
  assert.equal(done.strategy.orchestration.fasterThinkingLevel, 'high');
  assert.deepEqual(f.calls.map(c => c.params.model), ['gemini-4-hydrogen']);
  assert.equal(f.calls[0].params.config.thinkingConfig.thinkingLevel, 'HIGH');

  // Replaying with different fasterThinkingLevel or buildMode must return 409 IDEMPOTENCY_CONFLICT
  const conflictMode = await f.post('/generate', { ...basePayload, buildMode: 'auto' });
  assert.equal(conflictMode.status, 409);
  const conflictThinking = await f.post('/generate', { ...basePayload, fasterThinkingLevel: 'medium' });
  assert.equal(conflictThinking.status, 409);

  // Refine on a Faster High strategy preserves Faster High on Hydrogen without escalating to Carbon
  f.calls.length = 0;
  const refineRes = await f.post(`/${done.savedId}/refine`, {
    action: 'shorten',
    request: '',
    language: 'en',
    idempotencyKey: randomUUID(),
  });
  assert.equal(refineRes.status, 200);
  const refinedBody = await refineRes.json();
  assert.deepEqual(f.calls.map(c => c.params.model), ['gemini-4-hydrogen']);
  assert.equal(f.calls[0].params.config.thinkingConfig.thinkingLevel, 'HIGH');
  assert.equal(refinedBody.strategy.strategy.orchestration.buildMode, 'faster');
  assert.equal(refinedBody.strategy.strategy.orchestration.thinkingLevel, 'HIGH');
});

test('Build HTTP: oversized array/object collections are rejected before Zod parsing (GHSA-mrhx-c7xc-m3w5 mitigation)', async t => {
  const f = await fixture(t);
  const oversizedAnswers = Array.from({ length: 1000 }, (_, i) => ({ questionId: `q_${i}`, answer: 'x' }));
  const res = await f.post('/generate', {
    ...f.payload(),
    answers: oversizedAnswers,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.code, 'VALIDATION_ERROR');
  assert.equal(f.calls.length, 0);
});

test('Build HTTP blocks grounded refinements before provider calls and learning', async t => {
  const f = await fixture(t);
  const payload = f.payload();
  const generated = await f.post('/generate', payload);
  const { strategy, savedId } = await generated.json();
  assert.ok(savedId);
  const callCount = f.calls.length;
  const input = { action: 'shorten', idempotencyKey: randomUUID() };
  const stored = await f.post(`/${savedId}/refine`, input);
  const unsaved = await f.post('/refine', { ...input, strategy, brief: payload.brief });
  for (const response of [stored, unsaved]) {
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, 'GROUNDED_STRATEGY_RESTRICTED');
  }
  assert.equal(f.calls.length, callCount);
  assert.equal(f.learning.filter(item => item.taskType?.startsWith('build_refine')).length, 0);
});

test('Build HTTP revokes a refinement when its saved strategy is deleted during provider execution', async t => {
  const f = await fixture(t);
  const saved = await f.repository.create({
    clientSaveId: randomUUID(), brief: f.payload().brief, answers: [], strategy: strategyFixture(),
  }, f.ownerA);
  f.onProviderCall = async () => {
    f.onProviderCall = null;
    assert.equal(await f.repository.delete(saved.id, f.ownerA), true);
  };
  const response = await f.post(`/${saved.id}/refine`, { action: 'shorten', buildMode: 'faster' });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'EXECUTION_REVOKED');
  assert.equal(await f.repository.getById(saved.id, f.ownerA), null);
});

test('Build HTTP delivers ungrounded brief with groundingUnavailable and redacts learning when facts cannot be verified', async t => {
  const f = await fixture(t);
  f.users.get(f.ownerA).settings.modelImprovement = true;
  f.route.facts = [];
  const response = await f.post('/generate', f.payload());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.strategy.orchestration.groundingUnavailable, true);
  assert.deepEqual(body.strategy.orchestration.sources, []);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.learning[0].onlyNecessaryData, true);
  assert.doesNotMatch(JSON.stringify(f.learning), /Prepare a secure/);
});

test('Build HTTP Zero-Trust: duplicate strict empty schema, /:id/refine excludes server fields, and prototype pollution keys fail closed', async t => {
  const f = await fixture(t);
  const gen = await f.post('/generate', { ...f.payload(), idempotencyKey: randomUUID() });
  assert.equal(gen.status, 200);
  const { savedId } = await gen.json();
  assert.ok(savedId);

  // 1. POST /:id/duplicate must reject non-empty payloads with 400 VALIDATION_ERROR and accept {}
  const badDup = await f.post(`/${savedId}/duplicate`, { extraField: 'inject', ownerId: f.ownerB });
  assert.equal(badDup.status, 400);
  assert.equal((await badDup.json()).code, 'VALIDATION_ERROR');
  const goodDup = await f.post(`/${savedId}/duplicate`, {});
  assert.equal(goodDup.status, 201);
  const dupBody = await goodDup.json();
  assert.ok(dupBody.strategy?.id && dupBody.strategy.id !== savedId);

  // 2. POST /:id/refine must strictly reject brief, answers, strategy, and unknown keys (no ...req.body spread)
  for (const forbidden of [
    { action: 'shorten', request: '', language: 'en', brief: 'forged brief', idempotencyKey: randomUUID() },
    { action: 'shorten', request: '', language: 'en', answers: [], idempotencyKey: randomUUID() },
    { action: 'shorten', request: '', language: 'en', strategy: strategyFixture(), idempotencyKey: randomUUID() },
    { action: 'shorten', request: '', language: 'en', unknownFlag: true, idempotencyKey: randomUUID() },
  ]) {
    const res = await f.post(`/${savedId}/refine`, forbidden);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'VALIDATION_ERROR');
  }

  // 3. Raw JSON prototype-pollution keys (__proto__, constructor, prototype) must fail closed with 400 VALIDATION_ERROR
  for (const rawJson of [
    `{"brief":"Prepare a safe business launch strategy","__proto__":{"polluted":true}}`,
    `{"brief":"Prepare a safe business launch strategy","constructor":{"prototype":{"polluted":true}}}`,
    `{"brief":"Prepare a safe business launch strategy","prototype":{"polluted":true}}`,
  ]) {
    const res = await fetch(`${f.baseUrl}/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: rawJson,
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'VALIDATION_ERROR');
    assert.equal(({}).polluted, undefined);
  }
});

test('Build HTTP Redis hardening: distributed rate-limit and route idempotency span multiple replicas on /estimate and /assess', async t => {
  const f = await fixture(t);
  const store = new Map();
  const sharedRedis = {
    isReady: true,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async set(key, value, opts = {}) {
      if (opts.NX && store.has(key)) return null;
      store.set(key, String(value));
      return 'OK';
    },
    async incr(key) {
      const next = Number(store.get(key) || 0) + 1;
      store.set(key, String(next));
      return next;
    },
    async pExpire() { return 1; },
    async expire() { return 1; },
    async del(key) { return store.delete(key) ? 1 : 0; },
    async eval(script, { keys = [], arguments: args = [] } = {}) {
      if (script.includes("redis.call('incr'")) {
        const next = Number(store.get(keys[0]) || 0) + 1;
        store.set(keys[0], String(next));
        return next;
      }
      if (script.includes("redis.call('set'")) {
        if (store.get(keys[0]) === args[0]) {
          store.set(keys[0], String(args[1]));
          return 1;
        }
        return 0;
      }
      if (script.includes("redis.call('del'")) {
        if (store.get(keys[0]) === args[0]) {
          store.delete(keys[0]);
          return 1;
        }
        return 0;
      }
      return 0;
    },
  };

  const makeReplicaUrl = async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.ownerId = req.get('X-Test-Owner') || f.ownerA; req.user = f.users.get(req.ownerId); req.auth = { user: req.user }; next(); });
    app.use(new PrivacyPolicy({ findById: async id => f.users.get(id) }).middleware());
    app.use(f.policy.middleware());
    app.use('/api/strategy', createStrategyRouter(f.repository, null, { redis: sharedRedis, buildOrchestrator: legacyBuildOrchestrator }));
    app.use(strategyErrorHandler);
    const srv = app.listen(0, '127.0.0.1');
    await new Promise(resolve => srv.once('listening', resolve));
    t.after(async () => { srv.closeAllConnections(); await new Promise(resolve => srv.close(resolve)); });
    return `http://127.0.0.1:${srv.address().port}/api/strategy`;
  };

  const [replicaA, replicaB] = await Promise.all([makeReplicaUrl(), makeReplicaUrl()]);
  const postReplica = (baseUrl, endpoint, body, idKey) => fetch(`${baseUrl}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idKey },
    body: JSON.stringify(body),
  });

  // 1. Distributed Redis idempotency across Replica A -> Replica B (replay & conflict)
  const sharedKey = randomUUID();
  const estBodyA = await postReplica(replicaA, '/estimate', { brief: 'Distributed Redis estimate validation plan' }, sharedKey);
  assert.equal(estBodyA.status, 200);
  const callsAfterA = f.calls.length;
  const estReplayB = await postReplica(replicaB, '/estimate', { brief: 'Distributed Redis estimate validation plan' }, sharedKey);
  assert.equal(estReplayB.status, 200);
  assert.equal(f.calls.length, callsAfterA);
  const estConflictB = await postReplica(replicaB, '/estimate', { brief: 'Mutated brief must trigger 409 conflict on replica B' }, sharedKey);
  assert.equal(estConflictB.status, 409);
  assert.equal((await estConflictB.json()).code, 'IDEMPOTENCY_CONFLICT');

  // 2. Distributed /estimate rate limit (20 per 10 min window shared across Replica A & Replica B -> 21st gets 429 RATE_LIMITED)
  for (let i = 0; i < 10; i++) {
    const res = await postReplica(replicaA, '/estimate', { brief: 'Distributed Redis estimate validation plan' }, randomUUID());
    assert.equal(res.status, 200);
  }
  for (let i = 0; i < 7; i++) {
    const res = await postReplica(replicaB, '/estimate', { brief: 'Distributed Redis estimate validation plan' }, randomUUID());
    assert.equal(res.status, 200);
  }
  const estBlocked = await postReplica(replicaB, '/estimate', { brief: 'Distributed Redis estimate validation plan' }, randomUUID());
  assert.equal(estBlocked.status, 429);
  assert.equal((await estBlocked.json()).code, 'RATE_LIMITED');
  assert.ok(Number(estBlocked.headers.get('retry-after')) >= 1);

  // 3. Distributed /assess rate limit (30 per 10 min window across Replica A & Replica B -> 31st gets 429 RATE_LIMITED)
  for (let i = 0; i < 15; i++) {
    const res = await postReplica(replicaA, '/assess', { brief: `Prepare assessment strategy item ${i}`, language: 'en' }, randomUUID());
    assert.equal(res.status, 200);
  }
  for (let i = 0; i < 15; i++) {
    const res = await postReplica(replicaB, '/assess', { brief: `Prepare assessment strategy item ${i + 15}`, language: 'en' }, randomUUID());
    assert.equal(res.status, 200);
  }
  const assessBlocked = await postReplica(replicaB, '/assess', { brief: 'Prepare assessment strategy item 31', language: 'en' }, randomUUID());
  assert.equal(assessBlocked.status, 429);
  assert.equal((await assessBlocked.json()).code, 'RATE_LIMITED');
  assert.ok(Number(assessBlocked.headers.get('retry-after')) >= 1);
});

test('Build generation status reads running, saved and cached results without dispatching or crossing tenants', async t => {
  const f = await fixture(t);
  const payload = { ...f.payload(), webSearch: false };
  const status = (ownerId = f.ownerA, key = payload.idempotencyKey) => fetch(f.baseUrl + '/generation-status', {
    headers: { 'Idempotency-Key': key, 'X-Test-Owner': ownerId },
  });
  let unblock, signalEntered;
  f.hold = new Promise(resolve => { unblock = resolve; });
  const entered = new Promise(resolve => { signalEntered = resolve; });
  f.onProviderCall = signalEntered;
  t.after(() => unblock());
  const work = f.post('/generate', payload);
  await entered;
  assert.equal((await (await status()).json()).status, 'running');
  assert.equal((await (await status(f.ownerB)).json()).status, 'unknown');
  assert.equal((await status(f.ownerA, 'invalid')).status, 400);
  unblock();
  const result = await (await work).json();
  assert.ok(result.savedId);
  const calls = f.calls.length;
  const recovered = await (await status()).json();
  assert.equal(recovered.savedId, result.savedId);
  assert.equal(recovered.strategy.title, result.strategy.title);
  assert.equal((await (await status(f.ownerB)).json()).status, 'unknown');
  assert.equal(f.calls.length, calls);

  const unsaved = { ...f.payload(), autoSave: false, webSearch: false };
  const generated = await (await f.post('/generate', unsaved)).json();
  assert.ok(generated.strategy);
  const cached = await (await status(f.ownerA, unsaved.idempotencyKey)).json();
  assert.equal(cached.status, 'completed');
  assert.equal(cached.savedId, null);
  assert.deepEqual(cached.strategy, generated.strategy);
});

test('Build archive, job discovery and status do not spend the 30-request generation allowance', async t => {
  const f = await fixture(t);
  const generated = await (await f.post('/generate', f.payload())).json();
  assert.ok(generated.savedId);
  for (let i = 0; i < 10; i++) {
    assert.equal((await f.get('/')).status, 200);
    assert.equal((await f.get('/jobs/active')).status, 200);
    assert.equal((await f.get('/' + generated.savedId)).status, 200);
  }
  const status = await fetch(f.baseUrl + '/GENERATION-STATUS/', { headers: { 'Idempotency-Key': randomUUID() } });
  assert.equal(status.status, 200);
  for (let i = 0; i < 29; i++) {
    const response = await f.post('/assess', { brief: 'Assessment of this strategy', assumptions: [] });
    assert.notEqual(response.status, 429, `assessment ${i + 1} reached the generation limit early`);
  }
  const blocked = await f.post('/generate-stream', f.payload());
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers.get('Retry-After')) > 0);
  assert.equal((await f.get('/jobs/active')).status, 429);
  assert.equal((await fetch(f.baseUrl + '/generation-status', { headers: { 'Idempotency-Key': randomUUID() } })).status, 200);
});

test('Build detached status exposes sanitized terminal failure after an SSE disconnect', async t => {
  const error = Object.assign(new Error('private upstream diagnostic'), { code: 'AI_INVALID_OUTPUT', status: 502 });
  let called, release;
  const entered = new Promise(resolve => { called = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(release);
  const f = await fixture(t, {
    detachBuildOnDisconnect: true,
    generationServices: { async generateStrategy() { called(); await gate; throw error; } },
  });
  const payload = { ...f.payload(), webSearch: false };
  const controller = new AbortController();
  const stream = await f.post('/generate-stream', payload, { signal: controller.signal });
  await entered;
  const status = async () => (await fetch(f.baseUrl + '/generation-status', { headers: { 'Idempotency-Key': payload.idempotencyKey } })).json();
  assert.equal((await status()).status, 'running');
  controller.abort();
  await assert.rejects(stream.text());
  release();
  let terminal;
  for (let i = 0; i < 100; i++) {
    terminal = await status();
    if (terminal.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(terminal.status, 'failed');
  assert.equal(terminal.failure.code, 'AI_INVALID_OUTPUT');
  assert.doesNotMatch(JSON.stringify(terminal), /private upstream diagnostic/);
  assert.deepEqual(await f.repository.list(f.ownerA), []);
});

test('Build survives a passive disconnect, enforces owner admission and archives once', async t => {
  let entered, release;
  const providerEntered = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(release);
  let calls = 0;
  const f = await fixture(t, {
    detachBuildOnDisconnect: true,
    generationServices: { async generateStrategy({ signal }) {
      calls++;
      entered();
      await gate;
      signal.throwIfAborted();
      return strategyFixture();
    } },
  });
  const payload = { ...f.payload(), webSearch: false };
  const controller = new AbortController();
  const stream = await f.post('/generate-stream', payload, { signal: controller.signal });
  await providerEntered;
  controller.abort();
  await assert.rejects(stream.text());
  const status = () => fetch(f.baseUrl + '/generation-status', { headers: { 'Idempotency-Key': payload.idempotencyKey } }).then(response => response.json());
  assert.deepEqual((await Promise.all([status(), status()])).map(data => data.status), ['running', 'running']);
  assert.equal((await f.post('/generate', f.payload())).status, 429);
  release();
  let completed;
  for (let i = 0; i < 100; i++) {
    completed = await status();
    if (completed.status === 'completed') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(completed.status, 'completed');
  assert.ok(completed.savedId);
  assert.equal((await f.repository.list(f.ownerA)).length, 1);
  const replay = await f.post('/generate', payload);
  assert.equal((await replay.json()).savedId, completed.savedId);
  assert.equal(calls, 1);
  const lateCancel = await f.post('/cancel', { idempotencyKey: payload.idempotencyKey });
  assert.equal((await lateCancel.json()).cancelled, false);
  assert.equal((await status()).savedId, completed.savedId);
});

test('Build explicit cancel is terminal and fences a same-key late submission', async t => {
  const f = await fixture(t, { detachBuildOnDisconnect: true });
  const payload = { ...f.payload(), webSearch: false };
  const cancel = await f.post('/cancel', { idempotencyKey: payload.idempotencyKey });
  assert.equal(cancel.status, 200);
  const stream = await f.post('/generate-stream', payload);
  assert.match(await stream.text(), /"code":"BUILD_CANCELLED"/);
  const status = await fetch(f.baseUrl + '/generation-status', { headers: { 'Idempotency-Key': payload.idempotencyKey } });
  assert.equal((await status.json()).status, 'cancelled');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await f.repository.list(f.ownerA), []);
});

test('Build Redis outage leaves status unverified and does not fall back to a different lease backend', async t => {
  let alternateReads = 0;
  const f = await fixture(t, {
    redis: { isReady: false },
    leaseStorage: {
      async read() { alternateReads++; return { record: null }; },
      async write() { assert.fail('must not acquire a second lease during Redis outage'); },
    },
  });
  const payload = f.payload();
  const status = await fetch(f.baseUrl + '/generation-status', { headers: { 'Idempotency-Key': payload.idempotencyKey } });
  assert.equal(status.status, 503);
  assert.equal((await status.json()).code, 'EXECUTION_UNAVAILABLE');
  assert.equal((await f.get('/jobs/active')).status, 503);
  const stream = await f.post('/generate-stream', payload);
  assert.match(await stream.text(), /"code":"EXECUTION_UNAVAILABLE"/);
  assert.equal(alternateReads, 0);
  assert.equal(f.calls.length, 0);
});

test('Build Stop during archive commit reports that publication won and saves exactly once', async t => {
  const f = await fixture(t, {
    detachBuildOnDisconnect: true,
    generationServices: { async generateStrategy() { return strategyFixture(); } },
  });
  const create = f.repository.create.bind(f.repository);
  let entered, release;
  const writing = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(release);
  t.mock.method(f.repository, 'create', async (...args) => {
    entered();
    await gate;
    return create(...args);
  });
  const payload = { ...f.payload(), webSearch: false };
  const stream = await f.post('/generate-stream', payload);
  await writing;
  const cancel = await f.post('/cancel', { idempotencyKey: payload.idempotencyKey });
  assert.deepEqual(await cancel.json(), { cancelled: false, status: 'committing', idempotencyKey: payload.idempotencyKey });
  release();
  assert.match(await stream.text(), /"done":true/);
  assert.equal((await f.repository.list(f.ownerA)).length, 1);
});

test('Detached Build survives single-session logout but rejects a revoked account version before saving', async t => {
  const sessions = new Map();
  let entered, gate;
  const f = await fixture(t, {
    authStore: { getSession: async id => sessions.get(id) },
    detachBuildOnDisconnect: true,
    generationServices: { async generateStrategy() {
      entered();
      await gate;
      return strategyFixture();
    } },
  });
  for (const revokeAccount of [false, true]) {
    sessions.set(f.ownerA, { userId: f.ownerA, protocolVersion: 2, authVersion: 1 });
    const started = new Promise(resolve => { entered = resolve; });
    let release;
    gate = new Promise(resolve => { release = resolve; });
    t.after(release);
    const payload = { ...f.payload(), webSearch: false };
    const ctrl = new AbortController();
    const stream = await f.post('/generate-stream', payload, { signal: ctrl.signal });
    await started;
    sessions.delete(f.ownerA);
    if (revokeAccount) f.users.get(f.ownerA).authVersion++;
    ctrl.abort();
    await assert.rejects(stream.text());
    release();
    const newSession = randomUUID();
    sessions.set(newSession, { userId: f.ownerA, protocolVersion: 2, authVersion: f.users.get(f.ownerA).authVersion });
    let outcome;
    for (let i = 0; i < 100; i++) {
      const response = await fetch(f.baseUrl + '/generation-status', {
        headers: { 'Idempotency-Key': payload.idempotencyKey, 'X-Test-Session': newSession },
      });
      outcome = await response.json();
      if (outcome.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(outcome.status, revokeAccount ? 'failed' : 'completed');
    if (revokeAccount) assert.equal(outcome.failure.code, 'EXECUTION_REVOKED');
    assert.equal((await f.repository.list(f.ownerA)).length, 1);
  }
});

test('Build preserves both owner job updates when Redis replicas read the same prior state', async t => {
  const redisPort = Number(process.env.HELMER_ASTRA_TEST_REDIS_PORT);
  const records = new Map();
  const primary = redisPort ? createClient({ socket: { host: '127.0.0.1', port: redisPort, reconnectStrategy: false } }) : {
    isReady: true,
    async get(key) { return records.get(key) ?? null; },
    async set(key, value) { records.set(key, value); return 'OK'; },
    async eval(script, { keys: [key], arguments: args }) {
      if (script.includes("redis.call('incr'")) {
        const count = Number(records.get(key) || 0) + 1;
        records.set(key, count);
        return count;
      }
      if ((records.get(key) || '') !== args[0]) return 0;
      records.set(key, args[1]);
      return 1;
    },
  };
  const other = redisPort ? primary.duplicate() : { ...primary };
  if (redisPort) {
    await Promise.all([primary.connect(), other.connect()]);
    t.after(() => { primary.destroy(); other.destroy(); });
  }
  const routers = [primary, other].map(redis => createStrategyRouter({}, null, { redis }));
  const owner = randomUUID();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.ownerId = owner;
    req.user = { id: owner };
    routers[req.get('X-Replica') === 'B' ? 1 : 0](req, res, next);
  });
  app.use(strategyErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await Promise.all(routers.map(router => router.shutdown()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  let reads = 0, release;
  const bothRead = new Promise(resolve => { release = resolve; });
  for (const redis of [primary, other]) {
    const get = redis.get.bind(redis);
    let jobReads = 0;
    t.mock.method(redis, 'get', async key => {
      const value = await get(key);
      if (key.startsWith('helmer:build-jobs:') && ++jobReads === 2) {
        if (++reads === 2) release();
        await bothRead;
      }
      return value;
    });
  }
  const base = `http://127.0.0.1:${server.address().port}`;
  const keys = [randomUUID(), randomUUID()];
  const cancellations = await Promise.all(keys.map((idempotencyKey, i) => fetch(base + '/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Replica': i ? 'B' : 'A' },
    body: JSON.stringify({ idempotencyKey }),
  })));
  assert.deepEqual(cancellations.map(response => response.status), [200, 200]);
  const discovery = await fetch(base + '/jobs/active', { headers: { 'X-Replica': 'B' } }).then(response => response.json());
  assert.deepEqual(discovery.jobs.map(job => job.idempotencyKey).sort(), keys.sort());
  assert.ok(discovery.jobs.every(job => job.status === 'cancelled'));
});
