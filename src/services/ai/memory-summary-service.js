import { createHash } from "node:crypto";
import { z } from "zod";
import { routeStructuredGeneration } from "./llm-router.js";
import { assertExecutionActive } from "../security/execution-control.js";

export const MEMORY_SUMMARY_SECTION_KEYS = Object.freeze([
  "identity_communication",
  "ventures_strategic_focus",
  "technical_product_stack",
  "personal_operational_context",
]);

export const MEMORY_SUMMARY_SECTION_TITLES = Object.freeze({
  identity_communication: {
    en: "Identity & Communication",
    az: "Identity & Communication",
  },
  ventures_strategic_focus: {
    en: "Ventures & Strategic Focus",
    az: "Ventures & Strategic Focus",
  },
  technical_product_stack: {
    en: "Technical & Product Stack",
    az: "Technical & Product Stack",
  },
  personal_operational_context: {
    en: "Personal & Operational Context",
    az: "Personal & Operational Context",
  },
});

export const MemorySummarySectionSchema = z.object({
  key: z.enum([
    "identity_communication",
    "ventures_strategic_focus",
    "technical_product_stack",
    "personal_operational_context",
  ]),
  title: z.string().trim().min(1).max(120),
  lead: z.string().trim().min(1).max(260),
  bullets: z.array(z.string().trim().min(1).max(520)).min(1).max(25),
}).strict();

export const MemorySummaryOutputSchema = z.object({
  language: z.enum(["az", "en"]),
  sections: z.array(MemorySummarySectionSchema).max(4),
}).strict();

/**
 * Computes a deterministic SHA-256 hash of raw memories so we can detect
 * when the synthesized summary is stale without mutating raw memories.
 */
export function computeMemoriesSourceHash(memories) {
  const normalized = Array.isArray(memories)
    ? memories
        .filter((m) => m && typeof m.text === "string" && m.text.trim().length > 0)
        .map((m) => ({
          id: String(m.id || ""),
          text: m.text.trim(),
          category: String(m.category || "general"),
        }))
        .sort((a, b) => a.id.localeCompare(b.id) || a.text.localeCompare(b.text))
    : [];
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex").slice(0, 32);
}

/**
 * Detects the dominant language ("az" or "en") of the user's raw memories.
 */
export function detectMemoriesLanguage(memories, fallbackLanguage = "az") {
  const list = Array.isArray(memories) ? memories : [];
  if (!list.length) return fallbackLanguage === "en" ? "en" : "az";
  const combined = list.map((m) => String(m?.text || "")).join(" ");
  const azChars = (combined.match(/[əöüğçşıƏÖÜĞÇŞİ]/g) || []).length;
  const azWords = (combined.match(/\b(mən|mənim|biz|bizim|üçün|ilə|və|olsun|etmə|istifadə|dilində|Azərbaycan|Bakı)\b/giu) || []).length;
  if (azChars >= 2 || azWords >= 2) return "az";
  const enWords = (combined.match(/\b(the|and|with|for|prefer|never|always|building|company|project|stack|use|avoid|english)\b/gi) || []).length;
  if (enWords >= 2) return "en";
  return fallbackLanguage === "en" ? "en" : "az";
}

function classifyMemorySectionKey(memory) {
  const text = String(memory?.text || "");
  const category = String(memory?.category || "general");
  const lower = text.toLocaleLowerCase("az");

  if (
    category === "constraint"
    || category === "preference"
    || /\b(adım|adim|müraciət|muraciet|dil|language|tone|üslub|uslub|qadağa|qadaga|never|avoid|etmə|etme|yazma|bakı|baku|location|yaşayıram|call me|address me|second person|emoji|fluff|concise|qısa|qisa)\b/iu.test(lower)
  ) {
    return "identity_communication";
  }

  if (
    /\b(react|next\.?js|node\.?js|typescript|javascript|python|tailwind|css|html|postgres|redis|docker|cloud run|r2|aws|gcp|api|sdk|git|figma|stack|texnologiy|workflow|iş axını|is axini|design|dizayn|ui|ux|architecture|arxitektura|monochrome|minimalist)\b/iu.test(lower)
  ) {
    return "technical_product_stack";
  }

  if (
    category === "business"
    || category === "audience"
    || /\b(layihə|layihe|project|biznes|business|startup|startap|brend|brand|şirkət|sirket|company|market|bazar|müştəri|musteri|client|audience|hədəf|hedef|goal|revenue|gəlir|gelir|saas|b2b|b2c|strategy|strategiy|launch|product|məhsul|mehsul|helmer)\b/iu.test(lower)
  ) {
    return "ventures_strategic_focus";
  }

  return "personal_operational_context";
}

