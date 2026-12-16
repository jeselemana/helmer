import { z } from "zod";
import { refinementActions, StrategyRefinementScopeSchema, StrategySchema } from "../../domain/strategy.js";

const ContentSchema = StrategySchema.omit({ orchestration: true });
const failure = (code, status = 422) => Object.assign(new Error(code), { code, status });

export function resolveRefinementScope({ action, request = undefined, scope = undefined, strategy }) {
  if (scope === undefined) {
    // The documented presets apply to the strategy. A free-text custom request
    // must carry an explicit scope unless it uses an unambiguous legacy title command.
    if (action !== "custom" && refinementActions.includes(action)) return { mode: "strategy" };
    if (action === "custom" && /^(?:change|rename|update) (?:only )?(?:the )?(?:strategy )?title (?:from [^.!?\n]+? )?to [^.!?\n]+[.!]?(?:\s+Preserve all other fields exactly as supplied\.)?$/iu.test(request || "")) {
      return { mode: "fields", fields: [{ field: "title" }] };
    }
    throw failure("REFINEMENT_SCOPE_REQUIRED");
  }

  const parsed = StrategyRefinementScopeSchema.safeParse(scope);
  if (!parsed.success) throw failure("REFINEMENT_SCOPE_INVALID");
  if (parsed.data.mode === "strategy") return parsed.data;

  const { fields } = parsed.data;
  const selections = fields.map(item => JSON.stringify(item));
  if (new Set(selections).size !== selections.length || (
    fields.some(item => item.field === "sections") && fields.some(item => item.field === "section")
  )) throw failure("REFINEMENT_SCOPE_INVALID");
  for (const target of fields) {
    if (target.field === "section" && strategy.sections.filter(section => section.id === target.id).length !== 1) {
      throw failure("REFINEMENT_SCOPE_INVALID");
    }
  }
  return parsed.data;
}

export function createScopedRefinement(scope) {
  const fields = scope.fields.map((target, index) => {
    const schema = target.field === "context" ? ContentSchema.shape.context.shape[target.key] :
      target.field === "section" ? ContentSchema.shape.sections.element.shape[target.key] :
        ContentSchema.shape[target.field];
    return { key: `edit_${index + 1}`, target, schema };
  });
  const changes = z.strictObject(Object.fromEntries(fields.map(({ key, schema }) => [key, schema])));
  return {
    schema: z.strictObject({ changes, orchestration: StrategySchema.shape.orchestration }),
    targets: Object.fromEntries(fields.map(({ key, target }) => [key, target])),
    apply(original, candidate, alignNextSteps) {
      const checked = changes.safeParse(candidate?.changes);
      if (!checked.success) throw failure("AI_INVALID_OUTPUT", 502);
      const merged = structuredClone(original);
      for (const { key, target } of fields) {
        const value = checked.data[key];
        if (target.field === "context") merged.context[target.key] = value;
        else if (target.field === "section") merged.sections.find(section => section.id === target.id)[target.key] = value;
        else merged[target.field] = target.field === "nextSteps" ? alignNextSteps(value) : value;
      }
      return validateMergedRefinement(merged, candidate.orchestration, scope);
    },
  };
}

export function mergeStrategyRefinement(original, candidate, scope) {
  // The orchestrator supplies provenance after validating model content.
  // Strategy metadata is outside the set of writable model content fields.
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw failure("AI_INVALID_OUTPUT", 502);
  const { orchestration, ...candidateContent } = candidate;
  const proposed = ContentSchema.safeParse(candidateContent);
  if (!proposed.success) throw failure("AI_INVALID_OUTPUT", 502);

  const merged = scope.mode === "strategy" ? proposed.data : structuredClone(original);
  if (scope.mode === "fields") {
    for (const target of scope.fields) {
      if (target.field === "context") {
        merged.context[target.key] = proposed.data.context[target.key];
      } else if (target.field === "section") {
        const matches = proposed.data.sections.filter(section => section.id === target.id);
        if (matches.length !== 1) throw failure("AI_INVALID_OUTPUT", 502);
        const section = merged.sections.find(section => section.id === target.id);
        section[target.key] = matches[0][target.key];
      } else {
        merged[target.field] = proposed.data[target.field];
      }
    }
  }
  return validateMergedRefinement(merged, orchestration, scope);
}

function validateMergedRefinement(merged, orchestration, scope) {
  if (scope.mode === "strategy" || scope.fields.some(target => target.field === "sections")) {
    if (new Set(merged.sections.map(section => section.id)).size !== merged.sections.length) {
      throw failure("AI_INVALID_OUTPUT", 502);
    }
  }
  const result = { ...merged, orchestration };
  if (!StrategySchema.safeParse(result).success) throw failure("AI_INVALID_OUTPUT", 502);
  return result;
}
