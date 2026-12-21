import { executionContext } from '../security/privacy-policy.js';
import { isGroundedStrategyRecord, isGroundedAssistantMessage } from './grounded-chat-retention.js';

const STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "but", "can", "for", "from", "how", "into", "our", "that", "the", "their", "this", "what", "when", "with", "your",
  "amma", "artıq", "bəlkə", "bir", "biraz", "biz", "bizim", "bu", "buna", "bunun", "çünki", "daha", "də", "edə", "edir", "et", "etmək", "həm", "hansı", "hər", "ilə", "kimi", "mən", "mənim", "mənə", "necə", "nə", "nəyə", "olan", "olaraq", "olmaq", "olur", "onlar", "onların", "siz", "sizin", "üçün", "və", "ya", "yaxud", "yoxsa",
]);

const AZ_SUFFIX_REGEX = /(?:dakı|dəki|lıq|lik|luq|lük|sız|siz|suz|süz|dan|dən|da|də|ya|yə|a|ə|ın|in|un|ün|nın|nin|nun|nün|nı|ni|nu|nü|ı|i|u|ü|lar|lər|mız|miz|muz|müz|nız|niz|nuz|nüz|m|n)$/u;

function stemToken(token) {
  let stemmed = token;
  for (let i = 0; i < 2; i++) {
    if (stemmed.length <= 3) break;
    const stripped = stemmed.replace(AZ_SUFFIX_REGEX, "");
    if (stripped.length >= 3 && stripped !== stemmed) {
      stemmed = stripped;
    } else {
      break;
    }
  }
  return stemmed;
}

export function tokens(value) {
  const rawTokens = String(value || "")
    .toLocaleLowerCase("az")
    .match(/[\p{L}\p{N}]+/gu)
    ?.filter((token) => token.length >= 2 && !STOP_WORDS.has(token)) || [];

  const tokenSet = new Set();
  for (const token of rawTokens) {
    if (token.length >= 3) {
      tokenSet.add(token.length > 8 ? token.slice(0, 8) : token);
      const stemmed = stemToken(token);
      if (stemmed.length >= 3) tokenSet.add(stemmed);
    }
  }
  return tokenSet;
}

export function relevance(queryTokens, value) {
  if (!queryTokens.size || !value) return 0;
  const candidateTokens = tokens(value);
  let matches = 0;
  for (const token of queryTokens) {
    const matched = [...candidateTokens].some((candidate) => (
      candidate === token
      || (Math.min(candidate.length, token.length) >= 4
        && (candidate.startsWith(token) || token.startsWith(candidate)))
    ));
    if (matched) matches += 1;
  }
  return matches;
}

function asksForUserName(value) {
  const normalized = String(value || "").toLocaleLowerCase("az");
  return /\b(adım|adımı|adımısa|adımın|adınız|ismim|ismimi)\b/u.test(normalized)
    || /\bmən kiməm\b/u.test(normalized)
    || /\b(my name|who am i|do you know my name)\b/i.test(normalized);
}

const EXPLICIT_CROSS_CHAT_RECALL_RE = /(?:əvvəlki\s+(?:söhbət|çat|chat|mesaj|plan|strategiya|brif|analiz|qeyd|danışıq)|keçən\s+(?:dəfə|söhbət|həftə|ay|gün)|daha\s+əvvəl\s+(?:yaz|danış|dem|soruş|saxla)|saxladığım\s+(?:strategiya|plan|brif)|yaddaş(?:da|ında)?\s+(?:nə\s+var|saxla|qeyd)|haqqımda\s+nə\s+bilirsən|previous\s+(?:chat|conversation|strategy|plan|session|discussion)|earlier\s+(?:chat|conversation|strategy)|last\s+time|remember\s+when|what\s+do\s+you\s+know\s+about\s+me|saved\s+strateg)/iu;

export function isExplicitCrossChatRecall(value) {
  const clean = String(value || "").trim();
  if (!clean) return false;
  return asksForUserName(clean) || EXPLICIT_CROSS_CHAT_RECALL_RE.test(clean);
}

