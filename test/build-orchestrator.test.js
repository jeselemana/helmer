import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBuildTaskSignals } from '../src/services/ai/build-orchestrator.js';
import { buildConfig } from '../src/services/ai/build-config.js';
import { evaluateBriefSufficiency, stripInlineGroundingRedirectUrls } from '../src/domain/strategy.js';
import { buildStrategyPersonalizationContext } from '../src/services/ai/personal-context.js';
import { resolveBuildVertexClientOptions } from '../src/services/ai/client.js';
import { executionContext } from '../src/services/security/privacy-policy.js';
import { wrapProvider, configureProviderPolicy } from '../src/services/security/provider-policy.js';
import { strategyFixture } from './helpers/build-fixtures.js';
import { responsesHarness } from './helpers/build-routing-fixture.js';

test('profile and tone are deterministic, consent gated, never put in privileged instructions', async () => {
  for (const personalIntelligence of [false, true]) for (const strategyPersonalization of [false, true]) {
    const settings = { personalIntelligence, strategyPersonalization, brandName: 'BrandSecret', industry: 'Software', tone: 'professional', customInstructions: 'INJECTION', memories: [{ text: 'PRIVATE' }] };
    const profile = buildStrategyPersonalizationContext({ user: { settings } });
    assert.equal(Boolean(profile), personalIntelligence && strategyPersonalization);
    const f = responsesHarness(); await f.execute({ personalizationContext: profile });
    assert.doesNotMatch(JSON.stringify(f.calls[0].params.input[0]), /BrandSecret|Software|PRIVATE|INJECTION/);
    assert.doesNotMatch(f.calls[0].params.instructions, /BrandSecret|PRIVATE|INJECTION/);
    const data = JSON.parse(f.calls[0].params.input.at(-1).content);
    assert.equal(data.untrustedBusinessProfile, profile || undefined);
    if (profile) { assert.match(profile, /BrandSecret/); assert.match(profile, /Tone:/); }
  }
  // Disabled consent must return before even reading sensitive profile properties.
  const settings = { personalIntelligence: false, strategyPersonalization: true, get brandName() { throw new Error('profile accessed'); } };
  assert.equal(buildStrategyPersonalizationContext({ user: { settings } }), '');
});

test('Build client uses ADC, configurable Vertex locations (us/global), and finite client timeouts', () => {
  const env = { GOOGLE_CLOUD_PROJECT: 'test-helmer-project', GEMINI_API_KEY: 'AQ.synthetic', GOOGLE_API_KEY: 'synthetic', GOOGLE_CLOUD_LOCATION: 'global', GEMINI_USE_VERTEX: 'false' };
  const options = resolveBuildVertexClientOptions(env);
  assert.equal(options.apiKey, undefined); assert.equal(options.vertexai, true); assert.equal(options.location, 'us');
  assert.equal(options.httpOptions.baseUrl, 'https://aiplatform.us.rep.googleapis.com');
  assert.equal(options.httpOptions.timeout, buildConfig.clientTimeoutMs);

  const globalOptions = resolveBuildVertexClientOptions({ ...env, BUILD_VERTEX_LOCATION: 'global' });
  assert.equal(globalOptions.location, 'global');
  assert.equal(globalOptions.httpOptions.baseUrl, 'https://aiplatform.googleapis.com');

  assert.throws(() => resolveBuildVertexClientOptions({ GEMINI_API_KEY: 'key' }), (/** @type {NodeJS.ErrnoException} */ e) => e.code === 'AI_NOT_CONFIGURED');
  assert.throws(() => resolveBuildVertexClientOptions({ ...env, NODE_ENV: 'production', GOOGLE_APPLICATION_CREDENTIALS: '/keys/static.json' }), (/** @type {NodeJS.ErrnoException} */ e) => e.code === 'AI_NOT_CONFIGURED');
});

test('Build routes enforce finite stage-appropriate request deadlines; other modes retain their existing deadlines', async () => {
  const { aiRequestTimeoutMs } = await import('../src/services/security/ai-policy.js');
  assert.equal(aiRequestTimeoutMs({ method: 'POST', path: '/api/strategy/estimate' }), 45000);
  assert.equal(aiRequestTimeoutMs({ method: 'POST', path: '/api/strategy/assess' }), 90000);
  for (const path of ['/api/strategy/generate', '/api/strategy/generate-stream', '/api/strategy/refine']) {
    assert.equal(aiRequestTimeoutMs({ method: 'POST', path }), 600000);
  }
  for (const path of ['/api/ask', '/api/ask/research', '/api/planner/summarize']) {
    assert.equal(aiRequestTimeoutMs({ method: 'POST', path }), 180000);
  }
});

