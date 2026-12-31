import { t as translate, TRANSLATIONS } from "../public/i18n.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const source = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const recovery = source.slice(source.indexOf('function buildObserverLockName('), source.indexOf('let backgroundJobsResume ='));
const resume = source.slice(source.indexOf('let backgroundJobsResume ='), source.indexOf('function openBackgroundJob('));
const assessment = source.slice(source.indexOf('async function startAssessment('), source.indexOf('function renderClarification('));
const generation = source.slice(source.indexOf('async function startGeneration('), source.indexOf('function calcReadingTime('));

function harness(parts, beforeRead = (_context, _index) => {}, statuses = []) {
  const state = { identityEpoch: 1, currentUser: { id: 'a' }, clientSaveId: 'stable-generation-key', brief: 'Launch', answers: [], assumptions: [], questions: [] };
  const errors = [], requests = [], statusChecks = [];
  let index = 0;
  const context = {
    TRANSLATIONS, state, errors, AbortController, AbortSignal, TextDecoder, currentAbortController: null, backgroundJobs: [],
    activeBuildGenerations: new Map(), buildRecoveryControllers: new Map(),
    clearError() {}, render() {}, showToast() {}, trackEvent() {},
    setStatus(status) { state.status = status; },
    setError(error) { errors.push(error); },
    isIdentityStale: (epoch, id) => epoch !== state.identityEpoch || id !== state.currentUser?.id,
    isAutoSaveStrategiesEnabled: () => false, isModelImprovementActive: () => false, t: (key, params) => translate(key, params, "en"), getLanguage: () => 'en',
    /** @returns {Promise<{ok: boolean, headers?: Headers, status?: number, body?: object, json?: () => Promise<object>}>} */
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, headers: new Headers({ 'content-type': 'text/event-stream' }), body: { getReader: () => ({
        async read() {
          beforeRead(context, index);
          return index < parts.length ? { value: parts[index++], done: false } : { done: true };
        },
      }) } };
    },
    setTimeout: callback => callback(),
    clearTimeout() {},
    api: async (url, options) => {
      assert.equal(url, '/api/strategy/generation-status');
      assert.equal(options.method, undefined);
      assert.equal(options.headers['Idempotency-Key'], state.clientSaveId);
      statusChecks.push(url);
      const status = statuses.shift();
      if (status instanceof Error) throw status;
      return status || { status: 'unknown' };
    },
  };
  vm.createContext(context);
  vm.runInContext(source.match(/^const BUILD_ASTRA_MODE = .*;$/m)[0] + "\n" + recovery + "\n" + generation, context);
  return { context, state, errors, requests, statusChecks, run: () => context.startGeneration() };
}

test('Build stream: clean EOF without a final result reports interruption without another generation', async () => {
  const h = harness([Buffer.from(': keepalive\n\ndata: {"chunk":"partial"}\n\n')]);
  await h.run();
  assert.equal(h.errors[0].code, 'BUILD_STREAM_INCOMPLETE');
  assert.match(h.errors[0].message, /connection ended/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.state.strategy, undefined);
  assert.equal(h.state.clientSaveId, 'stable-generation-key');
});

test('Build stream: a reconnect recovers the same execution with status reads only', async () => {
  const h = harness([], undefined, [{ status: 'running' }, { status: 'completed', strategy: { title: 'Recovered' } }]);
  await h.run();
  assert.equal(h.errors.length, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.statusChecks.length, 2);
  assert.equal(h.state.strategy.title, 'Recovered');
});

test('Build stream: status throttling and network errors do not fail a running build', async () => {
  const rateLimited = Object.assign(new Error('Status throttled'), { status: 429, code: 'RATE_LIMITED', retryAfterMs: 1000 });
  const h = harness([], undefined, [
    { status: 'running' }, rateLimited, new TypeError('Offline'),
    { status: 'completed', strategy: { title: 'Recovered' } },
  ]);
  await h.run();
  assert.equal(h.errors.length, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.statusChecks.length, 4);
  assert.equal(h.state.strategy.title, 'Recovered');
});

