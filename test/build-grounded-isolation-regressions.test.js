import { buildFixture } from './helpers/build-routing-fixture.js';
import { responseEvents } from './helpers/responses-fixture.js';
import { createAskResponsesService } from '../src/services/ai/ask-responses.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';

import { ArtifactRepository } from '../src/repositories/artifact-repository.js';
import { FileChatRepository } from '../src/repositories/file-chat-repository.js';
import { FileStrategyRepository } from '../src/repositories/file-strategy-repository.js';
import { FilePlannerRepository } from '../src/repositories/file-planner-repository.js';
import { FileTelemetryRepository } from '../src/repositories/file-telemetry-repository.js';
import { FileAiLearningRepository } from '../src/repositories/file-ai-learning-repository.js';
import { TelemetryService } from '../src/services/telemetry/telemetry-service.js';
import { LearningLoopService } from '../src/services/learning/learning-loop-service.js';
import { createTelemetryClientRouter } from '../src/http/telemetry-router.js';
import { createStrategyRouter, strategyErrorHandler } from '../src/http/strategy-router.js';
import { createPlannerRouter } from '../src/http/planner-router.js';
import { createAskHandler } from '../src/http/ask-handler.js';
import { buildAskContents } from '../src/services/ai/ask-service.js';
import { createAskConfig } from '../src/services/ai/ask-config.js';
import { sanitizeAskGroundingMetadata } from '../src/services/ai/ask-grounding.js';
import { getRelevantUserContext } from '../src/services/ai/personal-context.js';
import { AiPolicy } from '../src/services/security/ai-policy.js';
import { configureProviderPolicy, wrapProvider } from '../src/services/security/provider-policy.js';
import { PrivacyPolicy } from '../src/services/security/privacy-policy.js';
import { specs } from './artifact-fixtures.js';

function createSampleStrategy(title = 'B2B Growth Plan', tag = 'default') {
  return {
    title,
    summary: `Executive summary for ${title} (${tag}).`,
    context: {
      business: `SaaS Analytics ${tag}`,
      objective: `Acquire 100 enterprise accounts (${tag})`,
      market: `Baku ${tag}`,
      targetAudience: `SME CFOs ${tag}`,
    },
    sections: [
      { id: `${tag}-s1`, title: `Overview ${tag}`, summary: `Strategic overview ${tag}`, content: `Detailed strategic content ${tag}.`, bullets: [`Bullet A ${tag}`] },
      { id: `${tag}-s2`, title: `Market ${tag}`, summary: `Market positioning ${tag}`, content: `Market positioning ${tag}.`, bullets: [`Bullet B ${tag}`] },
      { id: `${tag}-s3`, title: `Acquisition ${tag}`, summary: `Lead acquisition ${tag}`, content: `Acquisition steps ${tag}.`, bullets: [`Bullet C ${tag}`] },
      { id: `${tag}-s4`, title: `Retention ${tag}`, summary: `Client retention ${tag}`, content: `Retention workflow ${tag}.`, bullets: [`Bullet D ${tag}`] },
      { id: `${tag}-s5`, title: `Execution ${tag}`, summary: `Execution milestones ${tag}`, content: `Phase 1 launch steps ${tag}.`, bullets: [`Bullet E ${tag}`] },
    ],
    priorities: [{ title: `Direct enterprise outreach ${tag}`, description: `High conversion ${tag}`, priority: 'high' }],
    actionPlan: [
      { phase: `Month 1 ${tag}`, actions: [`Audit CRM funnel ${tag}`], expectedOutcome: `Baseline conversion ${tag}` },
    ],
    kpis: [{ name: `MRR growth ${tag}`, reason: `Revenue velocity ${tag}`, target: '25%' }],
    risks: [{ risk: `Slow procurement cycle ${tag}`, mitigation: `Pilot SLA ${tag}` }],
    assumptions: [`Baseline CAC stays flat ${tag}`],
    nextSteps: [`Schedule pilot demos ${tag}`],
  };
}