const TRIVIAL_SINGLE_WORDS = new Set([
  "salam", "salamlar", "günaydın", "necəsən", "necəsiniz", "təşəkkür", "təşəkkürlər",
  "minnətdaram", "aydındır", "tamam", "yaxşı", "əla", "super", "bəli", "hə", "xeyr",
  "yox", "oldu", "sağol", "sağolun", "hi", "hello", "hey", "thanks", "ok", "okay",
  "clear", "yes", "no", "sure", "cool", "great", "understood", "bye", "hələlik", "görüşərik",
]);

const TRIVIAL_PHRASE_RE = /^(?:sabahınız\s+xeyir|axşamınız\s+xeyir|çox\s+sağ\s+ol(?:un)?|sağ\s+ol(?:un)?|təşəkkür\s+edirəm|başa\s+düşdüm|işlər\s+necədir|nə\s+var\s+nə\s+yox|sən\s+kimsən|nə\s+iş\s+görürsən|səni\s+kim\s+yaradıb|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|thank\s+you|thanks\s+a\s+lot|got\s+it|who\s+are\s+you|davam\s+et|davam|bunu\s+qısalt|daha\s+qısa(?:\s+yaz)?|qısalt|xülasə\s+et|təkrarla|nümunə\s+ver|continue|go\s+ahead|shorter|summarize)$/iu;

const TRIVIAL_GREETING_OR_ACK_PHRASE_RE = /^(?:sabahınız\s+xeyir|axşamınız\s+xeyir|çox\s+sağ\s+ol(?:un)?|sağ\s+ol(?:un)?|təşəkkür\s+edirəm|başa\s+düşdüm|işlər\s+necədir|nə\s+var\s+nə\s+yox|sən\s+kimsən|nə\s+iş\s+görürsən|səni\s+kim\s+yaradıb|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|thank\s+you|thanks\s+a\s+lot|got\s+it|who\s+are\s+you)$/iu;

function isClauseOnlyTrivial(value, phraseRegex) {
  const clean = String(value || "").trim();
  if (!clean) return true;
  if (clean.length > 160) return false;
  const clauses = clean.split(/[,;!?.\n—-]+/).map((c) => c.trim()).filter(Boolean);
  if (!clauses.length) return true;
  return clauses.every((clause) => {
    if (phraseRegex.test(clause)) return true;
    const words = clause.toLocaleLowerCase("az").split(/\s+/).filter(Boolean);
    return words.length > 0 && words.every((w) => TRIVIAL_SINGLE_WORDS.has(w));
  });
}

function isTrivialConversationalMessage(value) {
  const clean = String(value || "").trim();
  if (!clean) return true;
  if (asksForUserName(clean)) return false;
  return isClauseOnlyTrivial(clean, TRIVIAL_PHRASE_RE);
}

const PERSONAL_OR_ORG_REFERENCE_RE = /(?<![\p{L}\p{N}])(?:mən|mənim|mənə|məni|məndə|məndən|biz|bizim|bizə|bizi|bizdə|bizdən|öz|özüm|özümüz|brend[a-zəıiöüçşğ]*|şirkət[a-zəıiöüçşğ]*|layihə[a-zəıiöüçşğ]*|mağaza[a-zəıiöüçşğ]*|komanda[a-zəıiöüçşğ]*|profil[a-zəıiöüçşğ]*|məhsul[a-zəıiöüçşğ]*|xidmət[a-zəıiöüçşğ]*|sayt[a-zəıiöüçşğ]*|tətbiq[a-zəıiöüçşğ]*|my|our|ours|we|us|brand[a-z]*|company|companies|business[a-z]*|project[a-z]*|team|startup|store|shop|product[a-z]*|service[a-z]*)(?![\p{L}\p{N}])/iu;