test('Build stream: a detached backend failure retains its code after the stream closes', async () => {
  const h = harness([], undefined, [
    { status: 'running' },
    { status: 'failed', failure: { code: 'AI_INVALID_OUTPUT', status: 502, error: 'Invalid strategy' } },
  ]);
  await h.run();
  assert.equal(h.errors[0].code, 'AI_INVALID_OUTPUT');
  assert.equal(h.errors[0].message, TRANSLATIONS.en.ui.buildRecovery.AI_INVALID_OUTPUT);
  assert.equal(h.errors[0].status, 502);
  assert.equal(h.requests.length, 1);
});

test('Build stream: completing a reopened local job updates the foreground instead of leaving it loading', async () => {
  const h = harness([Buffer.from('data: {"done":true,"strategy":{"title":"Reopened"}}\n\n')], (c, index) => {
    if (index === 0) c.backgroundJobs.push({ id: 'job', idempotencyKey: c.state.clientSaveId, status: 'generating' });
  });
  h.context.removeBackgroundJob = id => {
    h.context.backgroundJobs = h.context.backgroundJobs.filter(job => job.id !== id);
  };
  await h.run();
  assert.equal(h.state.strategy.title, 'Reopened');
  assert.equal(h.state.status, 'ready');
  assert.deepEqual(h.context.backgroundJobs, []);
});

test('Build recovery coalesces discovery triggers and skips jobs with a local SSE subscriber', async () => {
  const h = harness([]);
  /** @type {(value?: unknown) => void} */
  let finishDiscovery;
  let reads = 0;
  let statusReads = 0;
  let archiveLoads = 0;
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = new EventTarget();
  const owner = h.state.currentUser.id;
  const controller = new AbortController();
  h.context.activeBuildGenerations.set('local-stream-key', controller);
  Object.assign(h.state, { savedStrategies: [], savedStrategiesLoaded: true, view: 'home' });
  Object.assign(h.context, {
    document, window, crypto, backgroundResumeAbortControllers: new Set(), dismissedBuildFailures: new Set(),
    currentOwnerId: () => owner, loadBackgroundJobs: () => h.context.backgroundJobs,
    isExpiredGroundedBackgroundJob: () => false, renderRecentList() {},
    async loadSavedStrategies() { archiveLoads++; },
    async api(url, options) {
      if (url.endsWith('/jobs/active')) {
        reads++;
        return new Promise(resolve => { finishDiscovery = resolve; });
      }
      statusReads++;
      assert.equal(options.headers['Idempotency-Key'], 'server-only-key');
      return { status: 'completed', strategy: { title: 'Recovered off-screen' } };
    },
  });
  vm.runInContext(resume, h.context);
  const pending = h.context.resumeBackgroundJobs();
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('online'));
  assert.equal(h.context.resumeBackgroundJobs(), pending);
  finishDiscovery({ jobs: [
    { idempotencyKey: 'local-stream-key', status: 'running' },
    { idempotencyKey: 'server-only-key', status: 'running', autoSave: false },
    { idempotencyKey: 'saved-one-key', status: 'completed', savedId: 'first' },
    { idempotencyKey: 'saved-two-key', status: 'completed', savedId: 'second' },
  ] });
  await pending;
  assert.equal(reads, 1);
  assert.equal(statusReads, 1);
  assert.equal(archiveLoads, 1);
  assert.equal(h.context.backgroundJobs.length, 1);
  assert.equal(h.context.backgroundJobs[0].strategy.title, 'Recovered off-screen');
  assert.equal(controller.signal.aborted, false);
});

