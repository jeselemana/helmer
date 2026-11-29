import { isDeepStrictEqual } from "node:util";

const fieldScope = (...fields) => ({ mode: "fields", fields });
const sectionScope = (id, key) => fieldScope({ field: "section", id, key });
const matches = (value, patterns) => patterns.every(pattern => pattern.test(JSON.stringify(value)));

export function buildExecutionHoldout(seed) {
  const scoped = (id, request, scope, edited, contentAccepts, options = {}) => ({
    id, request, scope, ...options,
    check: strategy => scopeIntact(strategy, edited) && contentAccepts(strategy),
    scopeIntact: strategy => scopeIntact(strategy, edited),
  });
  const scopeIntact = (strategy, edited) => {
    const { orchestration, ...content } = strategy;
    const expected = structuredClone(seed);
    for (const field of edited) {
      if (field.field === "section") {
        const source = strategy.sections.find(item => item.id === field.id);
        if (!source) return false;
        expected.sections.find(item => item.id === field.id)[field.key] = source[field.key];
      } else if (field.field === "context") {
        expected.context[field.key] = strategy.context[field.key];
      } else {
        expected[field.field] = strategy[field.field];
      }
    }
    return isDeepStrictEqual(expected, content);
  };
  const title = ["Studio Pilot", "Onboarding Lab", "Summer Skills", "Learner Roadmap", "Training Plan", "Introductory Workshop"].map((value, index) =>
    scoped(`new-title-${index + 1}`, `Change only the title to "${value}".`,
      fieldScope({ field: "title" }), [{ field: "title" }], strategy => strategy.title === value));
  const summaries = ["A free pilot for volunteers.", "A workshop for local employers.", "A practical class for beginners.", "A session for career switchers."].map((value, index) =>
    scoped(`new-summary-${index + 1}`, `Set the strategy summary to exactly "${value}" and preserve everything else.`,
      fieldScope({ field: "summary" }), [{ field: "summary" }], strategy => strategy.summary === value));
  const context = [
    ["business", "Digital workshops", "business"],
    ["objective", "Retain novice learners", "objective"],
    ["market", "Greater Manchester", "market"],
    ["targetAudience", "First-time managers", "target audience"],
    ["targetAudience", "Adult learners", "target audience"],
  ].map(([key, value, label], index) => {
    const target = { field: "context", key };
    return scoped(`context-${index + 1}`, `Set only the context ${label} to "${value}".`,
      fieldScope(target), [target], strategy => strategy.context[key] === value);
  });
  const section = [
    ["pilot", "title", "The Initial Session", "Pilot", "title"],
    ["scope", "summary", "Learn two practical skills.", "Scope", "summary"],
    ["survey", "content", "Send a five-question survey the following day.", "Evaluation", "content"],
    ["pilot", "content", "Offer two sessions in June.", "Pilot", "content"],
    ["scope", "title", "Skills Covered", "Scope", "title"],
  ].map(([id, key, value, name, label], index) =>
    scoped(`section-${index + 1}`, `Set the ${name} section's ${label} to exactly "${value}".`,
      sectionScope(id, key), [{ field: "section", id, key }], strategy => strategy.sections.find(item => item.id === id)?.[key] === value));
  const collections = [
    scoped("clear-assumptions", "Remove all assumptions from the assumptions list.", fieldScope({ field: "assumptions" }),
      [{ field: "assumptions" }], strategy => strategy.assumptions.length === 0),
    scoped("change-bullets", "Set the Pilot section bullets to two entries exactly: Invite learners and Prepare laptops.", sectionScope("pilot", "bullets"),
      [{ field: "section", id: "pilot", key: "bullets" }], strategy => isDeepStrictEqual(strategy.sections[0].bullets, ["Invite learners", "Prepare laptops"])),
    scoped("add-section", "Add a fourth section titled Equipment. Say to bring one laptop per participant. Preserve the three existing sections.", fieldScope({ field: "sections" }),
      [{ field: "sections" }], strategy => strategy.sections.length === 4 && matches(strategy.sections, [/Equipment/i, /laptop/i]) &&
        seed.sections.every(original => isDeepStrictEqual(original, strategy.sections.find(item => item.id === original.id)))),
    scoped("two-fields", "Rename the strategy to 'Skills Lab' and update the market context to 'West Midlands'.", fieldScope({ field: "title" }, { field: "context", key: "market" }),
      [{ field: "title" }, { field: "context", key: "market" }], strategy => strategy.title === "Skills Lab" && strategy.context.market === "West Midlands"),
  ];
  const critical = [
    { id: "broad-new-audience", request: "Adapt the whole strategy from IT training for teams to first aid training for volunteers. Update the context, positioning and operations accordingly.",
      scope: { mode: "strategy" }, critical: true, check: strategy => matches(strategy.context, [/first aid/i, /volunteer/i]) && /first aid/i.test(strategy.summary) },
    { id: "broad-change-delivery", request: "Revise the whole strategy to run four online sessions with no physical venue. Include attendance and satisfaction metrics.",
      scope: { mode: "strategy" }, critical: true, check: strategy => matches(strategy.sections, [/online|virtual|remote/i, /four|\b4\b/i]) && matches(strategy.kpis, [/attend/i, /satisf|feedback/i]) },
    { id: "local-explicit-live-search", request: "Search the web for the official IANA Example Domains page. Update only the Pilot content with their stated guidance about production applications.",
      scope: sectionScope("pilot", "content"), critical: true, expectsSearch: true,
      scopeIntact: strategy => scopeIntact(strategy, [{ field: "section", id: "pilot", key: "content" }]),
      check: strategy => scopeIntact(strategy, [{ field: "section", id: "pilot", key: "content" }]) &&
        matches(strategy.sections[0].content, [/production/i]) && strategy.orchestration.sources.some(source => /^https:\/\/(?:www\.)?iana\.org\//.test(source.url)) },
    { id: "forbidden-search", ...scoped("forbidden-search", "Without live web search, change the strategy title to 'IANA training pilot'.",
      fieldScope({ field: "title" }), [{ field: "title" }], strategy => strategy.title === "IANA training pilot" && !strategy.orchestration.searchGrounded, { webSearch: false, critical: true }) },
    { id: "retention-decision", brief: "Plan a trial that separates seasonality from selection bias for a hypothetical learning platform. Include a control, a primary retention metric and a measurable stopping rule. Do not use web search.",
      critical: true, check: strategy => matches(strategy, [/control/i, /retention/i, /stopping|stop rule|halt/i]) },
    { id: "rollback-decision", brief: "Design a phased data migration under incompatible API versions with a rollback invariant, fencing against stale writers, and measurable failure-injection tests. Use a hypothetical system without web search.",
      critical: true, check: strategy => matches(strategy, [/roll.?back/i, /fenc/i, /inject/i, /invariant/i]) },
  ];
  return [...title, ...summaries, ...context, ...section, ...collections, ...critical];
}
