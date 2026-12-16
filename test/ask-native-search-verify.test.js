import { responseEvents } from './helpers/responses-fixture.js';
import { createAskResponsesService } from '../src/services/ai/ask-responses.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { JSDOM } from 'jsdom';
import { createAskHandler } from '../src/http/ask-handler.js';
import { askRequestSchema } from '../src/http/ask-request.js';
import { sanitizeAskGroundingMetadata } from '../src/services/ai/ask-grounding.js';
import { FileChatRepository } from '../src/repositories/file-chat-repository.js';
import { AiPolicy } from '../src/services/security/ai-policy.js';
import { PrivacyPolicy } from '../src/services/security/privacy-policy.js';
import { configureProviderPolicy, wrapProvider } from '../src/services/security/provider-policy.js';

const sse = (text) => text.split(/\r?\n\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

async function createAskHarness(t, { streamEvents = undefined, responsesGenerate = null } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-native-ask-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const user = {
    id: ownerId,
    status: 'active',
    emailVerifiedAt: new Date().toISOString(),
    authVersion: 1,
    privacyEpoch: 0,
    settings: { modelImprovement: true, personalIntelligence: true, autoContext: false },
  };
  const chatRepository = new FileChatRepository(path.join(dir, 'chats.json'), null, { cloud: false });
  const learning = [];
  const telemetry = [];
  const providerCalls = [];
  let routeAskCalls = 0;

  const policy = new AiPolicy({ env: { AI_USER_DAILY_USD: '5', AI_PLATFORM_DAILY_USD: '50' } });
  configureProviderPolicy({
    assertEnabled: () => policy.assertEnabled(),
    reserveProvider: (ctx, params) => policy.reserveProvider(ctx, params),
  });
  t.after(() => configureProviderPolicy(undefined));

  const handler = {
    stream: streamEvents || (async function* () {
      yield { text: 'Direct ungrounded answer.' };
    }),
  };

  const client = wrapProvider({ responses: { create: async params => {
    providerCalls.push(params);
    return responseEvents(params, handler.stream(params));
  } } }, 'openai');
  const generateAsk = createAskResponsesService({ getClient: () => client });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = user;
    req.auth = { user, sessionId: 'sess-1' };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async (id) => (id === ownerId ? user : null) }).middleware());
  app.use(policy.middleware());

  app.post('/api/ask', createAskHandler({
    configured: () => true,
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    ...{ decisionRouter: {
      routeAsk: async () => {
        routeAskCalls += 1;
        throw new Error('decisionRouter.routeAsk must never be invoked');
      },
    } },
    learningLoop: {
      createInteractionId: randomUUID,
      recordInteraction: async (entry) => { learning.push(entry); },
      recordSignal: async () => {},
    },
    telemetryService: {
      trackAskQuery: async (entry) => { telemetry.push(entry); },
    },
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk: responsesGenerate || generateAsk,
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const ask = (body, idemKey = randomUUID()) => fetch(`${baseUrl}/api/ask`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: body.stream ? 'text/event-stream' : 'application/json',
      'Idempotency-Key': idemKey,
    },
    body: JSON.stringify(body),
  });

  return {
    ownerId,
    chatRepository,
    learning,
    telemetry,
    providerCalls,
    getRouteAskCalls: () => routeAskCalls,
    setStream: (fn) => { handler.stream = fn; },
    ask,
    baseUrl,
  };
}

test('Responses refresh reserves an owned target, preserves later turns, and replays the same answer', async t => {
  const observed = [];
  const h = await createAskHarness(t, { responsesGenerate: async args => {
    observed.push(args);
    return { text: 'Verified update', model: args.model, provider: 'openai', groundedSearchUsed: true,
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://openai.com/', title: 'OpenAI' } }] } };
  } });
  const targetId = randomUUID();
  const prior = [
    { role: 'user', content: 'How do I benchmark margin?' },
    { role: 'assistant', content: 'Original answer', interactionId: targetId, searchVerificationOffer: true },
    { role: 'user', content: 'Unrelated later follow-up' },
    { role: 'assistant', content: 'Later answer' },
  ];
  const chat = await h.chatRepository.saveChat({ ownerId: h.ownerId, messages: prior });
  const body = {
    model: 'gpt-6.1-terra', forceWebSearch: true, googleSearchEnabled: true,
    replaceAssistantIndex: 1, replaceAssistantId: targetId, chatId: chat.id, chatRevision: chat.revision,
    messages: [{ role: 'user', content: 'Client text cannot replace the original prompt.' }],
  };
  assert.equal((await h.ask({ ...body, googleSearchEnabled: false })).status, 400);
  assert.equal((await h.ask({ ...body, replaceAssistantId: randomUUID() })).status, 404);
  assert.equal(observed.length, 0);
  const idem = randomUUID();
  const response = await h.ask(body, idem);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.chat.messages[1].previousResponse.content, 'Original answer');
  assert.equal(result.chat.messages[1].content, 'Verified update');
  assert.deepEqual(result.chat.messages.slice(2).map(message => message.content), prior.slice(2).map(message => message.content));
  assert.deepEqual(observed[0].messages.map(message => message.content), [prior[0].content]);
  assert.equal(observed[0].mandatorySearch, true);
  assert.equal((await h.ask(body, idem)).status, 200);
  assert.equal(observed.length, 1);
});