test('Build recovery in another tab waits for the existing stream observer', async () => {
  const otherTab = harness([], undefined, [{ status: 'completed', strategy: { title: 'Cross-tab result' } }]);
  const controller = new AbortController();
  const streamTab = harness([]);
  let streamLock;
  const locks = {
    async request(name, { ifAvailable }, observe) {
      assert.equal(name, 'helmer:build-observer:a:stable-generation-key');
      if (ifAvailable) return streamLock = observe({ name });
      await streamLock;
      return observe({ name });
    },
  };
  streamTab.context.navigator = otherTab.context.navigator = { locks };
  const release = streamTab.context.holdBuildStreamObservation(streamTab.state.clientSaveId, controller.signal, 'a');
  const recovered = otherTab.context.waitForBuildGeneration(otherTab.state.clientSaveId, controller.signal, 1, 'a');
  await Promise.resolve();
  assert.equal(otherTab.statusChecks.length, 0);
  release();
  assert.equal((await recovered).strategy.title, 'Cross-tab result');
  assert.equal(otherTab.statusChecks.length, 1);
});

test('Build opened from the archive leaves the spinner after the observation deadline and retains the job to resume', async () => {
  const h = harness([]);
  const owner = h.state.currentUser.id;
  const job = { id: 'job', ownerId: owner, idempotencyKey: h.state.clientSaveId, status: 'generating' };
  Object.assign(h.state, { savedStrategies: [], savedStrategiesLoaded: true, status: 'generating' });
  Object.assign(h.context, {
    document: new EventTarget(), window: new EventTarget(), backgroundJobs: [job],
    backgroundResumeAbortControllers: new Set(), dismissedBuildFailures: new Set(),
    currentOwnerId: () => owner, loadBackgroundJobs: () => h.context.backgroundJobs,
    isExpiredGroundedBackgroundJob: () => false, renderRecentList() {},
    api: async url => {
      if (url.endsWith('/jobs/active')) return { jobs: [] };
      throw Object.assign(new Error('Temporarily unavailable'), { status: 429, retryAfterMs: 700_000 });
    },
    setError(error, retry, status) { h.errors.push(error); assert.equal(typeof retry, 'function'); h.state.status = status; },
  });
  vm.runInContext(resume, h.context);
  await h.context.resumeBackgroundJobs();
  assert.equal(h.errors[0].code, 'BUILD_STATUS_UNAVAILABLE');
  assert.equal(h.state.status, 'draft');
  assert.equal(job.status, 'status-unavailable');
  assert.equal(h.requests.length, 0);
});

test('Build archive discards an older read that finishes after a newer read', async () => {
  const h = harness([]);
  const requests = [];
  Object.assign(h.context, {
    api: () => new Promise(resolve => requests.push(resolve)),
    document: { querySelector: () => null }, strategyCount: null, renderRecentList() {},
  });
  const loader = source.slice(source.indexOf('async function loadSavedStrategies('), source.indexOf('async function loadSavedChats('));
  vm.runInContext(loader, h.context);
  const older = h.context.loadSavedStrategies();
  const newer = h.context.loadSavedStrategies();
  requests[1]({ strategies: [{ id: 'new' }] });
  await newer;
  requests[0]({ strategies: [{ id: 'old' }] });
  await older;
  assert.equal(h.state.savedStrategies[0].id, 'new');
});

test('Build assessment cannot update or start generation for a replacement draft', async () => {
  const h = harness([]);
  /** @type {(value?: unknown) => void} */
  let respond;
  let generations = 0;
  Object.assign(h.state, { round: 0 });
  Object.assign(h.context, {
    hasAcceptedFirstQueryDisclaimer: () => true, cancelBuildEstimate() {}, updateBuildEstimate() {},
    isBuildBriefSufficientClient: () => false,
    startGeneration: () => generations++,
    api: () => new Promise(resolve => { respond = resolve; }),
  });
  vm.runInContext(assessment, h.context);
  const awaitingAssessment = h.context.startAssessment();
  Object.assign(h.state, { clientSaveId: 'replacement-draft', status: 'draft' });
  respond({ assessment: { status: 'ready', understanding: 'Stale assessment', assumptions: [] } });
  await awaitingAssessment;
  assert.equal(generations, 0);
  assert.equal(h.state.understanding, undefined);
  assert.equal(h.state.status, 'draft');
});

