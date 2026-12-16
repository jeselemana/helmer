import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { t as translate } from '../public/i18n.js';
import { preparationEstimateForRoute, BuildEstimateRequestSchema, buildRoutingInput } from '../src/services/ai/build-estimate.js';
const source = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('let buildEstimateTimer ='), source.indexOf('function renderIntake('));
const modelLogoHelpers = source.slice(source.indexOf('function createModelProviderLogo('), source.indexOf('function createAskModelSelector('));
const selectorSource = source.slice(source.indexOf('function createBuildModelSelector('), source.indexOf('function openMobileModelSheet('));
const mobileEffortLabels = source.slice(source.indexOf('const MOBILE_EFFORT_LABELS ='), source.indexOf('function createMobileEffortTrigger('));
function harness(t) {
  const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', url: 'https://helmer.local' });
  t.after(() => dom.window.close());
  dom.window.t = key => translate(key, {}, 'az');
  dom.window.eval(`
    ${source.match(/^const BUILD_ASTRA_MODE = .*;$/m)[0]}
    ${source.match(/^const NEON_MANUAL_SELECTION_ENABLED = .*;$/m)[0]}
    const state = {buildFasterThinkingLevel:'medium',brief:'Prepare a secure technical strategy',mode:'build',status:'draft',currentUser:{id:'a'}};
    function element(tag, cls, text) { const n=document.createElement(tag);n.className=cls;if(text!==undefined)n.textContent=text;return n; }
    function getLanguage() { return 'az'; }
    function render() {}
    window.timers=[]; window.setTimeout=fn=>{window.timers.push(fn);return window.timers.length;};window.clearTimeout=()=>{};
    window.requests=[];
    async function api(path,opts) { return new Promise(resolve=>window.requests.push({path,opts,resolve})); }
    ${helpers}
    ${mobileEffortLabels}
    ${modelLogoHelpers}
    ${selectorSource}
    window.h={state,createBuildEstimateCard,refreshBuildEstimateCards,updateBuildEstimate,scheduleBuildEstimate,cancelBuildEstimate,createBuildModelSelector};
  `);
  return dom.window;
}
test('range uses active model effort and adds calibrated conservative buffer minutes', () => {
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.2-sol',thinking_level:'Low'}), {minMinutes:1,maxMinutes:3,bufferMinutes:1});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.2-sol',thinking_level:'Medium'}), {minMinutes:2,maxMinutes:5,bufferMinutes:2});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.2-sol',thinking_level:'High'}), {minMinutes:3,maxMinutes:7,bufferMinutes:2});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.2-sol',thinking_level:'XHigh'}), {minMinutes:4,maxMinutes:10,bufferMinutes:3});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.3-astra',thinking_level:'Low'}), {minMinutes:1,maxMinutes:3,bufferMinutes:1});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.3-astra',thinking_level:'Medium'}), {minMinutes:2,maxMinutes:5,bufferMinutes:2});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.3-astra',thinking_level:'High',needs_search:true}), {minMinutes:4,maxMinutes:9,bufferMinutes:2});
  assert.equal(BuildEstimateRequestSchema.safeParse({brief:'Valid brief',model:'other'}).success,false);
  assert.equal(BuildEstimateRequestSchema.safeParse({brief:'Valid brief',buildMode:'faster',fasterThinkingLevel:'high'}).success,true);
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.1-terra',thinking_level:'low'}), {minMinutes:1,maxMinutes:3,bufferMinutes:1});
  assert.deepEqual(preparationEstimateForRoute({target_model:'gpt-6.1-terra',thinking_level:'medium',needs_search:true}), {minMinutes:3,maxMinutes:7,bufferMinutes:2});
  assert.equal(buildRoutingInput({brief:' A prompt '}),buildRoutingInput({brief:'A prompt',answers:[],assumptions:[]}));
});
test('card renders safe validated numeric data and never renders supplied markup', t => {
  const w=harness(t),h=w.h,card=h.createBuildEstimateCard();w.document.body.append(card);
  h.updateBuildEstimate({minMinutes:2,maxMinutes:5,bufferMinutes:2});
  assert.match(card.textContent,/Təxmini hazırlanma vaxtı:2–5 dəqiqə/);
  h.updateBuildEstimate({minMinutes:'<img src=x onerror=alert(1)>',maxMinutes:11,bufferMinutes:3});
  assert.equal(card.querySelector('img'),null);assert.match(card.textContent,/2–5/);
  h.state.brief='';h.refreshBuildEstimateCards();assert.equal(card.hidden,true);
});
test('typing debounce cancels stale requests and editing prevents obsolete estimates overwriting the card', async t => {
  const w=harness(t),h=w.h;w.document.body.append(h.createBuildEstimateCard());
  h.scheduleBuildEstimate();w.timers.at(-1)();assert.equal(w.requests.length,1);
  const old=w.requests[0];h.state.brief='An entirely different application';h.scheduleBuildEstimate();
  assert.equal(old.opts.signal.aborted,true);
  old.resolve({preparationEstimate:{minMinutes:2,maxMinutes:5,bufferMinutes:2}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state.buildPreparationEstimate,undefined);
  w.timers.at(-1)();w.requests[1].resolve({preparationEstimate:{minMinutes:1,maxMinutes:4,bufferMinutes:2}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state.buildPreparationEstimate.maxMinutes,4);
  h.scheduleBuildEstimate();assert.equal(w.requests.length,2);
});
test('Build picker sends the selected Astra effort and restores the existing Auto estimate', t => {
  const w = harness(t), h = w.h;
  h.state.buildModel = 'auto';
  const menu = h.createBuildModelSelector(false);
  w.document.body.append(menu);
  const options = menu.querySelectorAll('.ask-model-option');
  assert.equal(options.length, 3);
  const [autoBtn, astraBtn, neonBtn] = options;
  assert.equal(autoBtn.disabled, false);
  assert.equal(astraBtn.disabled, false);
  assert.equal(neonBtn.disabled, true);
  assert.equal(neonBtn.dataset.model, 'gemini-4-neon');
  assert.match(neonBtn.textContent, /Gemini 4 Neon/);
  assert.match(neonBtn.textContent, /Müvəqqəti əlçatan deyil/);
  assert.match(neonBtn.textContent, /Yeni/);
  assert.match(astraBtn.textContent, /GPT-6\.3 Astra/);
  assert.equal(menu.querySelector('.ask-model-name').textContent, 'Auto');
  assert.equal(autoBtn.classList.contains('is-active'), true);
  assert.equal(astraBtn.classList.contains('is-active'), false);
  assert.equal(neonBtn.classList.contains('is-active'), false);
  assert.equal(autoBtn.querySelector('.ask-model-check').hidden, false);
  assert.equal(astraBtn.querySelector('.ask-model-check').hidden, true);
  assert.equal(neonBtn.querySelector('.ask-model-check').hidden, true);
  assert.equal(menu.querySelector('.build-effort-control'), null);
  astraBtn.click();
  w.timers.at(-1)();
  assert.equal(JSON.parse(w.requests.at(-1).opts.body).buildMode, 'astra');
  assert.equal(JSON.parse(w.requests.at(-1).opts.body).fasterThinkingLevel, 'medium');
  const astraMenu = h.createBuildModelSelector(false);
  const [autoAfter, astraAfter] = astraMenu.querySelectorAll('.ask-model-option');
  assert.equal(autoAfter.classList.contains('is-active'), false);
  assert.equal(astraAfter.classList.contains('is-active'), true);
  assert.equal(autoAfter.querySelector('.ask-model-check').hidden, true);
  assert.equal(astraAfter.querySelector('.ask-model-check').hidden, false);
  assert.equal(astraMenu.querySelector('.build-effort-control select'), null);
  const segments = astraMenu.querySelectorAll('.build-effort-segment');
  assert.equal(segments.length, 3);
  assert.equal(segments[0].getAttribute('aria-checked'), 'true');
  segments[1].click();
  assert.equal(h.state.buildFasterThinkingLevel, 'high');
  assert.equal(segments[1].getAttribute('aria-checked'), 'true');
  assert.equal(segments[0].getAttribute('aria-checked'), 'false');

  const timerCount = w.timers.length;
  neonBtn.click();
  assert.equal(h.state.buildModel, 'astra');
  assert.equal(w.timers.length, timerCount);

  h.cancelBuildEstimate();
  h.state.buildModel = 'neon';
  h.scheduleBuildEstimate();
  w.timers.at(-1)();
  const neonBody = JSON.parse(w.requests.at(-1).opts.body);
  assert.equal(neonBody.buildMode, 'neon');
  assert.equal(neonBody.fasterThinkingLevel, undefined);
  const neonMenu = h.createBuildModelSelector(false);
  const [, , neonAfter] = neonMenu.querySelectorAll('.ask-model-option');
  assert.equal(neonMenu.querySelector('.ask-model-name').textContent, 'Gemini 4 Neon');
  assert.equal(neonAfter.classList.contains('is-active'), true);
  assert.equal(neonAfter.querySelector('.ask-model-check').hidden, false);
  assert.equal(neonMenu.querySelector('.build-effort-control'), null);
  const neonSearchInput = neonMenu.querySelector('.build-search-control input');
  assert.equal(neonSearchInput.checked, true);
  assert.equal(neonSearchInput.disabled, true);

  autoBtn.click();
  w.timers.at(-1)();
  const body = JSON.parse(w.requests.at(-1).opts.body);
  assert.equal(body.buildMode, undefined);
  assert.equal(body.fasterThinkingLevel, undefined);
});

test('Build UI flagship escalation banner renders via textContent only in Auto generating mode without leaking model names', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div></body></html>');
  const { document } = dom.window;
  const escalationSource = source.slice(
    source.indexOf('function syncBuildEscalationBanner('),
    source.indexOf('function renderLoading('),
  );
  const state = { status: 'idle', buildModel: 'auto', buildFlagshipEscalated: false };
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const fn = new Function(
    'document',
    'state',
    'element',
    't',
    `${escalationSource}\nreturn { syncBuildEscalationBanner, createBuildEscalationBanner };`,
  );
  const { syncBuildEscalationBanner, createBuildEscalationBanner } = fn(document, state, element, key => translate(key, {}, language));

  let language = 'az';
  const stage = document.getElementById('stage');
  const banner = createBuildEscalationBanner();
  stage.appendChild(banner);
  assert.equal(banner.hidden, true);
  assert.equal(banner.querySelector('.intelligence-escalation-text').textContent, '');

  // Auto generating + escalated -> visible with safe textContent
  state.status = 'generating';
  state.buildModel = 'auto';
  state.buildFlagshipEscalated = true;
  syncBuildEscalationBanner();
  assert.equal(banner.hidden, false);
  const labels = new Set();
  for (language of ['az', 'en', 'tr', 'es', 'ru']) {
    syncBuildEscalationBanner();
    const label = banner.querySelector('.intelligence-escalation-text').textContent;
    assert.equal(label, translate('ui.buildEscalation', {}, language));
    assert.doesNotMatch(label, /carbon|hydrogen|decision|gemini|ui\.buildEscalation/i);
    labels.add(label);
  }
  assert.equal(labels.size, 5);
  assert.doesNotMatch(banner.textContent, /carbon|hydrogen|decision|gemini/i);
  assert.equal(banner.querySelectorAll('script, img, a').length, 0);

  // Faster mode never shows flagship escalation banner
  state.buildModel = 'faster';
  syncBuildEscalationBanner();
  assert.equal(banner.hidden, true);
  assert.equal(banner.querySelector('.intelligence-escalation-text').textContent, '');

  // Non-generating states hide & clear banner
  state.buildModel = 'auto';
  state.status = 'complete';
  syncBuildEscalationBanner();
  assert.equal(banner.hidden, true);
});