const BUSINESS_DOMAIN_INTENT_RE = /(?<![\p{L}\p{N}])(?:strategiy[a-zəıiöüçşğ]*|marketinq[a-zəıiöüçşğ]*|satış[a-zəıiöüçşğ]*|müştəri[a-zəıiöüçşğ]*|hədəf[a-zəıiöüçşğ]*|auditoriy[a-zəıiöüçşğ]*|rəqib[a-zəıiöüçşğ]*|rəqabət[a-zəıiöüçşğ]*|bazar[a-zəıiöüçşğ]*|reklam[a-zəıiöüçşğ]*|kampaniy[a-zəıiöüçşğ]*|qiymət[a-zəıiöüçşğ]*|büdcə[a-zəıiöüçşğ]*|gəlir[a-zəıiöüçşğ]*|mənfəət[a-zəıiöüçşğ]*|xərc[a-zəıiöüçşğ]*|roi|roas|cac|ltv|kpi|okr|funnel|qıf|konversiy[a-zəıiöüçşğ]*|trafik[a-zəıiöüçşğ]*|seo|smm|kontent[a-zəıiöüçşğ]*|məzmun[a-zəıiöüçşğ]*|sloqan[a-zəıiöüçşğ]*|şüar[a-zəıiöüçşğ]*|başlıq[a-zəıiöüçşğ]*|usp|mövqelən[a-zəıiöüçşğ]*|böyümə[a-zəıiöüçşğ]*|inkişaf[a-zəıiöüçşğ]*|analiz[a-zəıiöüçşğ]*|təhlil[a-zəıiöüçşğ]*|plan[a-zəıiöüçşğ]*|prioritet[a-zəıiöüçşğ]*|icra[a-zəıiöüçşğ]*|swot|təklif[a-zəıiöüçşğ]*|brif[a-zəıiöüçşğ]*|post|reels|tiktok|instagram|facebook|linkedin|youtube|google\s+ads|meta\s+ads|e-?ticarət|ecommerce|b2b|b2c|saas|fintech|startap[a-zəıiöüçşğ]*|investor[a-zəıiöüçşğ]*|pitch|monetizasiy[a-zəıiöüçşğ]*|abunə[a-zəıiöüçşğ]*|retention|churn|onboarding|lead|marja|margin|pricing|budget|revenue|profit|growth|marketing|sales|customer[a-z]*|client[a-z]*|audience|competitor[a-z]*|market|campaign[a-z]*|strategy|strategies|strategic|conversion|branding|launch|copywriting|headline|slogan|ad|ads|value\s+proposition|go-to-market|gtm)(?![\p{L}\p{N}])/iu;

const FOLLOWUP_CONTINUATION_RE = /(?<![\p{L}\p{N}])(?:bunu|bunun|buna|bundan|onu|onun|ona|burada|yuxarıda|bənd[a-zəıiöüçşğ]*|hissə[a-zəıiöüçşğ]*|addım[a-zəıiöüçşğ]*|variant[a-zəıiöüçşğ]*|davam|izah|detal[a-zəıiöüçşğ]*|ətraflı|nümunə[a-zəıiöüçşğ]*|alternativ[a-zəıiöüçşğ]*|this|that|above|step|point|more|detail[a-z]*|explain|example[a-z]*|continue)(?![\p{L}\p{N}])/iu;

function hasProfileTokenOverlap(userMessage, settings) {
  if (!settings || typeof settings !== "object") return false;
  const queryTokens = tokens(userMessage);
  if (!queryTokens.size) return false;
  const profileParts = [
    settings.brandName,
    settings.industry,
    settings.primaryMarket,
    settings.targetAudience,
    ...(Array.isArray(settings.memories) ? settings.memories.slice(0, 15).map((m) => m?.text) : []),
  ].filter((part) => typeof part === "string" && part.trim());
  if (!profileParts.length) return false;
  return relevance(queryTokens, profileParts.join(" ")) > 0;
}

export function shouldSkipPersonalizationForMessage({
  userMessage = "",
  user = null,
  hasAttachedContext = false,
  isFollowup = false,
} = {}) {
  if (hasAttachedContext) return false;
  const clean = String(userMessage || "").trim();
  if (!clean) return true;
  if (isExplicitCrossChatRecall(clean)) return false;
  if (isClauseOnlyTrivial(clean, TRIVIAL_GREETING_OR_ACK_PHRASE_RE)) return true;
  if (PERSONAL_OR_ORG_REFERENCE_RE.test(clean)) return false;
  if (BUSINESS_DOMAIN_INTENT_RE.test(clean)) return false;
  if (hasProfileTokenOverlap(clean, user?.settings)) return false;
  if (isFollowup && FOLLOWUP_CONTINUATION_RE.test(clean)) return false;
  return true;
}