test('Build stream: fragmented UTF-8 terminal event without a trailing newline completes', async () => {
  const bytes = Buffer.from('data: ' + JSON.stringify({ done: true, strategy: { title: 'İnkişaf' }, savedId: 'saved-id' }));
  const split = bytes.indexOf(Buffer.from('İ')) + 1;
  const h = harness([bytes.subarray(0, split), bytes.subarray(split)]);
  await h.run();
  assert.equal(h.errors.length, 0);
  assert.equal(h.state.strategy.title, 'İnkişaf');
  assert.equal(h.state.status, 'ready');
});

test('Build stream: identity change or cancellation at EOF cannot publish data or an error', async () => {
  for (const cancel of [c => { c.state.identityEpoch++; }, c => c.currentAbortController.abort()]) {
    const h = harness([Buffer.from('data: {"done":true,"strategy":{"title":"Private"}}')], (c, index) => { if (index === 1) cancel(c); });
    await h.run();
    assert.equal(h.errors.length, 0);
    assert.equal(h.state.strategy, undefined);
  }
});

test('Build stream: explicit policy failure remains terminal and keeps its code', async () => {
  const h = harness([Buffer.from('data: {"error":"Request blocked","code":"EXECUTION_BUSY","status":429}\n\n')]);
  await h.run();
  assert.equal(h.errors[0].code, 'EXECUTION_BUSY');
  assert.equal(h.errors[0].status, 429);
  assert.equal(h.state.strategy, undefined);
});