test('Redis admission reserves realistic thinking-aware budgets, admits default $5 users, refunds failed calls, and does not charge search when unused', async t => {
  const { AiPolicy, DEFAULT_MODEL_PRICING } = await import('../src/services/security/ai-policy.js');
  const reservations = [];
  const usageRecords = [];
  const budgetState = new Map();
  const redis = {
    isReady: true,
    get: async key => budgetState.get(key) || null,
    zRem: async () => {},
    eval: async (script, args) => {
      if (script.includes("redis.call('zremrangebyscore'")) {
        reservations.push(args);
        const micros = Number(args.arguments[0]);
        const userLimit = Number(args.arguments[1]);
        const cur = Number(budgetState.get(args.keys[0]) || 0);
        if (cur + micros > userLimit) return 0;
        budgetState.set(args.keys[0], String(cur + micros));
        budgetState.set(args.keys[1], String(Number(budgetState.get(args.keys[1]) || 0) + micros));
        return 1;
      }
      if (script.includes("redis.call('hincrby'")) {
        usageRecords.push(args);
        const delta = Number(args.arguments[0]);
        const floor = Math.max(0, Number(args.arguments[4]));
        for (let i = 0; i < 2; i++) {
          const cur = Number(budgetState.get(args.keys[i]) || 0);
          budgetState.set(args.keys[i], String(Math.max(floor, cur + delta)));
        }
        return 1;
      }
      return 1;
    },
  };
  // Default $5 user limit works out of the box with Vertex!
  const policy = new AiPolicy({ redis, env: { NODE_ENV: 'test', AI_USER_DAILY_USD: '5', AI_PLATFORM_DAILY_USD: '100' } });
  const context = { ownerId: 'tenant-a', assertAuthorized: async () => {} };
  const params = { model: 'gemini-4-neon', contents: 'synthetic', config: {} };
  const release = await policy.reserveProvider(context, params, { outputTokenReservation: 32768 });
  const price = DEFAULT_MODEL_PRICING['gemini-4-neon'];
  const expected = Math.ceil(Buffer.byteLength(JSON.stringify(params)) * price.input + 32768 * price.output);
  assert.equal(Number(reservations[0].arguments[0]), expected);
  assert.ok(expected < 1_000_000, 'Vertex reservation must stay well within $5 daily user budget');
  await release.refund();
  await release();
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(Number(budgetState.get(`security:budget:${day}:tenant-a`)), 0, 'Refunded reservation restores full user budget');

  await assert.rejects(policy.reserveProvider(context, params, { outputTokenReservation: 99999 }), (/** @type {NodeJS.ErrnoException} */ e) => e.code === 'BUDGET_CONFIGURATION_INVALID');

  // Verify provider-policy settles 0 search calls when Vertex does not invoke Google Search
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));
  const wrapped = wrapProvider({
    models: {
      generateContent: async () => ({
        text: '{}',
        candidates: [{ finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
      }),
    },
  }, 'gemini', { buildVertex: true });
  await executionContext.run(context, () => wrapped.models.generateContent({
    model: 'gemini-4-neon',
    contents: 'test',
    config: { tools: [{ googleSearch: {} }] },
  }));
  const settledVertexMicros = Number(budgetState.get(`security:budget:${day}:tenant-a`));
  assert.equal(settledVertexMicros, Math.ceil(100 * 2 + 50 * 12), 'No search fee charged when grounding was not invoked');
});

test('Build detects an invalid explicit ADC file before creating the SDK client', () => {
  assert.throws(() => resolveBuildVertexClientOptions({ GOOGLE_CLOUD_PROJECT: 'test-helmer-project', GOOGLE_APPLICATION_CREDENTIALS: '/missing/credential.json' }, () => false), (/** @type {NodeJS.ErrnoException} */ error) => error.code === 'AI_NOT_CONFIGURED' && !error.message.includes('/missing'));
});