test('HTTP Regression 2: Grounded PDF export & unsaved grounded feedback never store title/brief even with modelImprovement consent', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-sec1-telemetry-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const strategyRepo = new FileStrategyRepository(path.join(dir, 'strategies'), null, { cloud: false });
  await strategyRepo.ensure();
  const telemetryRepo = new FileTelemetryRepository(path.join(dir, 'telemetry.json'), null, { mirrorToR2: false });
  const telemetryService = new TelemetryService(telemetryRepo);
  const learningRepo = new FileAiLearningRepository(path.join(dir, 'learning.json'), null, { mirrorToR2: false });
  const learningService = new LearningLoopService(learningRepo);

  const unsavedClientSaveId = `unsaved_${randomUUID()}`;
  const unsavedBrief = 'UNSAVED_GROUNDED_BRIEF_CONFIDENTIAL_ABC';
  const unsavedTitle = 'UNSAVED_GROUNDED_TITLE_CONFIDENTIAL_XYZ';

  const { orchestrate } = buildFixture(async () => {
    return { text: JSON.stringify(createSampleStrategy(unsavedTitle)),
      links: [{ url: 'https://reuters.com/report', title: 'Market Report' }] };
  });

  const aiPolicy = new AiPolicy({});
  configureProviderPolicy({
    assertEnabled: () => aiPolicy.assertEnabled(),
    reserveProvider: (context, params) => aiPolicy.reserveProvider(context, params),
  });
  t.after(() => configureProviderPolicy(undefined));

  const app = express();
  app.use(express.json());
  const userRecord = { id: ownerId, status: 'active', emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: true, personalIntelligence: true } };
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = userRecord;
    req.auth = { user: req.user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async id => (id === ownerId ? userRecord : null) }).middleware());
  app.use(aiPolicy.middleware());
  app.use('/api/telemetry', createTelemetryClientRouter(telemetryService, { strategyRepository: strategyRepo }));
  app.use('/api/strategy', createStrategyRouter(strategyRepo, learningService, { telemetryService, buildOrchestrator: orchestrate }));
  app.use(strategyErrorHandler);

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;

  // First produce an unsaved grounded strategy via /api/strategy/generate (autoSave: false)
  const genRes = await fetch(`${base}/api/strategy/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': unsavedClientSaveId,
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      brief: unsavedBrief,
      answers: [],
      autoSave: false,
      idempotencyKey: unsavedClientSaveId,
    }),
  });
  assert.equal(genRes.status, 200);
  const genData = await genRes.json();
  assert.equal(genData.strategy?.orchestration?.searchGrounded, true);

  // 2a. Grounded PDF export event with consent active -> must NEVER store title
  const exportRes = await fetch(`${base}/api/telemetry/event`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      eventType: 'export_requested',
      format: 'pdf',
      title: unsavedTitle,
      clientSaveId: unsavedClientSaveId,
      groundingActive: true,
    }),
  });
  assert.equal(exportRes.status, 200);

  // 2b. Missing/unknown strategyId export without client grounding flag -> fails closed (no title persisted)
  const missingExportRes = await fetch(`${base}/api/telemetry/event`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      eventType: 'export_requested',
      format: 'pdf',
      strategyId: randomUUID(),
      title: 'ORPHAN_SECRET_TITLE_NO_FLAG',
    }),
  });
  assert.equal(missingExportRes.status, 200);

  // 2c. Unsaved grounded result feedback -> even with modelImprovement=true and client omitting flag, provenance redacts title & brief
  const feedbackRes = await fetch(`${base}/api/strategy/feedback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      clientSaveId: unsavedClientSaveId,
      brief: unsavedBrief,
      title: unsavedTitle,
      feedback: 'like',
    }),
  });
  assert.equal(feedbackRes.status, 200);

  await new Promise(resolve => setTimeout(resolve, 25));
  const storedTelemetry = await telemetryRepo.listEvents({ page: 1, pageSize: 50 });
  const serialized = JSON.stringify(storedTelemetry.items);
  assert.ok(!serialized.includes(unsavedBrief), 'Brief must never appear in telemetry');
  assert.ok(!serialized.includes(unsavedTitle), 'Title must never appear in telemetry');
  assert.ok(!serialized.includes('ORPHAN_SECRET_TITLE_NO_FLAG'), 'Missing strategyId export must not persist title');

  const exportEvents = storedTelemetry.items.filter(e => e.mode === 'export');
  assert.equal(exportEvents.length, 2);
  assert.ok(exportEvents.every(e => e.onlyNecessaryData === true && e.modelImprovement === false));

  const feedbackEvents = storedTelemetry.items.filter(e => e.eventType === 'strategy_feedback');
  assert.equal(feedbackEvents.length, 1);
  assert.equal(feedbackEvents[0].onlyNecessaryData, true);
  assert.equal(feedbackEvents[0].modelImprovement, false);
});