for (const [lang, title, objective, content] of [
  ["az", "Başlıq", "Məqsəd", "Məzmun"],
  ["en", "Title", "Objective", "Content"],
  ["tr", "Başlık", "Amaç", "İçerik"],
  ["es", "Título", "Objetivo", "Contenido"],
  ["ru", "Заголовок", "Цель", "Содержание"],
]) test(`Build refinement (${lang}) opens localized scopes and submits the selected field`, () => {
  const dom = new JSDOM('<main></main>', { runScripts: 'outside-only' });
  try {
    const { window } = dom;
    const requests = [];
    const element = (tag, className, text) => {
      const node = window.document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    Object.assign(window, {
      state: { currentUser: { id: 'synthetic' }, strategy: { sections: [{ id: "plan", title: "Plan" }] }, refinementOpen: false },
      t: (key, params) => translate(key, params, lang), getLanguage: () => lang,
      element,
      button: (label, className, click) => {
        const node = element('button', className, label);
        if (click) node.addEventListener('click', click);
        return node;
      },
      buildExportMenu: () => element('div'),
      requestAnimationFrame: () => {},
      requestRefinement: (...args) => requests.push(args),
    });
    const panelSource = source.slice(source.indexOf('function buildRefinementPanel()'), source.indexOf('function startRefinementPlaceholderTyping('));
    window.eval(`${panelSource}\ndocument.querySelector('main').append(buildRefinementPanel());`);
    const panel = window.document.querySelector('.refinement-dock');
    assert.equal(panel.querySelector('select'), null);
    panel.querySelector('.dock-refine-toggle').click();
    const scope = panel.querySelector('.refinement-popover select');
    assert.ok(scope);
    const input = panel.querySelector('textarea');
    const submit = panel.querySelector('button[type="submit"]');
    input.value = 'Set the title to New title';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(submit.disabled, true);
    const labels = Array.from(scope.options, option => option.textContent);
    assert.ok(labels.includes(objective));
    assert.ok(labels.includes(content));
    scope.value = Array.from(scope.options).find(option => option.textContent === title).value;
    scope.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(submit.disabled, false);
    submit.click();
    assert.deepEqual(JSON.parse(JSON.stringify(requests[0][4])), { mode: 'fields', fields: [{ field: 'title' }] });
  } finally {
    dom.window.close();
  }
});

test('Build stream: non-JSON HTTP 504 from Cloudflare/proxy is classified as PROXY_GATEWAY_TIMEOUT (not AI_TIMEOUT) and recovers running server job', async () => {
  // 1. Proxy 504 (HTML body, no backend code) with server status=unknown -> PROXY_GATEWAY_TIMEOUT, NOT "Strategy generation timed out."
  const hUnknown = harness([], undefined, [{ status: 'unknown' }, { status: 'unknown' }, { status: 'unknown' }]);
  hUnknown.context.fetch = async (url, options) => {
    hUnknown.requests.push({ url, options });
    return {
      ok: false,
      status: 504,
      headers: new Headers({ 'content-type': 'text/html' }),
      json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
    };
  };
  await hUnknown.run();
  assert.equal(hUnknown.errors.length, 1);
  assert.equal(hUnknown.errors[0].code, 'PROXY_GATEWAY_TIMEOUT');
  assert.notEqual(hUnknown.errors[0].message, 'Strategy generation timed out. Please try again.');
  assert.match(hUnknown.errors[0].message, /network gateway timed out/i);

  // 2. Proxy 504 while server build is still running -> polls generation-status and recovers completed strategy
  const hRecover = harness([], undefined, [
    { status: 'running' },
    { status: 'completed', strategy: { title: 'Survived Proxy 504' } },
  ]);
  hRecover.context.fetch = async (url, options) => {
    hRecover.requests.push({ url, options });
    return {
      ok: false,
      status: 504,
      headers: new Headers({ 'content-type': 'text/html' }),
      json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
    };
  };
  await hRecover.run();
  assert.equal(hRecover.errors.length, 0);
  assert.equal(hRecover.state.strategy.title, 'Survived Proxy 504');
  assert.equal(hRecover.statusChecks.length, 2);

  // 3. Genuine backend JSON 504 with code=AI_TIMEOUT remains AI_TIMEOUT (does not poll as proxy error)
  const hBackendTimeout = harness([], undefined, []);
  hBackendTimeout.context.fetch = async (url, options) => {
    hBackendTimeout.requests.push({ url, options });
    return {
      ok: false,
      status: 504,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ code: 'AI_TIMEOUT', error: 'Strategy generation timed out. Please try again.' }),
    };
  };
  await hBackendTimeout.run();
  assert.equal(hBackendTimeout.errors.length, 1);
  assert.equal(hBackendTimeout.errors[0].code, 'AI_TIMEOUT');
  assert.equal(hBackendTimeout.statusChecks.length, 0);
});

