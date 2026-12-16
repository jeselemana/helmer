import { StrategySchema } from '../../src/domain/strategy.js';
import { createBuildOrchestrator } from '../../src/services/ai/build-orchestrator.js';
import { wrapProvider } from '../../src/services/security/provider-policy.js';
import { strategyFixture } from './build-fixtures.js';
import { responseEvents } from './responses-fixture.js';

// Each Node test file owns its injected handler. No SDK, credentials or network.
/** @param {(params: object, options: {signal?: AbortSignal}) => Promise<{text: string, links?: object[], candidates?: object[]}>} [generate] */
export function buildFixture(generate = async (_params, _options) => ({ text: JSON.stringify(strategyFixture()) })) {
  const provider = { generate };
  const client = wrapProvider({ responses: { create: async (params, options) => {
    const result = await provider.generate(params, options);
    const text = result.text;
    const split = Math.min(50, text.length);
    return responseEvents(params, [{ text: text.slice(0, split), links: result.links }, { text: text.slice(split) }]);
  } } }, 'openai');
  const orchestrate = createBuildOrchestrator({ responses: () => client });
  return { provider, orchestrate };
}

/** @param {Parameters<typeof createBuildOrchestrator>[0] & {create?: (params: object, options: object, attempt: number) => unknown}} [options] */
export function responsesHarness({ create = undefined, ...dependencies } = {}) {
  const calls = [], stages = [], logs = [], chunks = [];
  const orchestrate = createBuildOrchestrator({
    adaptiveRoutingEnabled: () => false,
    logger: event => logs.push(event), onStage: event => stages.push(event),
    responses: () => ({ responses: { create: async (params, options) => {
      calls.push({ params, options });
      if (create) return create(params, options, calls.length);
      return responseEvents(params, [{ text: JSON.stringify(strategyFixture()) }]);
    } } }),
    ...dependencies,
  });
  return { calls, stages, chunks, logs, execute: (overrides = {}) => orchestrate({
    schema: StrategySchema, name: 'helmer_strategy', instructions: 'Prepare the strategy',
    input: 'Plan a product launch', ownerId: 'owner', onChunk: chunk => chunks.push(chunk),
    ...overrides,
  }) };
}
