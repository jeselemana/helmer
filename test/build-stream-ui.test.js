import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const source = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const recovery = source.slice(source.indexOf('async function waitForBuildGeneration('), source.indexOf('async function resumeBackgroundJobs('));
const generation = source.slice(source.indexOf('async function startGeneration('), source.indexOf('function calcReadingTime('));

function harness(parts, beforeRead = () => {}, statuses = []) {
  const state = { identityEpoch: 1, currentUser: { id: 'a' }, clientSaveId: 'stable-generation-key', brief: 'Launch', answers: [], assumptions: [], questions: [] };
  const errors = [], requests = [], statusChecks = [];
  let index = 0;
  const context = {
    state, errors, AbortController, TextDecoder, currentAbortController: null, backgroundJobs: [],
    clearError() {}, render() {}, showToast() {}, trackEvent() {},
    setStatus(status) { state.status = status; },
    setError(error) { errors.push(error); },
    isIdentityStale: (epoch, id) => epoch !== state.identityEpoch || id !== state.currentUser?.id,
    isAutoSaveStrategiesEnabled: () => false, isModelImprovementActive: () => false, getLanguage: () => 'en',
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
    api: async (url, options) => {
      assert.equal(url, '/api/strategy/generation-status');
      assert.equal(options.method, undefined);
      assert.equal(options.headers['Idempotency-Key'], state.clientSaveId);
      statusChecks.push(url);
      return statuses.shift() || { status: 'unknown' };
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

test('Build refinement: opening the dock exposes the scope picker and submits the selected scope', () => {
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
      state: { currentUser: { id: 'synthetic' }, strategy: { sections: [] }, refinementOpen: false },
      getLanguage: () => 'en',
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
    scope.value = Array.from(scope.options).find(option => option.textContent === 'Title').value;
    scope.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(submit.disabled, false);
    submit.click();
    assert.deepEqual(JSON.parse(JSON.stringify(requests[0][4])), { mode: 'fields', fields: [{ field: 'title' }] });
  } finally {
    dom.window.close();
  }
});