test('Build UI stale state: starting a new Build dismisses previous failed background job and reload does not resurrect it', async () => {
  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const staleHelpers = source.slice(
    source.indexOf('const dismissedBuildFailures = new Set();'),
    source.indexOf('let currentAskAbortController = null;')
  );

  // Phase 1: User has a stale failed background job from an earlier timeout, then starts a new Build
  const h1 = harness([Buffer.from('data: {"done":true,"strategy":{"title":"Fresh Build"}}\n\n')]);
  h1.state.clientSaveId = 'new-build-key-002';
  Object.assign(h1.context, {
    localStorage,
    currentOwnerId: () => h1.state.currentUser.id,
  });
  vm.runInContext(staleHelpers, h1.context);
  h1.context.backgroundJobs.push({
    id: 'bg-old-1',
    ownerId: 'a',
    idempotencyKey: 'old-timeout-key-001',
    status: 'error',
    error: 'Strategy generation timed out. Please try again.',
  });

  await h1.run();
  assert.equal(h1.state.strategy.title, 'Fresh Build');
  assert.equal(h1.context.backgroundJobs.length, 0, 'Stale failed background job must be cleared when a new Build starts');

  // Phase 2: Simulate page reload (fresh in-memory Set, same localStorage); /api/strategy/jobs/active still returns old failed job
  const h2 = harness([]);
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = new EventTarget();
  Object.assign(h2.state, { savedStrategies: [], savedStrategiesLoaded: true, view: 'home' });
  Object.assign(h2.context, {
    localStorage, document, window, crypto,
    backgroundResumeAbortControllers: new Set(),
    currentOwnerId: () => h2.state.currentUser.id,
    loadBackgroundJobs: () => h2.context.backgroundJobs,
    isExpiredGroundedBackgroundJob: () => false,
    renderRecentList() {},
    renderStrategyList() {},
    loadSavedStrategies: async () => {},
    api: async (url) => {
      if (url === '/api/strategy/jobs/active') {
        return {
          jobs: [{
            idempotencyKey: 'old-timeout-key-001',
            status: 'failed',
            title: 'Old timed-out build',
            failure: { code: 'AI_TIMEOUT', status: 504, error: 'Strategy generation timed out. Please try again.' },
          }],
        };
      }
      return { status: 'unknown' };
    },
  });
  vm.runInContext(`${staleHelpers}\n${resume}`, h2.context);
  await h2.context.resumeBackgroundJobs();
  assert.equal(
    h2.context.backgroundJobs.length,
    0,
    'Previously dismissed/superseded failed background job must not resurrect after page reload'
  );
});

for (const language of ['az', 'en', 'tr', 'es', 'ru']) {
  test('Localized recovery retains the status and excludes untrusted error details: ' + language, () => {
    const context = { TRANSLATIONS, getLanguage: () => language };
    vm.runInNewContext(recovery, context);
    for (const code of ['AI_TIMEOUT', 'EXECUTION_TIMEOUT', 'BUILD_ALREADY_RUNNING', 'AI_MAX_TOKENS', 'constructor', 'UNKNOWN']) {
      const error = context.buildRecoveryError({ failure: { code, status: 503, error: 'private internal details' } });
      assert.equal(error.status, 503);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /private internal details|undefined/);
      const key = code === 'EXECUTION_TIMEOUT' ? 'AI_TIMEOUT' : ['constructor', 'UNKNOWN'].includes(code) ? 'failed' : code;
      assert.equal(error.message, TRANSLATIONS[language].ui.buildRecovery[key]);
    }
  });
}

test('grounded background jobs expire at the earliest timestamp across milliseconds and ISO strings', () => {
  const now = Date.UTC(2026, 11, 14);
  const cutoff = now - 730 * 86400000;
  const code = source.slice(source.indexOf('const MAX_GROUNDED_JOB_RETENTION_MS'), source.indexOf('let backgroundJobs ='));
  const expired = vm.runInNewContext(code + '\nisExpiredGroundedBackgroundJob');
  const grounded = { searchGrounded: true, completedAt: new Date(now).toISOString() };
  assert.equal(expired({ ...grounded, strategy: { orchestration: { firstGroundedAt: cutoff } } }, now), true);
  assert.equal(expired({ ...grounded, startedAt: cutoff + 1 }, now), false);
  assert.equal(expired({ ...grounded, startedAt: new Date(cutoff).toISOString(), completedAt: now }, now), true);
  assert.equal(expired({ searchGrounded: true, startedAt: NaN, updatedAt: 'invalid' }, now), true);
  assert.equal(expired({ startedAt: cutoff }, now), false);
});

const refinement = source.slice(source.indexOf('async function requestRefinement('), source.indexOf('async function saveStrategy('));

