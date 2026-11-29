import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { JSDOM } from 'jsdom';
import { createAskHandler } from '../src/http/ask-handler.js';
import { createCapabilityRouter, askRequestSchema } from '../src/http/capability-router.js';
import {
  ASK_SEARCH_VERIFICATION_OFFER_AZ,
  ASK_SEARCH_VERIFICATION_OFFER_EN,
  createAskService,
  hasSearchVerificationOffer,
} from '../src/services/ai/ask-service.js';
import { sanitizeAskGroundingMetadata } from '../src/services/ai/ask-grounding.js';
import { createPluginRegistry } from '../src/services/plugins/registry.js';
import { FileChatRepository } from '../src/repositories/file-chat-repository.js';
import { AiPolicy } from '../src/services/security/ai-policy.js';
import { PrivacyPolicy, executionContext } from '../src/services/security/privacy-policy.js';
import { configureProviderPolicy, wrapProvider } from '../src/services/security/provider-policy.js';

const sse = (text) => text.split(/\r?\n\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

async function createAskHarness(t, { streamEvents, responsesGenerate = null } = {}) {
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

  const client = wrapProvider({
    models: {
      generateContent: async (params) => {
        providerCalls.push(params);
        const chunks = [];
        for await (const ev of handler.stream(params)) chunks.push(ev);
        return chunks.at(-1);
      },
      generateContentStream: async (params) => {
        providerCalls.push(params);
        return handler.stream(params);
      },
    },
  }, 'gemini');

  const generateAsk = createAskService({
    getClient: () => client,
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
  });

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
  app.use('/api/ask', createCapabilityRouter({
    allowGuestChat: true,
    registry: createPluginRegistry(),
    workflow: { execute: async () => { throw new Error('Capability workflow must not run for Ask'); } },
    artifacts: { get: async () => null },
    chats: chatRepository,
    strategies: { getById: async () => null },
    planner: { list: async () => [] },
  }));
  app.post('/api/ask', createAskHandler({
    configured: () => true,
    nativeResponses: Boolean(responsesGenerate),
    chatRepository,
    strategyRepository: null,
    plannerRepository: null,
    researchService: {},
    decisionRouter: {
      routeAsk: async () => {
        routeAskCalls += 1;
        throw new Error('decisionRouter.routeAsk must never be invoked');
      },
    },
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

test('hasSearchVerificationOffer matches AZ/EN critical verification offers and rejects normal answers', () => {
  assert.equal(hasSearchVerificationOffer(`Bu barədə əsas məlumat belədir.\n\n${ASK_SEARCH_VERIFICATION_OFFER_AZ}`), true);
  assert.equal(hasSearchVerificationOffer(`Here is an overview.\n\n**${ASK_SEARCH_VERIFICATION_OFFER_EN}**`), true);
  assert.equal(hasSearchVerificationOffer('Here is a normal evergreen strategic explanation.'), false);
  assert.equal(hasSearchVerificationOffer(''), false);
});

test('Ask mode attaches native googleSearch directly without calling gemini-decision-1 and avoids false grounding on ungrounded turns', async (t) => {
  const h = await createAskHarness(t);

  const res = await h.ask({
    stream: true,
    messages: [{ role: 'user', content: 'Marketinq qıfı nədir?' }],
  });
  assert.equal(res.status, 200);
  const events = sse(await res.text());
  const final = events.at(-1);

  assert.equal(h.getRouteAskCalls(), 0, 'gemini-decision-1 routeAsk must never be called');
  assert.equal(h.providerCalls.length, 1);
  assert.deepEqual(h.providerCalls[0].config.tools, [{ googleSearch: {} }]);
  assert.match(h.providerCalls[0].config.systemInstruction, /CRITICAL VERIFICATION OFFER/);

  // Ungrounded turn must not emit upfront searching status or searchVerificationOffer
  assert.equal(events.some((e) => e.status === 'searching'), false);
  assert.equal(final.done, true);
  assert.equal(final.searchVerificationOffer, undefined);

  const stored = await h.chatRepository.getById(final.chatId, h.ownerId);
  assert.equal(stored.messages.at(-1).searchGrounded, undefined);
  assert.equal(stored.messages.at(-1).searchVerificationOffer, undefined);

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
    yield {
      text: '',
      candidates: [{
        groundingMetadata: {
          webSearchQueries: ['usd azn rate'],
          groundingChunks: [{ web: { uri: 'https://cbar.az/rates', title: 'CBAR' } }],
        },
      }],
    };
    yield { text: `Məzənnə 1.70 AZN-dir.\n\n${ASK_SEARCH_VERIFICATION_OFFER_AZ}` };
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
  assert.equal(final.searchVerificationOffer, undefined, 'Grounded responses must never show verification offer');
  assert.equal(final.groundingMetadata.groundingChunks[0].web.uri, 'https://cbar.az/rates');

  const stored = await h.chatRepository.getById(final.chatId, h.ownerId);
  assert.equal(stored.messages.at(-1).searchGrounded, true);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.learning.length, 1);
  assert.equal(h.learning[0].onlyNecessaryData, true, 'Grounded interactions must redact learning content');
  assert.equal(h.learning[0].groundingActive, true);
  assert.equal(h.telemetry[0].groundingActive, true);
});

test('Ask mode flags searchVerificationOffer on ungrounded critical answers and replaces the turn with live Google Search on "Bəli" confirmation', async (t) => {
  const h = await createAskHarness(t);
  h.setStream(async function* () {
    yield { text: `Standart ƏDV dərəcəsi 18% təşkil edir.\n\n${ASK_SEARCH_VERIFICATION_OFFER_AZ}` };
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
  // Verify first text chunk streams immediately before final groundingChunks arrive (no end-of-stream buffering)
  let releaseFinalChunk;
  const finalChunkGate = new Promise((resolve) => { releaseFinalChunk = resolve; });
  h.setStream(async function* (params) {
    assert.match(params.config.systemInstruction, /MANDATORY SEARCH EXECUTION/);
    assert.deepEqual(params.config.tools, [{ googleSearch: {} }]);
    yield { text: 'Vergi Məcəlləsinə əsasən ' };
    await finalChunkGate;
    yield {
      text: 'standart ƏDV dərəcəsi 18%-dir.',
      candidates: [{
        groundingMetadata: {
          webSearchQueries: ['Azərbaycan ƏDV dərəcəsi Vergi Məcəlləsi'],
          groundingChunks: [{ web: { uri: 'https://taxes.gov.az/az/page/edv', title: 'DVX' } }],
        },
      }],
    };
  });

  const verifyRes = await h.ask({
    stream: true,
    chatId: firstDone.chatId,
    chatRevision: firstDone.chatRevision,
    forceWebSearch: true,
    replaceAssistantIndex: 1,
    messages: [{ role: 'user', content: 'Azərbaycanda ƏDV dərəcəsi nə qədərdir?' }],
  });
  assert.equal(verifyRes.status, 200);
  const reader = verifyRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  while (!sseBuffer.includes('"chunk":"Vergi Məcəlləsinə əsasən "')) {
    const part = await reader.read();
    if (part.done) break;
    sseBuffer += decoder.decode(part.value, { stream: true });
  }
  assert.ok(sseBuffer.includes('"chunk":"Vergi Məcəlləsinə əsasən "'), 'First text chunk must stream immediately before final groundingChunks');
  releaseFinalChunk();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    sseBuffer += decoder.decode(part.value, { stream: true });
  }
  const verifyEvents = sse(sseBuffer);
  const verifyDone = verifyEvents.at(-1);

  assert.equal(verifyEvents[0].status, 'searching');
  assert.equal(verifyDone.done, true);
  assert.equal(verifyDone.searchVerificationOffer, undefined);
  assert.equal(verifyDone.groundingMetadata.groundingChunks[0].web.uri, 'https://taxes.gov.az/az/page/edv');

  const chatAfter = await h.chatRepository.getById(firstDone.chatId, h.ownerId);
  assert.equal(chatAfter.messages.length, 2, 'Verification must replace the assistant message without duplicating user prompt');
  assert.equal(chatAfter.messages[0].role, 'user');
  assert.equal(chatAfter.messages[1].searchGrounded, true);
  assert.equal(chatAfter.messages[1].searchVerificationOffer, undefined);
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

test('UI hides Web plugin and wires interactive "Bəli" verification button + styles safely', async () => {
  const rootDir = process.cwd();
  const [artifactsJs, scriptJs, styleCss] = await Promise.all([
    fs.readFile(path.join(rootDir, 'public/artifacts.js'), 'utf8'),
    fs.readFile(path.join(rootDir, 'public/script.js'), 'utf8'),
    fs.readFile(path.join(rootDir, 'public/style.css'), 'utf8'),
  ]);

  // Verify public/artifacts.js excludes web and web_research plugins in JSDOM
  const dom = new JSDOM('<html lang="az"><body><div id="composer"><textarea id="askInput"></textarea></div></body></html>', {
    url: 'http://localhost',
    runScripts: 'outside-only',
  });
  dom.window.fetch = async () => ({
    ok: true,
    json: async () => ({
      plugins: [
        { id: 'word', name: 'Word', icon: 'document', description: 'Word sənədi', status: 'available', capabilities: ['artifact_generation'] },
        { id: 'web', name: 'Web', icon: 'globe', description: 'internetdə araşdırma apar', status: 'available', capabilities: ['web_research'] },
        { id: 'deep-research', name: 'Deep Research', icon: 'research', description: 'Research', status: 'available', capabilities: ['deep_research', 'web_research'] },
      ],
    }),
  });
  dom.window.eval(artifactsJs);
  let selection = [];
  const input = dom.window.document.querySelector('#askInput');
  const body = dom.window.document.querySelector('#composer');
  dom.window.HelmerArtifacts.attachComposer({
    input,
    body,
    getSelection: () => selection,
    setSelection: (next) => { selection = next; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  input.value = '@';
  input.setSelectionRange(1, 1);
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const optionTexts = Array.from(dom.window.document.querySelectorAll('.ask-plugin-option')).map((n) => n.textContent);
  assert.equal(optionTexts.length, 1);
  assert.ok(optionTexts[0].includes('@Word'));
  assert.ok(!optionTexts.some((txt) => txt.includes('@Web')));
  dom.window.close();

  // Verify script.js wiring
  assert.match(scriptJs, /function shouldShowAskSearchVerifyButton/);
  assert.match(scriptJs, /function createAskSearchVerifyPrompt/);
  assert.match(scriptJs, /async function confirmAskWebSearch/);
  assert.match(scriptJs, /forceWebSearch:\s*true/);
  assert.match(scriptJs, /replaceAssistantIndex:/);
  assert.match(scriptJs, /isIdentityStale\(epoch,\s*expectedUserId\)/);
  assert.ok(scriptJs.includes('id !== "web"'));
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

test('Ask per-chat googleSearchEnabled: false disables auto googleSearch while preserving Bəli one-shot opt-in and UI toggle', async (t) => {
  let callIndex = 0;
  const h = await createAskHarness(t, {
    streamEvents: async function* (params) {
      callIndex += 1;
      if (callIndex === 1) {
        assert.equal(params.config.tools, undefined, 'googleSearch tool must NOT be attached when googleSearchEnabled is false');
        assert.match(params.config.systemInstruction, /\[SEARCH DISABLED FOR THIS CHAT\]/);
        assert.match(params.config.systemInstruction, /\[CRITICAL VERIFICATION OFFER\]/);
        yield {
          text: 'Əsas vergi dərəcəsi barədə ümumi məlumat.\n\nİstəsəniz, bunu aktual məlumatlarla dəqiqləşdirə bilərəm.',
        };
        return;
      }
      assert.deepEqual(params.config.tools, [{ googleSearch: {} }]);
      assert.match(params.config.systemInstruction, /MANDATORY SEARCH EXECUTION/);
      yield {
        text: 'Aktual Mərkəzi Bank qərarına əsasən uçot dərəcəsi dəqiqləşdirildi.',
        candidates: [{
          groundingMetadata: {
            webSearchQueries: ['Mərkəzi Bank uçot dərəcəsi 2026'],
            groundingChunks: [{ web: { uri: 'https://cbar.az/az', title: 'CBAR' } }],
          },
        }],
      };
    },
  });

  const firstRes = await h.ask({
    stream: true,
    googleSearchEnabled: false,
    messages: [{ role: 'user', content: '2026-cı ildə Mərkəzi Bankın faiz dərəcəsi nə qədərdir?' }],
  });
  assert.equal(firstRes.status, 200);
  const firstEvents = sse(await firstRes.text());
  const firstDone = firstEvents.at(-1);
  assert.equal(firstDone.done, true);
  assert.equal(firstDone.searchVerificationOffer, true);

  const verifyRes = await h.ask({
    stream: true,
    chatId: firstDone.chatId,
    chatRevision: firstDone.chatRevision,
    forceWebSearch: true,
    replaceAssistantIndex: 1,
    messages: [{ role: 'user', content: '2026-cı ildə Mərkəzi Bankın faiz dərəcəsi nə qədərdir?' }],
  });
  assert.equal(verifyRes.status, 200);
  const verifyDone = sse(await verifyRes.text()).at(-1);
  assert.equal(verifyDone.done, true);
  assert.equal(verifyDone.groundingMetadata.groundingChunks[0].web.uri, 'https://cbar.az/az');

  const scriptJs = await fs.readFile(path.resolve('public/script.js'), 'utf8');
  assert.match(scriptJs, /function createAskGoogleSearchControls/);
  assert.match(scriptJs, /askChatSearchOverrides:\s*new Map\(\)/);
  assert.match(scriptJs, /googleSearchEnabled:\s*false/);
  assert.match(scriptJs, /state\.askChatSearchOverrides\?\.clear\(\)/);
});