function selectRelevantMemories(memories, userMessage, maxCount = 5, clipLength = 140, minRelevance = 0) {
  if (!Array.isArray(memories) || !memories.length) return [];
  const queryTokens = tokens(userMessage);
  const scored = memories.map((m, idx) => {
    const text = String(m?.text || "");
    const rel = queryTokens.size ? relevance(queryTokens, text) : 0;
    const isConstraint = m?.category === "constraint" ? 1 : 0;
    return { m, idx, rel, isConstraint };
  });
  scored.sort((a, b) => b.rel - a.rel || b.isConstraint - a.isConstraint || a.idx - b.idx);
  return scored.filter(item => item.rel >= minRelevance).slice(0, maxCount).map(({ m }) => {
    const categoryLabel = CATEGORY_LABELS[m.category] || "Qeyd";
    return `• [${categoryLabel}]: ${clip(m.text, clipLength)}`;
  });
}

function clip(value, length = 420) {
  const clean = String(value || "")
    .replace(/[<>]/g, (character) => character === "<" ? "&lt;" : "&gt;")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > length ? `${clean.slice(0, length - 1)}…` : clean;
}

export const TONE_DIRECTIVES = Object.freeze({
  professional: "Üslub [Peşəkar və Analitik]: Cavabları və təklifləri dəqiq biznes arqumentləri, strukturlaşdırılmış təhlil və rəsmi marketinq terminləri ilə təqdim et. Fərziyyələri aydın fərqləndir.",
  direct: "Üslub [Cəsarətli və Satış Yönümlü]: Dəqiq birbaşa cavablar (direct-response), güclü başlıqlar, yüksək dönüşümlü çağırışlar (CTA) və nəticəyə fokuslanmış kommersiya arqumentləri təqdim et.",
  creative: "Üslub [Yaradıcı və Cəsarətli]: Standart şablonlardan kənara çıx. Cəlbedici, fərqləndirici marketinq ideyaları, maraqlı hook-lar, viral potensialı olan konseptlər və təsirli şüarlar təklif et.",
  executive: "Üslub [İcraçı və Qısa]: Giriş və lüzumsuz mətni at. Yüksək səviyyəli xülasələr, konkret tapşırıq bölgüsü, qısa maddələr və dərhal tətbiq oluna bilən icra addımları ver.",
  concise: "Üslub [Qısa və İcra Yönümlü]: Giriş, nəzəriyyə və ümumi cümlələri at. Birbaşa konkret icra addımları, qısa bəndlər və dərhal tətbiq oluna bilən həllər ver.",
  friendly: "Üslub [Dostcasına və İzahlı]: Səmimi, dəstəkləyici və anlaşıqlı dildən istifadə et. Mürəkkəb marketinq konsepsiyalarını sadə nümunələrlə izah et.",
  data_driven: "Üslub [Nəticə və Satış Yönümlü]: Əsas diqqəti dönüşüm (conversion), ROAS, CAC, satış qıfı və ölçülə bilən KPI-lara yönəlt. Hər bir təklifin kommersiya gəlirliliyini əsaslandır.",
});

export const CATEGORY_LABELS = Object.freeze({
  business: "Biznes Faktı",
  audience: "Hədəf Kütlə",
  preference: "Üstünlük",
  constraint: "Məhdudiyyət / Qadağa",
  general: "Ümumi Qeyd",
});

const BUILD_TONE_LABELS = Object.freeze({
  professional: "Peşəkar və analitik",
  direct: "Cəsarətli və satış yönümlü",
  creative: "Yaradıcı və hekayəçi",
  executive: "İcraçı və qısa",
  concise: "Qısa və icra yönümlü",
  friendly: "Dostcasına və izahlı",
  data_driven: "Nəticə və satış yönümlü",
});