function refinementHarness(respond) {
  const h = harness([]);
  const toasts = [], posts = [], retries = [];
  const saved = { id: 'saved-1', strategy: { title: 'Refined' }, updatedAt: '2026-12-31T10:00:00.000Z', versions: [{ versionNumber: 1 }, { versionNumber: 2 }] };
  Object.assign(h.state, { savedId: 'saved-1', strategy: { title: 'Original' }, versions: [{ versionNumber: 1 }], savedStrategies: [], savedStrategiesLoaded: true, view: 'workspace' });
  Object.assign(h.context, {
    crypto, window: new EventTarget(), document: new EventTarget(),
    getSplitBuildId: () => 'saved-1', showToast: (message, tone) => toasts.push([message, tone]),
    setError(error, retry) { h.errors.push(error); retries.push(retry); },
    backgroundResumeAbortControllers: new Set(), dismissedBuildFailures: new Set(),
    isBuildFailureDismissed: key => h.context.dismissedBuildFailures.has(key),
    dismissBuildFailure: key => h.context.dismissedBuildFailures.add(key),
    currentOwnerId: () => 'a', loadBackgroundJobs: () => [], isExpiredGroundedBackgroundJob: () => false, renderRecentList() {},
    async loadSavedStrategies() {},
    async api(url, options = {}) {
      if (url.endsWith('/refine')) posts.push(options.headers['Idempotency-Key']);
      return respond(url, { saved, options });
    },
  });
  vm.runInContext(refinement + '\n' + resume, h.context);
  return { ...h, toasts, posts, retries, saved };
}

test('Refinement: a dropped connection waits for the worker and shows the saved version', async () => {
  let reads = 0;
  const h = refinementHarness((url, { saved }) => {
    if (url.endsWith('/refine')) throw Object.assign(new Error('Gateway timeout'), { status: 524 });
    return ++reads === 1 ? { status: 'running' } : { status: 'completed', strategy: saved.strategy, savedStrategy: saved };
  });
  await h.context.requestRefinement('custom', 'Sharpen it');
  assert.equal(h.errors.length, 0);
  assert.equal(h.posts.length, 1);
  assert.equal(h.state.strategy.title, 'Refined');
  assert.equal(h.state.versions.length, 2);
});

test('Refinement: retry uses a new key after a final server error and the same key when the outcome is unknown', async () => {
  let error = Object.assign(new Error('Timed out'), { status: 504, code: 'AI_TIMEOUT' });
  const h = refinementHarness(url => {
    if (url.endsWith('/refine')) throw error;
    return { status: 'unknown' };
  });
  await h.context.requestRefinement('custom', 'Sharpen it');
  await h.retries[0]();
  assert.notEqual(h.posts[1], h.posts[0]);
  error = new Error('Offline');
  await h.retries[1]();
  await h.retries[2]();
  assert.equal(h.posts[3], h.posts[2]);
});

test('Refinement: returning to the app applies a finished background version and reports a failure once', async () => {
  const h = refinementHarness((url, { saved, options }) => {
    if (url.endsWith('/jobs/active')) return { jobs: [
      { idempotencyKey: 'refine-running-key', operation: 'refine', status: 'running', background: true },
      { idempotencyKey: 'refine-failed-key-1', operation: 'refine', status: 'failed', failure: { code: 'AI_TIMEOUT', status: 504 } },
    ] };
    assert.equal(options.headers['Idempotency-Key'], 'refine-running-key');
    return { status: 'completed', strategy: saved.strategy, savedStrategy: saved };
  });
  await h.context.resumeBackgroundJobs();
  await new Promise(setImmediate);
  assert.equal(h.state.strategy.title, 'Refined');
  assert.equal(h.context.backgroundJobs.length, 0);
  assert.deepEqual(h.toasts, [
    [TRANSLATIONS.en.ui.buildRecovery.AI_TIMEOUT, 'error'],
    [TRANSLATIONS.en.ui.newStrategyVersionIsReady, undefined],
  ]);
  await h.context.resumeBackgroundJobs();
  await new Promise(setImmediate);
  assert.equal(h.toasts.filter(([, tone]) => tone === 'error').length, 1);
});
