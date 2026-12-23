import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { responseEvents } from './helpers/responses-fixture.js';
import { createAskResponsesService } from '../src/services/ai/ask-responses.js';
import { createAskHandler } from '../src/http/ask-handler.js';
import { askRequestSchema } from '../src/http/ask-request.js';
import { detectAskAgentHandoff, sanitizeAgentHandoff } from '../src/services/ai/ask-agent-handoff.js';
import { sanitizeAskGroundingMetadata } from '../src/services/ai/ask-grounding.js';
import { FileChatRepository } from '../src/repositories/file-chat-repository.js';
import { AiPolicy } from '../src/services/security/ai-policy.js';
import { PrivacyPolicy } from '../src/services/security/privacy-policy.js';
import { configureProviderPolicy, wrapProvider } from '../src/services/security/provider-policy.js';
import { ui } from '../public/locales/ui.js';

const sse = (text) => text.split(/\r?\n\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

async function createAskHarness(t, { isGuest = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-agent-handoff-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = isGuest ? `guest:${randomUUID()}` : randomUUID();
  const user = isGuest ? null : {
    id: ownerId,
    status: 'active',
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { modelImprovement: true, personalIntelligence: true, autoContext: false },
  };
  const chatRepository = new FileChatRepository(path.join(dir, 'chats.json'), null, { cloud: false });

  const policy = new AiPolicy({ env: { AI_USER_DAILY_USD: '5', AI_PLATFORM_DAILY_USD: '50' } });
  configureProviderPolicy({
    assertEnabled: () => policy.assertEnabled(),
    reserveProvider: (ctx, params) => policy.reserveProvider(ctx, params),
  });
  t.after(() => configureProviderPolicy(undefined));

  const client = wrapProvider({
    responses: {
      create: async (params) => responseEvents(params, (async function* () {
        yield { text: 'Açıq tapşırıqlarınızın siyahısı mənə təqdim edilməyib.' };
      })()),
    },
  }, 'openai');
  const generateAsk = createAskResponsesService({ getClient: () => client });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.guestOwnerId = isGuest ? ownerId : null;
    req.user = user;
    req.auth = user ? { user, sessionId: 'sess-1' } : null;
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (user && id === ownerId ? user : null) }).middleware());
  app.use(policy.middleware());

  app.post('/api/ask', createAskHandler({
    configured: () => true,
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    learningLoop: {
      createInteractionId: randomUUID,
      recordInteraction: async () => {},
      recordSignal: async () => {},
    },
    telemetryService: {
      trackAskQuery: async () => {},
    },
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk,
  }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  return {
    ownerId,
    chatRepository,
    url: `http://127.0.0.1:${port}/api/ask`,
  };
}

test('detectAskAgentHandoff detects planner, build, research, and workspace intents across languages', () => {
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir' }),
    { prompt: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir', reason: 'planner' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Review my open tasks and prioritize them for this week' }),
    { prompt: 'Review my open tasks and prioritize them for this week', reason: 'planner' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Açık görevlerimi incele ve önceliklendir' }),
    { prompt: 'Açık görevlerimi incele ve önceliklendir', reason: 'planner' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Revisa mis tareas abiertas y priorízalas' }),
    { prompt: 'Revisa mis tareas abiertas y priorízalas', reason: 'planner' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Проверь мои открытые задачи и расставь приоритеты' }),
    { prompt: 'Проверь мои открытые задачи и расставь приоритеты', reason: 'planner' },
  );

  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Saxlanılmış strategiyalarıma bax və brief-lərimi müqayisə et' }),
    { prompt: 'Saxlanılmış strategiyalarıma bax və brief-lərimi müqayisə et', reason: 'build' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Review my saved strategies and start a new build brief' }),
    { prompt: 'Review my saved strategies and start a new build brief', reason: 'build' },
  );

  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Bakı EV bazarı üzrə dərin araşdırma apar' }),
    { prompt: 'Bakı EV bazarı üzrə dərin araşdırma apar', reason: 'research' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Run deep research on European fintech competitors' }),
    { prompt: 'Run deep research on European fintech competitors', reason: 'research' },
  );

  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Açıq tapşırıqlarımı saxlanılmış strategiyalarımla uyğunlaşdır' }),
    { prompt: 'Açıq tapşırıqlarımı saxlanılmış strategiyalarımla uyğunlaşdır', reason: 'workspace' },
  );
  assert.deepEqual(
    detectAskAgentHandoff({ prompt: 'Check my workspace data and summarize my projects' }),
    { prompt: 'Check my workspace data and summarize my projects', reason: 'workspace' },
  );
});

test('detectAskAgentHandoff stays silent for greetings, general knowledge, educational questions, guests, and attached single-item reads', () => {
  const nonHandoffPrompts = [
    'Salam',
    'Hello!',
    'Thanks',
    'Azərbaycanın paytaxtı haradır?',
    'What is EBITDA and how is it calculated?',
    'Tapşırıqları necə prioritetləşdirmək olar?',
    'What is deep research?',
    'Brief nədir?',
    'SaaS üçün qiymət strategiyası tövsiyələri ver',
  ];
  for (const prompt of nonHandoffPrompts) {
    assert.equal(detectAskAgentHandoff({ prompt }), null, `Expected null for "${prompt}"`);
  }

  assert.equal(
    detectAskAgentHandoff({ prompt: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir', isGuest: true }),
    null,
  );
  assert.equal(
    detectAskAgentHandoff({ prompt: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir', restrictedFeature: true }),
    null,
  );
  assert.equal(
    detectAskAgentHandoff({ prompt: 'Bu tapşırığı qısa izah et', hasTaskContext: true }),
    null,
  );
  assert.equal(
    detectAskAgentHandoff({ prompt: 'Bu strategiyanı xülasə et', hasStrategyContext: true }),
    null,
  );
  assert.equal(sanitizeAgentHandoff({ prompt: 'Test', reason: 'invalid' }), null);
  assert.deepEqual(sanitizeAgentHandoff({ prompt: '  Test  ', reason: 'planner' }), { prompt: 'Test', reason: 'planner' });
});

test('askRequestSchema accepts valid agentHandoff in message history and rejects unknown fields', () => {
  const valid = askRequestSchema.safeParse({
    messages: [
      { role: 'user', content: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir' },
      {
        role: 'assistant',
        content: 'Siyahı mənə təqdim edilməyib.',
        agentHandoff: {
          prompt: 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir',
          reason: 'planner',
        },
      },
      { role: 'user', content: 'Yaxşı, başqa sualım var' },
    ],
  });
  assert.equal(valid.success, true);

  const invalidReason = askRequestSchema.safeParse({
    messages: [
      {
        role: 'assistant',
        content: 'Reply',
        agentHandoff: { prompt: 'Test', reason: 'admin' },
      },
    ],
  });
  assert.equal(invalidReason.success, false);

  const extraField = askRequestSchema.safeParse({
    messages: [
      {
        role: 'assistant',
        content: 'Reply',
        agentHandoff: { prompt: 'Test', reason: 'planner', extra: true },
      },
    ],
  });
  assert.equal(extraField.success, false);
});

test('POST /api/ask emits and persists agentHandoff on agentic workspace prompts and omits it on normal prompts', async (t) => {
  const { url, chatRepository, ownerId } = await createAskHarness(t);

  // 1. Streaming SSE request with Planner workspace prompt
  const prompt = 'Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir';
  const sseRes = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      stream: true,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  assert.equal(sseRes.status, 200);
  const events = sse(await sseRes.text());
  const doneEvent = events.find((e) => e.done);
  assert.ok(doneEvent, 'Expected SSE done event');
  assert.deepEqual(doneEvent.agentHandoff, { prompt, reason: 'planner' });

  const savedChat = await chatRepository.getById(doneEvent.chatId, ownerId);
  assert.deepEqual(savedChat.messages.at(-1).agentHandoff, { prompt, reason: 'planner' });

  // 2. Follow-up normal question in the same chat passes strict schema and emits no agentHandoff
  const followUpRes = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      stream: false,
      chatId: doneEvent.chatId,
      chatRevision: doneEvent.chatRevision,
      messages: [
        ...savedChat.messages.map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.agentHandoff ? { agentHandoff: m.agentHandoff } : {}),
        })),
        { role: 'user', content: 'Salam' },
      ],
    }),
  });
  assert.equal(followUpRes.status, 200);
  const followUpData = await followUpRes.json();
  assert.equal(followUpData.agentHandoff, undefined);
});