// Authenticated settings are already loaded: no LLM, history, or profile repository lookup.
// Consent must be checked before reading any brand or tone value.
export function buildStrategyPersonalizationContext({ user }) {
  if (!user) return "";
  const settings = user.settings && typeof user.settings === "object" ? user.settings : {};
  if (settings.personalIntelligence !== true || settings.strategyPersonalization !== true) return "";

  const lines = [];
  if (settings.brandName) lines.push(`Brand: ${clip(settings.brandName, 100)}`);
  if (settings.industry) lines.push(`Industry: ${clip(settings.industry, 100)}`);
  if (settings.primaryMarket) lines.push(`Primary market: ${clip(settings.primaryMarket, 100)}`);
  if (settings.targetAudience) lines.push(`Target audience: ${clip(settings.targetAudience, 300)}`);

  const tone = BUILD_TONE_LABELS[settings.tone];
  if (tone) lines.push(`Tone: ${tone}`);
  if (!lines.length) return "";

  return `\n\nUse only this minimal user-configured profile when relevant to the strategy. Do not infer additional personal context.\n<build_profile>\n${lines.join("\n")}\n</build_profile>`;
}

const USER_CONTEXT_CACHE_TTL_MS = 90 * 1000;
const MAX_CACHED_TENANTS = 250;
const MAX_INDEXED_CHATS = 25;
const MAX_INDEXED_STRATEGIES = 20;
const tenantContextCache = new Map();

export function invalidateUserContextCache(ownerId) {
  if (!ownerId) {
    tenantContextCache.clear();
    return;
  }
  tenantContextCache.delete(ownerId);
}

export function syncCachedTenantChats(ownerId, rawChats) {
  if (!ownerId) return;
  const cached = tenantContextCache.get(ownerId);
  if (!cached) return;
  cached.allChats = Array.isArray(rawChats)
    ? rawChats
        .filter((c) => c && !c.deleted && c.scope !== "agent" && c.ownerId === ownerId && Array.isArray(c.messages))
        .sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))
        .slice(0, MAX_INDEXED_CHATS)
    : [];
  cached.timestamp = Date.now();
}

async function loadTenantContextData(ownerId, chatRepository, strategyRepository) {
  const now = Date.now();
  const cached = tenantContextCache.get(ownerId);
  if (
    cached &&
    now - cached.timestamp < USER_CONTEXT_CACHE_TTL_MS &&
    cached.chatRepoRef === chatRepository &&
    cached.strategyRepoRef === strategyRepository &&
    (!chatRepository || typeof chatRepository.getById === "function") &&
    (!strategyRepository || typeof strategyRepository.getById === "function")
  ) {
    return {
      allChats: cached.allChats,
      allStrategies: cached.allStrategies,
      groundedStrategyIds: cached.groundedStrategyIds,
      fromCache: true,
    };
  }

  const [rawChats, rawStrategies] = await Promise.all([
    chatRepository?.readAll ? chatRepository.readAll(ownerId).catch(() => []) : [],
    strategyRepository?.readAll ? strategyRepository.readAll(ownerId).catch(() => []) : [],
  ]);

  const allChats = Array.isArray(rawChats)
    ? rawChats
        .filter((c) => c && !c.deleted && c.scope !== "agent" && c.ownerId === ownerId && Array.isArray(c.messages))
        .sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))
        .slice(0, MAX_INDEXED_CHATS)
    : [];

  const ownerStrategies = Array.isArray(rawStrategies)
    ? rawStrategies
        .filter((s) => s && !s.deleted && s.ownerId === ownerId)
        .sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))
    : [];

  const groundedStrategyIds = new Set(
    ownerStrategies.filter((strategy) => isGroundedStrategyRecord(strategy) && strategy.id).map((strategy) => strategy.id)
  );

  const allStrategies = ownerStrategies.slice(0, MAX_INDEXED_STRATEGIES);

  if (tenantContextCache.size >= MAX_CACHED_TENANTS) {
    const oldestKey = tenantContextCache.keys().next().value;
    if (oldestKey) tenantContextCache.delete(oldestKey);
  }

  tenantContextCache.set(ownerId, {
    timestamp: now,
    chatRepoRef: chatRepository,
    strategyRepoRef: strategyRepository,
    allChats,
    allStrategies,
    groundedStrategyIds,
  });

  return { allChats, allStrategies, groundedStrategyIds, fromCache: false };
}

