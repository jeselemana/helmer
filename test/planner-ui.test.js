import { LANGUAGES } from "../public/i18n.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { t as translate } from '../public/i18n.js';

const source = await fs.readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const renderer = source.slice(source.indexOf('function renderPlannerView()'), source.indexOf('/* ===== USAGE LIMITS'));
const loader = source.slice(source.indexOf('async function loadPlannerTasks()'), source.indexOf('function updatePlannerBadge()'));
const tick = () => new Promise(resolve => setImmediate(resolve));

// Isolated DOM fixtures; no HTTP, account data, or persistent storage is touched.
function setup(t, tasks = [], { user = { id: 'fixture-owner', fullName: 'Aylin Məmmədova' }, language = 'en', now = Date.now(), filter = 'active' } = {}) {
  const dom = new JSDOM('<main id="workspace"></main>', { runScripts: 'outside-only', url: 'http://localhost' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.LANGUAGES = LANGUAGES;
  w.Date.now = () => now;
  w.fixtureFilter = filter;
  w.fixtureTasks = tasks;
  w.fixtureUser = user;
  w.fixtureLanguage = language;
  w.translate = (key, params, lang) => translate(key, params, lang || language);
  w.eval(`
    const workspace = document.querySelector('#workspace');
    const state = { currentUser: window.fixtureUser, identityEpoch: 1, view: "planner", plannerTasks: window.fixtureTasks,
      plannerLoadSequence: 0, plannerLoadStatus: "idle", plannerTasksLoaded: false,
      plannerFilter: window.fixtureFilter, plannerTaskRevision: 0, plannerPendingTaskIds: new Set(), plannerCollapsedGroups: new Set(), plannerSelectedTaskIds: new Set() };
    function element(tag, cls = '', text) { const el = document.createElement(tag); el.className = cls; if (text !== undefined) el.textContent = text; return el; }
    function button(text, cls, handler) { const el = element('button', cls, text); el.type = 'button'; if (handler) el.addEventListener('click', handler); return el; }
    const getLanguage = () => window.fixtureLanguage, t = window.translate, getUrgentPlannerTasks = () => [];
    const renderArchivePlannerSwitch = () => element('div');
    const formatDate = date => date;
    const updatePlannerBadge = () => {}, showToast = () => {}, checkAndShowPlannerVisitNotification = () => {};
    const isIdentityStale = (epoch, userId) => epoch !== state.identityEpoch || userId !== state.currentUser?.id;
    window.requests = [];
    const authRequest = (path, options) => new Promise((resolve, reject) => window.requests.push({path, options, resolve, reject}));
    const executePlannerTask = task => { window.executed = task.id; };
    const generateExecutionRoadmapForTasks = tasks => { window.roadmap = tasks.map(task => task.id); };
    const prioritizePlannerTasksWithLuna = async () => {};
    ${source.slice(source.indexOf('function getUserFirstName()'), source.indexOf('function getHeroGreeting()'))}
    ${loader}
    ${renderer}
    window.planner = { state, render: renderPlannerView, load: loadPlannerTasks };
  `);
  w.planner.render();
  return { w, doc: w.document, state: w.planner.state };
}
const task = (id, options = {}) => ({ id, text: `Step ${id}`, groupLabel: 'Today', completed: false, ...options });

test('Planner isolates active priorities without duplicate cards and derives real progress', t => {
  const { doc } = setup(t, [task('focus', { isPriority: true }), task('normal'), task('done', { completed: true, priority: 'high' })], { filter: 'archive' });
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 3);
  assert.equal(doc.querySelectorAll('.planner-spotlight .planner-task-card').length, 1);
  assert.match(doc.querySelector('.planner-spotlight').textContent, /Step focus/);
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '33');
  assert.deepEqual([...doc.querySelectorAll('.planner-metric-value')].map(el => el.textContent), ['2', '1', '1']);
});

test('Planner omits Spotlight when no active priority exists and filters/searches without changing totals', t => {
  const { doc } = setup(t, [task('active'), task('done', { completed: true, isPriority: true })]);
  assert.equal(doc.querySelector('.planner-spotlight'), null);
  doc.querySelectorAll('.planner-filter-pill')[0].click();
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 1);
  const search = doc.querySelector('input[type=search]');
  search.value = 'no match';
  search.dispatchEvent(new doc.defaultView.Event('input'));
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 0);
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '50');
  assert.equal(doc.querySelector('.planner-filter-pill.is-active').getAttribute('aria-pressed'), 'true');
});