test('POST /api/ask never emits agentHandoff for guest sessions', async (t) => {
  const { url } = await createAskHarness(t, { isGuest: true });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      stream: false,
      messages: [{ role: 'user', content: 'Run deep research on EV market' }],
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.agentHandoff, undefined);
});

test('Ask -> Helmer Agent handoff translations exist in all five languages and frontend hooks are wired', async () => {
  const requiredKeys = [
    'agentHandoffPlanner',
    'agentHandoffBuild',
    'agentHandoffResearch',
    'agentHandoffWorkspace',
    'agentHandoffRunInAgent',
    'yes',
  ];
  for (const lang of ['az', 'en', 'tr', 'es', 'ru']) {
    for (const key of requiredKeys) {
      const value = ui[lang]?.[key];
      assert.equal(typeof value, 'string', `Missing ui.${lang}.${key}`);
      assert.ok(value.trim().length > 0, `Empty ui.${lang}.${key}`);
    }
  }

  const [agentJs, scriptJs, styleCss] = await Promise.all([
    fs.readFile(path.resolve('public/agent.js'), 'utf8'),
    fs.readFile(path.resolve('public/script.js'), 'utf8'),
    fs.readFile(path.resolve('public/style.css'), 'utf8'),
  ]);
  assert.match(agentJs, /\bsubmitPrompt,\s*\n\s*clearUserState,/);
  assert.match(scriptJs, /function createAskAgentHandoffPrompt\(/);
  assert.match(scriptJs, /navigateToAgent\(\{\s*resetThread:\s*true,\s*autoPrompt:\s*promptText\s*\}\)/);
  assert.match(styleCss, /\.ask-agent-handoff-wrap\s*\{/);
  assert.match(styleCss, /\.ask-agent-handoff-btn\s*\{/);
});
