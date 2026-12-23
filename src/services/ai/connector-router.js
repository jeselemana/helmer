const EXTERNAL_CONNECTORS = Object.freeze(["github", "google-drive"]);

const GENERIC_REPO_STOPWORDS = new Set([
  "app", "web", "api", "dev", "src", "main", "test", "docs", "doc", "new", "old",
  "pro", "bot", "sdk", "cli", "lib", "core", "data", "site", "blog", "home", "demo",
  "repo", "code", "file", "plan", "brief", "note", "notes", "work", "my", "the", "and",
]);

const GENERIC_FILE_STOPWORDS = new Set([
  "file", "document", "sheet", "notes", "note", "plan", "brief", "draft", "final",
  "report", "data", "list", "table", "copy", "test", "temp", "untitled", "new",
  "fayl", "sənəd", "cədvəl", "qeyd", "hesabat", "planı",
  "dosya", "belge", "tablo", "rapor", "archivo", "documento", "tabla", "informe",
  "файл", "документ", "таблица", "отчет", "отчёт", "план", "черновик",
]);

const SMALLTALK_RE = /^(?:salam|salamlar|hello|hi|hey|merhaba|selam|hola|привет|здравствуй(?:те)?|necəsən|how\s+are\s+you|nasılsın|qu[eé]\s+tal|как\s+дела|sağ\s+ol(?:un)?|təşəkkür(?:lər)?|thanks|thank\s+you|teşekkür(?:ler)?|gracias|спасибо|ok|okay|yaxşı|tamam|bəli|yes|xeyr|no|test|bye|hələlik|görüşərik|пока)[!?.…\s]*$/iu;