test('Planner cards safely render content and preserve Execute, keyboard selection, and bulk roadmap', t => {
  const { doc, w, state } = setup(t, [task('focus', { isPriority: true, text: '<img src=x onerror=alert(1)>', strategyTitle: '<b>Strategy</b>' }), task('done', { completed: true })], { filter: 'archive' });
  assert.equal(doc.querySelector('.planner-task-card img'), null);
  assert.equal(doc.querySelector('.planner-task-source b'), null);
  doc.querySelector('.planner-spotlight .planner-execute-btn').click();
  assert.equal(w.executed, 'focus');
  assert.equal(state.plannerSelectedTaskIds.size, 0);
  const card = doc.querySelector('.planner-spotlight .planner-task-card');
  card.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(state.plannerSelectedTaskIds.has('focus'), true);
  doc.querySelector('.planner-floating-roadmap-btn').click();
  assert.deepEqual(Array.from(w.roadmap), ['focus']);
  assert.equal(doc.querySelector('.is-done .planner-execute-btn').hidden, true);
});

test('Planner completion moves priority out of Spotlight and refreshes progress after persistence', async t => {
  const { doc, w } = setup(t, [task('focus', { priority: 'high' })]);
  doc.querySelector('input[type=checkbox]').click();
  assert.equal(JSON.parse(w.requests[0].options.body).completed, true);
  w.requests[0].resolve({ ok: true });
  await tick();
  assert.equal(doc.querySelector('.planner-spotlight'), null);
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '100');
});

test('Planner ignores completion responses from an obsolete identity', async t => {
  const { doc, w, state } = setup(t, [task('focus', { priority: 'high' })]);
  doc.querySelector('input[type=checkbox]').click();
  state.identityEpoch++;
  state.currentUser = { id: 'different-owner' };
  state.plannerTasks = [];
  doc.querySelector('#workspace').replaceChildren();
  w.requests[0].reject(new Error('late failure'));
  await tick();
  assert.equal(doc.querySelector('#workspace').childElementCount, 0);
  assert.equal(state.plannerTasks.length, 0);
});

test('Planner uses the localized headline and aligns capture, progress and filters on one axis', t => {
  for (const language of ['en', 'az']) {
    const { doc } = setup(t, [task('active')], { language });
    assert.equal(doc.querySelector('.planner-capture-title').textContent, translate('planner.heroTitle', {}, language));
    assert.equal(doc.querySelector('.planner-capture-context').textContent, translate('planner.heroSubtitle', {}, language));
    assert.equal(doc.querySelector('.planner-capture textarea').required, true);
    assert.equal(doc.querySelector('.planner-composer-input').placeholder, translate('planner.capturePlaceholder', {}, language));
    assert.equal(doc.querySelector('.planner-header-row').nextElementSibling.className, 'planner-capture');
    assert.equal(doc.querySelector('.planner-capture').nextElementSibling.className, 'planner-toolbar');
    assert.equal(doc.querySelector('.planner-composer-card').nextElementSibling.className, 'planner-overview');
    assert.equal(doc.querySelectorAll('.planner-overview').length, 1);
  }
});

test('Planner submits the chosen timeframe once, preserves edits during save, and updates real totals', async t => {
  const { w, doc } = setup(t);
  const input = doc.querySelector('.planner-composer-input');
  assert.equal(input.placeholder, 'Ask Helmer to add anything…');
  const form = doc.querySelector('.planner-composer-card');
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '0');
  input.value = 'A concrete next step';
  doc.querySelector('.planner-select-native').value = 'Next 7 Days';
  form.requestSubmit();
  form.requestSubmit();
  assert.equal(w.requests.length, 1);
  assert.equal(w.requests[0].path, '/api/planner');
  assert.equal(JSON.parse(w.requests[0].options.body).groupLabel, 'Next 7 Days');
  assert.equal(form.getAttribute('aria-busy'), 'true');
  input.value = 'Draft the next task';
  w.requests[0].resolve({ task: task('saved', { text: 'A concrete next step', groupLabel: 'Next 7 Days' }) });
  await tick();
  assert.equal(input.value, 'Draft the next task');
  assert.equal(form.hasAttribute('aria-busy'), false);
  assert.equal(doc.querySelector('.planner-progress-caption').textContent, '0 of 1 tasks completed');
  assert.equal(doc.querySelector('.planner-task-card.is-new .planner-task-text').textContent, 'A concrete next step');
});

