export const AGENT_HANDOFF_REASONS = Object.freeze(["planner", "build", "research", "workspace"]);

const MAX_HANDOFF_PROMPT_CHARS = 10000;

const TRIVIAL_GREETING_PATTERN = /^(?:salam|hello|hi|hey|merhaba|selam|hola|привет|здравствуй(?:те)?|necəsən|how\s+are\s+you|nasılsın|qu[eé]\s+tal|как\s+дела|sağ\s+ol|təşəkkür(?:lər)?|thanks|thank\s+you|teşekkür(?:ler)?|gracias|спасибо|ok|okay|yaxşı|tamam|bəli|yes|xeyr|no|test)[!?.…\s]*$/i;

const DEFINITIONAL_QUESTION_PATTERN = /(?:^\s*(?:what\s+is|what\s+are|how\s+to|how\s+do\s+(?:you|i)|explain|define|tell\s+me\s+about|qu[eé]\s+es|c[oó]mo\s+(?:se\s+)?(?:puede|hacer)|что\s+такое|как\s+(?:можно\s+)?(?:сделать|приоритизировать))\b|\b(?:nədir|nə\s+deməkdir|necə\s+\S+\s+olar|izah\s+et|nedir|nasıl\s+yapılır)\s*[?.!]*$)/i;