// Conceptual / definitional questions across az, en, tr, es, ru.
// Never trigger connectors unless personal ownership, live-state cue, URL, or a cached repo/file name matches.
const CONCEPTUAL_GUARD_RE = /(?:(?<![\p{L}\p{N}])(?:nədir|nə\s+deməkdir|nə\s+işə\s+yarayır|necə\s+(?:işləyir|qurulur|edilir|istifadə\s+olunur|yaradılır|yazılır)|fərqi\s+nədir|izah\s+et|what\s+is(?:\s+[\p{L}\p{N}_'-]+){0,4}\s+used\s+for|what\s+is|what\s+are|what\s+does|how\s+does|how\s+to\s+(?:use|create|make|do|build|set\s*up)|how\s+do\s+(?:i|you)\s+(?:use|create|make|set\s*up)|explain\s+(?:how|what)|define|nedir|ne\s+demek|ne\s+işe\s+yarar|nasıl\s+(?:çalışır|yapılır|kullanılır|kurulur)|farkı\s+nedir|qu[eé]\s+es|para\s+qu[eé]\s+sirve|c[oó]mo\s+(?:funciona|se\s+usa|crear|hacer|configurar)|explica\s+(?:qu[eé]|c[oó]mo)|что\s+такое|зачем\s+нуж(?:ен|на|но|ны)|для\s+чего\s+нуж(?:ен|на|но|ны)|как\s+(?:работает|использовать|создать|сделать|настроить)|объясни\s+(?:что|как)|в\s+ч[её]м\s+разница)(?![\p{L}\p{N}]))/iu;

// Live temporal / state qualifiers and locative connector forms that distinguish
// real repo/file status questions (e.g. "Son commit nədir?", "Repoda nə var?")
// from abstract definitions (e.g. "GitHub nədir?", "git commit nə işə yarayır?").
const LIVE_STATE_CUE_RE = /(?<![\p{L}\p{N}])(?:son|axırıncı|ən\s+son|açıq|bağlı|bugünkü|latest|last|recent|current|open|closed|açık|kapalı|güncel|[uú]ltim[oa]s?|recientes?|abiert[oa]s?|cerrad[oa]s?|последн[а-яё]*|текущ[а-яё]*|открыт[а-яё]*|закрыт[а-яё]*|repo(?:['’-]?da(?:k[ıi])?|sunda(?:k[ıi])?)|github(?:['’-]?da(?:k[ıi])?)|drive(?:['’-]?d[aə](?:k[ıi])?))(?![\p{L}\p{N}])/iu;

const PERSONAL_OWNERSHIP_RE = /(?<![\p{L}\p{N}])(?:mənim|bizim|repom(?:u|da|un|a)?|faylım(?:ı|da|ın|a)?|fayllarım(?:ı|da|ın)?|sənədim(?:i|də)?|sənədlərim(?:i|də)?|cədvəlim(?:i|də)?|kodum(?:u|da)?|my|our|mine|benim|bizim|depom(?:u|da)?|dosyam(?:ı|da)?|dosyalarım(?:ı|da)?|mi|mis|nuestro|nuestros|мой|моя|моё|мои|наш|наши)(?![\p{L}\p{N}])/iu;

// Tier 1 Strong GitHub signals (5 languages, Unicode- and suffix-safe — no ASCII \b)
const GITHUB_URL_RE = /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}/i;
const GITHUB_STRONG_RE = /(?<![\p{L}\p{N}])(?:github(?:['’-]?[a-zəıiöüçşğ]+)?|(?:pull|merge)\s+requests?(?:['’-]?[a-zəıiöüçşğ]+)?|(?:commit|kommit)(?!ment|ments|tee|tees|ted|ting)(?:['’-]?[a-zəıiöüçşğ]+)?|коммит[а-яё]*|repozitoriy[a-zəıiöüçşğ]*|repo(?:s|m(?:da|dan|a|u)?|da(?:k[ıi])?|dan|ya|yu|sunda(?:k[ıi])?|sunu|lar(?:ı|ım|a|da|dan|ın|ım)?|['’-][a-zəıiöüçşğ]+)?|repositor(?:y|ies|io|ios)|репозитори[а-яё]*|git\s+(?:log|diff|blame|branch(?:es)?|status|commit(?:s)?|push|pull|history|tarixçə[a-zəıiöüçşğ]*|geçmiş[a-zçğıöşü]*|historial|истори[а-яё]*|repozitoriy[a-zəıiöüçşğ]*|repo[a-zəıiöüçşğ]*|dəyişiklik[a-zəıiöüçşğ]*)|tarixçə[a-zəıiöüçşğ]*\s+(?:git|commit|kommit)|истори[а-яё]*\s+(?:git|коммит[а-яё]*)|branch(?:es|ing|['’-]?[a-zəıiöüçşğ]+)?|ветк[а-яё]*|codebase|kod\s+bazas[ıi]|source\s+code|kaynak\s+kod|c[oó]digo\s+fuente|исходн[а-яё]+\s+код)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:PR|MR)\s*#\d+|(?<![\p{L}\p{N}])issue\s*#\d+|(?<![\p{L}\p{N}])(?:open|closed|latest|recent|açıq|bağlı|son|açık|abiertos?|cerrados?|открыт[а-яё]+|последн[а-яё]+)\s+(?:issues?|PRs?|pull\s+requests?|commits?|kommit[a-zəıiöüçşğ]*|branch(?:es)?)(?:['’-]?[a-zəıiöüçşğ]+)?(?![\p{L}\p{N}])/iu;
const GITHUB_DEPO_CODE_RE = /(?<![\p{L}\p{N}])(?:depo(?:lar|m|da|dan|su|sunu)?|depolarım(?:ı|da)?)(?![\p{L}\p{N}]).*(?:kod|commit|pr|issue|branch|fayl|dosya|incele|göster|kontrol)|(?:kod|commit|pr|issue|branch|incele|göster|kontrol).*(?<![\p{L}\p{N}])(?:depo(?:lar|m|da|dan|su|sunu)?|depolarım(?:ı|da)?)(?![\p{L}\p{N}])/iu;

const SOURCE_PATH_RE = /(?:^|[\s"'`(])(?:(?:src|app|lib|server|client|public|test|tests|scripts|config|docs|packages)\/[A-Za-z0-9._/-]+|[A-Za-z0-9._-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|rb|php|css|html|json|ya?ml|toml|sql|sh)|Dockerfile|Makefile)(?:$|[\s"'`),.:;?!])/i;
const CODE_INSPECT_VERB_RE = /(?<![\p{L}\p{N}])(?:oxu|yoxla|bax|göstər|analiz|təhlil|tap|düzəlt|müqayisə|izah\s+et\s+bu|read|check|inspect|review|show|open|view|analyze|find|debug|fix|diff|oku|incele|kontrol\s+et|göster|bul|leer|revisar|inspeccionar|mostrar|analizar|buscar|прочитай|проверь|посмотри|покажи|проанализируй|найди|изучи)(?![\p{L}\p{N}])/iu;

// Tier 1 Strong Google Drive signals (5 languages, Unicode- and suffix-safe)
const GDRIVE_URL_RE = /https?:\/\/(?:drive|docs)\.google\.com\/[^\s]+/i;
const GDRIVE_STRONG_RE = /(?<![\p{L}\p{N}])(?:google\s+drive(?:['’-]?[a-zəıiöüçşğ]+)?|gdrive(?:['’-]?[a-zəıiöüçşğ]+)?|google\s+docs?(?:['’-]?[a-zəıiöüçşğ]+)?|google\s+sheets?(?:['’-]?[a-zəıiöüçşğ]+)?|google\s+slides?(?:['’-]?[a-zəıiöüçşğ]+)?|drive['’-]?d(?:a|ə|an|ən|ak[ıi]|əki|aki|e|en)?|en\s+(?:mi\s+|google\s+)?drive|гугл\s+(?:диск[а-яё]*|докс?|таблиц[а-яё]*)|на\s+(?:гугл\s+)?диске|с\s+(?:гугл\s+)?диска|в\s+(?:гугл\s+)?диске)(?![\p{L}\p{N}])/iu;

// Thread stickiness continuation cues (5 languages)
const THREAD_FOLLOWUP_RE = /(?<![\p{L}\p{N}])(?:bəs|digər|o\s+biri|ikinci|üçüncü|növbəti|həmin|bu\s+fayl|bu\s+sənəd|bu\s+cədvəl|bu\s+repo|son\s+commit|daha\s+ətraflı|davam\s+et|what\s+about|and\s+(?:the\s+)?(?:other|next|second|latest)|that\s+file|this\s+file|that\s+repo|this\s+repo|those\s+commits|also\s+check|same\s+file|same\s+repo|peki|diğer|ikinci\s+sayfa|sonraki|o\s+dosya|bu\s+dosya|bu\s+depo|y\s+(?:el\s+)?(?:otro|siguiente|segundo)|ese\s+archivo|este\s+archivo|ese\s+repo|а\s+(?:ещ[её]|что\s+насч[её]т)|друг(?:ой|ая|ом)|следующ|втор(?:ой|ая|ом)|эт(?:от|ом)\s+файл|эт(?:от|ом)\s+репо)(?![\p{L}\p{N}])/iu;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeForMatch(value) {
  return String(value || "").toLowerCase().trim();
}

function hasWholeToken(haystackLower, token) {
  const clean = normalizeForMatch(token);
  if (!clean || clean.length < 3) return false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(clean)}(?![\\p{L}\\p{N}_-])`, "iu");
  return re.test(haystackLower);
}

function matchCachedRepoName(promptLower, cachedRepoNames = []) {
  if (!Array.isArray(cachedRepoNames) || cachedRepoNames.length === 0) return false;
  for (const raw of cachedRepoNames.slice(0, 60)) {
    const full = normalizeForMatch(typeof raw === "string" ? raw : (raw?.fullName || ""));
    const name = normalizeForMatch(typeof raw === "string" ? (full.includes("/") ? full.split("/")[1] : full) : (raw?.name || ""));
    if (full && full.includes("/") && promptLower.includes(full)) {
      return true;
    }
    if (name && name.length >= 3 && !GENERIC_REPO_STOPWORDS.has(name) && hasWholeToken(promptLower, name)) {
      return true;
    }
  }
  return false;
}

function matchCachedDriveFileName(promptLower, cachedDriveFileNames = []) {
  if (!Array.isArray(cachedDriveFileNames) || cachedDriveFileNames.length === 0) return false;
  for (const raw of cachedDriveFileNames.slice(0, 60)) {
    const fullName = normalizeForMatch(typeof raw === "string" ? raw : (raw?.name || ""));
    if (!fullName || fullName.length < 3) continue;
    const stem = fullName.replace(/\.[a-z0-9]{1,6}$/i, "").trim();
    if (fullName.length >= 4 && !GENERIC_FILE_STOPWORDS.has(fullName) && promptLower.includes(fullName)) {
      return true;
    }
    if (stem && stem.length >= 4 && !GENERIC_FILE_STOPWORDS.has(stem)) {
      if (hasWholeToken(promptLower, stem) || promptLower.includes(stem)) {
        // Multi-word or distinctive (>=5 chars) stem match avoids short generic collisions.
        if (stem.includes(" ") || stem.includes("-") || stem.includes("_") || stem.length >= 5) {
          return true;
        }
      }
    }
  }
  return false;
}

function extractRecentUsedConnectors(threadMessages = []) {
  if (!Array.isArray(threadMessages) || threadMessages.length === 0) return [];
  const assistantMsgs = threadMessages.filter((m) => m && m.role === "assistant").slice(-2);
  const found = new Set();
  for (const msg of assistantMsgs) {
    const list = Array.isArray(msg.usedConnectors)
      ? msg.usedConnectors
      : (Array.isArray(msg.agentRun?.usedConnectors) ? msg.agentRun.usedConnectors : []);
    for (const id of list) {
      if (EXTERNAL_CONNECTORS.includes(id)) found.add(id);
    }
  }
  return [...found];
}

/**
 * Pure, zero-latency (<1ms) deterministic connector intent router across az, en, tr, es, ru.
 * Returns ONLY connectors that are currently connected and strongly signalled by the prompt.
 */
export function detectConnectorIntent({
  prompt = "",
  threadMessages = [],
  connectedConnectors = [],
  cachedRepoNames = [],
  cachedDriveFileNames = [],
} = {}) {
  const cleanPrompt = String(prompt || "").trim();
  const empty = { connectors: [], confidence: {}, reasons: {} };
  if (!cleanPrompt || SMALLTALK_RE.test(cleanPrompt)) return empty;

  const connected = new Set(
    (Array.isArray(connectedConnectors) ? connectedConnectors : []).filter((id) => EXTERNAL_CONNECTORS.includes(id))
  );
  if (connected.size === 0) return empty;

  const promptLower = cleanPrompt.toLowerCase();
  const isConceptual = CONCEPTUAL_GUARD_RE.test(cleanPrompt);
  const hasOwnership = PERSONAL_OWNERSHIP_RE.test(cleanPrompt);
  const hasLiveStateCue = LIVE_STATE_CUE_RE.test(cleanPrompt);
  const isPurelyConceptual = isConceptual && !hasOwnership && !hasLiveStateCue;

  const selected = [];
  const confidence = {};
  const reasons = {};

  // GitHub evaluation
  if (connected.has("github")) {
    const hasUrl = GITHUB_URL_RE.test(cleanPrompt);
    const hasRepoMatch = matchCachedRepoName(promptLower, cachedRepoNames);
    const hasStrongKw = GITHUB_STRONG_RE.test(cleanPrompt) || GITHUB_DEPO_CODE_RE.test(cleanPrompt);
    const hasPathWithVerb = SOURCE_PATH_RE.test(cleanPrompt) && CODE_INSPECT_VERB_RE.test(cleanPrompt);

    if (hasUrl) {
      selected.push("github");
      confidence.github = "high";
      reasons.github = "github_url";
    } else if (hasRepoMatch) {
      selected.push("github");
      confidence.github = "high";
      reasons.github = "cached_repo_match";
    } else if (hasPathWithVerb && !isPurelyConceptual) {
      selected.push("github");
      confidence.github = "high";
      reasons.github = "source_path_inspect";
    } else if (hasStrongKw && !isPurelyConceptual) {
      selected.push("github");
      confidence.github = "high";
      reasons.github = "github_keyword";
    }
  }

  // Google Drive evaluation
  if (connected.has("google-drive")) {
    const hasUrl = GDRIVE_URL_RE.test(cleanPrompt);
    const hasFileMatch = matchCachedDriveFileName(promptLower, cachedDriveFileNames);
    const hasStrongKw = GDRIVE_STRONG_RE.test(cleanPrompt);

    if (hasUrl) {
      selected.push("google-drive");
      confidence["google-drive"] = "high";
      reasons["google-drive"] = "drive_url";
    } else if (hasFileMatch) {
      selected.push("google-drive");
      confidence["google-drive"] = "high";
      reasons["google-drive"] = "cached_drive_file_match";
    } else if (hasStrongKw && !isPurelyConceptual) {
      selected.push("google-drive");
      confidence["google-drive"] = "high";
      reasons["google-drive"] = "drive_keyword";
    }
  }

  // Thread stickiness for short contextual follow-ups when no direct Tier 1 match fired.
  if (selected.length === 0 && cleanPrompt.length <= 260 && !isPurelyConceptual && THREAD_FOLLOWUP_RE.test(cleanPrompt)) {
    const recent = extractRecentUsedConnectors(threadMessages).filter((id) => connected.has(id));
    for (const id of recent) {
      selected.push(id);
      confidence[id] = "medium";
      reasons[id] = "thread_stickiness";
    }
  }

  return { connectors: selected, confidence, reasons };
}

/**
 * Combines Tier 0 explicit @ selection with Tier 1 zero-LLM auto-routing.
 * Zero Redis/R2 calls when prompt is smalltalk and no explicit connectors were attached.
 */
export async function resolveConnectorRouting({
  prompt = "",
  explicitConnectors = [],
  threadMessages = [],
  ownerId = null,
  githubConnector = null,
  googleDriveConnector = null,
  smalltalk = false,
} = {}) {
  const normalizedExplicit = [...new Set(
    (Array.isArray(explicitConnectors) ? explicitConnectors : []).filter((id) => EXTERNAL_CONNECTORS.includes(id))
  )];

  const cleanPrompt = String(prompt || "").trim();
  if ((smalltalk || !cleanPrompt || SMALLTALK_RE.test(cleanPrompt)) && normalizedExplicit.length === 0) {
    return {
      connectors: [],
      explicitConnectors: [],
      autoConnectors: [],
      confidence: {},
      reasons: {},
      githubStatus: null,
      driveStatus: null,
      preloadedDriveFiles: null,
    };
  }

  // Read statuses (and cached repo names / authorized Drive files) in parallel.
  const [ghStatus, driveStatus, cachedRepos, driveFiles] = await Promise.all([
    githubConnector?.getStatus && ownerId
      ? githubConnector.getStatus(ownerId).catch(() => null)
      : (githubConnector?.isConnected && ownerId
        ? githubConnector.isConnected(ownerId).then((connected) => ({
            connected,
            status: connected ? "connected" : "disconnected",
          })).catch(() => null)
        : Promise.resolve(null)),
    googleDriveConnector?.getStatus && ownerId
      ? googleDriveConnector.getStatus(ownerId).catch(() => null)
      : Promise.resolve(null),
    githubConnector?.getCachedRepos && ownerId && !normalizedExplicit.includes("github")
      ? githubConnector.getCachedRepos(ownerId).catch(() => [])
      : Promise.resolve([]),
    googleDriveConnector?.listAuthorizedFiles && ownerId
      ? googleDriveConnector.listAuthorizedFiles(ownerId, { requireConnected: false }).catch(() => null)
      : Promise.resolve(null),
  ]);

  const connectedForAuto = [];
  if (!normalizedExplicit.includes("github") && ghStatus?.connected === true && ghStatus?.status !== "needs_reauth") {
    connectedForAuto.push("github");
  }
  if (!normalizedExplicit.includes("google-drive") && driveStatus?.status === "connected") {
    connectedForAuto.push("google-drive");
  }

  const detected = connectedForAuto.length > 0
    ? detectConnectorIntent({
        prompt: cleanPrompt,
        threadMessages,
        connectedConnectors: connectedForAuto,
        cachedRepoNames: Array.isArray(cachedRepos) ? cachedRepos : [],
        cachedDriveFileNames: Array.isArray(driveFiles?.files) ? driveFiles.files : [],
      })
    : { connectors: [], confidence: {}, reasons: {} };

  const autoConnectors = detected.connectors;
  const connectors = [...new Set([...normalizedExplicit, ...autoConnectors])];

  return {
    connectors,
    explicitConnectors: normalizedExplicit,
    autoConnectors,
    confidence: detected.confidence,
    reasons: detected.reasons,
    githubStatus: ghStatus,
    driveStatus,
    preloadedDriveFiles: driveFiles && Array.isArray(driveFiles.files) ? driveFiles : null,
  };
}