test('Planner keeps the draft and announces a localized error when saving fails', async t => {
  const { doc, w } = setup(t, [], { language: 'az' });
  const input = doc.querySelector('.planner-composer-input');
  input.value = 'Müştəri görüşünü planlaşdır';
  doc.querySelector('.planner-composer-card').requestSubmit();
  w.requests[0].reject(new Error('Internal server message'));
  await tick();
  assert.equal(input.value, 'Müştəri görüşünü planlaşdır');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.querySelector('.planner-composer-status').textContent, translate('planner.saveTaskError', {}, 'az'));
  assert.equal(doc.querySelector('.planner-submit-btn').disabled, false);
});

test('Planner reopens tasks with a consistent persisted status and awaits results before changing progress', async t => {
  const { doc, w } = setup(t, [task('done', { completed: true, status: 'completed' })], { filter: 'archive' });
  const checkbox = doc.querySelector('input[type=checkbox]');
  checkbox.click();
  checkbox.click();
  assert.equal(w.requests.length, 1);
  assert.deepEqual(JSON.parse(w.requests[0].options.body), { completed: false, status: 'todo' });
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '100');
  w.requests[0].resolve({ task: task('done', { status: 'todo' }) });
  await tick();
  assert.equal(doc.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '0');
  assert.equal(doc.querySelector('.planner-task-status').textContent, 'Ready');
});

test('Planner can collapse General and select its active tasks without selecting completed tasks', t => {
  const { doc, state } = setup(t, [task('one', { groupLabel: 'General' }), task('two', { groupLabel: 'General' }), task('done', { completed: true })], { filter: 'archive' });
  const trigger = doc.querySelector('.is-collapsible-trigger');
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.querySelector('.planner-group-body').inert, true);
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  doc.querySelector('.planner-select-all-btn').click();
  assert.deepEqual([...state.plannerSelectedTaskIds], ['one', 'two']);
  assert.equal(doc.querySelector('.planner-floating-actions').inert, false);
  doc.querySelector('.planner-floating-clear-btn').click();
  assert.equal(state.plannerSelectedTaskIds.size, 0);
  assert.equal(doc.querySelector('.planner-floating-actions').inert, true);
});

test('Planner reports real loading and ignores a list snapshot that predates a task save', async t => {
  const { doc, w, state } = setup(t);
  const loading = w.planner.load();
  const list = doc.querySelector('.planner-tasks-container');
  assert.equal(list.getAttribute('aria-busy'), 'true');
  const input = doc.querySelector('.planner-composer-input');
  input.value = 'Save while loading';
  doc.querySelector('.planner-composer-card').requestSubmit();
  w.requests[1].resolve({ task: task('new') });
  await tick();
  w.requests[0].resolve({ tasks: [] });
  await tick();
  assert.equal(w.requests.length, 3);
  assert.equal(state.plannerTasks[0].id, 'new');
  w.requests[2].resolve({ tasks: [task('new')] });
  await loading;
  assert.equal(list.hasAttribute('aria-busy'), false);
  assert.equal(doc.querySelector('.planner-composer-input'), input);
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 1);
});

test('Planner retains the composer and offers a retry after a task list error', async t => {
  const { doc, w } = setup(t);
  const input = doc.querySelector('.planner-composer-input');
  input.value = 'Keep this draft';
  w.console.error = () => {};
  const loading = w.planner.load();
  w.requests[0].reject(new Error('Fixture load failure'));
  await loading;
  assert.match(doc.querySelector('.planner-tasks-container').textContent, /Couldn’t load tasks/);
  doc.querySelector('.planner-tasks-container button').click();
  w.requests[1].resolve({ tasks: [] });
  await tick();
  assert.equal(input.value, 'Keep this draft');
  assert.match(doc.querySelector('.planner-tasks-container').textContent, /No active tasks/);
});

test('Planner separates completed and overdue tasks while leaving unknown deadlines unguessed', t => {
  const now = Date.parse('2026-10-27T12:00:00Z');
  const { doc } = setup(t, [
    task('expired', { groupLabel: 'Next 48 Hours', createdAt: '2026-10-24T12:00:00Z' }),
    task('done', { groupLabel: 'Today', completed: true, createdAt: '2026-10-24T12:00:00Z' }),
    task('future', { groupLabel: 'Next 7 Days', createdAt: '2026-10-26T12:00:00Z' }),
    task('general', { groupLabel: 'General Tasks', createdAt: '2020-01-01T00:00:00Z' }),
    task('invalid', { groupLabel: 'Today', createdAt: 'not a date' }),
  ], { now, filter: 'archive' });
  const group = label => [...doc.querySelectorAll('.planner-group')].find(el => el.querySelector('.planner-group-name').textContent === label);
  assert.match(group('Overdue').textContent, /Step expired/);
  assert.equal(group('Overdue').querySelectorAll('.planner-task-card').length, 1);
  assert.match(group('Completed').textContent, /Step done/);
  assert.equal(group('Completed').querySelector('.planner-group-badge').textContent, '1 completed');
  assert.match(group('Next 7 days').textContent, /Step future/);
  assert.match(group('General').textContent, /Step general/);
  assert.match(group('Today').textContent, /Step invalid/);
  doc.querySelectorAll('.planner-filter-pill')[1].click();
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 1);
  assert.equal(doc.querySelector('.planner-group-name').textContent, 'Completed');
  doc.querySelectorAll('.planner-filter-pill')[0].click();
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 4);
  assert.equal(doc.querySelector('.is-done'), null);
});