const FALLBACK_LEADS = Object.freeze({
  identity_communication: {
    az: "Sənin kimliyin, dil seçimlərin və ünsiyyət qaydaların.",
    en: "Your identity, language preferences, and communication rules.",
  },
  ventures_strategic_focus: {
    az: "Üzərində işlədiyin layihələr, biznes kontekstin və strateji hədəflərin.",
    en: "Your active ventures, business context, and strategic goals.",
  },
  technical_product_stack: {
    az: "İstifadə etdiyin texnologiyalar, iş axını və məhsul prinsiplərin.",
    en: "Your technical stack, workflow, and product principles.",
  },
  personal_operational_context: {
    az: "Gündəlik iş rejimin və əlavə əməliyyat qeydlərin.",
    en: "Your daily routines and additional operational context.",
  },
});

/**
 * Zero-data-loss deterministic fallback synthesizer.
 * Preserves 100% of unique raw memory items without calling an external LLM.
 */
export function buildDeterministicMemorySummary(memories, fallbackLanguage = "az") {
  const validMemories = Array.isArray(memories)
    ? memories.filter((m) => m && typeof m.text === "string" && m.text.trim().length > 0)
    : [];
  const language = detectMemoriesLanguage(validMemories, fallbackLanguage);
  const sourceHash = computeMemoriesSourceHash(validMemories);
  const updatedAt = new Date().toISOString();

  if (!validMemories.length) {
    return {
      version: 1,
      language,
      sourceHash,
      updatedAt,
      sections: [],
    };
  }

  const buckets = new Map(MEMORY_SUMMARY_SECTION_KEYS.map((key) => [key, []]));
  const seenNormalized = new Set();

  for (const memory of validMemories) {
    const cleanText = memory.text.replace(/\s+/g, " ").trim();
    const dedupeKey = cleanText.toLocaleLowerCase("az");
    if (seenNormalized.has(dedupeKey)) continue;
    seenNormalized.add(dedupeKey);

    const sectionKey = classifyMemorySectionKey(memory);
    buckets.get(sectionKey).push(cleanText);
  }

  const sections = [];
  for (const key of MEMORY_SUMMARY_SECTION_KEYS) {
    const bullets = buckets.get(key);
    if (!bullets.length) continue;
    sections.push({
      key,
      title: MEMORY_SUMMARY_SECTION_TITLES[key][language] || MEMORY_SUMMARY_SECTION_TITLES[key].en,
      lead: FALLBACK_LEADS[key][language] || FALLBACK_LEADS[key].en,
      bullets,
    });
  }

  return {
    version: 1,
    language,
    sourceHash,
    updatedAt,
    sections,
  };
}

function buildSynthesisInstructions(language) {
  const langLabel = language === "en" ? "English" : "Azerbaijani";
  return [
    "You are Helmer's Memory Summary synthesizer.",
    "Convert the user's raw memory entries into a structured, readable Memory Summary JSON object.",
    "",
    "STRICT ZERO DATA LOSS RULES:",
    "1. Preserve 100% of all names, forms of address, locations, language rules, negative constraints/prohibitions, project/business details, target audiences, technologies, workflows, and dates.",
    "2. Only merge exact or near-duplicate statements. NEVER drop a distinct fact or constraint.",
    "3. NEVER invent, extrapolate, or add facts that are not explicitly present in the raw memories.",
    `4. Write in ${langLabel} (matching the primary language of the user's memories), using direct, concrete second-person style ("Sən..." in Azerbaijani or "You..." in English).`,
    "5. Avoid corporate boilerplate, filler intros, and AI disclaimers.",
    "6. Use ONLY these 4 section keys, in this exact order, and OMIT any section that has no relevant facts:",
    '   - "identity_communication" (title: "Identity & Communication"): name, form of address, location, languages, communication style, and explicit prohibitions/constraints.',
    '   - "ventures_strategic_focus" (title: "Ventures & Strategic Focus"): projects, business context, audiences, and strategic goals.',
    '   - "technical_product_stack" (title: "Technical & Product Stack"): technologies, tools, workflows, and design/product principles.',
    '   - "personal_operational_context" (title: "Personal & Operational Context"): daily habits, schedules, and other operational notes.',
    "7. For each included section, provide:",
    "   - `lead`: a single concise 1-line summary sentence.",
    "   - `bullets`: concrete, readable bullet strings where key terms/names/constraints are emphasized with **bold** markdown.",
  ].join("\n");
}