test('Server provenance defeats client stripping of orchestration on /save, /refine, and /:id/refine', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-sec1-prov-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const strategyRepo = new FileStrategyRepository(path.join(dir, 'strategies'), null, { cloud: false });
  await strategyRepo.ensure();
  const telemetryRepo = new FileTelemetryRepository(path.join(dir, 'telemetry.json'), null, { mirrorToR2: false });
  const telemetryService = new TelemetryService(telemetryRepo);
  const learningRepo = new FileAiLearningRepository(path.join(dir, 'learning.json'), null, { mirrorToR2: false });
  const learningService = new LearningLoopService(learningRepo);

  const secretBrief = 'PROVENANCE_SECRET_BRIEF_999';
  const generatedTitle = 'PROVENANCE_SECRET_TITLE_999';

  let totalModelCalls = 0;
  const { orchestrate } = buildFixture(async () => {
    totalModelCalls++;
    return { text: JSON.stringify(createSampleStrategy(generatedTitle)),
      links: [{ url: 'https://reuters.com/report', title: 'Market Report' }] };
  });

  const aiPolicy = new AiPolicy({});
  configureProviderPolicy({
    assertEnabled: () => aiPolicy.assertEnabled(),
    reserveProvider: (context, params) => aiPolicy.reserveProvider(context, params),
  });
  t.after(() => configureProviderPolicy(undefined));

  const router = createStrategyRouter(strategyRepo, learningService, { telemetryService, buildOrchestrator: orchestrate });
  const app = express();
  app.use(express.json());
  const userRecord = { id: ownerId, status: 'active', emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: true, personalIntelligence: true } };
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = userRecord;
    req.auth = { user: req.user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async id => (id === ownerId ? userRecord : null) }).middleware());
  app.use(aiPolicy.middleware());
  app.use('/api/strategy', router);
  app.use(strategyErrorHandler);

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;

  const genKey = `idem_${randomUUID()}`;
  const genRes = await fetch(`${base}/api/strategy/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': genKey },
    body: JSON.stringify({ brief: secretBrief, answers: [], autoSave: false, idempotencyKey: genKey }),
  });
  assert.equal(genRes.status, 200);
  const genJson = await genRes.json();

  // Client strips orchestration, evidence, sources, swaps clientSaveId and title, tries /save as "ordinary" strategy
  const strippedStrategy = {
    title: 'Renamed Client Copy',
    summary: genJson.strategy.summary,
    context: genJson.strategy.context,
    sections: genJson.strategy.sections,
    priorities: genJson.strategy.priorities,
    actionPlan: genJson.strategy.actionPlan,
    kpis: genJson.strategy.kpis,
    risks: genJson.strategy.risks,
    assumptions: genJson.strategy.assumptions,
    nextSteps: genJson.strategy.nextSteps,
  };

  const saveRes = await fetch(`${base}/api/strategy/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `idem_${randomUUID()}` },
    body: JSON.stringify({
      clientSaveId: `forged_${randomUUID()}`,
      brief: secretBrief,
      answers: [],
      strategy: strippedStrategy,
      versions: [
        {
          versionNumber: 1,
          data: strippedStrategy,
          changeRequest: 'Initial client save',
          createdAt: new Date().toISOString(),
        },
      ],
    }),
  });
  assert.equal(saveRes.status, 201);
  const savedJson = await saveRes.json();
  assert.equal(savedJson.strategy.searchGrounded || savedJson.strategy.strategy?.orchestration?.searchGrounded, true, '/save must restore grounded provenance even when client strips orchestration');
  assert.ok(savedJson.strategy.firstGroundedAt || savedJson.strategy.strategy?.orchestration?.firstGroundedAt, '/save must preserve firstGroundedAt provenance');

  // Client strips orchestration on stateless /refine -> server provenance rejects before calling model
  const callsBeforeRefine = totalModelCalls;
  const refineStatelessRes = await fetch(`${base}/api/strategy/refine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `idem_${randomUUID()}` },
    body: JSON.stringify({
      brief: secretBrief,
      answers: [],
      strategy: strippedStrategy,
      action: 'custom',
      request: 'Refine pricing without telling server it was grounded',
    }),
  });
  assert.equal(refineStatelessRes.status, 422);
  const refinedStatelessErr = await refineStatelessRes.json();
  assert.equal(refinedStatelessErr.code, 'GROUNDED_STRATEGY_RESTRICTED');

  // Client calls /:id/refine on saved strategy -> server provenance blocks before calling model
  const refineByIdRes = await fetch(`${base}/api/strategy/${savedJson.strategy.id}/refine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `idem_${randomUUID()}` },
    body: JSON.stringify({
      action: 'think_deeper',
      request: 'Deepen GTM risks',
    }),
  });
  assert.equal(refineByIdRes.status, 422);
  const refineByIdErr = await refineByIdRes.json();
  assert.equal(refineByIdErr.code, 'GROUNDED_STRATEGY_RESTRICTED');

  // Legacy saved grounded record (orchestration.searchGrounded only, no top-level flag) also blocked on /:id/refine
  const legacySaved = await strategyRepo.create({
    clientSaveId: `legacy_${randomUUID()}`,
    brief: 'LEGACY_GROUNDED_RECORD_BRIEF',
    answers: [],
    strategy: {
      ...createSampleStrategy('Legacy Grounded Strategy'),
      orchestration: { searchGrounded: true },
    },
    createdAt: new Date().toISOString(),
  }, ownerId);
  const legacyRefineRes = await fetch(`${base}/api/strategy/${legacySaved.id}/refine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `idem_${randomUUID()}` },
    body: JSON.stringify({ action: 'think_deeper', request: 'Deepen legacy' }),
  });
  assert.equal(legacyRefineRes.status, 422);
  assert.equal((await legacyRefineRes.json()).code, 'GROUNDED_STRATEGY_RESTRICTED');
  assert.equal(totalModelCalls, callsBeforeRefine, 'Grounded /refine and /:id/refine must block before any model call');

  await new Promise(resolve => setTimeout(resolve, 25));
  const learningStore = await learningRepo.readStore();
  assert.equal(learningStore.iterations.length, 0, 'Grounded refinement must never record learning iterations');
  assert.ok(!JSON.stringify(learningStore).includes(secretBrief));

  const teleEvents = await telemetryRepo.listEvents({ page: 1, pageSize: 50 });
  assert.ok(!JSON.stringify(teleEvents.items).includes(secretBrief));
  assert.ok(teleEvents.items.every(e => e.onlyNecessaryData === true));
});

test('Build -> Planner -> Ask & Planner feedback telemetry preserve grounded provenance and block model leakage', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-sec1-planner-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const strategyRepo = new FileStrategyRepository(path.join(dir, 'strategies'), null, { cloud: false });
  await strategyRepo.ensure();
  const plannerRepo = new FilePlannerRepository(path.join(dir, 'planner'), null, { cloud: false });
  await plannerRepo.ensure();
  const chatRepo = new FileChatRepository(path.join(dir, 'chats.json'), null, { cloud: false });
  const telemetryRepo = new FileTelemetryRepository(path.join(dir, 'telemetry.json'), null, { mirrorToR2: false });
  const telemetryService = new TelemetryService(telemetryRepo);

  const groundedStrategy = await strategyRepo.create({
    clientSaveId: `save_${randomUUID()}`,
    brief: 'GROUNDED_PLANNER_SECRET_BRIEF',
    answers: [],
    strategy: {
      ...createSampleStrategy('Grounded Planner Source'),
      orchestration: { searchGrounded: true },
    },
    groundingActive: true,
    firstGroundedAt: new Date().toISOString(),
  }, ownerId);

  let openAiCalls = 0;
  const mockOpenAI = {
    chat: {
      completions: {
        create: async () => {
          openAiCalls++;
          return {
            choices: [{
              message: {
                content: JSON.stringify({ tasks: [{ title: 'Step 1', timeframe: 'Today', status: 'todo' }] }),
              },
            }],
          };
        },
      },
    },
  };

  const askCalls = [];
  const askClient = wrapProvider({ responses: { create: async params => {
    askCalls.push(params);
    return responseEvents(params, [{ text: 'Ok.' }]);
  } } }, 'openai');

  const app = express();
  app.use(express.json());
  const userRecord = { id: ownerId, status: 'active', emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: true, personalIntelligence: true } };
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = userRecord;
    req.auth = { user: req.user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async id => (id === ownerId ? userRecord : null) }).middleware());
  app.use('/api/planner', createPlannerRouter(plannerRepo, {
    strategyRepository: strategyRepo,
    telemetryService,
    openAiClient: mockOpenAI,
  }));
  app.post('/api/ask', createAskHandler({
    configured: () => true,
    chatRepository: chatRepo,
    strategyRepository: strategyRepo,
    plannerRepository: plannerRepo,
    researchService: {},
    limits: createAskConfig({}),
    learningLoop: { createInteractionId: randomUUID, recordInteraction: async () => {}, recordSignal: async () => {} },
    telemetryService,
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk: createAskResponsesService({ getClient: () => askClient }),
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Saved grounded strategyId -> /api/planner/summarize must refuse OpenAI call
  const summarizeSaved = await fetch(`${base}/api/planner/summarize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ strategyId: groundedStrategy.id }),
  });
  assert.equal(summarizeSaved.status, 422);
  assert.equal(openAiCalls, 0);

  // 2. Build UI task text without strategyId when searchGrounded marker applies -> refuse summarize
  const summarizeUiText = await fetch(`${base}/api/planner/summarize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tasks: [{ title: 'Launch campaign from grounded Build benchmark', timeframe: 'Bu gün', searchGrounded: true }],
      searchGrounded: true,
    }),
  });
  assert.equal(summarizeUiText.status, 422);
  assert.equal(openAiCalls, 0);

  // 3. Create Planner task linked to grounded Build strategy -> Ask with taskId & feedback telemetry keep provenance
  const createTaskRes = await fetch(`${base}/api/planner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'CONFIDENTIAL_GROUNDED_PLANNER_TASK',
      timeframe: 'Today',
      strategyId: groundedStrategy.id,
      searchGrounded: true,
    }),
  });
  assert.equal(createTaskRes.status, 201);
  const createdTask = (await createTaskRes.json()).task;

  const askWithTask = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `idem_${randomUUID()}` },
    body: JSON.stringify({
      taskId: createdTask.id,
      messages: [{ role: 'user', content: 'Explain this task' }],
    }),
  });
  // Blocked or excluded from model call
  assert.ok([200, 422].includes(askWithTask.status));
  if (askCalls.length > 0) {
    assert.ok(!JSON.stringify(askCalls).includes('CONFIDENTIAL_GROUNDED_PLANNER_TASK'));
  }

  const fbRes = await fetch(`${base}/api/planner/${createdTask.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ feedback: 'like' }),
  });
  assert.equal(fbRes.status, 200);
  await new Promise(resolve => setTimeout(resolve, 40));
  const events = await telemetryRepo.listEvents({ page: 1, pageSize: 20 });
  assert.ok(!JSON.stringify(events.items).includes('CONFIDENTIAL_GROUNDED_PLANNER_TASK'));
  assert.ok(events.items.some(e => e.onlyNecessaryData === true || e.metadata?.onlyNecessaryData === true));
});

test('Ask legacy sources-only assistant/model messages retain synthesized text in active Ask context without raw sources, and redact LearningLoop, Telemetry, and PersonalContext', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helmer-sec1-legacy-ask-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ownerId = randomUUID();
  const chatRepo = new FileChatRepository(path.join(dir, 'chats.json'), null, { cloud: false });
  const strategyRepo = new FileStrategyRepository(path.join(dir, 'strategies'), null, { cloud: false });
  await strategyRepo.ensure();
  const telemetryRepo = new FileTelemetryRepository(path.join(dir, 'telemetry.json'), null, { mirrorToR2: false });
  const telemetryService = new TelemetryService(telemetryRepo);
  const learningRepo = new FileAiLearningRepository(path.join(dir, 'learning.json'), null, { mirrorToR2: false });
  const learningService = new LearningLoopService(learningRepo);

  const chat = await chatRepo.saveChat({
    ownerId,
    messages: [
      { role: 'user', content: 'Legacy grounded question' },
      {
        role: 'assistant',
        content: 'LEGACY_SOURCES_ONLY_ASSISTANT_SECRET',
        sources: [{ title: 'Legacy Source', url: 'https://example.com/legacy' }],
      },
    ],
  });

  // 1. Unit check on buildAskContents with legacy sources-only turn (model role too):
  // synthesized reply text stays in active Ask context, raw sources/URLs do not
  const unitContents = buildAskContents([
    { role: 'user', content: 'Hi' },
    { role: 'model', content: 'LEGACY_MODEL_SOURCES_ONLY_SECRET', sources: [{ title: 'S', url: 'https://example.com' }] },
    { role: 'user', content: 'Follow up' },
  ], ownerId, { resolveFile: () => null }, createAskConfig({}));
  assert.ok(JSON.stringify(unitContents).includes('LEGACY_MODEL_SOURCES_ONLY_SECRET'));
  assert.ok(!JSON.stringify(unitContents).includes('https://example.com'));

  // 2. Ask HTTP success + failure redaction with legacy sources-only chat
  const askCalls = [];
  let failProvider = false;
  const askClient = wrapProvider({ responses: { create: async params => {
    askCalls.push(params);
    if (failProvider) throw Object.assign(new Error('Provider error'), { status: 503 });
    return responseEvents(params, [{ text: 'Follow-up answer.' }]);
  } } }, 'openai');

  const app = express();
  app.use(express.json());
  const userRecord = { id: ownerId, status: 'active', emailVerifiedAt: new Date().toISOString(), authVersion: 1, settings: { modelImprovement: true, personalIntelligence: true } };
  app.use((req, _res, next) => {
    req.ownerId = ownerId;
    req.user = userRecord;
    req.auth = { user: req.user };
    next();
  });
  app.use(new PrivacyPolicy({ findById: async id => (id === ownerId ? userRecord : null) }).middleware());
  app.post('/api/ask', createAskHandler({
    configured: () => true,
    chatRepository: chatRepo,
    strategyRepository: strategyRepo,
    plannerRepository: { list: async () => [] },
    researchService: {},
    limits: createAskConfig({}),
    learningLoop: learningService,
    telemetryService,
    sanitizeGroundingMetadata: sanitizeAskGroundingMetadata,
    generateAsk: createAskResponsesService({ getClient: () => askClient }),
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;

  const okRes = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem_${randomUUID()}`,
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      chatId: chat.id,
      chatRevision: chat.revision,
      messages: [{ role: 'user', content: 'USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_OK' }],
    }),
  });
  assert.equal(okRes.status, 200);
  assert.ok(JSON.stringify(askCalls[0].input).includes('LEGACY_SOURCES_ONLY_ASSISTANT_SECRET'));
  assert.ok(!JSON.stringify(askCalls[0].input).includes('https://example.com/legacy'));

  failProvider = true;
  const freshChat = await chatRepo.getById(chat.id, ownerId);
  const failRes = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem_${randomUUID()}`,
      'X-Helmer-Model-Improvement': 'true',
    },
    body: JSON.stringify({
      chatId: chat.id,
      chatRevision: freshChat.revision,
      messages: [{ role: 'user', content: 'USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_FAIL' }],
    }),
  });
  assert.equal(failRes.status, 503);
  await new Promise(resolve => setTimeout(resolve, 60));

  const lStore = await learningRepo.readStore();
  assert.ok(!JSON.stringify(lStore).includes('USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_OK'));
  assert.ok(!JSON.stringify(lStore).includes('USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_FAIL'));
  assert.ok(lStore.interactions.every(i => i.onlyNecessaryData === true));

  const tEvents = await telemetryRepo.listEvents({ page: 1, pageSize: 20 });
  assert.ok(!JSON.stringify(tEvents.items).includes('USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_OK'));
  assert.ok(!JSON.stringify(tEvents.items).includes('USER_PROMPT_IN_LEGACY_GROUNDED_CHAT_FAIL'));
  assert.ok(tEvents.items.every(e => e.onlyNecessaryData === true));

  // 3. PersonalContext skips strategies with sources / evidence / searchEntryPoint / grounded version
  await strategyRepo.create({
    brief: 'PERSONAL_CONTEXT_SOURCES_SECRET',
    answers: [],
    strategy: { ...createSampleStrategy('PC_SOURCES_SECRET'), sources: [{ title: 'X', url: 'https://example.com' }] },
  }, ownerId);
  await strategyRepo.create({
    brief: 'PERSONAL_CONTEXT_VERSION_SECRET',
    answers: [],
    strategy: createSampleStrategy('PC_VERSION_SECRET'),
    versions: [{ versionNumber: 1, data: { ...createSampleStrategy('V1'), evidence: [{ claim: 'Live', sourceIndex: 0 }] } }],
  }, ownerId);

  const ctx = await getRelevantUserContext({
    ownerId, userMessage: "Personal context sources and strategy version",
    userProfile: { id: ownerId, settings: { personalIntelligence: true } },
    chatRepository: chatRepo,
    strategyRepository: strategyRepo,
  });
  assert.ok(!JSON.stringify(ctx).includes('PERSONAL_CONTEXT_SOURCES_SECRET'));
  assert.ok(!JSON.stringify(ctx).includes('PERSONAL_CONTEXT_VERSION_SECRET'));
  assert.ok(!JSON.stringify(ctx).includes('LEGACY_SOURCES_ONLY_ASSISTANT_SECRET'));

  // 4. LearningLoop blocks iteration when response itself is grounded even on ungrounded parent
  const ungroundedParent = await learningService.recordInteraction({
    ownerId,
    mode: 'build',
    taskType: 'strategy_generation',
    modelProvider: 'google',
    modelName: 'gpt-6.1-terra',
    userPrompt: 'Safe prompt',
    modelResponse: 'Safe strategy',
    modelImprovement: true,
  });
  await learningService.recordIteration({
    parentInteractionId: ungroundedParent.id,
    ownerId,
    modificationRequest: 'Add market data',
    response: 'Grounded refinement',
    groundingActive: true,
  });
  const afterIter = await learningRepo.readStore();
  assert.equal(afterIter.iterations.length, 0);
});