test('Planner overdue boundary is fixed to creation and priority retains an overdue status in Spotlight', t => {
  const now = Date.parse('2026-10-27T12:00:00Z');
  const { doc } = setup(t, [
    task('boundary', { groupLabel: 'Next 48 Hours', createdAt: '2026-10-25T12:00:00Z' }),
    task('priority', { isPriority: true, groupLabel: 'Növbəti 7 gün', createdAt: '2026-10-01T12:00:00Z' }),
  ], { now });
  assert.equal(doc.querySelector('.planner-spotlight .planner-task-status').textContent, 'Overdue');
  const other = [...doc.querySelectorAll('.planner-group')].find(el => !el.classList.contains('planner-spotlight'));
  assert.equal(other.querySelector('.planner-group-name').textContent, 'Next 48 hours');
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 2);
});


test('Planner defaults to Active and places Archive last with all owner-scoped tasks', t => {
  const { doc, state } = setup(t, [task('active'), task('done', { completed: true })]);
  const pills = [...doc.querySelectorAll('.planner-filter-pill')];
  assert.deepEqual(pills.map(el => el.textContent), ['Active', 'Completed', 'Priority', 'Archive']);
  assert.equal(pills[0].getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 1);
  assert.equal(doc.querySelector('.is-done'), null);
  pills[3].click();
  assert.equal(state.plannerFilter, 'archive');
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 2);
  assert.equal(doc.querySelectorAll('.is-done').length, 1);
  assert.match(source, /plannerFilter: "active"/);
  assert.match(source, /state\.plannerFilter = "active"/);
});

test('Planner search starts collapsed, opens accessibly, and Escape clears the hidden query', t => {
  const { doc, w } = setup(t, [task('one'), task('two')]);
  const input = doc.querySelector('.planner-search-input');
  const toggle = doc.querySelector('.planner-search-toggle');
  assert.equal(input.hidden, true);
  assert.equal(doc.querySelector('.planner-search-bar').hidden, true);
  assert.ok(toggle.parentElement.classList.contains('planner-header-actions'));
  assert.ok(toggle.previousElementSibling.classList.contains('planner-notif-btn'));
  assert.equal(doc.querySelector('.planner-search-bar').parentElement, toggle.parentElement);
  assert.equal(doc.querySelector('.planner-toolbar .planner-search-bar'), null);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), input.id);
  toggle.click();
  assert.equal(input.hidden, false);
  assert.equal(doc.activeElement, input);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle.querySelector('path').getAttribute('d'), 'M6 6l12 12M18 6 6 18');
  input.value = 'Step one';
  input.dispatchEvent(new w.Event('input'));
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 1);
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(input.hidden, true);
  assert.equal(input.value, '');
  assert.equal(doc.activeElement, toggle);
  assert.ok(toggle.querySelector('circle'));
  assert.equal(toggle.querySelector('path'), null);
  assert.equal(doc.querySelectorAll('.planner-task-card').length, 2);
  toggle.click();
  toggle.click();
  assert.equal(input.hidden, true);
});

test('Planner capture does not update state or its detached submit control after an identity change', async t => {
  const { doc, w, state } = setup(t);
  const input = doc.querySelector('.planner-composer-input');
  const submit = doc.querySelector('.planner-submit-btn');
  input.value = 'Private owner task';
  doc.querySelector('.planner-composer-card').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(submit.disabled, true);
  state.identityEpoch++;
  state.currentUser = { id: 'new-owner' };
  state.plannerTasks = [];
  doc.querySelector('#workspace').replaceChildren();
  w.requests[0].resolve({ task: task('obsolete') });
  await tick();
  assert.equal(state.plannerTasks.length, 0);
  assert.equal(doc.querySelector('#workspace').childElementCount, 0);
  assert.equal(submit.disabled, true);
});