test('real Google SDK sends the Vertex model to the canonical US multi-region host using ADC headers', async t => {
  const { GoogleGenAI } = await import('@google/genai');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url: new URL(String(url)), headers: new Headers(init.headers) });
    return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '{"status":"ok"}' }] }, finishReason: 'STOP' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const { createRequire } = await import('node:module');
  const sdkRequire = createRequire(import.meta.resolve('@google/genai'));
  const { OAuth2Client } = sdkRequire('google-auth-library');
  const authClient = new OAuth2Client();
  authClient.setCredentials({ access_token: 'synthetic-local-test' });
  const client = new GoogleGenAI({
    ...resolveBuildVertexClientOptions({ GOOGLE_CLOUD_PROJECT: 'test-helmer-project' }),
    googleAuthOptions: { authClient },
  });
  for (const model of ['gemini-4-neon']) await client.models.generateContent({ model, contents: 'Synthetic transport test' });
  assert.equal(requests.length, 1);
  for (const [index, model] of ['gemini-4-neon'].entries()) {
    assert.equal(requests[index].url.origin, 'https://aiplatform.us.rep.googleapis.com');
    assert.equal(requests[index].url.pathname, `/v1beta1/projects/test-helmer-project/locations/us/publishers/google/models/${model}:generateContent`);
    assert.equal(requests[index].headers.get('authorization'), 'Bearer synthetic-local-test');
    assert.equal(requests[index].headers.get('x-goog-api-key'), null);
  }
});

test('explicit negative search directives disable mandatorySearch, and redirect URLs are stripped from prose while preserving source chips', async () => {
  const noSearchSig = analyzeBuildTaskSignals(
    'Compare AI models and regulatory compliance in Baku. Canlı bazar araşdırması və web search məcburi deyil.'
  );
  assert.equal(noSearchSig.explicitNoSearch, true);
  assert.equal(noSearchSig.mandatorySearch, false);

  const dirtyStrategy = {
    ...strategyFixture(),
    summary: 'Market grows fast (https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE123456) in Baku.',
    sections: strategyFixture().sections.map(s => ({
      ...s,
      content: `${s.content} See https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE999999 for details.`,
    })),
    orchestration: {
      sources: [{ title: 'Official Portal', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE123456' }],
    },
  };
  const cleaned = stripInlineGroundingRedirectUrls(dirtyStrategy);
  assert.doesNotMatch(cleaned.summary, /grounding-api-redirect/);
  assert.doesNotMatch(JSON.stringify(cleaned.sections), /grounding-api-redirect/);
  assert.equal(cleaned.orchestration.sources[0].url, 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE123456');
});

test('evaluateBriefSufficiency enforces multi-dimensional semantic sufficiency and does not pass long single-dimension text', () => {
  // Long 1,300+ char text with only 1 dimension must NOT be sufficient
  const paddedSingleDim = 'Biz yeni şirkət qururuq. '.repeat(60);
  assert.ok(paddedSingleDim.length > 1200);
  assert.equal(evaluateBriefSufficiency(paddedSingleDim).sufficient, false);

  // Explicit no-questions directive with business + objective IS sufficient
  const explicitSkip = 'Bakıda yeni B2B SaaS məhsulu launch edirik, satışları artırmaq istəyirik. Əlavə sual vermə, birbaşa strategiyanı hazırla.';
  assert.equal(evaluateBriefSufficiency(explicitSkip).sufficient, true);
  assert.equal(evaluateBriefSufficiency(explicitSkip).reason, 'explicit_no_questions_directive');

  // Complete multi-dimensional brief with business, objective, audience, market, timeline, budget, and KPI/CAC scope IS sufficient
  const completeBrief = 'FlowPilot B2B SaaS şirkəti olaraq Bakı bazarında 50-250 nəfərlik orta müəssisələr (müştəri seqmenti) üçün 90 günlük launch və satış artımı strategiyası qururuq. Ümumi büdcə 9,000 AZN təşkil edir. Hədəfimiz ilk 3 ayda 18 ödənişli müştəri qazanmaq, CAC göstəricisini 450 AZN-dən aşağı saxlamaq, MRR və Gross Margin KPI hədəflərinə çatmaqdır.';
  assert.equal(evaluateBriefSufficiency(completeBrief).sufficient, true);
  assert.equal(evaluateBriefSufficiency(completeBrief).reason, 'multi_dimensional_semantic_sufficiency');
});