export async function getRelevantUserContext({
  ownerId,
  userMessage,
  currentChatId = "",
  chatRepository,
  strategyRepository = undefined,
  userProfile = null,
  maxItems = 4,
}) {
  if (!ownerId || !userMessage) return "";
  const queryTokens = tokens(userMessage);
  if (!queryTokens.size) return "";

  const { allChats, allStrategies, groundedStrategyIds, fromCache } = await loadTenantContextData(ownerId, chatRepository, strategyRepository);
  const candidates = [];

  for (const chat of allChats) {
    if (chat.deleted || chat.ownerId !== ownerId || chat.id === currentChatId || !Array.isArray(chat.messages)) continue;
    if (chat.strategyId && groundedStrategyIds.has(chat.strategyId)) continue;
    if (chat.messages.some((message) => isGroundedAssistantMessage(message))) continue;
    for (const message of chat.messages) {
      if (message?.role !== "user" || typeof message.content !== "string") continue;
      const score = relevance(queryTokens, message.content);
      if (score > 0) {
        candidates.push({
          score,
          updatedAt: chat.updatedAt || chat.createdAt || "",
          label: `Əvvəlki istifadəçi qeydi (${clip(chat.title, 80) || "söhbət"})`,
          value: clip(message.content),
          resourceKey: chat.id ? `chat:${chat.id}` : null,
          sourceType: "chat",
          sourceId: chat.id,
          exists: chatRepository?.getById
            ? async () => {
                const live = await chatRepository.getById(chat.id, ownerId, { coalesce: true });
                return Boolean(
                  live &&
                  !live.deleted &&
                  !live.messages?.some(isGroundedAssistantMessage) &&
                  !(live.strategyId && groundedStrategyIds.has(live.strategyId))
                );
              }
            : null,
        });
      }
    }
  }

  for (const strategy of allStrategies) {
    if (strategy.deleted || strategy.ownerId !== ownerId || isGroundedStrategyRecord(strategy)) continue;
    const searchable = `${strategy.title || ""} ${strategy.brief || ""} ${strategy.context?.business || ""} ${strategy.context?.targetAudience || ""}`;
    const score = relevance(queryTokens, searchable);
    if (score > 0) {
      candidates.push({
        score: score * 1.2,
        updatedAt: strategy.updatedAt || strategy.createdAt || "",
        label: `Yadda saxlanmış strategiya (${clip(strategy.title, 80) || "strategiya"})`,
        value: clip(strategy.brief || strategy.context?.business || strategy.summary),
        resourceKey: strategy.id ? `strategy:${strategy.id}` : null,
        sourceType: "strategy",
        sourceId: strategy.id,
        exists: strategyRepository?.getById
          ? async () => {
              const live = await strategyRepository.getById(strategy.id, ownerId, { coalesce: true });
              return Boolean(live && !live.deleted && !isGroundedStrategyRecord(live));
            }
          : null,
      });
    }
  }

  if (!candidates.length && asksForUserName(userMessage) && userProfile?.fullName) {
    candidates.push({
      score: 1,
      updatedAt: "",
      label: "Hesabda saxlanmış ad",
      value: clip(userProfile.fullName, 80),
    });
  }

  const ranked = candidates
    .sort((a, b) => b.score - a.score || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  let selected;
  if (fromCache && ranked.length) {
    // Revalidate only matching top candidates (deduplicated per resource) rather than all 45 cached records.
    const liveRevalidations = new Map();
    const revalidateResource = (type, id) => {
      const key = `${type}:${id}`;
      if (!liveRevalidations.has(key)) {
        const loader = type === "chat"
          ? chatRepository?.getById?.(id, ownerId, { coalesce: true })
          : strategyRepository?.getById?.(id, ownerId, { coalesce: true });
        liveRevalidations.set(key, Promise.resolve(loader).catch(() => null));
      }
      return liveRevalidations.get(key);
    };
    selected = [];
    for (let i = 0; i < ranked.length && selected.length < maxItems; ) {
      const needed = maxItems - selected.length;
      const batch = ranked.slice(i, i + needed);
      i += batch.length;
      const resolved = await Promise.all(batch.map(async (item) => {
        if (!item.sourceId || !item.sourceType) return item;
        const fresh = await revalidateResource(item.sourceType, item.sourceId);
        if (!fresh || fresh.deleted || fresh.ownerId !== ownerId) return null;
        if (item.sourceType === "strategy") {
          if (isGroundedStrategyRecord(fresh)) return null;
          return {
            ...item,
            label: `Yadda saxlanmış strategiya (${clip(fresh.title, 80) || "strategiya"})`,
            value: clip(fresh.brief || fresh.context?.business || fresh.summary),
          };
        }
        if (Array.isArray(fresh.messages) && fresh.messages.some(isGroundedAssistantMessage)) {
          return null;
        }
        if (fresh.strategyId) {
          if (groundedStrategyIds.has(fresh.strategyId)) return null;
          if (typeof strategyRepository?.getById === "function") {
            const linkedStrategy = await revalidateResource("strategy", fresh.strategyId);
            if (linkedStrategy && isGroundedStrategyRecord(linkedStrategy)) return null;
          }
        }
        return {
          ...item,
          label: `Əvvəlki istifadəçi qeydi (${clip(fresh.title, 80) || "söhbət"})`,
        };
      }));
      for (const entry of resolved) {
        if (entry && selected.length < maxItems) selected.push(entry);
      }
    }
  } else {
    selected = ranked.slice(0, maxItems);
  }
  if (!selected.length) return "";
  const execution = executionContext.getStore();
  if (execution?.ownerId === ownerId) {
    const seenResourceKeys = new Set();
    const uniqueChecks = [];
    for (const item of selected) {
      if (!item.exists) continue;
      if (item.resourceKey) {
        if (seenResourceKeys.has(item.resourceKey)) continue;
        seenResourceKeys.add(item.resourceKey);
      }
      uniqueChecks.push(item.exists);
    }
    execution.resourceChecks = [...(execution.resourceChecks || []), ...uniqueChecks];
  }

  return selected.map((item) => `- ${item.label}: ${item.value}`).join("\n");
}

export async function buildPersonalizationContext({
  user,
  userMessage = "",
  currentChatId = "",
  chatRepository = null,
  strategyRepository = null,
  mode = "ask",
  compact = false,
  isFollowup = false,
  hasAttachedContext = false,
  minimizeProfile = false,
}) {
  if (!user) return "";
  if (mode === "strategy") return buildStrategyPersonalizationContext({ user });

  const settings = user.settings && typeof user.settings === "object" ? user.settings : {};
  if (settings.personalIntelligence !== true) return "";

  // SSO profile names may come from provider claims and are restricted to account use.
  const profileName = user.googleSub ? "" : user.fullName;
  const followupTurn = Boolean(isFollowup || currentChatId);
  const skipRetrieval = shouldSkipPersonalizationForMessage({ userMessage, user, hasAttachedContext, isFollowup: followupTurn });
  if (skipRetrieval && !minimizeProfile) {
    return "";
  }

  const sections = [];

  const profileLines = [];
  const toneKey = settings.tone || "professional";
  if (minimizeProfile) {
    const queryTokens = tokens(userMessage);
    const businessRequest = !skipRetrieval && PERSONAL_OR_ORG_REFERENCE_RE.test(userMessage) && BUSINESS_DOMAIN_INTENT_RE.test(userMessage);
    if (asksForUserName(userMessage) && profileName) profileLines.push(`• Ad: ${clip(profileName, 60)}`);
    for (const [label, value] of [
      ["Brend", settings.brandName], ["Sahə", settings.industry],
      ["Bazar", settings.primaryMarket], ["Auditoriya", settings.targetAudience],
    ]) {
      if (value && (businessRequest || relevance(queryTokens, value) > 0)) profileLines.push(`• ${label}: ${clip(value, 120)}`);
    }
    if (settings.tone && settings.tone !== "professional") {
      profileLines.push(`• ${TONE_DIRECTIVES[toneKey] || TONE_DIRECTIVES.professional}`);
    }
  } else if (compact) {
    if (profileName && asksForUserName(userMessage)) profileLines.push(`• Ad: ${clip(profileName, 60)}`);
    if (settings.brandName) profileLines.push(`• Brend: ${clip(settings.brandName, 60)}`);
    if (settings.industry) profileLines.push(`• Sahə: ${clip(settings.industry, 60)}`);
    if (settings.primaryMarket) profileLines.push(`• Bazar: ${clip(settings.primaryMarket, 60)}`);
    profileLines.push(`• Üslub: ${BUILD_TONE_LABELS[toneKey] || BUILD_TONE_LABELS.professional}`);
  } else {
    if (profileName) profileLines.push(`• İstifadəçinin Adı: ${clip(profileName, 80)}`);
    if (settings.brandName) profileLines.push(`• Brend / Layihə: ${clip(settings.brandName, 100)}`);
    if (settings.industry) profileLines.push(`• Fəaliyyət Sahəsi / Sənaye: ${clip(settings.industry, 100)}`);
    if (settings.primaryMarket) profileLines.push(`• Əsas Bazar / Coğrafiya: ${clip(settings.primaryMarket, 100)}`);
    if (settings.targetAudience) profileLines.push(`• Hədəf Auditoriya: ${clip(settings.targetAudience, 300)}`);

    const toneDirective = TONE_DIRECTIVES[toneKey] || TONE_DIRECTIVES.professional;
    profileLines.push(`• ${toneDirective}`);
  }

  if (profileLines.length) {
    sections.push(`[Biznes və Brend Profili]\n${profileLines.join("\n")}`);
  }

  if (settings.customInstructions && settings.customInstructions.trim()) {
    sections.push(`[İstifadəçinin Xüsusi Təlimatları]\n${clip(settings.customInstructions, minimizeProfile ? 1000 : compact ? 500 : 1500)}`);
  }

  if ((!minimizeProfile || !skipRetrieval) && Array.isArray(settings.memories) && settings.memories.length) {
    const memoryLines = minimizeProfile
      ? selectRelevantMemories(settings.memories, userMessage, 3, 160, 1)
      : compact
      ? selectRelevantMemories(settings.memories, userMessage, 5, 140)
      : settings.memories.slice(0, 15).map((m) => {
          const categoryLabel = CATEGORY_LABELS[m.category] || "Qeyd";
          return `• [${categoryLabel}]: ${clip(m.text, 250)}`;
        });
    if (memoryLines.length) {
      sections.push(`[Aktiv Yaddaş Qeydləri]\n${memoryLines.join("\n")}`);
    }
  }

  const allowCrossChat = (!minimizeProfile || !skipRetrieval) && settings.modelImprovement === true &&
    settings.autoContext !== false &&
    userMessage &&
    !isTrivialConversationalMessage(userMessage) &&
    (!followupTurn || isExplicitCrossChatRecall(userMessage)) &&
    (chatRepository || strategyRepository);

  if (allowCrossChat) {
    const relevantExcerpts = await getRelevantUserContext({
      ownerId: user.id,
      userMessage,
      currentChatId,
      chatRepository,
      strategyRepository,
      userProfile: { fullName: profileName },
      maxItems: compact || minimizeProfile ? 2 : 4,
    });
    if (relevantExcerpts) {
      sections.push(`[Əlaqəli Əvvəlki Fəaliyyət Konteksti]\n${relevantExcerpts}`);
    }
  }

  if (!sections.length) return "";

  const header = compact || minimizeProfile
    ? "\n\nActive user Personal Experience summary (apply tone/relevant constraints lightly without echoing):"
    : "\n\nThe user has enabled Personal Experience (Fərdiləşdirilmiş təcrübə). Apply the verified brand profile, preferred tone, custom instructions, and relevant context below to tailor your answer/strategy specifically to their business. Personalize naturally without unnecessarily echoing or reciting these system instructions back to the user.";
  return `${header}\n<user_personalization_context>\n${sections.join("\n\n")}\n</user_personalization_context>`;
}