test('Ask mode attaches hosted web_search directly without calling a classifier and avoids false grounding on ungrounded turns', async (t) => {
  const h = await createAskHarness(t);

  const res = await h.ask({
    stream: true,
    messages: [{ role: 'user', content: 'Marketinq qıfı nədir?' }],
  });
  assert.equal(res.status, 200);
  const events = sse(await res.text());
  const final = events.at(-1);

  assert.equal(h.getRouteAskCalls(), 0, 'a classifier routeAsk must never be called');
  assert.equal(h.providerCalls.length, 1);
  assert.equal(h.providerCalls[0].tools[0].type, 'web_search');
  assert.equal(h.providerCalls[0].tool_choice, 'auto');

  // Ungrounded turn must not emit upfront searching status or searchVerificationOffer
  assert.equal(events.some((e) => e.status === 'searching'), false);
  assert.equal(final.done, true);
  assert.equal(Boolean(final.searchVerificationOffer), false);

  const stored = await h.chatRepository.getById(final.chatId, h.ownerId);
  assert.equal(stored.messages.at(-1).searchGrounded, undefined);
  assert.equal(Boolean(stored.messages.at(-1).searchVerificationOffer), false);

  // Learning and telemetry preserve ungrounded interaction when modelImprovement is true
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.learning.length, 1);
  assert.equal(h.learning[0].onlyNecessaryData, false);
  assert.equal(h.learning[0].groundingActive, false);
  assert.equal(h.telemetry.length, 1);
  assert.equal(h.telemetry[0].groundingActive, false);
});

test('Ask mode emits searching status via onSearchStart and enforces grounding isolation when model invokes googleSearch natively', async (t) => {
  const h = await createAskHarness(t);
  h.setStream(async function* () {
    yield { text: 'Məzənnə 1.70 AZN-dir.', links: [{ url: 'https://cbar.az/rates', title: 'CBAR' }] };
  });

  const res = await h.ask({
    stream: true,
    messages: [{ role: 'user', content: 'Bugünkü dollar məzənnəsi?' }],
  });
  assert.equal(res.status, 200);
  const events = sse(await res.text());
  const final = events.at(-1);

  assert.equal(events.some((e) => e.status === 'searching'), true, 'Mid-stream native search activity must emit searching status');
  assert.equal(final.done, true);
  assert.equal(Boolean(final.searchVerificationOffer), false, 'Grounded responses must never show verification offer');
  assert.equal(final.groundingMetadata.groundingChunks[0].web.uri, 'https://cbar.az/rates');

  const stored = await h.chatRepository.getById(final.chatId, h.ownerId);
  assert.equal(stored.messages.at(-1).searchGrounded, true);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.learning.length, 1);
  assert.equal(h.learning[0].onlyNecessaryData, true, 'Grounded interactions must redact learning content');
  assert.equal(h.learning[0].groundingActive, true);
  assert.equal(h.telemetry[0].groundingActive, true);
});