function normalizeSynthesizedSections(rawSections, language) {
  const byKey = new Map();
  for (const sec of Array.isArray(rawSections) ? rawSections : []) {
    if (!sec || !MEMORY_SUMMARY_SECTION_KEYS.includes(sec.key)) continue;
    const bullets = Array.isArray(sec.bullets)
      ? sec.bullets.map((b) => String(b || "").replace(/\s+/g, " ").trim()).filter(Boolean)
      : [];
    if (!bullets.length) continue;
    const lead = String(sec.lead || "").replace(/\s+/g, " ").trim()
      || FALLBACK_LEADS[sec.key][language]
      || FALLBACK_LEADS[sec.key].en;
    byKey.set(sec.key, {
      key: sec.key,
      title: MEMORY_SUMMARY_SECTION_TITLES[sec.key][language] || MEMORY_SUMMARY_SECTION_TITLES[sec.key].en,
      lead,
      bullets,
    });
  }

  return MEMORY_SUMMARY_SECTION_KEYS
    .filter((key) => byKey.has(key))
    .map((key) => byKey.get(key));
}

/**
 * Synthesizes a structured Memory Summary from raw memories using Helmer's AI routing layer,
 * falling back to deterministic zero-data-loss synthesis if AI routing is unavailable.
 */
export async function synthesizeMemorySummary({
  memories = [],
  language = "az",
  ownerId = null,
  signal = undefined,
  routeFn = routeStructuredGeneration,
} = {}) {
  const validMemories = Array.isArray(memories)
    ? memories.filter((m) => m && typeof m.text === "string" && m.text.trim().length > 0)
    : [];
  const detectedLanguage = detectMemoriesLanguage(validMemories, language);
  const sourceHash = computeMemoriesSourceHash(validMemories);
  const updatedAt = new Date().toISOString();

  if (!validMemories.length) {
    return {
      version: 1,
      language: detectedLanguage,
      sourceHash,
      updatedAt,
      sections: [],
    };
  }

  if (typeof routeFn !== "function") {
    return buildDeterministicMemorySummary(validMemories, detectedLanguage);
  }

  const serializedMemories = validMemories
    .map((m, index) => `${index + 1}. [${m.category || "general"}] ${m.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");

  try {
    const routed = await routeFn({
      schema: MemorySummaryOutputSchema,
      name: "memory_summary",
      instructions: buildSynthesisInstructions(detectedLanguage),
      input: `Raw memories (${validMemories.length} entries):\n${serializedMemories}`,
      maxOutputTokens: 2048,
      reasoning: "low",
      ownerId,
      signal,
    });

    const parsed = routed?.data || routed;
    const sections = normalizeSynthesizedSections(parsed?.sections, parsed?.language || detectedLanguage);
    if (!sections.length) {
      return buildDeterministicMemorySummary(validMemories, detectedLanguage);
    }

    return {
      version: 1,
      language: parsed?.language === "en" || parsed?.language === "az" ? parsed.language : detectedLanguage,
      sourceHash,
      updatedAt,
      sections,
    };
  } catch (error) {
    assertExecutionActive(error, signal);
    // Graceful zero-data-loss fallback when AI provider is offline or unavailable
    return buildDeterministicMemorySummary(validMemories, detectedLanguage);
  }
}