const PERSONAL_OWNERSHIP_PATTERN = /(?:mənim\b|tapşırıqlarım|brief-?lərim|briflərim|strategiyalarım|layihələrim|çatlarım|iş\s+mühitim|workspace-?im|\bmy\b|\bmis\b|görevlerim|stratejilerim|brief'?lerim|projelerim|çalışma\s+alanım|мои\b|мо[её]\b)/i;

const EXPLICIT_ACTION_VERB_PATTERN = /(?:nəzərdən\s+keçir|prioritetləşdir|sırala|icra\s+et|əlavə\s+et|yarat|yenilə|tamamla|sil|başlat|hazırla|yoxla|göstər|apar|\b(?:review|prioriti[sz]e|create|add|update|complete|finish|delete|remove|run|execute|launch|start|check|list|show|audit|compare|organize)\b|önceliklendir|incele|ekle|oluştur|güncelle|tamamla|başlat|revisar|priorizar|crear|añadir|agregar|actualizar|completar|ejecutar|провер[ьить]|приоритизиру[йть]|созда[йть]|добав[ьить]|обнов[иить]|заверш[иить]|выполн[иить]|запуст[иить]|провед[иить])/i;

const WRITE_OR_BULK_TASK_ACTION_PATTERN = /(?:yeni\s+tapşırıq|tapşırıq\s+(?:yarat|əlavə\s+et|yaz|sil|tamamla|yenilə)|tapşırıqlarım|açıq\s+tapşırıq|gecikmiş\s+tapşırıq|planner|\b(?:create|add|new|delete|remove|complete|mark|prioriti[sz]e|list|all|open|overdue|pending)\b.*\btasks?\b|\bmy\s+tasks\b|görevlerim|yeni\s+görev|görev\s+(?:ekle|oluştur|sil|tamamla)|mis\s+tareas|tareas\s+(?:abiertas|pendientes)|crear\s+(?:una\s+)?tarea|мои\s+задач|открытые\s+задач|созда[йть]\s+(?:нов\w+\s+)?задач|добав[ьить]\s+задач)/i;

const WRITE_OR_BULK_BUILD_ACTION_PATTERN = /(?:brief-?lərim|briflərim|strategiyalarım|saxlanılmış\s+strategiya|build[\s'-]?(?:də|da|ə|a)|yeni\s+(?:build\s+)?(?:brief|brif)|\b(?:my|saved|all)\s+(?:strategies|briefs|build\s+briefs)\b|\b(?:start|run|launch|create)\s+(?:a\s+|new\s+)?(?:build|brief)\b|\bin\s+build\b|stratejilerim|brief'?lerim|build'?de|mis\s+(?:estrategias|briefs)|estrategias\s+guardadas|мои\s+(?:стратегии|брифы)|сохран[её]нные\s+стратегии)/i;

const PLANNER_HANDOFF_PATTERN = new RegExp(
  [
    // AZ
    "(?:açıq|aktiv|gecikmiş|bugünkü|həftəlik|bütün|mövcud|mənim)?\\s*tapşırıqlarım(?:a|ı|ın|da|dan)?",
    "(?:açıq|gecikmiş|aktiv)\\s+tapşırıq(?:lar)?",
    "tapşırıq(?:lar)?(?:ı|ım|ımı)\\s+(?:nəzərdən\\s+keçir|prioritetləşdir|sırala|yenilə|tamamla|sil|göstər|yoxla)",
    "(?:yeni\\s+)?tapşırıq\\s+(?:yarat|əlavə\\s+et|yaz|planla)",
    "\\bplanner(?:[\\s'-]?(?:də|da|ə|a|dən|dan|im|in))?\\b.*(?:tapşırıq|task|görev|tarea|задач|yarat|əlavə|bax|göstər|yenilə|sil|prioritet|check|review|list|add|create|update|open|sync)",
    // EN
    "\\b(?:my|open|active|overdue|pending|upcoming|planner)\\s+tasks?\\b",
    "\\b(?:create|add|update|complete|finish|close|delete|remove|prioriti[sz]e|review|check|list|show|organize)\\s+(?:a\\s+|new\\s+|my\\s+|all\\s+|the\\s+)?(?:open\\s+|pending\\s+|overdue\\s+|planner\\s+)?tasks?\\b",
    "\\b(?:to|in|from)\\s+(?:my\\s+)?planner\\b",
    // TR
    "(?:açık|aktif|gecikmiş|bekleyen|tüm|mevcut|benim)?\\s*görevlerim(?:i|e|de|den)?",
    "(?:açık|gecikmiş)\\s+görevler",
    "(?:yeni\\s+)?görev\\s+(?:ekle|oluştur|güncelle|tamamla|sil|önceliklendir)",
    // ES
    "\\b(?:mis|las)\\s+tareas(?:\\s+(?:abiertas|pendientes|vencidas))?\\b",
    "\\btareas\\s+(?:abiertas|pendientes|vencidas)\\b",
    "\\b(?:crear|añadir|agregar|actualizar|completar|eliminar|priorizar|revisar)\\s+(?:una\\s+|nueva\\s+|mis\\s+)?tareas?\\b",
    // RU
    "(?:мои|открытые|активные|просроченные|текущие)\\s+задач[иуам]*",
    "(?:созда[йть]|добав[ьить]|обнов[иить]|заверш[иить]|удал[иить]|приоритизиру[йть]|провер[ьить])\\s+(?:нов\\w+\\s+|мои\\s+|открыт\\w+\\s+)?задач",
  ].join("|"),
  "i",
);

const RESEARCH_HANDOFF_PATTERN = new RegExp(
  [
    "\\bdeep\\s+research\\b",
    "dərin\\s+araşdırma(?:ya|nı|sını|lar)?",
    "derin\\s+araştırma",
    "investigaci[oó]n\\s+profunda",
    "глубок\\w+\\s+исследован",
    "(?:hərtərəfli|tam|ətraflı|comprehensive|full|in-depth|kapsamlı|exhaustiv\\w*|полн\\w+)\\s+(?:bazar|rəqib|market|competitor|pazar|rakip|mercado|рынк\\w*|конкурент\\w*)\\s+(?:araşdırma|research|araştırma|investigaci[oó]n|исследован)",
  ].join("|"),
  "i",
);

const BUILD_HANDOFF_PATTERN = new RegExp(
  [
    // AZ
    "(?:saxlanılmış|mövcud|mənim|bütün)?\\s*(?:strategiyalarım(?:a|ı|da|dan)?|brief-?lərim(?:ə|i|də|dən)?|briflərim(?:ə|i|də|dən)?)",
    "saxlanılmış\\s+strategiya(?:lar)?",
    "\\bbuild[\\s'-]?(?:də|da|ə|a)\\s+(?:yarat|hazırla|başlat|işə\\s+sal|saxla|yenilə|bax)",
    "(?:yeni\\s+)?(?:build\\s+)?(?:brief|brif)\\s+(?:yarat|hazırla|yaz|yenilə|yoxla|nəzərdən\\s+keçir)",
    // EN
    "\\b(?:my|saved|existing|all)\\s+(?:strategies|briefs|build\\s+briefs)\\b",
    "\\b(?:start|run|launch|create|generate|update|review|check|list|compare)\\s+(?:a\\s+|new\\s+|my\\s+|the\\s+)?(?:build\\s+)?(?:briefs?|saved\\s+strateg(?:y|ies))\\b",
    "\\b(?:in|using|via)\\s+build\\b",
    // TR
    "(?:kayıtlı|mevcut|tüm|benim)?\\s*(?:stratejilerim(?:i|e|de)?|brief'?lerim(?:i|e|de)?)",
    "\\bbuild'?de\\s+(?:oluştur|başlat|hazırla|güncelle)",
    "(?:yeni\\s+)?brief\\s+(?:oluştur|hazırla|güncelle|incele)",
    // ES
    "\\b(?:mis|las)\\s+(?:estrategias|briefs)(?:\\s+guardadas)?\\b",
    "\\bestrategias\\s+guardadas\\b",
    "\\b(?:crear|generar|actualizar|revisar)\\s+(?:un\\s+|nuevo\\s+|mis\\s+)?briefs?\\b",
    // RU
    "(?:мои|сохран[её]нные|все|текущие)\\s+(?:стратегии|брифы)",
    "(?:созда[йть]|обнов[иить]|провер[ьить]|подготов[ьить])\\s+(?:нов\\w+\\s+|мои\\s+)?бриф",
  ].join("|"),
  "i",
);

const WORKSPACE_HANDOFF_PATTERN = new RegExp(
  [
    "\\bhelmer\\s+agent\\b",
    // AZ
    "iş\\s+mühitim(?:ə|i|də|dən)?",
    "workspace-?im(?:ə|i|də)?",
    "saxlanılmış\\s+məlumatlarım",
    "bütün\\s+layihələrim",
    "keçmiş\\s+çatlarım",
    "çoxaddımlı\\s+(?:icra|iş|proses)",
    "avtomatik\\s+icra\\s+et",
    // EN
    "\\b(?:my\\s+workspace|workspace\\s+data|across\\s+my\\s+workspace|my\\s+recent\\s+chats|my\\s+projects|multi-?step\\s+(?:execution|workflow|action)|execute\\s+this\\s+end-?to-?end|run\\s+this\\s+in\\s+agent)\\b",
    // TR
    "çalışma\\s+alanım(?:a|ı|da)?",
    "kayıtlı\\s+verilerim",
    "tüm\\s+projelerim",
    "geçmiş\\s+sohbetlerim",
    "çok\\s+adımlı\\s+(?:yürütme|işlem)",
    // ES
    "\\b(?:mi\\s+espacio\\s+de\\s+trabajo|datos\\s+de\\s+mi\\s+workspace|mis\\s+proyectos|mis\\s+chats\\s+recientes|ejecuci[oó]n\\s+multipaso)\\b",
    // RU
    "мо[её]\\s+рабоч\\w+\\s+пространств",
    "данные\\s+рабочего\\s+пространства",
    "мои\\s+проекты",
    "мои\\s+недавние\\s+чаты",
    "многошагов\\w+\\s+выполнен",
  ].join("|"),
  "i",
);

/**
 * Sanitize a persisted or incoming agentHandoff metadata payload.
 * @param {unknown} value
 * @returns {{ prompt: string, reason: "planner" | "build" | "research" | "workspace" } | null}
 */
export function sanitizeAgentHandoff(value) {
  if (!value || typeof value !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (value);
  const rawPrompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  const rawReason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (!rawPrompt || !AGENT_HANDOFF_REASONS.includes(rawReason)) return null;
  return {
    prompt: rawPrompt.slice(0, MAX_HANDOFF_PROMPT_CHARS),
    reason: /** @type {"planner" | "build" | "research" | "workspace"} */ (rawReason),
  };
}

/**
 * Detect whether an Ask prompt requests agentic/workspace work outside Ask's scope
 * and should surface a Gemini-style handoff suggestion to Helmer Agent.
 *
 * @param {{
 *   prompt?: string,
 *   isGuest?: boolean,
 *   restrictedFeature?: boolean,
 *   hasStrategyContext?: boolean,
 *   hasBriefContext?: boolean,
 *   hasTaskContext?: boolean,
 * }} options
 * @returns {{ prompt: string, reason: "planner" | "build" | "research" | "workspace" } | null}
 */
export function detectAskAgentHandoff({
  prompt = "",
  isGuest = false,
  restrictedFeature = false,
  hasStrategyContext = false,
  hasBriefContext = false,
  hasTaskContext = false,
} = {}) {
  if (isGuest || restrictedFeature) return null;
  const cleanPrompt = String(prompt || "").trim();
  if (cleanPrompt.length < 6 || TRIVIAL_GREETING_PATTERN.test(cleanPrompt)) return null;

  const isDefinitional = DEFINITIONAL_QUESTION_PATTERN.test(cleanPrompt);
  const hasPersonalOwnership = PERSONAL_OWNERSHIP_PATTERN.test(cleanPrompt);
  const hasExplicitAction = EXPLICIT_ACTION_VERB_PATTERN.test(cleanPrompt);

  if (isDefinitional && !hasPersonalOwnership && !hasExplicitAction) {
    return null;
  }

  const matchesPlanner = PLANNER_HANDOFF_PATTERN.test(cleanPrompt);
  const matchesResearch = RESEARCH_HANDOFF_PATTERN.test(cleanPrompt);
  const matchesBuild = BUILD_HANDOFF_PATTERN.test(cleanPrompt);
  const matchesWorkspace = WORKSPACE_HANDOFF_PATTERN.test(cleanPrompt);

  const domainCount = [matchesPlanner, matchesResearch, matchesBuild].filter(Boolean).length;
  if (domainCount >= 2 || matchesWorkspace) {
    return {
      prompt: cleanPrompt.slice(0, MAX_HANDOFF_PROMPT_CHARS),
      reason: "workspace",
    };
  }

  if (matchesPlanner) {
    if (hasTaskContext && !WRITE_OR_BULK_TASK_ACTION_PATTERN.test(cleanPrompt)) {
      return null;
    }
    return {
      prompt: cleanPrompt.slice(0, MAX_HANDOFF_PROMPT_CHARS),
      reason: "planner",
    };
  }

  if (matchesResearch) {
    return {
      prompt: cleanPrompt.slice(0, MAX_HANDOFF_PROMPT_CHARS),
      reason: "research",
    };
  }

  if (matchesBuild) {
    if ((hasStrategyContext || hasBriefContext) && !WRITE_OR_BULK_BUILD_ACTION_PATTERN.test(cleanPrompt)) {
      return null;
    }
    return {
      prompt: cleanPrompt.slice(0, MAX_HANDOFF_PROMPT_CHARS),
      reason: "build",
    };
  }

  return null;
}