test('Ask mode flags searchVerificationOffer on ungrounded critical answers and replaces the turn with verified web search on "Bəli" confirmation', async (t) => {
  const h = await createAskHarness(t);
  h.setStream(async function* () {
    yield { text: 'Standart ƏDV dərəcəsi 18% təşkil edir.', suggestion: true };
  });

  const firstRes = await h.ask({
    stream: true,
    messages: [{ role: 'user', content: 'Azərbaycanda ƏDV dərəcəsi nə qədərdir?' }],
  });
  assert.equal(firstRes.status, 200);
  const firstEvents = sse(await firstRes.text());
  const firstDone = firstEvents.at(-1);

  assert.equal(firstDone.searchVerificationOffer, true);
  const chatBefore = await h.chatRepository.getById(firstDone.chatId, h.ownerId);
  assert.equal(chatBefore.messages.length, 2);
  assert.equal(chatBefore.messages[1].searchVerificationOffer, true);

  // User clicks "Bəli" -> sends forceWebSearch: true & replaceAssistantIndex: 1
  h.setStream(async function* (params) {
    assert.match(params.instructions, /accepted a refresh/);
    assert.equal(params.tool_choice.type, 'web_search');
    yield { text: 'Vergi Məcəlləsinə əsasən ' };
    yield { text: 'standart ƏDV dərəcəsi 18%-dir.', links: [{ url: 'https://taxes.gov.az/az/page/edv', title: 'DVX' }] };
  });

  const verifyRes = await h.ask({
    stream: true,
    chatId: firstDone.chatId,
    chatRevision: firstDone.chatRevision,
    forceWebSearch: true,
    replaceAssistantIndex: 1, replaceAssistantId: chatBefore.messages[1].interactionId,
    messages: [{ role: 'user', content: 'Azərbaycanda ƏDV dərəcəsi nə qədərdir?' }],
  });
  assert.equal(verifyRes.status, 200);
  const verifyEvents = sse(await verifyRes.text());
  assert.equal(verifyEvents.filter(event => event.chunk).map(event => event.chunk).join(''), 'Vergi Məcəlləsinə əsasən standart ƏDV dərəcəsi 18%-dir.');
  const verifyDone = verifyEvents.at(-1);

  assert.equal(verifyEvents[0].status, 'searching');
  assert.equal(verifyDone.done, true);
  assert.equal(Boolean(verifyDone.searchVerificationOffer), false);
  assert.equal(verifyDone.groundingMetadata.groundingChunks[0].web.uri, 'https://taxes.gov.az/az/page/edv');

  const chatAfter = await h.chatRepository.getById(firstDone.chatId, h.ownerId);
  assert.equal(chatAfter.messages.length, 2, 'Verification must replace the assistant message without duplicating user prompt');
  assert.equal(chatAfter.messages[0].role, 'user');
  assert.equal(chatAfter.messages[1].searchGrounded, true);
  assert.equal(Boolean(chatAfter.messages[1].searchVerificationOffer), false);
  assert.equal(chatAfter.revision, firstDone.chatRevision + 1);

  // Reject out-of-bounds replaceAssistantIndex and replaceAssistantIndex without forceWebSearch
  const invalidIndexRes = await h.ask({
    chatId: firstDone.chatId,
    chatRevision: chatAfter.revision,
    forceWebSearch: true,
    replaceAssistantIndex: 0,
    messages: [{ role: 'user', content: 'Azərbaycanda ƏDV dərəcəsi nə qədərdir?' }],
  });
  assert.equal(invalidIndexRes.status, 400);
  assert.equal((await invalidIndexRes.json()).code, 'VALIDATION_ERROR');

  assert.equal(
    askRequestSchema.safeParse({
      chatId: firstDone.chatId,
      replaceAssistantIndex: 1,
      messages: [{ role: 'user', content: 'Q' }],
    }).success,
    false,
    'askRequestSchema must reject replaceAssistantIndex without forceWebSearch: true'
  );
});

test('UI wires interactive "Bəli" verification button + styles safely', async () => {
  const rootDir = process.cwd();
  const [scriptJs, styleCss] = await Promise.all([
    fs.readFile(path.join(rootDir, 'public/script.js'), 'utf8'),
    fs.readFile(path.join(rootDir, 'public/style.css'), 'utf8'),
  ]);

  // Verify script.js wiring
  assert.match(scriptJs, /function shouldShowAskSearchVerifyButton/);
  assert.match(scriptJs, /function createAskSearchVerifyPrompt/);
  assert.match(scriptJs, /async function confirmAskWebSearch/);
  assert.match(scriptJs, /forceWebSearch:\s*true/);
  assert.match(scriptJs, /replaceAssistantIndex:/);
  assert.match(scriptJs, /isIdentityStale\(epoch,\s*expectedUserId\)/);
  assert.ok(!scriptJs.includes('Gemini 4 Hydrogen'));

  // Verify style.css rules
  for (const selector of [
    '.ask-search-verify-wrap',
    '.ask-search-verify-btn',
    '.ask-search-verify-spinner',
    '@keyframes askSearchVerifySpin',
  ]) {
    assert.ok(styleCss.includes(selector), `style.css must include ${selector}`);
  }
});

test('Ask per-chat search denial blocks forced verification and omits tools', async t => {
  const h = await createAskHarness(t);
  const first = await h.ask({ stream: true, googleSearchEnabled: false, messages: [{ role: 'user', content: 'Market?' }] });
  const final = sse(await first.text()).at(-1);
  assert.equal(final.done, true);
  assert.equal(Boolean(final.searchVerificationOffer), false);
  assert.equal(h.providerCalls[0].tools, undefined);
  assert.match(h.providerCalls[0].instructions, /Live search is disabled/);
  const chat = await h.chatRepository.getById(final.chatId, h.ownerId);
  const denied = await h.ask({ chatId: chat.id, chatRevision: chat.revision, forceWebSearch: true, googleSearchEnabled: false,
    replaceAssistantIndex: 1, replaceAssistantId: chat.messages[1].interactionId, messages: [{ role: 'user', content: 'Market?' }] });
  assert.equal(denied.status, 400);
  assert.equal((await denied.json()).code, 'WEB_SEARCH_DISABLED');
  assert.equal(h.providerCalls.length, 1);

  const scriptJs = await fs.readFile(path.resolve('public/script.js'), 'utf8');
  assert.match(scriptJs, /function createAskGoogleSearchControls/);
  assert.match(scriptJs, /askChatSearchOverrides:\s*new Map\(\)/);
  assert.match(scriptJs, /googleSearchEnabled:\s*false/);
  assert.match(scriptJs, /state\.askChatSearchOverrides\?\.clear\(\)/);
});
