import { t } from "../public/i18n.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AiPolicy, DEFAULT_MODEL_PRICING, resolveEffectiveModelPricing } from '../src/services/security/ai-policy.js';
import { calculateEstimatedCost, getPricingForModel } from '../src/services/telemetry/pricing.js';
import { wrapProvider, configureProviderPolicy } from '../src/services/security/provider-policy.js';
import { executionContext } from '../src/services/security/privacy-policy.js';

test('Terra admission and reporting agree on input, output and hosted search', () => {
  const model = 'gpt-6.1-terra';
  const price = resolveEffectiveModelPricing(model);
  assert.equal(price.input, 1);
  assert.equal(price.output, 5);
  assert.equal(price.searchMicros, 10000);
  assert.equal(price.input, getPricingForModel(model).inputPerMillion);
  assert.equal(DEFAULT_MODEL_PRICING[model].output, price.output);
});

test('historical telemetry resolves gemini-4-hydrogen at $1.50/1M input and $7.50/1M output', () => {
  const telemetryPrice = getPricingForModel('gemini-4-hydrogen');
  assert.equal(telemetryPrice.model, 'gemini-4-hydrogen');
  assert.equal(telemetryPrice.inputPerMillion, 1.50);
  assert.equal(telemetryPrice.outputPerMillion, 7.50);

  assert.equal(calculateEstimatedCost('gemini-4-hydrogen', 1_000_000, 1_000_000).costUsd, 9);
  assert.equal(resolveEffectiveModelPricing('gemini-4-hydrogen'), null);
});

test('Terra settles only the reported tokens and hosted web call', async t => {
  const policy = new AiPolicy({});
  configureProviderPolicy(policy);
  t.after(() => configureProviderPolicy(undefined));
  const client = wrapProvider({ responses: { create: async params => {
    assert.equal(params.model, 'gpt-6.1-terra');
    return { status: 'completed', usage: { input_tokens: 1000, output_tokens: 3000 },
      output: [{ type: 'web_search_call', status: 'completed', id: 'ws_fixture', action: { type: 'search' } }] };
  } } }, 'openai');
  await executionContext.run({ ownerId: 'owner', assertAuthorized: async () => {} }, () => client.responses.create({
    model: 'gpt-6.1-terra', max_output_tokens: 8192, tools: [{ type: 'web_search' }], max_tool_calls: 2,
  }));
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(policy.inMemoryBudgets.get(`security:budget:${day}:owner`), 26000);
  assert.equal(policy.inMemorySlots.size, 0);
});

test('Ask keeps four Terra effort levels and offers Sol without xhigh', async () => {
  const [scriptJs, i18nJs] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'public/script.js'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'public/i18n.js'), 'utf8'),
  ]);

  assert.ok(scriptJs.includes('["none", "low", "medium", "high"]'));
  assert.ok(!scriptJs.includes('xhigh: "Extra"'));
  assert.ok(!scriptJs.includes('Thinking · Extra'));
  assert.match(scriptJs, /option\.dataset\.model = ASK_SOL_MODEL/);
  assert.match(scriptJs, /state.currentUser \? \(t\("ui.new"\)\) : \(t\("ui.signinRequired"\)\)/);
  assert.deepEqual(["az", "en", "tr", "es", "ru"].map(lang => t("ui.new", {}, lang)),
    ["Yeni", "New", "Yeni", "Nuevo", "Новое"]);
  assert.ok(!scriptJs.includes('Gemini 4 Hydrogen'));
  assert.ok(!i18nJs.includes('Gemini 4 Hydrogen'));
});
