import { t as translate, TRANSLATIONS } from "../public/i18n.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const source = await fs.readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function harness(t) {
  const dom = new JSDOM('<main></main>', { url: 'https://helmer.local', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  dom.window.TRANSLATIONS = TRANSLATIONS;
  dom.window.t = (key, params, language = "en") => translate(key, params, language);
  dom.window.eval(`
    function element(tag, className = '', text) {
      const node = document.createElement(tag); node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function button(text, className, handler) {
      const node = element('button', className, text); node.addEventListener('click', handler); return node;
    }
    function getLanguage() { return 'en'; }
    function getAskMessageModelInfo() { return { displayName: 'Ask' }; }
    function getAskMessageMeta() { return { thinkingLevel: 'high' }; }
    ${section('function cleanMarkdownFormatting(', 'async function copyAskResponse(')}
    ${section('function extractGroundingWebChunks(', 'function shouldShowAskSearchVerifyButton(')}
    ${section('function openGroundingSourcesModal(', 'function updateActiveAskThinkingStatus(')}
    ${section('function buildAskResponseMoreMenu(', 'function createAskMessageActions(')}
    ${section('function getFileIconSvg(', 'function statusLabel(')}
    ${section('function splitQuotedUserMessage(', 'let askSelectionQuoteBtn')}
    window.askTest = { renderAskRichText, patchAskRichTextElement, parseAskRichTextBlocks, buildAskResponseMoreMenu, renderAskUserMessage };
  `);
  return dom.window;
}

test('Ask user messages render context as safe chips below the message text', t => {
  const w = harness(t);
  const bubble = w.document.querySelector('main');
  w.askTest.renderAskUserMessage(bubble, { content: 'Yes' }, true);
  assert.equal(bubble.querySelector('.ask-message-text').textContent, 'Yes');
  assert.equal(bubble.querySelector('.ask-message-chips'), null);
  bubble.replaceChildren();

  const message = Object.freeze({
    content: '> Earlier response\n\nReview these.\n  Keep the original spacing.',
    strategyTitle: 'Launch strategy',
    briefTitle: 'Original brief',
    taskTitle: '<img src=x onerror=alert(1)>',
    file: Object.freeze({ name: 'launch.pdf', mimeType: 'application/pdf' }),
  });
  w.askTest.renderAskUserMessage(bubble, message, true);
  assert.equal(bubble.firstElementChild.textContent, 'Review these.\n  Keep the original spacing.');
  const chips = bubble.firstElementChild.nextElementSibling;
  assert.ok(chips.matches('.ask-message-chips'));
  assert.deepEqual(Array.from(chips.querySelectorAll('.ask-message-chip-title'), node => node.textContent), [
    'Launch strategy', 'Original brief', message.taskTitle, 'launch.pdf', 'Earlier response',
  ]);
  assert.equal(chips.querySelectorAll('[aria-hidden="true"] svg').length, 5);
  assert.equal(chips.querySelector('img, a, script'), null);
});

test('streamed Markdown matches a full safe render at every character and keeps completed nodes', t => {
  const w = harness(t), { renderAskRichText, patchAskRichTextElement } = w.askTest;
  const samples = [
    'Hello\n\n## Heading\n\nA final paragraph.',
    'One\n\n- First\n\n- Second\n  continuation\n\nLast.',
    'One\n\n1. First\n\n2. Second\n\nLast.',
    'Hello\n\n| Name | Value |\n| --- | --- |\n| A | **B<br>C**<br />D `<br>` <img src=x onerror=alert(1)> |\n\nEnd.',
    'A\n\n```js\nconst value = 1;\n```\n\nAfter.',
    'Normal\n## Heading\nText\n\n---\n\nFinal **bold** [link](https://example.com).',
    'Text\r\n\r\nNext paragraph with <img src=x onerror=alert(1)>.',
    '## Title\n\n\n\n- bullet\n\n```\ncode\n```',
  ];
  for (const value of samples) {
    const root = renderAskRichText('');
    for (let end = 1; end <= value.length; end++) {
      const text = value.slice(0, end);
      patchAskRichTextElement(root, text);
      assert.equal(root.innerHTML, renderAskRichText(text).innerHTML, `Mismatch at ${end}: ${JSON.stringify(text)}`);
    }
    assert.equal(root.querySelector('img, script'), null);
    patchAskRichTextElement(root, 'Replaced final text.');
    assert.equal(root.textContent, 'Replaced final text.');
  }
  const root = renderAskRichText('Stable paragraph.\n\nNew');
  const first = root.firstChild;
  patchAskRichTextElement(root, 'Stable paragraph.\n\nNew text');
  assert.equal(root.firstChild, first);
  assert.equal(root._askParseCache.blocks[0].sourceStart, 0);
});

test('Ask tables render only safe breaks and preserve literal tags in code', t => {
  const w = harness(t);
  const root = w.askTest.renderAskRichText('| Name | Value |\n| --- | --- |\n| A | B<br>C `<br>` <br onclick=alert(1)> |');
  const cell = root.querySelectorAll('td')[1];
  assert.equal(cell.querySelectorAll('br').length, 1);
  assert.equal(cell.querySelector('code').textContent, '<br>');
  assert.match(cell.textContent, /<br onclick=alert\(1\)>/);
});

test('source details preserve citations and search queries and reject unsafe URLs', t => {
  const w = harness(t);
  const metadata = {
    groundingChunks: [
      { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/one', title: 'Bolt driver centre — Baku' } },
      { web: { uri: 'https://bolt.eu/az-az/support/', title: 'Bolt support' } },
      { web: { uri: 'javascript:alert(1)', title: 'Bad' } },
      { web: { uri: 'https://', title: 'Malformed' } },
      { web: { uri: 'https://example.com/', title: '<img src=x onerror=alert(1)>' } },
      { web: { uri: 'https://example.com/', title: 'Duplicate' } },
    ],
    citations: [{ url: 123 }, { url: 'data:text/html,bad' }],
    webSearchQueries: ['Bolt office Baku', 'Bolt driver centre'],
    searchSuggestions: [{ query: 'Bolt office Baku', url: 'https://user:secret@google.com/search?q=Bolt' }],
  };
  const menu = w.askTest.buildAskResponseMoreMenu({ groundingMetadata: metadata }, 1, true);
  w.document.querySelector('main').appendChild(menu);
  assert.equal(w.document.querySelector('.ask-sources-drawer'), null);

  menu.querySelector('.ask-sources-btn').click();
  const drawer = w.document.querySelector('.ask-sources-drawer');
  assert.ok(drawer);
  const links = drawer.querySelectorAll('a.ask-source-card');
  assert.equal(links.length, 3);
  assert.equal(links[0].querySelector('.ask-source-card-title').textContent, 'Bolt driver centre — Baku');
  assert.equal(links[0].href, metadata.groundingChunks[0].web.uri);
  assert.equal(links[2].querySelector('.ask-source-card-title').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(drawer.querySelector('img, script'), null);
  assert.equal(drawer.querySelectorAll('.ask-sources-query-tag').length, 2);
  for (const link of drawer.querySelectorAll('a')) {
    assert.match(link.href, /^https?:\/\//);
    assert.equal(new URL(link.href).username, '');
    assert.equal(new URL(link.href).password, '');
    assert.equal(link.rel, 'noopener noreferrer');
  }
  drawer.querySelector('.ask-sources-drawer-close').click();
  assert.equal(w.document.querySelector('.ask-sources-drawer'), null);
});

test('LiveTypewriter renders streamed chunks and completions immediately without animation delay', async () => {
  let nextId = 0, now = 0;
  const frames = new Map(), timers = new Map();
  const context = vm.createContext({ window: {}, document: { hidden: false }, performance: { now: () => now },
    requestAnimationFrame: callback => { frames.set(++nextId, callback); return nextId; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => { timers.set(++nextId, callback); return nextId; },
    clearTimeout: id => timers.delete(id),
  });
  const Typewriter = vm.runInContext(section('class LiveTypewriter {', 'function extractGroundingWebChunks(') + '; LiveTypewriter', context);
  const updates = []; let completions = 0;
  const writer = new Typewriter((text, done) => updates.push({ text, done }), () => completions++);
  const firstChunk = 'A long first chunk. '.repeat(500);
  writer.append(firstChunk);
  assert.equal(updates[0].text, firstChunk, 'First chunk must appear immediately in full');
  assert.equal(updates[0].done, false);
  assert.equal(frames.size, 0, 'No requestAnimationFrame delay should be scheduled');
  writer.append(' Next'); writer.append(' part');
  assert.equal(updates.at(-1).text, firstChunk + ' Next part');
  writer.finish(); writer.finish();
  await writer.waitForCompletion();
  assert.equal(now, 0, 'Completion must not wait for animation timers');
  assert.equal(updates.at(-1).text, firstChunk + ' Next part');
  assert.equal(updates.at(-1).done, true);
  assert.equal(frames.size, 0); assert.equal(timers.size, 0); assert.equal(completions, 1);
  writer.finish(); writer.flush(); assert.equal(completions, 1);

  const stopped = new Typewriter(() => {}, () => {});
  stopped.append('One long chunk'); stopped.append(' two'); stopped.flush();
  await stopped.waitForCompletion(); assert.equal(frames.size, 0); assert.equal(timers.size, 0);
});

test('Ask acknowledges Instant and Fast locally and retires the indicator on timeout or response', async t => {
  const w = harness(t);
  w.TextDecoder = TextDecoder;
  w.eval(`
    let send, pending;
    ${section('const ASK_SOL_MODEL =', 'const BUILD_ASTRA_MODE =')}
    const state = { identityEpoch: 0, currentUser: { id: 'member' }, savedStrategies: [], plannerTasks: [] };
    let currentAskThinking, currentAskAbortController, activeAskReader, activeAskTypewriter, activeAskRunMeta;
    const freshAskResponses = new WeakSet();
    const askWaitTimers = new WeakMap(), askSearchTimers = new WeakMap(), askBriefTimers = new WeakMap();
    const askMessageUiMeta = new WeakMap();
    const activeAskSearchMessages = new Set(), activeAskBriefMessages = new Set();
    const getConversationState = () => ({
      messages: state.askMessages, get pendingFile() { return null; }, set pendingFile(_) {},
    });
    const hasAcceptedFirstQueryDisclaimer = () => true;
    const trackEvent = () => {};
    const scrollToLatestAskTurn = () => {};
    const stopAskRunPolling = () => {};
    const sanitizeAskMessageForApi = m => m;
    const isModelImprovementActive = () => false;
    const isAskGoogleSearchEnabledForCurrentChat = () => true;
    const rememberSavedAskChat = () => {};
    const rememberActiveAskChat = id => window.pendingId = id;
    const adoptDraftAskSearchOverride = () => {};
    window.followUp = () => submitAskMessage('??', null, { surface: 'ask' });
    const finalizeStreamingAskMessageDom = () => false;
    const render = () => {
      const message = state.askMessages.at(-1);
      const row = element('article', 'ask-message' + (message.isStreaming ? ' is-streaming' : ''));
      const content = element('div', 'ask-message-content');
      if (message.isStreaming && !message.content) content.append(createAskThinkingIndicator(message, true));
      else content.append(renderAskRichText(message.content));
      row.append(content);
      document.querySelector('main').replaceChildren(row);
    };
    ${section('function setAskMessageMeta(', 'function getSavedStrategyBriefText(')}
    ${section('function isAskThinkingActive(', 'function isBackgroundJobGrounded(')}
    ${section('function isIdentityStale(', 'function connectToResearchJobStream(')}
    ${section('function updateActiveAskThinkingStatus(', 'function splitQuotedUserMessage(')}
    ${section('function getMobileAskThread(', 'function createStrategyAskMessageActions(')}
    ${section('function restoreMobileAskScroll(', 'function rememberActiveAskChat(')}
    ${section('class LiveTypewriter {', 'function extractGroundingWebChunks(')}
    ${section('function createAskRequestOperation(', 'let buildIntelligenceCleanup')}
    window.runAsk = (effort, prompt) => {
      currentAskThinking = effort;
      state.askThinkingEnabled = effort !== 'low';
      state.askMessages = [];
      window.fetch = (_url, { signal, body }) => {
        window.sentBody = JSON.parse(body);
        return new Promise((resolve, reject) => {
          send = resolve;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      };
      pending = submitAskMessage(prompt, null, { surface: 'ask' });
      return pending;
    };
    window.respond = response => send(response);
    window.cancelAsk = () => currentAskAbortController.abort();
    window.retryAsk = () => {
      const { message, operation } = state.askRetry;
      state.askMessages = [];
      return submitAskMessage(message, null, { surface: 'ask', retryOperation: operation });
    };
  `);
  w.requestAnimationFrame = () => 1;
  const timeouts = new Map();
  const originalTimeout = w.setTimeout.bind(w);
  const originalClear = w.clearTimeout.bind(w);
  w.setTimeout = (fn, ms) => {
    if (ms !== 2000) return originalTimeout(fn, ms);
    const handle = Symbol();
    timeouts.set(handle, fn);
    return handle;
  };
  w.clearTimeout = handle => typeof handle === 'symbol' ? timeouts.delete(handle) : originalClear(handle);
  const indicator = () => w.document.querySelector('.ask-thinking');
  const complete = () => w.respond(new Response(
    'data: {"chunk":"First chunk"}\n\ndata: {"done":true,"reply":"First chunk"}\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  ));

  for (const [effort, label, prompt] of [
    ['none', 'Sorğunu aldım', 'Bu düsturu izah et'],
    ['low', 'I got your request', 'Explain how this works'],
    ['medium', null, 'Explain how this works'],
    ['high', null, 'Explain how this works'],
  ]) {
    const request = w.runAsk(effort, prompt);
    assert.equal(w.sentBody.thinkingLevel || 'low', effort);
    assert.equal(indicator().classList.contains('is-acknowledging'), Boolean(label));
    if (label) assert.equal(indicator().textContent, label);
    if (effort === 'low') {
      assert.equal(timeouts.size, 1);
      timeouts.values().next().value();
      assert.ok(indicator().querySelector('.ask-thinking-dots-flow'));
      assert.equal(indicator().textContent, '');
    }
    complete();
    await request;
    assert.equal(indicator(), null);
    assert.equal(w.document.querySelector('main').textContent, 'First chunk');
    assert.equal(timeouts.size, 0);
  }

  const stopped = w.runAsk('none', 'Explain this');
  w.cancelAsk();
  assert.equal(timeouts.size, 0);
  await stopped;
  assert.equal(indicator(), null);

  // A response header reserves a run ID for Stop and recovery, not a saved chat.
  const draft = w.runAsk('low', 'Biznes plan hazırla və PDF sənədi kimi təqdim et.');
  const pendingId = '11111111-1111-4111-8111-111111111111';
  /** @type {() => void} */
  let closeStream = () => assert.fail("Stream was never opened");
  w.respond(new Response(new ReadableStream({ start(controller) {
    closeStream = () => controller.close();
    controller.enqueue(new TextEncoder().encode('data: {"status":"searching"}\n\n'));
  } }), { headers: { 'content-type': 'text/event-stream', 'X-Helmer-Ask-Chat-Id': pendingId } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.pendingId, pendingId);
  w.cancelAsk();
  closeStream();
  await draft;
  const followUp = w.followUp();
  assert.equal(w.sentBody.chatId, undefined);
  assert.equal(w.sentBody.chatRevision, undefined);
  assert.equal(w.sentBody.messages.length, 2);
  assert.equal(w.sentBody.messages.at(-1).content, '??');
  complete();
  await followUp;
  assert.equal(w.document.querySelector('main').textContent, 'First chunk');

  const failed = w.runAsk('low', 'Explain this');
  w.respond(new Response('{"error":"Try again"}', { status: 503 }));
  await failed;
  assert.equal(timeouts.size, 0);
  const retried = w.retryAsk();
  assert.equal(indicator().textContent, 'I got your request');
  complete();
  await retried;
  assert.equal(timeouts.size, 0);
});

test('standalone Ask keeps sources in details, stops active work and ignores late events from a previous account', async t => {
  const w = harness(t);
  w.TextDecoder = TextDecoder;
  w.eval(`
    const state = { identityEpoch: 0, currentUser: { id: 'first' }, askChatId: 'chat', askMessages: [] };
    const stoppedAskRunKeys = new Set(), freshAskResponses = new Set();
    let activeAskPollController, activeAskReconnectController, currentAskAbortController,
      activeAskReader, activeAskTypewriter, activeAskRunMeta;
    function getConversationState() { return { messages: state.askMessages }; }
    function clearAskWaitStages() {}
    function render() {}
    function scrollToLatestAskTurn() {}
    async function loadSavedChats() {}
    function rememberSavedAskChat(chat) { window.saved = chat.id; }
    function shouldShowAskSearchVerifyButton() { return false; }
    function updateActiveAskMessageContent(message) {
      document.querySelector('.ask-message-content').textContent = message.content;
    }
    function createAskMessageActions(message) { return buildAskResponseMoreMenu(message, 0, true); }
    ${section('function stopAskRunPolling(', 'function detachActiveAskUiObserver(')}
    ${section('function abortAskMessage(', 'async function api(')}
    ${section('function isIdentityStale(', 'function connectToResearchJobStream(')}
    ${section('async function consumeAskEventStream(', 'async function submitAskMessage(')}
    ${section('async function connectToActiveAskRunStream(', 'async function pollActiveAskRun(')}
    ${section('function finalizeStreamingAskMessageDom(', 'function restoreMobileAskScroll(')}
    window.run = () => connectToActiveAskRunStream('chat', { runId: 'run' }, 0, 'first');
    window.stop = () => abortAskMessage('ask');
    window.switchAccount = () => { state.identityEpoch++; state.currentUser = { id: 'second' }; };
    window.finish = message => finalizeStreamingAskMessageDom(message, 0);
    window.chatState = state;
  `);
  const message = { role: 'assistant', content: 'Safe answer', groundingMetadata: {
    groundingChunks: [{ web: { uri: 'https://example.com/source', title: 'Source' } }],
  } };
  const frame = id => ({ value: new TextEncoder().encode(`data: ${JSON.stringify({
    done: true, chat: { id, messages: [message] },
  })}\n\n`), done: false });
  const response = read => ({
    ok: true, headers: { get: () => 'text/event-stream' },
    body: { getReader: () => ({ read, cancel: async () => {}, releaseLock() {} }) },
  });
  w.fetch = async () => response(async () => frame('chat'));
  await w.run();
  assert.equal(w.saved, 'chat');
  const row = w.document.createElement('article');
  row.className = 'ask-message is-streaming';
  const content = w.document.createElement('div');
  content.className = 'ask-message-content';
  row.append(content);
  w.document.body.append(row);
  assert.equal(w.finish(w.chatState.askMessages[0]), true);
  assert.match(content.textContent, /Safe answer/);
  assert.equal(row.querySelector('.ask-grounding-chip, .ask-grounding-container'), null);
  row.querySelector('.ask-sources-btn').click();
  assert.equal(w.document.querySelector('.ask-source-card').href, 'https://example.com/source');

  const request = Promise.withResolvers();
  w.fetch = (_url, options) => new Promise((_resolve, reject) => {
    const { signal } = options;
    request.resolve(signal);
    signal.addEventListener('abort', () => reject(Object.assign(new Error('Stopped'), { name: 'AbortError' })), { once: true });
  });
  const pending = w.run();
  const signal = await request.promise;
  assert.equal(signal.aborted, false);
  w.stop();
  assert.equal(signal.aborted, true);
  await pending;

  w.saved = null;
  w.document.body.replaceChildren();
  w.chatState.askMessages = [];
  const deferred = Promise.withResolvers();
  w.fetch = async () => response(() => deferred.promise);
  const stale = w.run();
  await new Promise(resolve => setImmediate(resolve));
  w.switchAccount();
  deferred.resolve(frame('previous-chat'));
  await stale;
  assert.equal(w.saved, null);
  assert.equal(w.chatState.askMessages.length, 0);
  assert.doesNotMatch(w.document.body.textContent, /Safe answer/);
});

const identityCheck = section('function isIdentityStale(', 'function connectToResearchJobStream(');
for (const changed of [false, true]) {
  test(`Research Stop aborts both streams and reloads only the same account (changed=${changed})`, async () => {
    const state = { identityEpoch: 3, currentUser: { id: "a" } };
    const ask = new AbortController(), research = new AbortController();
    const activeResearchStreams = new Map([["job", research]]);
    const message = { jobId: "job", status: "running" }, conversation = { loading: true };
    const requests = [];
    let reloads = 0;
    const stop = vm.runInNewContext(identityCheck + section("async function cancelResearchJob(", "function abortAskMessage(") + "cancelResearchJob", {
      state, currentAskAbortController: ask, activeResearchStreams, t: key => key, render() {},
      findConversationForResearchMessage: () => conversation, loadSavedChats() { reloads++; },
      fetch: async (url, options) => { requests.push([url, options.method]); if (changed) state.currentUser.id = "b"; },
    });
    await stop(message, "research");
    assert.ok(ask.signal.aborted && research.signal.aborted);
    assert.equal(activeResearchStreams.size, 0);
    assert.equal(message.status, "cancelled");
    assert.equal(conversation.loading, false);
    assert.deepEqual(requests, [["/api/ask/research/jobs/job/cancel", "POST"]]);
    assert.equal(reloads, changed ? 0 : 1);
  });
}

test("Ask 401 dispatches auth-required only for a current session and preserves the guest notice", async () => {
  const submit = section("async function submitAskMessage(", "const contentType = response.headers.get");
  const block = submit.slice(submit.lastIndexOf("if (!response.ok)"));
  for (const scenario of ["current", "guest", "stale", "abort", "unrelated"]) {
    const expectedUserId = scenario === "guest" ? null : "account";
    const assistantMsg = { content: "" }, events = [], controller = new AbortController();
    const state = { identityEpoch: 1, currentUser: expectedUserId && { id: expectedUserId }, askMessages: [assistantMsg] };
    const response = { ok: false, status: 401, async json() {
      if (scenario === "stale") state.identityEpoch++;
      if (scenario === "abort") controller.abort();
      return { code: scenario === "unrelated" ? "OTHER" : "AUTH_REQUIRED", reply: "guest restriction" };
    } };
    const result = vm.runInNewContext(identityCheck + `(async () => { ${block} })()`, {
      epoch: 1, state, expectedUserId, assistantMsg, controller, response, CustomEvent,
      window: { dispatchEvent: event => events.push(event.type) },
      openGuestRestrictionModal: text => events.push(text), render() {},
    });
    if (scenario === "unrelated") await assert.rejects(result);
    else await result;
    assert.deepEqual(events, scenario === "current" ? ["helmer:auth-required"] : scenario === "guest" ? ["guest restriction"] : []);
    if (scenario === "guest") assert.equal(state.askMessages.length, 0);
  }
});
