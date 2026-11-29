import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const read = (name) => fs.readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("standalone Ask offers source details without rendering a source section under answers", async () => {
  const script = await read("public/script.js");
  const section = (start, end) => script.slice(script.indexOf(start), script.indexOf(end, script.indexOf(start)));

  const askRender = section("function renderAsk(", "class LiveTypewriter");
  assert.doesNotMatch(askRender, /renderAskSourceChips|ask-grounding-container/);
  const finalize = section("function finalizeStreamingAskMessageDom(", "function createAskRequestOperation(");
  assert.match(finalize, /if \(row\.classList\.contains\("strategy-ask-message"\)[^\n]*\{\s*const chips = renderAskSourceChips/);
  const chipCalls = script.match(/renderAskSourceChips\(message\.groundingMetadata\)/g);
  assert.equal(chipCalls.length, 2);
  const strategyRender = section("function buildStrategyAskMessage(", "function buildStrategyAskAssistant(");
  assert.match(strategyRender, /renderAskSourceChips\(message\.groundingMetadata\)/);
  assert.match(script, /ask-sources-btn[\s\S]*?openGroundingSourcesModal\(message\.groundingMetadata\)/);
  assert.match(script, /ask-inline-link/);
});

test("Architecture rules require Ask source details and retain strict URL sanitization", async () => {
  const [agents, cursorRules, antigravityRules] = await Promise.all([
    read("AGENTS.md"), read(".cursorrules"), read(".antigravity/rules.md"),
  ]);

  assert.match(agents, /### 8\. Ask Mode Web Search Grounding & Source Details/);
  assert.match(agents, /Never append a standalone Sources section under an Ask answer/);
  assert.match(agents, /https\?:\/\//);
  assert.match(cursorRules, /AGENTS\.md/);
  assert.match(antigravityRules, /AGENTS\.md/);
});
