/// <reference path="../types/browser.d.ts" />

export const A2UI_CHART_TYPES = Object.freeze([
  "bar",
  "line",
  "area",
  "donut",
  "sparkline",
  "kpi",
]);

export const A2UI_MODEL_COMPONENT_TYPES = Object.freeze([
  "summary",
  "info_card",
  "list",
  "status",
  "actions",
  "chart",
  "table",
  "tabs",
  "timeline",
  "modal",
  "choice_picker",
  "slider",
  "date_picker",
  "prompt_card",
  "row",
  "column",
  "divider",
  "icon",
]);

export const A2UI_CATALOG_TYPES = Object.freeze([
  "approval_card",
  ...A2UI_MODEL_COMPONENT_TYPES,
]);

export const A2UI_ACTION_TYPES = Object.freeze([
  "follow_up",
  "copy",
  "open_url",
  "open_connectors",
]);

export const A2UI_ICON_NAMES = Object.freeze([
  "check",
  "check-circle",
  "alert",
  "info",
  "clock",
  "calendar",
  "sparkles",
  "search",
  "chart",
  "file",
  "folder",
  "link",
  "arrow-right",
  "shield",
  "star",
  "zap",
  "target",
  "layers",
  "code",
  "mail",
  "globe",
  "users",
  "trending-up",
  "trending-down",
]);

export const A2UI_MAX_LAYOUT_DEPTH = 3;
export const A2UI_MAX_CHILDREN_PER_LAYOUT = 8;
const A2UI_MAX_TOTAL_NODES = 48;

const SUMMARY_TONES = new Set(["neutral", "info", "success", "warning"]);
const INFO_TONES = new Set(["neutral", "accent", "success", "warning", "danger"]);
const LIST_VARIANTS = new Set(["bullet", "numbered", "checklist", "sources"]);
const LIST_ITEM_STATUSES = new Set(["todo", "in_progress", "done"]);
const STATUS_STATES = new Set(["working", "pending", "success", "warning", "error", "neutral"]);
const ACTION_STYLES = new Set(["primary", "secondary"]);
const CHART_TYPE_SET = new Set(A2UI_CHART_TYPES);
const TABLE_ALIGNS = new Set(["left", "center", "right"]);
const LAYOUT_GAPS = new Set(["xs", "sm", "md", "lg"]);
const LAYOUT_ALIGNS = new Set(["start", "center", "end", "stretch"]);
const LAYOUT_JUSTIFIES = new Set(["start", "center", "end", "between"]);
const DIVIDER_SPACINGS = new Set(["sm", "md", "lg"]);
const ICON_NAME_SET = new Set(A2UI_ICON_NAMES);
const ICON_SIZES = new Set(["sm", "md", "lg"]);
const ICON_TONES = new Set(["default", "muted", "accent", "success", "warning", "danger"]);

/** @type {Record<string, Array<{ tag?: string, d?: string, cx?: number, cy?: number, r?: number, x?: number, y?: number, width?: number, height?: number, rx?: number }>>} */
const A2UI_ICON_SHAPES = Object.freeze({
  check: [{ d: "M20 6 9 17l-5-5" }],
  "check-circle": [
    { tag: "circle", cx: 12, cy: 12, r: 9.5 },
    { d: "m9 12 2 2 4-4" },
  ],
  alert: [
    { d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" },
    { d: "M12 9v4" },
    { d: "M12 17h.01" },
  ],
  info: [
    { tag: "circle", cx: 12, cy: 12, r: 9.5 },
    { d: "M12 16v-4" },
    { d: "M12 8h.01" },
  ],
  clock: [
    { tag: "circle", cx: 12, cy: 12, r: 9.5 },
    { d: "M12 7v5l3 2" },
  ],
  calendar: [
    { tag: "rect", x: 3, y: 4, width: 18, height: 18, rx: 2 },
    { d: "M16 2v4" },
    { d: "M8 2v4" },
    { d: "M3 10h18" },
  ],
  sparkles: [
    { d: "M12 3l1.8 4.6L18.5 9.5l-4.7 1.9L12 16l-1.8-4.6L5.5 9.5l4.7-1.9L12 3Z" },
    { d: "M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7L19 15Z" },
  ],
  search: [
    { tag: "circle", cx: 11, cy: 11, r: 7.5 },
    { d: "m20 20-3.8-3.8" },
  ],
  chart: [
    { d: "M3 3v18h18" },
    { d: "M18 17V9" },
    { d: "M13 17V5" },
    { d: "M8 17v-3" },
  ],
  file: [
    { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z" },
    { d: "M14 2v6h6" },
  ],
  folder: [
    { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" },
  ],
  link: [
    { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" },
    { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" },
  ],
  "arrow-right": [
    { d: "M5 12h14" },
    { d: "m13 6 6 6-6 6" },
  ],
  shield: [
    { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" },
  ],
  star: [
    { d: "M12 2.5l2.9 6 6.6.95-4.75 4.65 1.12 6.55L12 17.55 6.13 20.65l1.12-6.55L2.5 9.45l6.6-.95L12 2.5Z" },
  ],
  zap: [
    { d: "M13 2 3 14h9l-1 8 10-12h-9l1-8Z" },
  ],
  target: [
    { tag: "circle", cx: 12, cy: 12, r: 9.5 },
    { tag: "circle", cx: 12, cy: 12, r: 5.5 },
    { tag: "circle", cx: 12, cy: 12, r: 1.5 },
  ],
  layers: [
    { d: "m12 2 9 4.8-9 4.8-9-4.8L12 2Z" },
    { d: "m3 12 9 4.8 9-4.8" },
    { d: "m3 17.2 9 4.8 9-4.8" },
  ],
  code: [
    { d: "m16 18 6-6-6-6" },
    { d: "m8 6-6 6 6 6" },
  ],
  mail: [
    { tag: "rect", x: 2, y: 4, width: 20, height: 16, rx: 2 },
    { d: "m22 7-10 6L2 7" },
  ],
  globe: [
    { tag: "circle", cx: 12, cy: 12, r: 9.5 },
    { d: "M2.5 12h19" },
    { d: "M12 2.5a14.5 14.5 0 0 1 0 19 14.5 14.5 0 0 1 0-19Z" },
  ],
  users: [
    { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" },
    { tag: "circle", cx: 9, cy: 7, r: 3.5 },
    { d: "M22 21v-2a4 4 0 0 0-3-3.87" },
    { d: "M16 3.13a3.5 3.5 0 0 1 0 6.75" },
  ],
  "trending-up": [
    { d: "m22 7-8.5 8.5-5-5L2 17" },
    { d: "M16 7h6v6" },
  ],
  "trending-down": [
    { d: "m22 17-8.5-8.5-5 5L2 7" },
    { d: "M16 17h6v-6" },
  ],
});

const COMPLETED_STATUS_LABELS = new Set([
  "done",
  "completed",
  "complete",
  "finished",
  "checked",
  "tamamlanıb",
  "tamamlanib",
  "tamamlandı",
  "tamamlandi",
  "bitdi",
  "bitib",
  "bitti",
  "completado",
  "completada",
  "hecho",
  "finalizado",
  "terminado",
  "готово",
  "выполнено",
  "завершено",
]);

const IN_PROGRESS_STATUS_LABELS = new Set([
  "in_progress",
  "in progress",
  "in-progress",
  "ongoing",
  "active",
  "working",
  "davam edir",
  "icrada",
  "devam ediyor",
  "en curso",
  "en progreso",
  "в процессе",
  "выполняется",
]);

const TODO_STATUS_LABELS = new Set([
  "todo",
  "to_do",
  "to do",
  "pending",
  "open",
  "gözləyir",
  "gozleyir",
  "bekliyor",
  "pendiente",
  "ожидает",
]);

let chartIdSeq = 0;
let widgetIdSeq = 0;
/** @type {Set<() => void>} */
const activeModalClosers = new Set();

export function closeActiveA2UIModals() {
  for (const closeFn of [...activeModalClosers]) {
    try {
      closeFn();
    } catch {}
  }
  activeModalClosers.clear();
  if (typeof document !== "undefined") {
    for (const node of [...document.querySelectorAll(".agent-a2ui-modal-backdrop")]) {
      node.remove();
    }
  }
}

function normalizeStatusToken(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (COMPLETED_STATUS_LABELS.has(cleaned)) return "done";
  if (IN_PROGRESS_STATUS_LABELS.has(cleaned)) return "in_progress";
  if (TODO_STATUS_LABELS.has(cleaned)) return "todo";
  return null;
}

function resolveChecklistItemState(rawItem, { checkMeta = false } = {}) {
  if (!rawItem || typeof rawItem !== "object") return { status: null, checked: false };
  if (rawItem.checked === true) {
    return { status: "done", checked: true };
  }
  const fromStatus = normalizeStatusToken(rawItem.status);
  if (fromStatus === "done") {
    return { status: "done", checked: true };
  }
  if (checkMeta && rawItem.checked !== false && typeof rawItem.meta === "string") {
    const tokens = rawItem.meta.split(/[·|,•/]+/).map((part) => normalizeStatusToken(part)).filter(Boolean);
    if (tokens.includes("done")) return { status: "done", checked: true };
    if (tokens.includes("in_progress")) return { status: "in_progress", checked: false };
    if (!fromStatus && tokens.includes("todo")) return { status: "todo", checked: false };
  }
  if (fromStatus === "in_progress" || fromStatus === "todo") {
    return { status: fromStatus, checked: false };
  }
  return { status: null, checked: false };
}

function sanitizeIsoDate(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

function sanitizeFieldsList(rawFields, maxItems = 8) {
  const fields = [];
  if (!Array.isArray(rawFields)) return fields;
  for (const f of rawFields.slice(0, maxItems)) {
    if (!f || typeof f !== "object") continue;
    const label = sanitizeA2UIText(f.label, { maxLen: 80 });
    const value = sanitizeA2UIText(f.value, { maxLen: 300 });
    if (label && value) fields.push({ label, value });
  }
  return fields;
}

function sanitizeActionItems(rawActions, maxItems = 4) {
  const actions = [];
  if (!Array.isArray(rawActions)) return actions;
  for (const act of rawActions.slice(0, maxItems)) {
    if (!act || typeof act !== "object") continue;
    const actionType = typeof act.actionType === "string" ? act.actionType.trim() : "";
    if (!A2UI_ACTION_TYPES.includes(actionType)) continue;
    const label = sanitizeA2UIText(act.label, { maxLen: 80 });
    if (!label) continue;
    const style = ACTION_STYLES.has(act.style) ? act.style : "secondary";
    if (actionType === "follow_up") {
      const prompt = sanitizeA2UIText(act.prompt, { maxLen: 1000, preserveNewlines: true });
      if (!prompt) continue;
      actions.push({ actionType, label, style, prompt, copyText: null, url: null });
    } else if (actionType === "copy") {
      const copyText = sanitizeA2UIText(act.copyText || act.label, { maxLen: 6000, preserveNewlines: true });
      if (!copyText) continue;
      actions.push({ actionType, label, style, prompt: null, copyText, url: null });
    } else if (actionType === "open_url") {
      const url = sanitizeA2UIUrl(act.url);
      if (!url) continue;
      actions.push({ actionType, label, style, prompt: null, copyText: null, url });
    } else if (actionType === "open_connectors") {
      actions.push({ actionType, label, style, prompt: null, copyText: null, url: null });
    }
  }
  return actions;
}

function sanitizeListItems(rawItems, { maxItems = 20, variant = "bullet", allowAliases = false } = {}) {
  const items = [];
  if (!Array.isArray(rawItems)) return items;
  for (const item of rawItems.slice(0, maxItems)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const url = sanitizeA2UIUrl(item.url);
    if (variant === "sources" && !url) continue;
    const rawTitle = allowAliases ? (item.title ?? item.label ?? item.heading) : item.title;
    const itemTitle = sanitizeA2UIText(rawTitle, { maxLen: 260 }) || (url ? safeDomain(url) : "");
    if (!itemTitle) continue;
    const rawDesc = allowAliases ? (item.description ?? item.detail ?? item.summary) : item.description;
    const description = sanitizeA2UIText(rawDesc, { maxLen: 400 }) || null;
    const rawMeta = allowAliases ? (item.meta ?? item.date ?? item.time ?? item.stage) : item.meta;
    const meta = sanitizeA2UIText(rawMeta, { maxLen: 120 }) || (variant === "sources" && url ? safeDomain(url) : null);
    const resolved = resolveChecklistItemState(item, { checkMeta: variant === "checklist" || allowAliases });
    items.push({
      title: itemTitle,
      description,
      meta,
      status: resolved.status,
      checked: resolved.checked,
      url,
    });
  }
  return items;
}

function parseSortableNumber(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[₼$€£¥%,\s]/g, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

async function copyTextWithFallback(text, onCopy = null) {
  const payload = String(text ?? "");
  if (!payload) return false;
  if (typeof onCopy === "function") {
    await onCopy(payload);
    return true;
  }
  try {
    if (typeof navigator !== "undefined" && navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }
  if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
  const ta = document.createElement("textarea");
  ta.value = payload;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  try {
    ta.select();
    ta.setSelectionRange(0, payload.length);
    return Boolean(document.execCommand?.("copy"));
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

function formatInteractivePrompt(block, displayValue, rawValue, translate) {
  if (block.promptTemplate) {
    return block.promptTemplate
      .replace(/\{value\}/g, () => String(rawValue))
      .replace(/\{label\}/g, () => String(displayValue));
  }
  if (block.title) {
    return translate("agent.a2ui.selectionReply", { title: block.title, value: displayValue });
  }
  return String(displayValue);
}

function parseFiniteNumber(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(/[,\s]/g, "");
    if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function formatChartNumber(value, unit = "") {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  let numStr;
  if (abs >= 1_000_000_000) numStr = `${(value / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 0 : 1).replace(/\.0$/, "")}B`;
  else if (abs >= 1_000_000) numStr = `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  else if (abs >= 10_000) numStr = `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1).replace(/\.0$/, "")}K`;
  else if (Number.isInteger(value)) numStr = value.toLocaleString("en-US");
  else numStr = Number(value.toFixed(2)).toLocaleString("en-US");
  if (!unit) return numStr;
  if (unit === "%" || unit === "°") return `${numStr}${unit}`;
  if (/^[$€£₼¥]$/.test(unit)) return `${unit}${numStr}`;
  return `${numStr} ${unit}`;
}

function formatAxisTick(value) {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(1)));
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const A2UI_FENCE_OPEN_RE = /```a2ui[ \t]*\r?\n/i;

export function sanitizeA2UIUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString().slice(0, 1000);
  } catch {
    return null;
  }
}

export function sanitizeA2UIText(raw, { maxLen = 600, preserveNewlines = false } = {}) {
  if (raw === null || raw === undefined) return "";
  let text = String(raw).replace(CONTROL_CHARS_RE, preserveNewlines ? "" : " ");
  if (preserveNewlines) {
    text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  } else {
    text = text.replace(/\s+/g, " ").trim();
  }
  if (!text) return "";
  return text.length > maxLen ? text.slice(0, maxLen).trim() : text;
}

function safeId(raw, fallback) {
  const cleaned = sanitizeA2UIText(raw, { maxLen: 80 }).replace(/[^A-Za-z0-9_.:-]/g, "");
  return cleaned || fallback;
}

function safeDomain(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, "").slice(0, 120);
  } catch {
    return "";
  }
}

/**
 * Strictly validates a single model-emitted A2UI block against the locked catalog.
 * Explicitly rejects "approval_card" and any unknown type so models can never spoof
 * server-bound approval cards or inject arbitrary HTML/JS.
 */
export function sanitizeA2UIBlock(raw, fallbackId = "a2ui-0", layoutCtx = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const ctx = layoutCtx || {
    depth: 0,
    nodeBudget: { count: 0 },
    idMap: null,
    visitedIds: new Set(),
    consumedIds: null,
  };
  if (ctx.nodeBudget.count >= A2UI_MAX_TOTAL_NODES) return null;

  const type = typeof raw.type === "string" ? raw.type.trim() : "";
  if (!A2UI_MODEL_COMPONENT_TYPES.includes(type)) return null;
  const id = safeId(raw.id, fallbackId);

  if (type === "row" || type === "column") {
    if (ctx.depth >= A2UI_MAX_LAYOUT_DEPTH) return null;
    if (!Array.isArray(raw.children) || raw.children.length === 0) return null;
    const gap = LAYOUT_GAPS.has(raw.gap) ? raw.gap : "sm";
    const align = LAYOUT_ALIGNS.has(raw.align) ? raw.align : "stretch";
    const justify = type === "row" && LAYOUT_JUSTIFIES.has(raw.justify) ? raw.justify : "start";
    const wrap = type === "row" ? raw.wrap !== false : false;

    ctx.nodeBudget.count += 1;
    const childCtx = {
      depth: ctx.depth + 1,
      nodeBudget: ctx.nodeBudget,
      idMap: ctx.idMap,
      visitedIds: ctx.visitedIds,
      consumedIds: ctx.consumedIds,
    };

    const children = [];
    const ownId = typeof raw.id === "string" ? safeId(raw.id, "") : "";
    if (ownId) ctx.visitedIds.add(ownId);
    try {
      for (let i = 0; i < raw.children.length && children.length < A2UI_MAX_CHILDREN_PER_LAYOUT; i += 1) {
        const entry = raw.children[i];
        if (typeof entry === "string") {
          if (!ctx.idMap) continue;
          const refId = safeId(entry, "");
          if (!refId || ctx.visitedIds.has(refId) || !ctx.idMap.has(refId)) continue;
          ctx.visitedIds.add(refId);
          let resolved = null;
          try {
            resolved = sanitizeA2UIBlock(ctx.idMap.get(refId), refId, childCtx);
          } finally {
            ctx.visitedIds.delete(refId);
          }
          if (resolved) {
            ctx.consumedIds?.add(refId);
            children.push(resolved);
          }
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const resolved = sanitizeA2UIBlock(entry, `${id}-${i}`, childCtx);
          if (resolved) children.push(resolved);
        }
      }
    } finally {
      if (ownId) ctx.visitedIds.delete(ownId);
    }
    if (children.length === 0) return null;
    if (type === "row") {
      return { id, type: "row", gap, align, justify, wrap, children };
    }
    return { id, type: "column", gap, align, children };
  }

  if (type === "divider") {
    const orientation = raw.orientation === "vertical" ? "vertical" : "horizontal";
    const inset = raw.inset === true;
    const spacing = DIVIDER_SPACINGS.has(raw.spacing) ? raw.spacing : "md";
    ctx.nodeBudget.count += 1;
    return { id, type: "divider", orientation, inset, spacing };
  }

  if (type === "icon") {
    const name = typeof raw.name === "string" ? raw.name.trim().toLowerCase() : "";
    if (!ICON_NAME_SET.has(name)) return null;
    const size = ICON_SIZES.has(raw.size) ? raw.size : "md";
    const tone = ICON_TONES.has(raw.tone) ? raw.tone : "default";
    const label = sanitizeA2UIText(raw.label, { maxLen: 120 }) || null;
    ctx.nodeBudget.count += 1;
    return { id, type: "icon", name, size, tone, label };
  }

  ctx.nodeBudget.count += 1;

  if (type === "summary") {
    const eyebrow = sanitizeA2UIText(raw.eyebrow, { maxLen: 80 }) || null;
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const body = sanitizeA2UIText(raw.body, { maxLen: 3000, preserveNewlines: true }) || null;
    if (!title && !body) return null;
    const tone = SUMMARY_TONES.has(raw.tone) ? raw.tone : "neutral";
    return { id, type: "summary", eyebrow, title, body, tone };
  }

  if (type === "info_card") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 });
    if (!title) return null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const body = sanitizeA2UIText(raw.body, { maxLen: 2400, preserveNewlines: true }) || null;
    const tone = INFO_TONES.has(raw.tone) ? raw.tone : "neutral";
    const fields = sanitizeFieldsList(raw.fields, 8);
    return { id, type: "info_card", title, subtitle, badge, body, tone, fields };
  }

  if (type === "list") {
    if (!Array.isArray(raw.items)) return null;
    const variant = LIST_VARIANTS.has(raw.variant) ? raw.variant : "bullet";
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const items = sanitizeListItems(raw.items, { maxItems: 20, variant, allowAliases: false });
    if (items.length === 0) return null;
    return { id, type: "list", variant, title, items };
  }

  if (type === "status") {
    const label = sanitizeA2UIText(raw.label, { maxLen: 200 });
    if (!label) return null;
    const state = STATUS_STATES.has(raw.state) ? raw.state : "neutral";
    const detail = sanitizeA2UIText(raw.detail, { maxLen: 360 }) || null;
    let progress = null;
    if (raw.progress !== null && raw.progress !== undefined && raw.progress !== "") {
      const n = Number(raw.progress);
      if (Number.isFinite(n)) {
        progress = Math.max(0, Math.min(100, Math.round(n)));
      }
    }
    return { id, type: "status", state, label, detail, progress };
  }

  if (type === "actions") {
    if (!Array.isArray(raw.actions)) return null;
    const title = sanitizeA2UIText(raw.title, { maxLen: 160 }) || null;
    const actions = sanitizeActionItems(raw.actions, 4);
    if (actions.length === 0) return null;
    return { id, type: "actions", title, actions };
  }

  if (type === "table") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const columns = [];
    if (Array.isArray(raw.columns)) {
      raw.columns.slice(0, 8).forEach((col, idx) => {
        if (typeof col === "string") {
          const colLabel = sanitizeA2UIText(col, { maxLen: 80 });
          if (colLabel) {
            columns.push({ key: `col_${idx}`, label: colLabel, align: "left", sortable: true });
          }
        } else if (col && typeof col === "object" && !Array.isArray(col)) {
          const colLabel = sanitizeA2UIText(col.label ?? col.key, { maxLen: 80 });
          if (!colLabel) return;
          const key = safeId(col.key, `col_${idx}`).slice(0, 48);
          const align = TABLE_ALIGNS.has(col.align) ? col.align : "left";
          const sortable = col.sortable !== false;
          columns.push({ key, label: colLabel, align, sortable });
        }
      });
    }
    const rows = [];
    if (Array.isArray(raw.rows)) {
      for (const row of raw.rows.slice(0, 30)) {
        if (Array.isArray(row)) {
          const cells = [];
          const targetLen = columns.length > 0 ? columns.length : Math.min(8, row.length);
          for (let c = 0; c < targetLen; c += 1) {
            cells.push(sanitizeA2UIText(row[c] ?? "", { maxLen: 240 }));
          }
          if (cells.some(Boolean)) rows.push(cells);
        } else if (row && typeof row === "object" && columns.length > 0) {
          const cells = columns.map((col) => {
            const val = Object.prototype.hasOwnProperty.call(row, col.key)
              ? row[col.key]
              : (Object.prototype.hasOwnProperty.call(row, col.label) ? row[col.label] : "");
            return sanitizeA2UIText(val ?? "", { maxLen: 240 });
          });
          if (cells.some(Boolean)) rows.push(cells);
        }
      }
    }
    const fallback = columns.length === 0 || rows.length === 0;
    if (fallback && !title && columns.length === 0 && rows.length === 0) return null;
    return { id, type: "table", title, subtitle, badge, columns, rows, fallback };
  }

  if (type === "tabs") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : [];
    const seenIds = new Set();
    const tabs = [];
    for (let i = 0; i < rawTabs.length && tabs.length < 4; i += 1) {
      const tab = rawTabs[i];
      if (!tab || typeof tab !== "object" || Array.isArray(tab)) continue;
      const label = sanitizeA2UIText(tab.label, { maxLen: 48 });
      if (!label) continue;
      let tabId = safeId(tab.id, `tab-${i}`).slice(0, 48);
      if (seenIds.has(tabId)) tabId = `${tabId}-${i}`.slice(0, 48);
      seenIds.add(tabId);
      const tabBadge = sanitizeA2UIText(tab.badge, { maxLen: 32 }) || null;
      const tabTitle = sanitizeA2UIText(tab.title, { maxLen: 160 }) || null;
      const tabBody = sanitizeA2UIText(tab.body, { maxLen: 2000, preserveNewlines: true }) || null;
      const fields = sanitizeFieldsList(tab.fields, 6);
      const items = sanitizeListItems(tab.items, { maxItems: 10, variant: "bullet", allowAliases: true });
      tabs.push({ id: tabId, label, badge: tabBadge, title: tabTitle, body: tabBody, fields, items });
    }
    if (tabs.length === 0) return null;
    const requestedDefault = typeof raw.defaultTab === "string" ? safeId(raw.defaultTab, "") : "";
    const defaultTab = tabs.some((tab) => tab.id === requestedDefault) ? requestedDefault : tabs[0].id;
    return { id, type: "tabs", title, subtitle, badge, tabs, defaultTab };
  }

  if (type === "timeline") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const sourceItems = Array.isArray(raw.items)
      ? raw.items
      : (Array.isArray(raw.events) ? raw.events : (Array.isArray(raw.steps) ? raw.steps : null));
    if (!sourceItems) return null;
    const items = sanitizeListItems(sourceItems, { maxItems: 20, variant: "bullet", allowAliases: true });
    if (items.length === 0) return null;
    return { id, type: "timeline", title, subtitle, badge, items };
  }

  if (type === "modal") {
    const label = sanitizeA2UIText(raw.label, { maxLen: 80 }) || null;
    const body = sanitizeA2UIText(raw.body, { maxLen: 3000, preserveNewlines: true }) || null;
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || label || "";
    if (!title) return null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const fields = sanitizeFieldsList(raw.fields, 8);
    const items = sanitizeListItems(raw.items, { maxItems: 20, variant: "bullet", allowAliases: true });
    const actions = sanitizeActionItems(raw.actions, 4);
    if (!body && fields.length === 0 && items.length === 0 && !subtitle) return null;
    return { id, type: "modal", title, subtitle, badge, label, body, fields, items, actions };
  }

  if (type === "choice_picker") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const subtitle = sanitizeA2UIText(raw.subtitle ?? raw.detail, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const selectionMode = raw.selectionMode === "multiple" ? "multiple" : "single";
    const submitLabel = sanitizeA2UIText(raw.submitLabel, { maxLen: 60 }) || null;
    const promptTemplate = sanitizeA2UIText(raw.promptTemplate, { maxLen: 400 }) || null;
    const rawOptions = Array.isArray(raw.options)
      ? raw.options
      : (Array.isArray(raw.choices) ? raw.choices : null);
    if (!rawOptions) return null;
    const seenValues = new Set();
    const options = [];
    let selectedAssigned = false;
    for (const opt of rawOptions.slice(0, 16)) {
      let value = "";
      let optLabel = "";
      let description = null;
      let selected = false;
      if (typeof opt === "string") {
        const clean = sanitizeA2UIText(opt, { maxLen: 120 });
        if (!clean) continue;
        value = clean;
        optLabel = clean.slice(0, 80);
      } else if (opt && typeof opt === "object" && !Array.isArray(opt)) {
        optLabel = sanitizeA2UIText(opt.label ?? opt.value, { maxLen: 80 });
        value = sanitizeA2UIText(opt.value ?? opt.label, { maxLen: 120 });
        if (!value || !optLabel) continue;
        description = sanitizeA2UIText(opt.description, { maxLen: 160 }) || null;
        selected = opt.selected === true;
      } else {
        continue;
      }
      if (seenValues.has(value)) continue;
      seenValues.add(value);
      if (selectionMode === "single" && selected) {
        if (selectedAssigned) selected = false;
        else selectedAssigned = true;
      }
      options.push({ value, label: optLabel, description, selected });
    }
    if (options.length === 0) return null;
    return { id, type: "choice_picker", title, subtitle, badge, selectionMode, submitLabel, promptTemplate, options };
  }

  if (type === "slider") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const label = sanitizeA2UIText(raw.label, { maxLen: 120 }) || null;
    if (!title && !label) return null;
    const subtitle = sanitizeA2UIText(raw.subtitle ?? raw.detail, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const unit = sanitizeA2UIText(raw.unit, { maxLen: 24 }) || "";
    const submitLabel = sanitizeA2UIText(raw.submitLabel, { maxLen: 60 }) || null;
    const promptTemplate = sanitizeA2UIText(raw.promptTemplate, { maxLen: 400 }) || null;
    let min = parseFiniteNumber(raw.min);
    let max = parseFiniteNumber(raw.max);
    if (min === null) min = 0;
    if (max === null) max = 100;
    if (min > max) {
      const tmp = min;
      min = max;
      max = tmp;
    }
    if (min === max) max = min + 100;
    let step = parseFiniteNumber(raw.step);
    if (step === null || step <= 0 || step > max - min) step = 1;
    let defaultNumber = parseFiniteNumber(raw.defaultNumber ?? raw.defaultValue ?? raw.value);
    if (defaultNumber === null) {
      const rawMid = min + (max - min) / 2;
      defaultNumber = min + Math.round((rawMid - min) / step) * step;
    }
    defaultNumber = Math.max(min, Math.min(max, defaultNumber));
    return { id, type: "slider", title, subtitle, badge, label, unit, min, max, step, defaultNumber, submitLabel, promptTemplate };
  }

  if (type === "date_picker") {
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const label = sanitizeA2UIText(raw.label, { maxLen: 120 }) || null;
    if (!title && !label) return null;
    const subtitle = sanitizeA2UIText(raw.subtitle ?? raw.detail, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const submitLabel = sanitizeA2UIText(raw.submitLabel, { maxLen: 60 }) || null;
    const promptTemplate = sanitizeA2UIText(raw.promptTemplate, { maxLen: 400 }) || null;
    let minDate = sanitizeIsoDate(raw.minDate);
    let maxDate = sanitizeIsoDate(raw.maxDate);
    if (minDate && maxDate && minDate > maxDate) {
      minDate = null;
      maxDate = null;
    }
    let defaultDate = sanitizeIsoDate(raw.defaultDate ?? raw.defaultValue ?? raw.value);
    if (defaultDate && minDate && defaultDate < minDate) defaultDate = minDate;
    if (defaultDate && maxDate && defaultDate > maxDate) defaultDate = maxDate;
    return { id, type: "date_picker", title, subtitle, badge, label, defaultDate, minDate, maxDate, submitLabel, promptTemplate };
  }

  if (type === "prompt_card") {
    const prompt = sanitizeA2UIText(raw.prompt ?? raw.body, { maxLen: 6000, preserveNewlines: true });
    if (!prompt) return null;
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const description = sanitizeA2UIText(raw.description ?? raw.hint ?? raw.subtitle ?? raw.detail, { maxLen: 360 }) || null;
    const copyLabel = sanitizeA2UIText(raw.copyLabel, { maxLen: 48 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    return { id, type: "prompt_card", title, prompt, description, copyLabel, badge };
  }

  if (type === "chart") {
    const rawChartType = typeof raw.chartType === "string" ? raw.chartType.trim().toLowerCase() : "";
    const validChartType = CHART_TYPE_SET.has(rawChartType);
    const chartType = validChartType ? rawChartType : "bar";
    const orientation = raw.orientation === "horizontal" ? "horizontal" : "vertical";
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const subtitle = sanitizeA2UIText(raw.subtitle, { maxLen: 300 }) || null;
    const badge = sanitizeA2UIText(raw.badge, { maxLen: 60 }) || null;
    const unit = sanitizeA2UIText(raw.unit, { maxLen: 24 }) || "";
    const value = sanitizeA2UIText(raw.value, { maxLen: 60 }) || null;
    const delta = sanitizeA2UIText(raw.delta, { maxLen: 40 }) || null;
    const seriesLabel = sanitizeA2UIText(raw.seriesLabel, { maxLen: 60 }) || null;
    const secondarySeriesLabel = sanitizeA2UIText(raw.secondarySeriesLabel, { maxLen: 60 }) || null;

    const data = [];
    const fallbackRows = [];
    if (Array.isArray(raw.data)) {
      for (const point of raw.data.slice(0, 24)) {
        if (!point || typeof point !== "object" || Array.isArray(point)) continue;
        const pointLabel = sanitizeA2UIText(point.label, { maxLen: 60 });
        if (!pointLabel) continue;
        const primaryVal = parseFiniteNumber(point.value);
        const secondaryVal = parseFiniteNumber(point.secondaryValue);
        const meta = sanitizeA2UIText(point.meta, { maxLen: 120 }) || null;
        if (primaryVal !== null) {
          data.push({ label: pointLabel, value: primaryVal, secondaryValue: secondaryVal, meta });
        } else {
          const fallbackVal = sanitizeA2UIText(point.value, { maxLen: 80 }) || meta || "—";
          fallbackRows.push({ label: pointLabel, valueText: fallbackVal });
        }
      }
    }

    let fallback = !validChartType || (fallbackRows.length > 0 && data.length === 0);
    if (!fallback) {
      if (chartType === "kpi" || chartType === "sparkline") {
        if (value === null && data.length === 0) fallback = true;
      } else if (chartType === "donut") {
        const sum = data.reduce((acc, p) => acc + Math.max(0, p.value), 0);
        if (data.length === 0 || sum <= 0) fallback = true;
      } else if (chartType === "bar") {
        if (data.length === 0) fallback = true;
      } else if (chartType === "line" || chartType === "area") {
        if (data.length < 2) fallback = true;
      }
    }

    if (fallback && !title && value === null && data.length === 0 && fallbackRows.length === 0) {
      return null;
    }

    return {
      id,
      type: "chart",
      chartType,
      orientation,
      title,
      subtitle,
      badge,
      unit,
      value,
      delta,
      seriesLabel,
      secondarySeriesLabel,
      data,
      fallback,
      fallbackRows,
    };
  }

  return null;
}

function walkA2UIBlocks(blocks, visitor) {
  if (!Array.isArray(blocks)) return;
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    visitor(b);
    if ((b.type === "row" || b.type === "column") && Array.isArray(b.children)) {
      walkA2UIBlocks(b.children, visitor);
    }
  }
}

export function sanitizeA2UIBlocks(rawBlocks, maxBlocks = 12) {
  if (!Array.isArray(rawBlocks)) return [];
  const limit = Math.max(1, Math.min(24, Number(maxBlocks) || 12));
  const boundedRaw = rawBlocks.slice(0, 64);

  // Pre-index valid named blocks so flat ID-referenced row/column children resolve safely.
  /** @type {Map<string, any>} */
  const idMap = new Map();
  /** @type {Set<string>} */
  const referencedIds = new Set();
  for (const raw of boundedRaw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rawType = typeof raw.type === "string" ? raw.type.trim() : "";
    if (!A2UI_MODEL_COMPONENT_TYPES.includes(rawType)) continue;
    if (typeof raw.id === "string") {
      const cleanId = safeId(raw.id, "");
      if (cleanId && !idMap.has(cleanId)) idMap.set(cleanId, raw);
    }
    if ((rawType === "row" || rawType === "column") && Array.isArray(raw.children)) {
      for (const childRef of raw.children.slice(0, A2UI_MAX_CHILDREN_PER_LAYOUT)) {
        if (typeof childRef === "string") {
          const cleanRef = safeId(childRef, "");
          if (cleanRef) referencedIds.add(cleanRef);
        }
      }
    }
  }

  const nodeBudget = { count: 0 };
  const consumedIds = new Set();
  const out = [];
  for (let i = 0; i < boundedRaw.length && out.length < limit; i += 1) {
    const raw = boundedRaw[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rawId = typeof raw.id === "string" ? safeId(raw.id, "") : "";
    if (rawId && referencedIds.has(rawId)) continue;
    const clean = sanitizeA2UIBlock(raw, `a2ui-${i}`, {
      depth: 0,
      nodeBudget,
      idMap,
      visitedIds: new Set(),
      consumedIds,
    });
    if (clean) out.push(clean);
  }
  // Synchronize status progress percentage/fraction with completed checklist items across the tree.
  let totalChecklist = 0;
  let doneChecklist = 0;
  walkA2UIBlocks(out, (b) => {
    if (b.type === "list" && b.variant === "checklist" && Array.isArray(b.items)) {
      totalChecklist += b.items.length;
      for (const item of b.items) {
        if (item.checked === true || item.status === "done") doneChecklist += 1;
      }
    }
  });
  if (totalChecklist > 0) {
    const computedPercent = Math.round((doneChecklist / totalChecklist) * 100);
    walkA2UIBlocks(out, (b) => {
      if (b.type !== "status") return;
      const hasFraction = typeof b.detail === "string" && /\d+\s*\/\s*\d+/.test(b.detail);
      if (b.progress !== null || hasFraction) {
        b.progress = computedPercent;
        if (hasFraction) {
          b.detail = b.detail.replace(/(\d+)(\s*\/\s*)(\d+)/, (_m, _a, sep) => `${doneChecklist}${sep}${totalChecklist}`);
        }
        if (doneChecklist === totalChecklist) {
          b.state = "success";
        } else if (b.state === "success") {
          b.state = doneChecklist === 0 ? "pending" : "neutral";
        }
      }
    });
  }
  return out;
}

function parseA2UIJsonPayload(rawJson) {
  const trimmed = String(rawJson || "").trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return sanitizeA2UIBlocks(parsed);
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.blocks)) return sanitizeA2UIBlocks(parsed.blocks);
    if (Array.isArray(parsed.ui)) return sanitizeA2UIBlocks(parsed.ui);
    return sanitizeA2UIBlocks([parsed]);
  }
  return [];
}

/**
 * Parses inline ```a2ui ... ``` fenced blocks from streaming or completed Agent text.
 * Always falls back gracefully to plain text on malformed JSON or unknown/unsafe blocks.
 */
export function parseA2UIContent(rawText, { isStreaming = false } = {}) {
  const source = typeof rawText === "string" ? rawText : "";
  if (!source.trim()) return [];

  /** @type {Array<{ kind: "text", text: string } | { kind: "blocks", blocks: any[] } | { kind: "streaming_placeholder" }>} */
  const segments = [];
  let cursor = 0;

  while (cursor < source.length) {
    const rest = source.slice(cursor);
    const openMatch = A2UI_FENCE_OPEN_RE.exec(rest);
    if (!openMatch) {
      const trailing = rest.trim();
      if (trailing) segments.push({ kind: "text", text: trailing });
      break;
    }

    const openIndex = cursor + openMatch.index;
    const before = source.slice(cursor, openIndex).trim();
    if (before) segments.push({ kind: "text", text: before });

    const bodyStart = openIndex + openMatch[0].length;
    const bodyRest = source.slice(bodyStart);
    const closeMatch = /\r?\n?```(?=\s|$)/.exec(bodyRest);

    if (!closeMatch) {
      if (isStreaming) {
        segments.push({ kind: "streaming_placeholder" });
      } else {
        const rawFallback = bodyRest.trim();
        if (rawFallback) segments.push({ kind: "text", text: rawFallback });
      }
      break;
    }

    const rawBody = bodyRest.slice(0, closeMatch.index).trim();
    const nextCursor = bodyStart + closeMatch.index + closeMatch[0].length;
    const parsedBlocks = parseA2UIJsonPayload(rawBody);

    if (Array.isArray(parsedBlocks) && parsedBlocks.length > 0) {
      segments.push({ kind: "blocks", blocks: parsedBlocks });
    } else if (rawBody) {
      // Graceful fallback: render raw text safely without crashing or dropping content.
      segments.push({ kind: "text", text: rawBody });
    }

    cursor = nextCursor;
  }

  return segments;
}

/**
 * Converts legacy persisted Agent artifacts into canonical A2UI blocks
 * so historical threads render cleanly through the single A2UI layer.
 */
export function adaptLegacyArtifactsToA2UI(artifacts, t) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) return [];
  const translate = typeof t === "function" ? t : (k) => k;
  const blocks = [];

  for (let idx = 0; idx < artifacts.length; idx += 1) {
    const artifact = artifacts[idx];
    if (!artifact || typeof artifact !== "object") continue;
    const prefix = safeId(artifact.id, `legacy-${idx}`);
    const eyebrow = artifact.type ? translate(`agent.artifacts.${artifact.type}`) : "";
    const metaFields = Array.isArray(artifact.metrics)
      ? artifact.metrics
          .filter((m) => m && m.label && m.value !== undefined && m.value !== null)
          .slice(0, 6)
          .map((m) => ({ label: String(m.label), value: String(m.value) }))
      : [];

    if (metaFields.length > 0) {
      blocks.push({
        id: `${prefix}-head`,
        type: "info_card",
        title: artifact.title || eyebrow,
        subtitle: artifact.subtitle || null,
        badge: eyebrow || null,
        body: null,
        tone: "neutral",
        fields: metaFields,
      });
    } else if (artifact.title || artifact.subtitle) {
      blocks.push({
        id: `${prefix}-head`,
        type: "summary",
        eyebrow: eyebrow || null,
        title: artifact.title || null,
        body: artifact.subtitle || null,
        tone: "neutral",
      });
    }

    if (Array.isArray(artifact.phases) && artifact.phases.length > 0) {
      artifact.phases.forEach((ph, pIdx) => {
        if (!ph || !Array.isArray(ph.items) || ph.items.length === 0) return;
        const heading = ph.timeframe ? `${ph.phase} · ${ph.timeframe}` : ph.phase;
        blocks.push({
          id: `${prefix}-phase-${pIdx}`,
          type: "list",
          variant: "numbered",
          title: heading,
          items: ph.items.map((item) => ({
            title: item.title,
            description: null,
            meta: item.priority === "high" ? translate("agent.approvals.priorityHigh") : null,
            status: LIST_ITEM_STATUSES.has(item.status) ? item.status : null,
            url: null,
          })),
        });
      });
    }

    const pushBullets = (arr, labelKey, suffix) => {
      if (!Array.isArray(arr) || arr.length === 0) return;
      blocks.push({
        id: `${prefix}-${suffix}`,
        type: "list",
        variant: "bullet",
        title: translate(labelKey),
        items: arr.map((text) => ({
          title: String(text),
          description: null,
          meta: null,
          status: null,
          url: null,
        })),
      });
    };

    pushBullets(artifact.highlights, "agent.artifacts.highlights", "highlights");
    pushBullets(artifact.gaps, "agent.artifacts.gaps", "gaps");
    pushBullets(artifact.recommendations, "agent.artifacts.recommendations", "recommendations");

    if (Array.isArray(artifact.sources) && artifact.sources.length > 0) {
      const sourceItems = artifact.sources
        .map((src) => {
          const url = sanitizeA2UIUrl(src?.url);
          if (!url) return null;
          return {
            title: src.title || src.domain || safeDomain(url),
            description: null,
            meta: src.domain || safeDomain(url),
            status: null,
            url,
          };
        })
        .filter(Boolean);
      if (sourceItems.length > 0) {
        blocks.push({
          id: `${prefix}-sources`,
          type: "list",
          variant: "sources",
          title: translate("agent.artifacts.sources"),
          items: sourceItems,
        });
      }
    }
  }

  return sanitizeA2UIBlocks(blocks, 24);
}

export function formatA2UIBlocksAsText(blocks, t) {
  const safe = sanitizeA2UIBlocks(blocks, 24);
  if (safe.length === 0) return "";
  const translate = typeof t === "function" ? t : (k) => k;
  const sections = [];

  for (const block of safe) {
    const lines = [];
    if (block.type === "summary") {
      if (block.eyebrow) lines.push(block.eyebrow);
      if (block.title) lines.push(block.title);
      if (block.body) lines.push(block.body);
    } else if (block.type === "info_card") {
      lines.push(block.badge ? `${block.title} (${block.badge})` : block.title);
      if (block.subtitle) lines.push(block.subtitle);
      if (block.body) lines.push(block.body);
      for (const f of block.fields || []) {
        lines.push(`- ${f.label}: ${f.value}`);
      }
    } else if (block.type === "list") {
      if (block.title) lines.push(block.title);
      block.items.forEach((item, idx) => {
        if (block.variant === "numbered") {
          lines.push(`${idx + 1}. ${item.title}${item.meta ? ` [${item.meta}]` : ""}`);
        } else if (block.variant === "checklist") {
          const isDone = item.checked === true || item.status === "done";
          const mark = isDone ? "[x]" : item.status === "in_progress" ? "[~]" : "[ ]";
          lines.push(`${mark} ${item.title}`);
        } else if (block.variant === "sources" && item.url) {
          lines.push(`- ${item.title}: ${item.url}`);
        } else {
          lines.push(`- ${item.title}${item.meta ? ` (${item.meta})` : ""}`);
        }
        if (item.description) lines.push(`  ${item.description}`);
      });
    } else if (block.type === "status") {
      const pct = block.progress !== null ? ` (${block.progress}%)` : "";
      lines.push(`${block.label}${pct}`);
      if (block.detail) lines.push(block.detail);
    } else if (block.type === "chart") {
      if (block.title) lines.push(block.badge ? `${block.title} (${block.badge})` : block.title);
      if (block.subtitle) lines.push(block.subtitle);
      if (block.value) {
        lines.push(block.delta ? `${block.value} (${block.delta})` : block.value);
      }
      if (Array.isArray(block.data) && block.data.length > 0) {
        for (const point of block.data) {
          const v = formatChartNumber(point.value, block.unit);
          const sv = point.secondaryValue !== null ? ` / ${formatChartNumber(point.secondaryValue, block.unit)}` : "";
          lines.push(`- ${point.label}: ${v}${sv}`);
        }
      } else if (Array.isArray(block.fallbackRows) && block.fallbackRows.length > 0) {
        for (const row of block.fallbackRows) {
          lines.push(`- ${row.label}: ${row.valueText}`);
        }
      }
    } else if (block.type === "table") {
      if (block.title) lines.push(block.badge ? `${block.title} (${block.badge})` : block.title);
      if (block.subtitle) lines.push(block.subtitle);
      if (Array.isArray(block.columns) && block.columns.length > 0) {
        lines.push(block.columns.map((c) => c.label).join(" | "));
      }
      if (Array.isArray(block.rows)) {
        for (const row of block.rows) {
          lines.push(row.join(" | "));
        }
      }
    } else if (block.type === "tabs") {
      if (block.title) lines.push(block.title);
      for (const tab of block.tabs || []) {
        lines.push(`[${tab.label}]${tab.title ? ` ${tab.title}` : ""}`);
        if (tab.body) lines.push(tab.body);
        for (const f of tab.fields || []) lines.push(`- ${f.label}: ${f.value}`);
        for (const item of tab.items || []) lines.push(`- ${item.title}`);
      }
    } else if (block.type === "timeline") {
      if (block.title) lines.push(block.title);
      for (const item of block.items || []) {
        lines.push(`- ${item.meta ? `${item.meta} · ` : ""}${item.title}`);
        if (item.description) lines.push(`  ${item.description}`);
      }
    } else if (block.type === "modal") {
      lines.push(block.badge ? `${block.title} (${block.badge})` : block.title);
      if (block.subtitle) lines.push(block.subtitle);
      if (block.body) lines.push(block.body);
      for (const f of block.fields || []) lines.push(`- ${f.label}: ${f.value}`);
      for (const item of block.items || []) lines.push(`- ${item.title}`);
    } else if (block.type === "choice_picker") {
      if (block.title) lines.push(block.title);
      if (block.subtitle) lines.push(block.subtitle);
      for (const opt of block.options || []) {
        lines.push(`- ${opt.label}${opt.description ? ` — ${opt.description}` : ""}`);
      }
    } else if (block.type === "slider") {
      if (block.title) lines.push(block.title);
      const valStr = formatChartNumber(block.defaultNumber, block.unit);
      lines.push(`${block.label ? `${block.label}: ` : ""}${valStr} (${block.min}–${block.max})`);
    } else if (block.type === "date_picker") {
      if (block.title) lines.push(block.title);
      if (block.label) lines.push(`${block.label}${block.defaultDate ? `: ${block.defaultDate}` : ""}`);
      else if (block.defaultDate) lines.push(block.defaultDate);
    } else if (block.type === "prompt_card") {
      if (block.title) lines.push(block.badge ? `${block.title} (${block.badge})` : block.title);
      if (block.description) lines.push(block.description);
      lines.push(block.prompt);
    } else if (block.type === "row" || block.type === "column") {
      const nested = formatA2UIBlocksAsText(block.children || [], translate);
      if (nested) lines.push(nested);
    } else if (block.type === "icon") {
      if (block.label) lines.push(block.label);
    } else if (block.type === "divider") {
      // Visual separator only; omitted from plain-text copy.
    } else if (block.type === "actions") {
      if (block.title) lines.push(block.title);
      for (const act of block.actions) {
        if (act.actionType === "open_url" && act.url) {
          lines.push(`- ${act.label}: ${act.url}`);
        } else if (act.actionType === "follow_up") {
          lines.push(`- ${act.label}`);
        } else if (act.actionType === "copy") {
          lines.push(`- ${translate("agent.copy")}: ${act.label}`);
        }
      }
    }
    const joined = lines.join("\n").trim();
    if (joined) sections.push(joined);
  }

  return sections.join("\n\n").trim();
}

function makeEl(tag, className = "", text = undefined) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function defaultRenderRichText(text) {
  const wrap = makeEl("div", "ask-rich-text");
  wrap.appendChild(makeEl("p", "", text));
  return wrap;
}

function statusIconNode(state, createSvgIcon) {
  if (state === "pending" || state === "neutral") return null;
  if (typeof createSvgIcon !== "function") {
    return makeEl("span", `agent-status-dot is-${state}`);
  }
  if (state === "success") {
    return createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 14, "0 0 24 24", 2.2);
  }
  if (state === "warning") {
    return createSvgIcon([
      { d: "M12 9v4" },
      { d: "M12 17h.01" },
      { tag: "circle", cx: 12, cy: 12, r: 9 },
    ], 14, "0 0 24 24", 1.85);
  }
  if (state === "error") {
    return createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 14, "0 0 24 24", 2);
  }
  return makeEl("span", "agent-status-dot is-working");
}

function makeCheckSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "11");
  svg.setAttribute("height", "11");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M20 6 9 17l-5-5");
  svg.appendChild(path);
  return svg;
}

function makeEnterSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("d", "M9 10l-5 5 5 5");
  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("d", "M20 4v7a4 4 0 0 1-4 4H4");
  svg.append(p1, p2);
  return svg;
}

function makeSvgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  return el;
}

function truncateChartLabel(raw, maxChars = 12) {
  const text = String(raw || "");
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function renderA2UIChart(block, node, translate) {
  node.classList.add("agent-a2ui-chart-card", `is-chart-${block.chartType}`);
  chartIdSeq += 1;
  const uid = `helmer-a2ui-chart-${chartIdSeq}`;
  const hasSecondary = Array.isArray(block.data) && block.data.some((p) => p.secondaryValue !== null);

  if (block.title || block.subtitle || block.badge || (hasSecondary && (block.seriesLabel || block.secondarySeriesLabel))) {
    const head = makeEl("div", "agent-a2ui-chart-head");
    const copy = makeEl("div", "agent-a2ui-chart-copy");
    if (block.title) copy.appendChild(makeEl("h3", "agent-a2ui-card-title", block.title));
    if (block.subtitle) copy.appendChild(makeEl("p", "agent-a2ui-subtitle", block.subtitle));
    head.appendChild(copy);

    const meta = makeEl("div", "agent-a2ui-chart-head-meta");
    if (hasSecondary && (block.seriesLabel || block.secondarySeriesLabel)) {
      const legend = makeEl("div", "agent-a2ui-chart-legend");
      if (block.seriesLabel) {
        const item = makeEl("span", "agent-a2ui-chart-legend-item");
        item.append(makeEl("span", "agent-a2ui-chart-swatch is-primary"), makeEl("span", "", block.seriesLabel));
        legend.appendChild(item);
      }
      if (block.secondarySeriesLabel) {
        const item = makeEl("span", "agent-a2ui-chart-legend-item");
        item.append(makeEl("span", "agent-a2ui-chart-swatch is-secondary"), makeEl("span", "", block.secondarySeriesLabel));
        legend.appendChild(item);
      }
      meta.appendChild(legend);
    }
    if (block.badge) {
      meta.appendChild(makeEl("span", "agent-a2ui-badge", block.badge));
    }
    if (meta.childElementCount > 0) head.appendChild(meta);
    node.appendChild(head);
  }

  // Graceful compact fallback for malformed or incomplete chart data.
  if (block.fallback) {
    const fallbackWrap = makeEl("div", "agent-a2ui-chart-fallback");
    fallbackWrap.appendChild(makeEl("p", "agent-a2ui-chart-fallback-note", translate("agent.a2ui.chartFallbackNote")));
    const rows = block.data.length > 0
      ? block.data.map((p) => ({
          label: p.label,
          valueText: `${formatChartNumber(p.value, block.unit)}${p.secondaryValue !== null ? ` / ${formatChartNumber(p.secondaryValue, block.unit)}` : ""}`,
        }))
      : block.fallbackRows;
    if (rows.length > 0) {
      const dl = makeEl("dl", "agent-a2ui-chart-fallback-list");
      for (const row of rows) {
        const item = makeEl("div", "agent-a2ui-chart-fallback-row");
        item.append(
          makeEl("dt", "agent-a2ui-chart-fallback-label", row.label),
          makeEl("dd", "agent-a2ui-chart-fallback-value", row.valueText)
        );
        dl.appendChild(item);
      }
      fallbackWrap.appendChild(dl);
    } else if (block.value) {
      fallbackWrap.appendChild(makeEl("div", "agent-a2ui-kpi-value", block.value));
    }
    node.appendChild(fallbackWrap);
    return;
  }

  const stage = makeEl("div", "agent-a2ui-chart-stage");
  const tooltip = makeEl("div", "agent-a2ui-chart-tooltip");
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;

  const setTooltipContent = (lines) => {
    while (tooltip.firstChild) tooltip.removeChild(tooltip.firstChild);
    lines.forEach((line, idx) => {
      if (!line) return;
      const cls = idx === 0
        ? "agent-a2ui-chart-tooltip-title"
        : line.muted
          ? "agent-a2ui-chart-tooltip-meta"
          : "agent-a2ui-chart-tooltip-row";
      tooltip.appendChild(makeEl("div", cls, typeof line === "string" ? line : line.text));
    });
  };

  const positionTooltipAt = (anchorX, anchorY) => {
    tooltip.hidden = false;
    const stageRect = stage.getBoundingClientRect();
    const tipWidth = tooltip.offsetWidth || 120;
    const tipHeight = tooltip.offsetHeight || 42;
    const maxW = stageRect.width || 520;
    const left = Math.max(8, Math.min(maxW - tipWidth - 8, anchorX - tipWidth / 2));
    const top = Math.max(4, anchorY - tipHeight - 10);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const showTooltipForEvent = (ev, lines) => {
    setTooltipContent(lines);
    tooltip.hidden = false;
    const stageRect = stage.getBoundingClientRect();
    let x = 0;
    let y = 0;
    if (ev && typeof ev.clientX === "number" && (ev.clientX !== 0 || ev.clientY !== 0) && stageRect.width > 0) {
      x = ev.clientX - stageRect.left;
      y = ev.clientY - stageRect.top;
    } else if (ev?.currentTarget?.getBoundingClientRect && stageRect.width > 0) {
      const r = ev.currentTarget.getBoundingClientRect();
      x = r.left - stageRect.left + r.width / 2;
      y = r.top - stageRect.top;
    }
    positionTooltipAt(x, y);
  };

  const hideTooltip = () => {
    tooltip.hidden = true;
  };

  const bindTooltip = (target, lines, onToggle = null) => {
    target.addEventListener("mouseenter", (ev) => {
      onToggle?.(true);
      showTooltipForEvent(ev, lines);
    });
    target.addEventListener("mousemove", (ev) => {
      showTooltipForEvent(ev, lines);
    });
    target.addEventListener("mouseleave", () => {
      onToggle?.(false);
      hideTooltip();
    });
    target.addEventListener("focus", (ev) => {
      onToggle?.(true);
      showTooltipForEvent(ev, lines);
    });
    target.addEventListener("blur", () => {
      onToggle?.(false);
      hideTooltip();
    });
  };

  const buildPointLines = (point, extra = null) => {
    const lines = [point.label];
    const primaryPrefix = block.seriesLabel ? `${block.seriesLabel}: ` : "";
    lines.push(`${primaryPrefix}${formatChartNumber(point.value, block.unit)}`);
    if (point.secondaryValue !== null) {
      const secPrefix = block.secondarySeriesLabel ? `${block.secondarySeriesLabel}: ` : "";
      lines.push({ text: `${secPrefix}${formatChartNumber(point.secondaryValue, block.unit)}`, muted: true });
    }
    if (extra) lines.push({ text: extra, muted: true });
    if (point.meta) lines.push({ text: point.meta, muted: true });
    return lines;
  };

  if (block.chartType === "kpi" || block.chartType === "sparkline") {
    const kpiRow = makeEl("div", "agent-a2ui-kpi-row");
    const left = makeEl("div", "agent-a2ui-kpi-main");
    const lastVal = block.data.length > 0 ? block.data[block.data.length - 1].value : null;
    const displayVal = block.value || (lastVal !== null ? formatChartNumber(lastVal, block.unit) : "—");
    left.appendChild(makeEl("div", "agent-a2ui-kpi-value", displayVal));
    if (block.delta) {
      const deltaTone = block.delta.trim().startsWith("+")
        ? "is-positive"
        : block.delta.trim().startsWith("-")
          ? "is-negative"
          : "is-neutral";
      left.appendChild(makeEl("span", `agent-a2ui-kpi-delta ${deltaTone}`, block.delta));
    }
    kpiRow.appendChild(left);

    if (block.data.length >= 2) {
      const w = 220;
      const h = 58;
      const padX = 8;
      const padY = 8;
      const vals = block.data.map((p) => p.value);
      const minV = Math.min(...vals);
      const maxV = Math.max(...vals);
      const span = maxV - minV || Math.abs(maxV) || 1;
      const pts = block.data.map((p, i) => ({
        x: padX + (i / Math.max(1, block.data.length - 1)) * (w - padX * 2),
        y: padY + (1 - (p.value - minV) / span) * (h - padY * 2),
        point: p,
      }));
      const svg = makeSvgEl("svg", {
        class: "agent-a2ui-sparkline-svg",
        viewBox: `0 0 ${w} ${h}`,
        role: "img",
        "aria-label": block.title || displayVal,
      });
      const gradId = `${uid}-spark-grad`;
      const defs = makeSvgEl("defs");
      const grad = makeSvgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" });
      grad.append(
        makeSvgEl("stop", { offset: "0%", "stop-color": "var(--text-primary)", "stop-opacity": "0.14" }),
        makeSvgEl("stop", { offset: "100%", "stop-color": "var(--text-primary)", "stop-opacity": "0" })
      );
      defs.appendChild(grad);
      svg.appendChild(defs);

      const lineD = pts.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
      const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${(h - 4).toFixed(1)} L${pts[0].x.toFixed(1)},${(h - 4).toFixed(1)} Z`;
      svg.appendChild(makeSvgEl("path", { d: areaD, fill: `url(#${gradId})`, class: "agent-a2ui-chart-area-fill" }));
      svg.appendChild(makeSvgEl("path", { d: lineD, fill: "none", class: "agent-a2ui-chart-line-path", pathLength: "1" }));

      for (const pt of pts) {
        const g = makeSvgEl("g", {
          class: "agent-a2ui-chart-point-group",
          tabindex: "0",
          role: "button",
          "aria-label": `${pt.point.label}: ${formatChartNumber(pt.point.value, block.unit)}`,
        });
        g.append(
          makeSvgEl("circle", { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: "10", class: "agent-a2ui-chart-hit" }),
          makeSvgEl("circle", { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: "3", class: "agent-a2ui-chart-dot" })
        );
        bindTooltip(g, buildPointLines(pt.point), (active) => g.classList.toggle("is-active", active));
        svg.appendChild(g);
      }
      kpiRow.appendChild(svg);
    }
    stage.appendChild(kpiRow);
    stage.appendChild(tooltip);
    node.appendChild(stage);
    return;
  }

  if (block.chartType === "bar" && block.orientation === "horizontal") {
    const allVals = block.data.flatMap((p) => (p.secondaryValue !== null ? [p.value, p.secondaryValue] : [p.value]));
    const maxV = Math.max(...allVals.map((v) => Math.max(0, v)), 1);
    const list = makeEl("div", "agent-a2ui-hbar-list");
    block.data.forEach((point, i) => {
      const row = makeEl("div", "agent-a2ui-hbar-row");
      row.setAttribute("tabindex", "0");
      row.setAttribute("aria-label", `${point.label}: ${formatChartNumber(point.value, block.unit)}`);
      const top = makeEl("div", "agent-a2ui-hbar-head");
      top.append(
        makeEl("span", "agent-a2ui-hbar-label", point.label),
        makeEl(
          "span",
          "agent-a2ui-hbar-value",
          point.secondaryValue !== null
            ? `${formatChartNumber(point.value, block.unit)} · ${formatChartNumber(point.secondaryValue, block.unit)}`
            : formatChartNumber(point.value, block.unit)
        )
      );
      const track = makeEl("div", "agent-a2ui-hbar-track");
      const fill = makeEl("div", "agent-a2ui-hbar-fill is-primary");
      fill.style.width = `${Math.max(0, Math.min(100, (Math.max(0, point.value) / maxV) * 100)).toFixed(1)}%`;
      fill.style.setProperty("--bar-delay", `${Math.min(i, 8) * 35}ms`);
      track.appendChild(fill);
      row.append(top, track);
      if (point.secondaryValue !== null) {
        const secTrack = makeEl("div", "agent-a2ui-hbar-track is-secondary");
        const secFill = makeEl("div", "agent-a2ui-hbar-fill is-secondary");
        secFill.style.width = `${Math.max(0, Math.min(100, (Math.max(0, point.secondaryValue) / maxV) * 100)).toFixed(1)}%`;
        secFill.style.setProperty("--bar-delay", `${Math.min(i, 8) * 35 + 30}ms`);
        secTrack.appendChild(secFill);
        row.appendChild(secTrack);
      }
      bindTooltip(row, buildPointLines(point), (active) => row.classList.toggle("is-active", active));
      list.appendChild(row);
    });
    stage.append(list, tooltip);
    node.appendChild(stage);
    return;
  }

  if (block.chartType === "bar") {
    const w = 560;
    const h = 220;
    const pad = { top: 14, right: 14, bottom: 34, left: 46 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const allVals = block.data.flatMap((p) => (p.secondaryValue !== null ? [p.value, p.secondaryValue] : [p.value]));
    const rawMax = Math.max(...allVals, 1);
    const maxV = rawMax <= 0 ? 1 : rawMax * 1.12;
    const svg = makeSvgEl("svg", {
      class: "agent-a2ui-chart-svg",
      viewBox: `0 0 ${w} ${h}`,
      role: "img",
      "aria-label": block.title || "Bar chart",
    });

    const ticks = 4;
    for (let tIdx = 0; tIdx <= ticks; tIdx += 1) {
      const ratio = tIdx / ticks;
      const y = pad.top + plotH - ratio * plotH;
      svg.appendChild(makeSvgEl("line", {
        x1: pad.left,
        y1: y.toFixed(1),
        x2: w - pad.right,
        y2: y.toFixed(1),
        class: "agent-a2ui-chart-grid",
      }));
      const lbl = makeSvgEl("text", {
        x: pad.left - 8,
        y: (y + 3.5).toFixed(1),
        "text-anchor": "end",
        class: "agent-a2ui-chart-tick",
      });
      lbl.textContent = formatAxisTick(maxV * ratio);
      svg.appendChild(lbl);
    }

    const n = block.data.length;
    const slotW = plotW / n;
    const barGap = hasSecondary ? 3 : 0;
    const barMaxW = hasSecondary ? 22 : 38;
    const barW = Math.max(6, Math.min(barMaxW, (slotW * (hasSecondary ? 0.68 : 0.56) - barGap) / (hasSecondary ? 2 : 1)));
    const labelStep = n > 8 ? Math.ceil(n / 6) : 1;

    block.data.forEach((point, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const g = makeSvgEl("g", {
        class: "agent-a2ui-chart-bar-group",
        tabindex: "0",
        role: "button",
        "aria-label": `${point.label}: ${formatChartNumber(point.value, block.unit)}`,
      });
      g.appendChild(makeSvgEl("rect", {
        x: (pad.left + slotW * i + 2).toFixed(1),
        y: pad.top,
        width: Math.max(0, slotW - 4).toFixed(1),
        height: plotH,
        rx: "6",
        class: "agent-a2ui-chart-hover-band",
      }));

      const pHeight = Math.max(2, (Math.max(0, point.value) / maxV) * plotH);
      const pX = hasSecondary ? cx - barW - barGap / 2 : cx - barW / 2;
      const pRect = makeSvgEl("rect", {
        x: pX.toFixed(1),
        y: (pad.top + plotH - pHeight).toFixed(1),
        width: barW.toFixed(1),
        height: pHeight.toFixed(1),
        rx: "4",
        class: "agent-a2ui-chart-bar-v is-primary",
      });
      pRect.style.setProperty("--bar-delay", `${Math.min(i, 10) * 35}ms`);
      g.appendChild(pRect);

      if (hasSecondary && point.secondaryValue !== null) {
        const sHeight = Math.max(2, (Math.max(0, point.secondaryValue) / maxV) * plotH);
        const sRect = makeSvgEl("rect", {
          x: (cx + barGap / 2).toFixed(1),
          y: (pad.top + plotH - sHeight).toFixed(1),
          width: barW.toFixed(1),
          height: sHeight.toFixed(1),
          rx: "4",
          class: "agent-a2ui-chart-bar-v is-secondary",
        });
        sRect.style.setProperty("--bar-delay", `${Math.min(i, 10) * 35 + 25}ms`);
        g.appendChild(sRect);
      }

      if (i % labelStep === 0 || i === n - 1) {
        const xLbl = makeSvgEl("text", {
          x: cx.toFixed(1),
          y: h - 10,
          "text-anchor": "middle",
          class: "agent-a2ui-chart-axis-label",
        });
        xLbl.textContent = truncateChartLabel(point.label, n > 7 ? 7 : 11);
        g.appendChild(xLbl);
      }

      bindTooltip(g, buildPointLines(point), (active) => g.classList.toggle("is-active", active));
      svg.appendChild(g);
    });

    stage.append(svg, tooltip);
    node.appendChild(stage);
    return;
  }

  if (block.chartType === "line" || block.chartType === "area") {
    const w = 560;
    const h = 220;
    const pad = { top: 16, right: 18, bottom: 34, left: 46 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const allVals = block.data.flatMap((p) => (p.secondaryValue !== null ? [p.value, p.secondaryValue] : [p.value]));
    const minRaw = Math.min(...allVals);
    const maxRaw = Math.max(...allVals);
    const minV = minRaw >= 0 ? 0 : minRaw * 1.1;
    const maxV = maxRaw <= minV ? minV + 1 : maxRaw * 1.12;
    const span = maxV - minV || 1;
    const xFor = (i) => pad.left + (i / Math.max(1, block.data.length - 1)) * plotW;
    const yFor = (v) => pad.top + plotH - ((v - minV) / span) * plotH;

    const svg = makeSvgEl("svg", {
      class: "agent-a2ui-chart-svg",
      viewBox: `0 0 ${w} ${h}`,
      role: "img",
      "aria-label": block.title || (block.chartType === "area" ? "Area chart" : "Line chart"),
    });

    const ticks = 4;
    for (let tIdx = 0; tIdx <= ticks; tIdx += 1) {
      const ratio = tIdx / ticks;
      const val = minV + ratio * span;
      const y = yFor(val);
      svg.appendChild(makeSvgEl("line", {
        x1: pad.left,
        y1: y.toFixed(1),
        x2: w - pad.right,
        y2: y.toFixed(1),
        class: "agent-a2ui-chart-grid",
      }));
      const lbl = makeSvgEl("text", {
        x: pad.left - 8,
        y: (y + 3.5).toFixed(1),
        "text-anchor": "end",
        class: "agent-a2ui-chart-tick",
      });
      lbl.textContent = formatAxisTick(val);
      svg.appendChild(lbl);
    }

    const pCoords = block.data.map((p, i) => ({ x: xFor(i), y: yFor(p.value), point: p }));
    const pPath = pCoords.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");

    if (block.chartType === "area") {
      const gradId = `${uid}-area-grad`;
      const defs = makeSvgEl("defs");
      const grad = makeSvgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" });
      grad.append(
        makeSvgEl("stop", { offset: "0%", "stop-color": "var(--text-primary)", "stop-opacity": "0.14" }),
        makeSvgEl("stop", { offset: "100%", "stop-color": "var(--text-primary)", "stop-opacity": "0.01" })
      );
      defs.appendChild(grad);
      svg.appendChild(defs);
      const areaD = `${pPath} L${pCoords[pCoords.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} L${pCoords[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
      svg.appendChild(makeSvgEl("path", { d: areaD, fill: `url(#${gradId})`, class: "agent-a2ui-chart-area-fill" }));
    }

    if (hasSecondary) {
      const secPts = [];
      block.data.forEach((p, i) => {
        if (p.secondaryValue !== null) secPts.push({ x: xFor(i), y: yFor(p.secondaryValue) });
      });
      if (secPts.length >= 2) {
        const sPath = secPts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
        svg.appendChild(makeSvgEl("path", { d: sPath, fill: "none", class: "agent-a2ui-chart-line-path is-secondary", pathLength: "1" }));
      }
    }

    svg.appendChild(makeSvgEl("path", { d: pPath, fill: "none", class: "agent-a2ui-chart-line-path is-primary", pathLength: "1" }));

    const labelStep = block.data.length > 8 ? Math.ceil(block.data.length / 6) : 1;
    pCoords.forEach((pt, i) => {
      const g = makeSvgEl("g", {
        class: "agent-a2ui-chart-point-group",
        tabindex: "0",
        role: "button",
        "aria-label": `${pt.point.label}: ${formatChartNumber(pt.point.value, block.unit)}`,
      });
      g.append(
        makeSvgEl("line", {
          x1: pt.x.toFixed(1),
          y1: pad.top,
          x2: pt.x.toFixed(1),
          y2: (pad.top + plotH).toFixed(1),
          class: "agent-a2ui-chart-guide",
        }),
        makeSvgEl("circle", { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: "12", class: "agent-a2ui-chart-hit" }),
        makeSvgEl("circle", { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: "3.5", class: "agent-a2ui-chart-dot is-primary" })
      );
      if (pt.point.secondaryValue !== null) {
        g.appendChild(makeSvgEl("circle", {
          cx: pt.x.toFixed(1),
          cy: yFor(pt.point.secondaryValue).toFixed(1),
          r: "3",
          class: "agent-a2ui-chart-dot is-secondary",
        }));
      }
      if (i % labelStep === 0 || i === pCoords.length - 1) {
        const xLbl = makeSvgEl("text", {
          x: pt.x.toFixed(1),
          y: h - 10,
          "text-anchor": "middle",
          class: "agent-a2ui-chart-axis-label",
        });
        xLbl.textContent = truncateChartLabel(pt.point.label, block.data.length > 7 ? 7 : 10);
        g.appendChild(xLbl);
      }
      bindTooltip(g, buildPointLines(pt.point), (active) => g.classList.toggle("is-active", active));
      svg.appendChild(g);
    });

    stage.append(svg, tooltip);
    node.appendChild(stage);
    return;
  }

  if (block.chartType === "donut") {
    const positiveData = block.data.filter((p) => p.value > 0);
    const total = positiveData.reduce((acc, p) => acc + p.value, 0);
    const size = 180;
    const cx = size / 2;
    const cy = size / 2;
    const r = 64;
    const strokeW = 20;
    const circumference = 2 * Math.PI * r;
    const opacities = [1, 0.7, 0.46, 0.28, 0.18, 0.12];

    const wrap = makeEl("div", "agent-a2ui-donut-wrap");
    const svgWrap = makeEl("div", "agent-a2ui-donut-svg-wrap");
    const svg = makeSvgEl("svg", {
      class: "agent-a2ui-donut-svg",
      viewBox: `0 0 ${size} ${size}`,
      role: "img",
      "aria-label": block.title || "Donut chart",
    });
    svg.appendChild(makeSvgEl("circle", {
      cx,
      cy,
      r,
      fill: "none",
      "stroke-width": strokeW,
      class: "agent-a2ui-donut-track",
    }));

    const legend = makeEl("ul", "agent-a2ui-donut-legend");
    let offset = 0;
    const segmentRefs = [];
    const legendRefs = [];

    positiveData.forEach((point, i) => {
      const share = total > 0 ? point.value / total : 0;
      const pct = (share * 100).toFixed(1).replace(/\.0$/, "");
      const formattedVal = formatChartNumber(point.value, block.unit);
      const segLen = share * circumference;
      const opacity = opacities[i % opacities.length];

      const seg = makeSvgEl("circle", {
        cx,
        cy,
        r,
        fill: "none",
        "stroke-width": strokeW,
        "stroke-dasharray": `${segLen.toFixed(2)} ${circumference.toFixed(2)}`,
        "stroke-dashoffset": (-offset).toFixed(2),
        transform: `rotate(-90 ${cx} ${cy})`,
        class: "agent-a2ui-donut-segment",
        tabindex: "0",
        role: "button",
        "aria-label": `${point.label}: ${formattedVal} (${pct}%)`,
      });
      seg.style.setProperty("--seg-opacity", String(opacity));
      offset += segLen;
      segmentRefs.push(seg);

      const li = makeEl("li", "agent-a2ui-donut-legend-item");
      li.setAttribute("tabindex", "0");
      const swatch = makeEl("span", "agent-a2ui-donut-swatch");
      swatch.style.opacity = String(opacity);
      li.append(
        swatch,
        makeEl("span", "agent-a2ui-donut-legend-label", point.label),
        makeEl("span", "agent-a2ui-donut-legend-pct", `${pct}%`)
      );
      if (formattedVal !== `${pct}%`) {
        li.appendChild(makeEl("span", "agent-a2ui-donut-legend-val", formattedVal));
      }
      legendRefs.push(li);

      const lines = buildPointLines(point, `${pct}%`);
      const setHighlight = (active) => {
        segmentRefs.forEach((s, idx) => s.classList.toggle("is-dimmed", active && idx !== i));
        seg.classList.toggle("is-active", active);
        legendRefs.forEach((l, idx) => l.classList.toggle("is-active", active && idx === i));
      };
      bindTooltip(seg, lines, setHighlight);
      bindTooltip(li, lines, setHighlight);

      svg.appendChild(seg);
      legend.appendChild(li);
    });

    const centerText = makeEl("div", "agent-a2ui-donut-center");
    centerText.append(
      makeEl("span", "agent-a2ui-donut-total-value", block.value || formatChartNumber(total, block.unit)),
      makeEl("span", "agent-a2ui-donut-total-label", translate("agent.a2ui.chartTotal"))
    );
    svgWrap.append(svg, centerText);
    wrap.append(svgWrap, legend);
    stage.append(wrap, tooltip);
    node.appendChild(stage);
  }
}

function makeCopySvg(size = 14) {
  const svg = makeSvgEl("svg", {
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.85",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.append(
    makeSvgEl("rect", { width: "13", height: "13", x: "9", y: "9", rx: "2", ry: "2" }),
    makeSvgEl("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" })
  );
  return svg;
}

function makeSortSvg(dir = "none") {
  const svg = makeSvgEl("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    class: `agent-a2ui-sort-icon is-${dir}`,
  });
  if (dir === "ascending") {
    svg.appendChild(makeSvgEl("path", { d: "m6 15 6-6 6 6" }));
  } else if (dir === "descending") {
    svg.appendChild(makeSvgEl("path", { d: "m6 9 6 6 6-6" }));
  } else {
    svg.append(
      makeSvgEl("path", { d: "m7 15 5 5 5-5" }),
      makeSvgEl("path", { d: "m7 9 5-5 5 5" })
    );
  }
  return svg;
}

function makeExpandSvg(size = 13) {
  const svg = makeSvgEl("svg", {
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.9",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.append(
    makeSvgEl("path", { d: "M15 3h6v6" }),
    makeSvgEl("path", { d: "M10 14 21 3" }),
    makeSvgEl("path", { d: "M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" })
  );
  return svg;
}

function makeWhitelistIconSvg(name, sizePx = 18) {
  if (typeof name !== "string" || !Object.hasOwn(A2UI_ICON_SHAPES, name)) return null;
  const shapes = A2UI_ICON_SHAPES[name];
  if (!Array.isArray(shapes)) return null;
  const svg = makeSvgEl("svg", {
    width: String(sizePx),
    height: String(sizePx),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.7",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  for (const shape of shapes) {
    if (shape.tag === "circle") {
      svg.appendChild(makeSvgEl("circle", { cx: shape.cx, cy: shape.cy, r: shape.r }));
    } else if (shape.tag === "rect") {
      svg.appendChild(makeSvgEl("rect", {
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
        rx: shape.rx,
      }));
    } else if (shape.d) {
      svg.appendChild(makeSvgEl("path", { d: shape.d }));
    }
  }
  return svg;
}

function makeCloseSvg(size = 16) {
  const svg = makeSvgEl("svg", {
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.appendChild(makeSvgEl("path", { d: "m18 6-12 12M6 6l12 12" }));
  return svg;
}

function renderCardHeader(block) {
  if (!block.title && !block.subtitle && !block.badge) return null;
  const head = makeEl("div", "agent-a2ui-info-head");
  const copy = makeEl("div", "agent-a2ui-info-copy");
  if (block.title) copy.appendChild(makeEl("h3", "agent-a2ui-card-title", block.title));
  if (block.subtitle) copy.appendChild(makeEl("p", "agent-a2ui-subtitle", block.subtitle));
  head.appendChild(copy);
  if (block.badge) {
    head.appendChild(makeEl("span", "agent-a2ui-badge", block.badge));
  }
  return head;
}

function renderSafeFields(fields) {
  if (!Array.isArray(fields) || fields.length === 0) return null;
  const dl = makeEl("dl", "agent-a2ui-fields");
  for (const f of fields) {
    const row = makeEl("div", "agent-a2ui-field-row");
    row.append(
      makeEl("dt", "agent-a2ui-field-label", f.label),
      makeEl("dd", "agent-a2ui-field-value", f.value)
    );
    dl.appendChild(row);
  }
  return dl;
}

function renderSafeCompactItems(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const ul = makeEl("ul", "agent-a2ui-list is-variant-bullet");
  for (const item of items) {
    const li = makeEl("li", `agent-a2ui-list-item${item.status ? ` is-status-${item.status}` : ""}`);
    const contentWrap = makeEl("div", "agent-a2ui-list-copy");
    const topLine = makeEl("div", "agent-a2ui-list-head");
    const href = sanitizeA2UIUrl(item.url);
    if (href) {
      const a = /** @type {HTMLAnchorElement} */ (makeEl("a", "agent-a2ui-list-link", item.title));
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      topLine.appendChild(a);
    } else {
      topLine.appendChild(makeEl("span", "agent-a2ui-list-title", item.title));
    }
    if (item.meta) topLine.appendChild(makeEl("span", "agent-a2ui-list-meta", item.meta));
    contentWrap.appendChild(topLine);
    if (item.description) {
      contentWrap.appendChild(makeEl("p", "agent-a2ui-list-desc", item.description));
    }
    li.appendChild(contentWrap);
    ul.appendChild(li);
  }
  return ul;
}

function renderActionButtonsRow(actions, { translate, onFollowUp, onOpenConnectors, onCopy, onBeforeNavigate = null }) {
  const row = makeEl("div", "agent-a2ui-actions");
  const appendActionContent = (target, labelText) => {
    const iconWrap = makeEl("span", "agent-a2ui-action-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(makeEnterSvg());
    const labelSpan = makeEl("span", "agent-a2ui-action-label", labelText);
    target.append(iconWrap, labelSpan);
    return labelSpan;
  };
  for (const act of actions) {
    const cls = `agent-pill-btn agent-a2ui-action-btn${act.style === "primary" ? " is-primary" : ""}`;
    if (act.actionType === "open_url") {
      const href = sanitizeA2UIUrl(act.url);
      if (!href) continue;
      const a = /** @type {HTMLAnchorElement} */ (makeEl("a", cls));
      appendActionContent(a, act.label);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.setAttribute("aria-label", `${act.label} — ${translate("agent.a2ui.openLink")}`);
      row.appendChild(a);
    } else if (act.actionType === "copy") {
      const btn = /** @type {HTMLButtonElement} */ (makeEl("button", cls));
      btn.type = "button";
      const labelSpan = appendActionContent(btn, act.label);
      let copyTimer = null;
      btn.addEventListener("click", async () => {
        const ok = await copyTextWithFallback(act.copyText || act.label, onCopy);
        if (!ok) return;
        labelSpan.textContent = translate("agent.copied");
        btn.classList.add("is-copied");
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          if (!btn.isConnected) return;
          labelSpan.textContent = act.label;
          btn.classList.remove("is-copied");
        }, 1600);
      });
      row.appendChild(btn);
    } else if (act.actionType === "follow_up") {
      const btn = /** @type {HTMLButtonElement} */ (makeEl("button", cls));
      btn.type = "button";
      appendActionContent(btn, act.label);
      btn.addEventListener("click", () => {
        onBeforeNavigate?.();
        onFollowUp(act.prompt);
      });
      row.appendChild(btn);
    } else if (act.actionType === "open_connectors") {
      const btn = /** @type {HTMLButtonElement} */ (makeEl("button", cls));
      btn.type = "button";
      appendActionContent(btn, act.label);
      btn.addEventListener("click", () => {
        onBeforeNavigate?.();
        onOpenConnectors();
      });
      row.appendChild(btn);
    }
  }
  return row;
}

function renderA2UITable(block, node, translate) {
  node.classList.add("agent-a2ui-table-card");
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  if (block.fallback) {
    const fallbackWrap = makeEl("div", "agent-a2ui-chart-fallback");
    fallbackWrap.appendChild(makeEl("p", "agent-a2ui-chart-fallback-note", translate("agent.a2ui.fallbackNote")));
    if (block.rows.length > 0) {
      const ul = makeEl("ul", "agent-a2ui-list is-variant-bullet");
      for (const row of block.rows) {
        ul.appendChild(makeEl("li", "agent-a2ui-list-item", row.filter(Boolean).join(" · ")));
      }
      fallbackWrap.appendChild(ul);
    }
    node.appendChild(fallbackWrap);
    return;
  }

  const scrollWrap = makeEl("div", "agent-a2ui-table-scroll");
  const table = makeEl("table", "agent-a2ui-table");
  const thead = makeEl("thead");
  const headerRow = makeEl("tr");
  const tbody = makeEl("tbody");

  const indexedRows = block.rows.map((cells, idx) => ({ cells, idx }));
  /** @type {{ colIdx: number, dir: "none" | "ascending" | "descending" }} */
  const sortState = { colIdx: -1, dir: "none" };
  /** @type {HTMLTableCellElement[]} */
  const thRefs = [];
  /** @type {HTMLSpanElement[]} */
  const iconRefs = [];

  const isColNumeric = block.columns.map((_, cIdx) => {
    const nonEmpty = block.rows.map((r) => r[cIdx] || "").filter(Boolean);
    return nonEmpty.length > 0 && nonEmpty.every((cell) => parseSortableNumber(cell) !== null);
  });

  const renderRows = () => {
    const list = [...indexedRows];
    if (sortState.colIdx >= 0 && sortState.dir !== "none") {
      const cIdx = sortState.colIdx;
      const mult = sortState.dir === "ascending" ? 1 : -1;
      list.sort((a, b) => {
        const av = a.cells[cIdx] || "";
        const bv = b.cells[cIdx] || "";
        const an = parseSortableNumber(av);
        const bn = parseSortableNumber(bv);
        if (an !== null && bn !== null) {
          if (an !== bn) return (an - bn) * mult;
          return a.idx - b.idx;
        }
        const cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
        return cmp !== 0 ? cmp * mult : a.idx - b.idx;
      });
    }
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
    for (const row of list) {
      const tr = makeEl("tr");
      block.columns.forEach((col, cIdx) => {
        const isSorted = sortState.colIdx === cIdx && sortState.dir !== "none";
        const td = makeEl("td", `agent-a2ui-table-cell is-align-${col.align}${isColNumeric[cIdx] ? " is-numeric" : ""}${isSorted ? " is-sorted-col" : ""}`, row.cells[cIdx] ?? "");
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
  };

  const syncHeaderIcons = () => {
    thRefs.forEach((th, idx) => {
      const col = block.columns[idx];
      if (!col.sortable) return;
      const dir = sortState.colIdx === idx ? sortState.dir : "none";
      th.setAttribute("aria-sort", dir);
      const iconWrap = iconRefs[idx];
      if (iconWrap) {
        while (iconWrap.firstChild) iconWrap.removeChild(iconWrap.firstChild);
        iconWrap.appendChild(makeSortSvg(dir));
      }
    });
  };

  block.columns.forEach((col, cIdx) => {
    const th = /** @type {HTMLTableCellElement} */ (makeEl("th", `agent-a2ui-table-th is-align-${col.align}`));
    th.setAttribute("scope", "col");
    thRefs.push(th);
    if (col.sortable) {
      th.setAttribute("aria-sort", "none");
      const sortBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-a2ui-table-sort-btn"));
      sortBtn.type = "button";
      sortBtn.setAttribute("aria-label", translate("agent.a2ui.sortBy", { column: col.label }));
      const labelSpan = makeEl("span", "", col.label);
      const iconWrap = /** @type {HTMLSpanElement} */ (makeEl("span", "agent-a2ui-table-sort-wrap"));
      iconWrap.appendChild(makeSortSvg("none"));
      iconRefs.push(iconWrap);
      sortBtn.append(labelSpan, iconWrap);
      sortBtn.addEventListener("click", () => {
        if (sortState.colIdx !== cIdx) {
          sortState.colIdx = cIdx;
          sortState.dir = "ascending";
        } else if (sortState.dir === "ascending") {
          sortState.dir = "descending";
        } else {
          sortState.colIdx = -1;
          sortState.dir = "none";
        }
        syncHeaderIcons();
        renderRows();
      });
      th.appendChild(sortBtn);
    } else {
      iconRefs.push(/** @type {any} */ (null));
      th.textContent = col.label;
    }
    headerRow.appendChild(th);
  });

  thead.appendChild(headerRow);
  renderRows();
  table.append(thead, tbody);
  scrollWrap.appendChild(table);
  node.appendChild(scrollWrap);
}

function renderA2UITabs(block, node, renderRichText) {
  node.classList.add("agent-a2ui-tabs-card");
  widgetIdSeq += 1;
  const uid = `helmer-a2ui-tabs-${widgetIdSeq}`;
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  const tablist = makeEl("div", "agent-a2ui-tablist");
  tablist.setAttribute("role", "tablist");
  if (block.title) tablist.setAttribute("aria-label", block.title);

  const panelsWrap = makeEl("div", "agent-a2ui-tab-panels");
  /** @type {HTMLButtonElement[]} */
  const tabButtons = [];
  /** @type {HTMLElement[]} */
  const tabPanels = [];

  const activateTab = (targetIdx, moveFocus = false) => {
    tabButtons.forEach((btn, idx) => {
      const active = idx === targetIdx;
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
      btn.classList.toggle("is-active", active);
      if (active && moveFocus) btn.focus();
    });
    tabPanels.forEach((panel, idx) => {
      const active = idx === targetIdx;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });
  };

  let initialIdx = block.tabs.findIndex((t) => t.id === block.defaultTab);
  if (initialIdx < 0) initialIdx = 0;

  block.tabs.forEach((tab, idx) => {
    const tabDomId = `${uid}-tab-${idx}`;
    const panelDomId = `${uid}-panel-${idx}`;
    const btn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-a2ui-tab-btn"));
    btn.type = "button";
    btn.id = tabDomId;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-controls", panelDomId);
    btn.appendChild(makeEl("span", "agent-a2ui-tab-label", tab.label));
    if (tab.badge) {
      btn.appendChild(makeEl("span", "agent-a2ui-tab-badge", tab.badge));
    }
    btn.addEventListener("click", () => activateTab(idx));
    btn.addEventListener("keydown", (ev) => {
      let nextIdx = -1;
      if (ev.key === "ArrowRight") nextIdx = (idx + 1) % block.tabs.length;
      else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + block.tabs.length) % block.tabs.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = block.tabs.length - 1;
      if (nextIdx >= 0) {
        ev.preventDefault();
        activateTab(nextIdx, true);
      }
    });
    tabButtons.push(btn);
    tablist.appendChild(btn);

    const panel = makeEl("div", "agent-a2ui-tab-panel");
    panel.id = panelDomId;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tabDomId);
    if (tab.title) panel.appendChild(makeEl("h4", "agent-a2ui-tab-panel-title", tab.title));
    if (tab.body) {
      const bodyWrap = makeEl("div", "agent-a2ui-body");
      bodyWrap.appendChild(renderRichText(tab.body));
      panel.appendChild(bodyWrap);
    }
    const fieldsEl = renderSafeFields(tab.fields);
    if (fieldsEl) {
      fieldsEl.classList.add("agent-a2ui-kpi-grid");
      panel.appendChild(fieldsEl);
    }
    const itemsEl = renderSafeCompactItems(tab.items);
    if (itemsEl) {
      const itemsCard = makeEl("div", "agent-a2ui-inset-section");
      itemsCard.appendChild(itemsEl);
      panel.appendChild(itemsCard);
    }
    tabPanels.push(panel);
    panelsWrap.appendChild(panel);
  });

  activateTab(initialIdx, false);
  node.append(tablist, panelsWrap);
}

function renderA2UITimeline(block, node, createSvgIcon) {
  node.classList.add("agent-a2ui-timeline-card");
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  const list = makeEl("ol", "agent-a2ui-timeline-list");
  block.items.forEach((item) => {
    const status = item.checked || item.status === "done"
      ? "done"
      : (item.status === "in_progress" ? "in_progress" : "todo");
    const li = makeEl("li", `agent-a2ui-timeline-item is-status-${status}`);
    const rail = makeEl("div", "agent-a2ui-timeline-rail");
    rail.setAttribute("aria-hidden", "true");
    const dot = makeEl("span", `agent-a2ui-timeline-dot is-${status}`);
    if (status === "done") {
      dot.appendChild(
        typeof createSvgIcon === "function"
          ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 10, "0 0 24 24", 2.8)
          : makeCheckSvg()
      );
    }
    rail.appendChild(dot);

    const content = makeEl("div", "agent-a2ui-timeline-content");
    const top = makeEl("div", "agent-a2ui-timeline-head");
    const href = sanitizeA2UIUrl(item.url);
    if (href) {
      const a = /** @type {HTMLAnchorElement} */ (makeEl("a", "agent-a2ui-list-link", item.title));
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      top.appendChild(a);
    } else {
      top.appendChild(makeEl("span", "agent-a2ui-timeline-title", item.title));
    }
    if (item.meta) {
      top.appendChild(makeEl("span", "agent-a2ui-timeline-meta", item.meta));
    }
    content.appendChild(top);
    if (item.description) {
      content.appendChild(makeEl("p", "agent-a2ui-list-desc", item.description));
    }
    li.append(rail, content);
    list.appendChild(li);
  });
  node.appendChild(list);
}

function renderA2UIModal(block, node, { translate, renderRichText, onFollowUp, onOpenConnectors, onCopy }) {
  node.classList.add("agent-a2ui-modal-trigger-card");
  const row = makeEl("div", "agent-a2ui-modal-trigger-row");
  const copy = makeEl("div", "agent-a2ui-info-copy");
  copy.appendChild(makeEl("h3", "agent-a2ui-card-title", block.title));
  if (block.subtitle) copy.appendChild(makeEl("p", "agent-a2ui-subtitle", block.subtitle));
  row.appendChild(copy);

  const metaWrap = makeEl("div", "agent-a2ui-modal-trigger-right");
  if (block.badge) {
    metaWrap.appendChild(makeEl("span", "agent-a2ui-badge", block.badge));
  }
  const openBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-pill-btn agent-a2ui-modal-open-btn"));
  openBtn.type = "button";
  openBtn.append(
    makeEl("span", "", block.label || translate("agent.a2ui.openDetails")),
    makeExpandSvg(13)
  );
  metaWrap.appendChild(openBtn);
  row.appendChild(metaWrap);
  node.appendChild(row);

  openBtn.addEventListener("click", () => {
    closeActiveA2UIModals();
    widgetIdSeq += 1;
    const titleId = `helmer-a2ui-modal-title-${widgetIdSeq}`;
    const backdrop = makeEl("div", "agent-a2ui-modal-backdrop");
    const dialog = makeEl("div", "agent-a2ui-modal-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", titleId);

    const header = makeEl("div", "agent-a2ui-modal-header");
    const headerCopy = makeEl("div", "agent-a2ui-modal-header-copy");
    const titleRow = makeEl("div", "agent-a2ui-modal-title-row");
    const titleEl = makeEl("h2", "agent-a2ui-modal-title", block.title);
    titleEl.id = titleId;
    titleRow.appendChild(titleEl);
    if (block.badge) titleRow.appendChild(makeEl("span", "agent-a2ui-badge", block.badge));
    headerCopy.appendChild(titleRow);
    if (block.subtitle) headerCopy.appendChild(makeEl("p", "agent-a2ui-subtitle", block.subtitle));

    const closeBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-a2ui-modal-close-btn"));
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", translate("agent.a2ui.closeModal"));
    closeBtn.title = translate("agent.a2ui.closeModal");
    closeBtn.appendChild(makeCloseSvg(16));
    header.append(headerCopy, closeBtn);

    const bodyEl = makeEl("div", "agent-a2ui-modal-body");
    if (block.body) {
      const richWrap = makeEl("div", "agent-a2ui-body agent-a2ui-modal-summary-card");
      richWrap.appendChild(renderRichText(block.body));
      bodyEl.appendChild(richWrap);
    }
    const fieldsEl = renderSafeFields(block.fields);
    if (fieldsEl) {
      fieldsEl.classList.add("agent-a2ui-kpi-grid");
      bodyEl.appendChild(fieldsEl);
    }
    const itemsEl = renderSafeCompactItems(block.items);
    if (itemsEl) {
      const itemsCard = makeEl("div", "agent-a2ui-inset-section");
      itemsCard.appendChild(itemsEl);
      bodyEl.appendChild(itemsCard);
    }

    dialog.append(header, bodyEl);

    let closed = false;
    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeModal();
      }
    };
    const closeModal = () => {
      if (closed) return;
      closed = true;
      activeModalClosers.delete(closeModal);
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      if (openBtn.isConnected) openBtn.focus();
    };

    if (Array.isArray(block.actions) && block.actions.length > 0) {
      const footer = makeEl("div", "agent-a2ui-modal-footer");
      footer.appendChild(renderActionButtonsRow(block.actions, {
        translate,
        onFollowUp,
        onOpenConnectors,
        onCopy,
        onBeforeNavigate: closeModal,
      }));
      dialog.appendChild(footer);
    }

    closeBtn.addEventListener("click", closeModal);
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closeModal();
    });
    document.addEventListener("keydown", onKeyDown);
    activeModalClosers.add(closeModal);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    closeBtn.focus();
  });
}

function renderA2UIChoicePicker(block, node, { translate, onFollowUp }) {
  node.classList.add("agent-a2ui-picker-card", "agent-a2ui-choice-card");
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  const isMulti = block.selectionMode === "multiple";
  const grid = makeEl("div", "agent-a2ui-choice-grid");
  grid.setAttribute("role", isMulti ? "group" : "radiogroup");
  if (block.title) grid.setAttribute("aria-label", block.title);

  /** @type {Set<string>} */
  const selectedValues = new Set(block.options.filter((o) => o.selected).map((o) => o.value));
  /** @type {HTMLButtonElement[]} */
  const chipButtons = [];

  const defaultSubmitText = block.submitLabel || translate("agent.a2ui.submitSelection");
  const submitBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-pill-btn is-primary agent-a2ui-control-submit", defaultSubmitText));
  submitBtn.type = "button";

  const syncChips = () => {
    chipButtons.forEach((btn, idx) => {
      const opt = block.options[idx];
      const active = selectedValues.has(opt.value);
      btn.classList.toggle("is-selected", active);
      btn.setAttribute(isMulti ? "aria-pressed" : "aria-checked", String(active));
    });
    submitBtn.disabled = selectedValues.size === 0;
  };

  let sentTimer = null;
  const resetSubmitState = () => {
    if (sentTimer) {
      clearTimeout(sentTimer);
      sentTimer = null;
    }
    submitBtn.textContent = defaultSubmitText;
    submitBtn.classList.remove("is-sent");
  };

  for (const opt of block.options) {
    const chip = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-a2ui-choice-chip"));
    chip.type = "button";
    if (!isMulti) chip.setAttribute("role", "radio");
    chip.appendChild(makeEl("span", "agent-a2ui-choice-label", opt.label));
    if (opt.description) {
      chip.appendChild(makeEl("span", "agent-a2ui-choice-desc", opt.description));
    }
    chip.addEventListener("click", () => {
      if (isMulti) {
        if (selectedValues.has(opt.value)) selectedValues.delete(opt.value);
        else selectedValues.add(opt.value);
      } else {
        selectedValues.clear();
        selectedValues.add(opt.value);
      }
      resetSubmitState();
      syncChips();
    });
    chipButtons.push(chip);
    grid.appendChild(chip);
  }

  submitBtn.addEventListener("click", () => {
    if (selectedValues.size === 0) return;
    const chosen = block.options.filter((o) => selectedValues.has(o.value));
    const displayValue = chosen.map((o) => o.label).join(", ");
    const rawValue = chosen.map((o) => o.value).join(", ");
    onFollowUp(formatInteractivePrompt(block, displayValue, rawValue, translate));
    submitBtn.textContent = translate("agent.a2ui.selectionSent");
    submitBtn.classList.add("is-sent");
    if (sentTimer) clearTimeout(sentTimer);
    sentTimer = setTimeout(() => {
      if (!submitBtn.isConnected) return;
      submitBtn.textContent = defaultSubmitText;
      submitBtn.classList.remove("is-sent");
    }, 1600);
  });

  syncChips();
  const footer = makeEl("div", "agent-a2ui-control-footer");
  footer.appendChild(submitBtn);
  node.append(grid, footer);
}

function renderA2UISlider(block, node, { translate, onFollowUp }) {
  node.classList.add("agent-a2ui-picker-card", "agent-a2ui-slider-card");
  widgetIdSeq += 1;
  const inputId = `helmer-a2ui-slider-${widgetIdSeq}`;
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  const valueRow = makeEl("div", "agent-a2ui-slider-value-row");
  if (block.label) {
    const labelEl = /** @type {HTMLLabelElement} */ (makeEl("label", "agent-a2ui-control-label", block.label));
    labelEl.htmlFor = inputId;
    valueRow.appendChild(labelEl);
  }
  const readout = makeEl("span", "agent-a2ui-slider-value", formatChartNumber(block.defaultNumber, block.unit));
  valueRow.appendChild(readout);

  const input = /** @type {HTMLInputElement} */ (makeEl("input", "agent-a2ui-slider-input"));
  input.type = "range";
  input.id = inputId;
  input.min = String(block.min);
  input.max = String(block.max);
  input.step = String(block.step);
  input.value = String(block.defaultNumber);
  if (!block.label) input.setAttribute("aria-label", block.title || "Slider");

  const updateVisual = () => {
    const val = Number(input.value);
    const pct = block.max > block.min
      ? Math.max(0, Math.min(100, ((val - block.min) / (block.max - block.min)) * 100))
      : 0;
    input.style.setProperty("--slider-pct", `${pct}%`);
    readout.textContent = formatChartNumber(val, block.unit);
  };
  updateVisual();

  const bounds = makeEl("div", "agent-a2ui-slider-bounds");
  bounds.append(
    makeEl("span", "", formatChartNumber(block.min, block.unit)),
    makeEl("span", "", formatChartNumber(block.max, block.unit))
  );

  const defaultSubmitText = block.submitLabel || translate("agent.a2ui.submitSelection");
  const submitBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-pill-btn is-primary agent-a2ui-control-submit", defaultSubmitText));
  submitBtn.type = "button";
  let sentTimer = null;

  input.addEventListener("input", () => {
    if (sentTimer) {
      clearTimeout(sentTimer);
      sentTimer = null;
      submitBtn.textContent = defaultSubmitText;
      submitBtn.classList.remove("is-sent");
    }
    updateVisual();
  });

  submitBtn.addEventListener("click", () => {
    const val = Number(input.value);
    const displayValue = formatChartNumber(val, block.unit);
    onFollowUp(formatInteractivePrompt(block, displayValue, String(val), translate));
    submitBtn.textContent = translate("agent.a2ui.selectionSent");
    submitBtn.classList.add("is-sent");
    if (sentTimer) clearTimeout(sentTimer);
    sentTimer = setTimeout(() => {
      if (!submitBtn.isConnected) return;
      submitBtn.textContent = defaultSubmitText;
      submitBtn.classList.remove("is-sent");
    }, 1600);
  });

  const footer = makeEl("div", "agent-a2ui-control-footer");
  footer.appendChild(submitBtn);
  node.append(valueRow, input, bounds, footer);
}

function renderA2UIDatePicker(block, node, { translate, onFollowUp }) {
  node.classList.add("agent-a2ui-picker-card", "agent-a2ui-date-card");
  widgetIdSeq += 1;
  const inputId = `helmer-a2ui-date-${widgetIdSeq}`;
  const head = renderCardHeader(block);
  if (head) node.appendChild(head);

  const fieldRow = makeEl("div", "agent-a2ui-date-row");
  const labelText = block.label || translate("agent.a2ui.selectDate");
  const labelEl = /** @type {HTMLLabelElement} */ (makeEl("label", "agent-a2ui-control-label", labelText));
  labelEl.htmlFor = inputId;

  const input = /** @type {HTMLInputElement} */ (makeEl("input", "agent-a2ui-date-input"));
  input.type = "date";
  input.id = inputId;
  if (block.minDate) input.min = block.minDate;
  if (block.maxDate) input.max = block.maxDate;
  if (block.defaultDate) input.value = block.defaultDate;

  const defaultSubmitText = block.submitLabel || translate("agent.a2ui.submitSelection");
  const submitBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-pill-btn is-primary agent-a2ui-control-submit", defaultSubmitText));
  submitBtn.type = "button";
  const syncValid = () => {
    submitBtn.disabled = !sanitizeIsoDate(input.value);
  };
  syncValid();

  let sentTimer = null;
  input.addEventListener("input", () => {
    if (sentTimer) {
      clearTimeout(sentTimer);
      sentTimer = null;
      submitBtn.textContent = defaultSubmitText;
      submitBtn.classList.remove("is-sent");
    }
    syncValid();
  });
  input.addEventListener("change", syncValid);

  submitBtn.addEventListener("click", () => {
    const cleanDate = sanitizeIsoDate(input.value);
    if (!cleanDate) return;
    onFollowUp(formatInteractivePrompt(block, cleanDate, cleanDate, translate));
    submitBtn.textContent = translate("agent.a2ui.selectionSent");
    submitBtn.classList.add("is-sent");
    if (sentTimer) clearTimeout(sentTimer);
    sentTimer = setTimeout(() => {
      if (!submitBtn.isConnected) return;
      submitBtn.textContent = defaultSubmitText;
      submitBtn.classList.remove("is-sent");
    }, 1600);
  });

  fieldRow.append(labelEl, input);
  const footer = makeEl("div", "agent-a2ui-control-footer");
  footer.appendChild(submitBtn);
  node.append(fieldRow, footer);
}

function renderA2UIPromptCard(block, node, { translate, onCopy, createSvgIcon }) {
  node.classList.add("agent-a2ui-prompt-card");
  const copyIdleLabel = block.copyLabel || translate("agent.a2ui.copyPrompt");
  const copiedLabel = translate("agent.a2ui.copiedPrompt");

  const head = makeEl("div", "agent-a2ui-prompt-head");
  const meta = makeEl("div", "agent-a2ui-prompt-meta");
  const titleRow = makeEl("div", "agent-a2ui-prompt-title-row");
  if (block.title) {
    titleRow.appendChild(makeEl("h3", "agent-a2ui-card-title", block.title));
  } else {
    titleRow.appendChild(makeEl("span", "agent-a2ui-eyebrow", translate("agent.a2ui.promptLabel")));
  }
  if (block.badge) {
    titleRow.appendChild(makeEl("span", "agent-a2ui-badge", block.badge));
  }
  meta.appendChild(titleRow);
  if (block.description) {
    meta.appendChild(makeEl("p", "agent-a2ui-prompt-desc", block.description));
  }

  const copyBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-a2ui-prompt-copy-btn"));
  copyBtn.type = "button";
  copyBtn.setAttribute("aria-label", copyIdleLabel);
  const iconWrap = makeEl("span", "agent-a2ui-prompt-copy-icon");
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.appendChild(makeCopySvg(13));
  const labelEl = makeEl("span", "agent-a2ui-prompt-copy-label", copyIdleLabel);
  copyBtn.append(iconWrap, labelEl);

  let resetTimer = null;
  copyBtn.addEventListener("click", async () => {
    const ok = await copyTextWithFallback(block.prompt, onCopy);
    if (!ok) return;
    copyBtn.classList.add("is-copied");
    copyBtn.setAttribute("aria-label", copiedLabel);
    labelEl.textContent = copiedLabel;
    while (iconWrap.firstChild) iconWrap.removeChild(iconWrap.firstChild);
    iconWrap.appendChild(
      typeof createSvgIcon === "function"
        ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.4)
        : makeCheckSvg()
    );
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      if (!copyBtn.isConnected) return;
      copyBtn.classList.remove("is-copied");
      copyBtn.setAttribute("aria-label", copyIdleLabel);
      labelEl.textContent = copyIdleLabel;
      while (iconWrap.firstChild) iconWrap.removeChild(iconWrap.firstChild);
      iconWrap.appendChild(makeCopySvg(13));
    }, 1800);
  });

  head.append(meta, copyBtn);

  const body = makeEl("div", "agent-a2ui-prompt-body");
  const promptText = makeEl("div", "agent-a2ui-prompt-text");
  promptText.textContent = block.prompt;
  body.appendChild(promptText);

  node.append(head, body);
}

function syncStackChecklistProgress(stackEl, translate) {
  if (!stackEl) return;
  const checks = [...stackEl.querySelectorAll(".agent-a2ui-list.is-variant-checklist .agent-a2ui-check")];
  if (checks.length === 0) return;
  const doneCount = checks.filter((c) => c.getAttribute("aria-checked") === "true").length;
  const totalCount = checks.length;
  const percent = Math.round((doneCount / totalCount) * 100);

  const statusBlocks = [...stackEl.querySelectorAll('.agent-a2ui-block[data-a2ui-type="status"]')];
  if (statusBlocks.length === 0) return;
  const allDone = doneCount === totalCount;

  for (const statusBlock of statusBlocks) {
    const fill = /** @type {HTMLElement | null} */ (statusBlock.querySelector(".agent-a2ui-progress-fill"));
    const track = statusBlock.querySelector(".agent-a2ui-progress-track");
    if (!fill || !track) continue;

    fill.style.width = `${percent}%`;
    track.setAttribute("aria-valuenow", String(percent));
    track.setAttribute("aria-label", translate("agent.a2ui.progressAria", { percent }));

    const pctEl = statusBlock.querySelector(".agent-a2ui-status-percent");
    if (pctEl) pctEl.textContent = `${percent}%`;

    const detailEl = statusBlock.querySelector(".agent-a2ui-status-detail");
    if (detailEl && typeof detailEl.textContent === "string" && /\d+\s*\/\s*\d+/.test(detailEl.textContent)) {
      detailEl.textContent = detailEl.textContent.replace(/(\d+)(\s*\/\s*)(\d+)/, (_m, _a, sep) => `${doneCount}${sep}${totalCount}`);
    }

    statusBlock.classList.toggle("is-state-success", allDone);
    statusBlock.classList.toggle("is-state-pending", !allDone && doneCount === 0);
    statusBlock.classList.toggle("is-state-neutral", !allDone && doneCount > 0);
  }
}

const LEGACY_ACTIONS_TITLE_KEYS = new Set([
  "novbəti addimlar",
  "növbəti addimlar",
  "növbəti addim",
  "next steps",
  "immediate next steps",
  "next step",
  "follow-up",
  "follow-ups",
  "follow up",
  "follow ups",
  "actions",
  "sonraki adimlar",
  "sonraki adim",
  "siguientes pasos",
  "proximos pasos",
  "próximos pasos",
  "siguiente paso",
  "proximo paso",
  "próximo paso",
  "следующие шаги",
  "следующий шаг",
  "дальнейшие шаги",
  "действия",
  "hansi istiqamətdə davam edək",
  "which direction should we take",
  "hangi yönde devam edelim",
  "en qué dirección seguimos",
  "в каком направлении продолжим",
]);

function normalizeActionsTitleLookup(raw) {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[¿¡]+/, "")
    .replace(/[.:!?]+$/, "")
    .replace(/[İIı]/g, "i")
    .replace(/Ə/g, "ə")
    .toLowerCase();
}

function resolveActionsHeading(rawTitle, translate) {
  const trimmed = typeof rawTitle === "string" ? rawTitle.trim() : "";
  const localized = translate("agent.a2ui.actionsHeading");
  const hasLocalized = typeof localized === "string" && localized.trim() && localized !== "agent.a2ui.actionsHeading";
  if (!trimmed) return hasLocalized ? localized : "";
  if (LEGACY_ACTIONS_TITLE_KEYS.has(normalizeActionsTitleLookup(trimmed))) {
    return hasLocalized ? localized : trimmed;
  }
  return trimmed;
}

/**
 * Separates `actions` / follow-up handoff blocks from primary A2UI content blocks
 * so the Agent workspace always places them beneath the final response text and
 * immediately above the copy / like / dislike reaction icons.
 */
export function splitA2UIActionsBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { contentBlocks: [], actionBlocks: [] };
  }
  const contentBlocks = [];
  const actionBlocks = [];
  const extractFromBlock = (block) => {
    if (!block || typeof block !== "object") return null;
    if (block.type === "actions") {
      actionBlocks.push(block);
      return null;
    }
    if (block.type === "column" && Array.isArray(block.children)) {
      const nextChildren = [];
      let extracted = false;
      for (const child of block.children) {
        const kept = extractFromBlock(child);
        if (kept) nextChildren.push(kept);
        else extracted = true;
      }
      while (extracted && nextChildren.length > 0 && nextChildren[nextChildren.length - 1]?.type === "divider") {
        nextChildren.pop();
      }
      if (nextChildren.length === 0) return null;
      return extracted ? { ...block, children: nextChildren } : block;
    }
    return block;
  };
  for (const block of blocks) {
    const kept = extractFromBlock(block);
    if (kept) contentBlocks.push(kept);
  }
  return { contentBlocks, actionBlocks };
}

/**
 * Renders a locked-catalog array of sanitized A2UI blocks using pure DOM construction.
 * Safe text-only rendering with zero raw HTML or script execution.
 */
export function renderA2UIBlocks(blocks, {
  t = (k, _params = undefined) => k,
  renderRichText = defaultRenderRichText,
  createSvgIcon = null,
  onFollowUp = (_prompt) => {},
  onOpenConnectors = () => {},
  onCopy = null,
  markEntrance = null,
  seenPrefix = "",
} = {}) {
  const safeBlocks = sanitizeA2UIBlocks(blocks, 24);
  if (safeBlocks.length === 0) return null;
  const translate = typeof t === "function" ? t : (k) => k;
  const stack = makeEl("div", "agent-a2ui-stack");

  const renderBlockNode = (block, idx, isTopLevel = true) => {
    if (block.type === "row" || block.type === "column") {
      const cls = block.type === "row"
        ? `agent-a2ui-block is-type-row agent-a2ui-row is-gap-${block.gap} is-align-${block.align} is-justify-${block.justify} ${block.wrap ? "is-wrap" : "is-nowrap"}`
        : `agent-a2ui-block is-type-column agent-a2ui-column is-gap-${block.gap} is-align-${block.align}`;
      const container = makeEl("div", cls);
      container.setAttribute("data-a2ui-type", block.type);
      (block.children || []).forEach((child, childIdx) => {
        const childEl = renderBlockNode(child, childIdx, false);
        if (childEl) container.appendChild(childEl);
      });
      if (container.childElementCount === 0) return null;
      if (isTopLevel && typeof markEntrance === "function" && seenPrefix) {
        markEntrance(container, `${seenPrefix}:${block.id || idx}`);
      }
      return container;
    }

    if (block.type === "divider") {
      const sep = makeEl(
        "div",
        `agent-a2ui-block is-type-divider agent-a2ui-divider is-orientation-${block.orientation} is-spacing-${block.spacing}${block.inset ? " is-inset" : ""}`
      );
      sep.setAttribute("data-a2ui-type", "divider");
      sep.setAttribute("role", "separator");
      sep.setAttribute("aria-orientation", block.orientation);
      if (isTopLevel && typeof markEntrance === "function" && seenPrefix) {
        markEntrance(sep, `${seenPrefix}:${block.id || idx}`);
      }
      return sep;
    }

    if (block.type === "icon") {
      const sizePx = block.size === "sm" ? 16 : block.size === "lg" ? 22 : 18;
      const svg = makeWhitelistIconSvg(block.name, sizePx);
      if (!svg) return null;
      const iconNode = makeEl("span", `agent-a2ui-block is-type-icon agent-a2ui-icon is-size-${block.size} is-tone-${block.tone}`);
      iconNode.setAttribute("data-a2ui-type", "icon");
      iconNode.setAttribute("data-a2ui-icon", block.name);
      if (block.label) {
        iconNode.setAttribute("role", "img");
        iconNode.setAttribute("aria-label", block.label);
        iconNode.title = block.label;
      } else {
        iconNode.setAttribute("aria-hidden", "true");
      }
      iconNode.appendChild(svg);
      if (isTopLevel && typeof markEntrance === "function" && seenPrefix) {
        markEntrance(iconNode, `${seenPrefix}:${block.id || idx}`);
      }
      return iconNode;
    }

    const node = makeEl("section", `agent-a2ui-block is-type-${block.type}`);
    node.setAttribute("data-a2ui-type", block.type);

    if (block.type === "summary") {
      node.classList.add("agent-a2ui-summary", `is-tone-${block.tone}`);
      if (block.eyebrow) node.appendChild(makeEl("span", "agent-a2ui-eyebrow", block.eyebrow));
      if (block.title) node.appendChild(makeEl("h3", "agent-a2ui-title", block.title));
      if (block.body) {
        const bodyWrap = makeEl("div", "agent-a2ui-body");
        bodyWrap.appendChild(renderRichText(block.body));
        node.appendChild(bodyWrap);
      }
    } else if (block.type === "info_card") {
      node.classList.add("agent-a2ui-info-card", `is-tone-${block.tone}`);
      const head = makeEl("div", "agent-a2ui-info-head");
      const copy = makeEl("div", "agent-a2ui-info-copy");
      copy.appendChild(makeEl("h3", "agent-a2ui-card-title", block.title));
      if (block.subtitle) copy.appendChild(makeEl("p", "agent-a2ui-subtitle", block.subtitle));
      head.appendChild(copy);
      if (block.badge) {
        head.appendChild(makeEl("span", `agent-a2ui-badge is-tone-${block.tone}`, block.badge));
      }
      node.appendChild(head);
      if (block.body) {
        const bodyWrap = makeEl("div", "agent-a2ui-body");
        bodyWrap.appendChild(renderRichText(block.body));
        node.appendChild(bodyWrap);
      }
      if (block.fields.length > 0) {
        const dl = renderSafeFields(block.fields);
        if (dl) node.appendChild(dl);
      }
    } else if (block.type === "list") {
      node.classList.add("agent-a2ui-list-block", `is-variant-${block.variant}`);
      if (block.title) node.appendChild(makeEl("div", "agent-a2ui-section-title", block.title));

      if (block.variant === "sources") {
        const row = makeEl("div", "agent-a2ui-sources");
        for (const item of block.items) {
          const href = sanitizeA2UIUrl(item.url);
          if (!href) continue;
          const link = /** @type {HTMLAnchorElement} */ (makeEl("a", "agent-a2ui-source-pill", item.title || item.meta || href));
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          if (item.meta) link.title = item.meta;
          row.appendChild(link);
        }
        if (row.childElementCount === 0) return null;
        node.appendChild(row);
      } else {
        const listEl = makeEl(block.variant === "numbered" ? "ol" : "ul", `agent-a2ui-list is-variant-${block.variant}`);
        block.items.forEach((item, itemIdx) => {
          const isChecklistDone = item.checked === true || item.status === "done";
          const initialStatus = isChecklistDone ? "done" : (item.status || "todo");
          const li = makeEl("li", `agent-a2ui-list-item${item.status || isChecklistDone ? ` is-status-${initialStatus}` : ""}`);
          const metaIsPureStatus = block.variant === "checklist" && typeof item.meta === "string" && normalizeStatusToken(item.meta) !== null;
          /** @type {HTMLSpanElement | null} */
          let metaEl = null;

          if (block.variant === "numbered") {
            li.appendChild(makeEl("span", "agent-a2ui-list-num", String(itemIdx + 1)));
          } else if (block.variant === "checklist") {
            const indicator = /** @type {HTMLButtonElement} */ (makeEl("button", `agent-a2ui-check is-${initialStatus}`));
            indicator.type = "button";
            indicator.setAttribute("role", "checkbox");
            indicator.setAttribute("aria-checked", String(initialStatus === "done"));
            const updateIndicator = (nextStatus, syncMeta = false) => {
              const isDone = nextStatus === "done";
              indicator.classList.remove("is-todo", "is-in_progress", "is-done");
              indicator.classList.add(`is-${nextStatus}`);
              indicator.setAttribute("aria-checked", String(isDone));
              li.classList.remove("is-status-todo", "is-status-in_progress", "is-status-done");
              li.classList.add(`is-status-${nextStatus}`);
              while (indicator.firstChild) indicator.removeChild(indicator.firstChild);
              if (isDone) {
                indicator.appendChild(
                  typeof createSvgIcon === "function"
                    ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 11, "0 0 24 24", 2.75)
                    : makeCheckSvg()
                );
              }
              const statusText = translate(`agent.a2ui.statusLabels.${nextStatus}`);
              indicator.setAttribute("aria-label", `${item.title} — ${statusText}`);
              indicator.title = statusText;
              if (syncMeta && metaEl && metaIsPureStatus) {
                metaEl.textContent = statusText;
              }
            };
            updateIndicator(initialStatus, false);
            const toggleChecklistItem = () => {
              const nextStatus = indicator.getAttribute("aria-checked") === "true" ? "todo" : "done";
              updateIndicator(nextStatus, true);
              syncStackChecklistProgress(stack, translate);
            };
            indicator.addEventListener("click", (ev) => {
              ev.stopPropagation();
              toggleChecklistItem();
            });
            li.addEventListener("click", (ev) => {
              const target = /** @type {HTMLElement | null} */ (ev.target);
              if (target?.closest("a, button")) return;
              toggleChecklistItem();
            });
            li.appendChild(indicator);
          }

          const contentWrap = makeEl("div", "agent-a2ui-list-copy");
          const topLine = makeEl("div", "agent-a2ui-list-head");
          const href = sanitizeA2UIUrl(item.url);
          if (href) {
            const a = /** @type {HTMLAnchorElement} */ (makeEl("a", "agent-a2ui-list-link", item.title));
            a.href = href;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            topLine.appendChild(a);
          } else {
            topLine.appendChild(makeEl("span", "agent-a2ui-list-title", item.title));
          }
          if (item.meta) {
            metaEl = /** @type {HTMLSpanElement} */ (makeEl("span", "agent-a2ui-list-meta", item.meta));
            topLine.appendChild(metaEl);
          }
          contentWrap.appendChild(topLine);
          if (item.description) {
            contentWrap.appendChild(makeEl("p", "agent-a2ui-list-desc", item.description));
          }
          li.appendChild(contentWrap);
          listEl.appendChild(li);
        });
        node.appendChild(listEl);
      }
    } else if (block.type === "status") {
      node.classList.add("agent-a2ui-status", `is-state-${block.state}`);
      node.setAttribute("role", "status");
      const head = makeEl("div", "agent-a2ui-status-head");
      const statusIcon = statusIconNode(block.state, createSvgIcon);
      if (statusIcon) {
        const iconWrap = makeEl("span", `agent-a2ui-status-icon is-${block.state}`);
        iconWrap.appendChild(statusIcon);
        head.appendChild(iconWrap);
      }
      head.appendChild(makeEl("span", "agent-a2ui-status-label", block.label));
      if (block.progress !== null) {
        head.appendChild(makeEl("span", "agent-a2ui-status-percent", `${block.progress}%`));
      }
      node.appendChild(head);
      if (block.progress !== null) {
        const track = makeEl("div", "agent-a2ui-progress-track");
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        track.setAttribute("aria-valuenow", String(block.progress));
        track.setAttribute("aria-label", translate("agent.a2ui.progressAria", { percent: block.progress }));
        const fill = makeEl("div", "agent-a2ui-progress-fill");
        fill.style.width = `${block.progress}%`;
        track.appendChild(fill);
        node.appendChild(track);
      }
      if (block.detail) node.appendChild(makeEl("p", "agent-a2ui-status-detail", block.detail));
    } else if (block.type === "chart") {
      renderA2UIChart(block, node, translate);
    } else if (block.type === "table") {
      renderA2UITable(block, node, translate);
    } else if (block.type === "tabs") {
      renderA2UITabs(block, node, renderRichText);
    } else if (block.type === "timeline") {
      renderA2UITimeline(block, node, createSvgIcon);
    } else if (block.type === "modal") {
      renderA2UIModal(block, node, { translate, renderRichText, onFollowUp, onOpenConnectors, onCopy });
    } else if (block.type === "choice_picker") {
      renderA2UIChoicePicker(block, node, { translate, onFollowUp });
    } else if (block.type === "slider") {
      renderA2UISlider(block, node, { translate, onFollowUp });
    } else if (block.type === "date_picker") {
      renderA2UIDatePicker(block, node, { translate, onFollowUp });
    } else if (block.type === "prompt_card") {
      renderA2UIPromptCard(block, node, { translate, onCopy, createSvgIcon });
    } else if (block.type === "actions") {
      node.classList.add("agent-a2ui-actions-block");
      const headingText = resolveActionsHeading(block.title, translate);
      if (headingText) {
        node.appendChild(makeEl("div", "agent-a2ui-actions-title", headingText));
      }
      const row = renderActionButtonsRow(block.actions, { translate, onFollowUp, onOpenConnectors, onCopy });
      if (row.childElementCount === 0) return null;
      node.appendChild(row);
    }

    if (isTopLevel && typeof markEntrance === "function" && seenPrefix) {
      markEntrance(node, `${seenPrefix}:${block.id || idx}`);
    }
    return node;
  };

  safeBlocks.forEach((block, idx) => {
    const rendered = renderBlockNode(block, idx, true);
    if (rendered) stack.appendChild(rendered);
  });

  syncStackChecklistProgress(stack, translate);
  return stack.childElementCount > 0 ? stack : null;
}

/**
 * Renders the minimalist animated approval card for third-party tool calls
 * (GitHub, Google Drive, etc.), and settles quietly into a single status line
 * once approved/executed or rejected.
 */
const GMAIL_WRITE_TOOLS = new Set([
  "gmail_create_draft",
  "gmail_send_email",
  "gmail_reply_to_thread",
]);
const NOTION_WRITE_TOOLS = new Set([
  "notion_create_page",
  "notion_update_page",
  "notion_append_blocks",
]);

function isGmailWriteApproval(action) {
  return Boolean(
    action &&
    action.connector === "gmail" &&
    (action.preview?.kind === "gmail_write" || action.preview?.riskyWrite === true || GMAIL_WRITE_TOOLS.has(String(action.toolName || "")))
  );
}

function isNotionWriteApproval(action) {
  return Boolean(
    action &&
    action.connector === "notion" &&
    (action.preview?.kind === "notion_write" || action.preview?.riskyWrite === true || NOTION_WRITE_TOOLS.has(String(action.toolName || "")))
  );
}

export function renderA2UIApprovalCard(run, action, {
  t = (k, _params = undefined) => k,
  isBusy = false,
  createBrandSvg = null,
  createSvgIcon = null,
  onApprove = (_run, _action) => {},
  onReject = (_run, _action) => {},
  markEntrance = null,
} = {}) {
  const translate = typeof t === "function" ? t : (k) => k;
  const connector = typeof action?.connector === "string" ? action.connector : "";
  const integration = action?.integrationName
    || (connector === "github"
      ? translate("agent.connectors.thirdParty.github.name")
      : connector === "google-drive"
        ? translate("agent.connectors.thirdParty.googleDrive.name")
        : connector === "gmail"
          ? translate("agent.connectors.thirdParty.gmail.name")
          : connector === "notion"
            ? translate("agent.connectors.thirdParty.notion.name")
            : connector);
  const gmailWrite = isGmailWriteApproval(action);
  const notionWrite = isNotionWriteApproval(action);
  const structuredWrite = gmailWrite || notionWrite;
  const writeNs = notionWrite ? "agent.approvals.notionWrite" : "agent.approvals.gmailWrite";

  const status = String(action?.status || "pending");
  const isPending = status === "pending";
  const isRejected = status === "rejected";
  const isExecuting = status === "approved" || status === "executing";
  const isExecuted = status === "executed";
  const isFailed = status === "failed";
  const isUnknownOutcome = status === "unknown_outcome";
  const isExpired = status === "expired";

  if (!isPending && (isExecuting || isExecuted || isFailed || isUnknownOutcome || isRejected || isExpired)) {
    const statusClass = isExecuted
      ? "approved"
      : (isExecuting ? "executing" : (isFailed ? "failed" : (isUnknownOutcome ? "unknown_outcome" : (isExpired ? "expired" : "rejected"))));
    const settled = makeEl("div", `agent-ext-approval-status is-${statusClass}`);
    settled.setAttribute("role", "status");
    settled.setAttribute("data-action-id", action?.actionId || "");
    settled.setAttribute("data-connector", connector);
    settled.setAttribute("data-status", status);

    if (typeof createBrandSvg === "function" && connector) {
      const brandWrap = makeEl("span", "agent-ext-approval-status-brand");
      brandWrap.setAttribute("aria-hidden", "true");
      brandWrap.appendChild(createBrandSvg(connector, 14));
      settled.appendChild(brandWrap);
    }

    const iconWrap = makeEl("span", "agent-ext-approval-status-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    if (typeof createSvgIcon === "function") {
      iconWrap.appendChild(
        isExecuted
          ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.2)
          : isExecuting
            ? createSvgIcon([{ d: "M12 6v6l4 2" }, { d: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" }], 13, "0 0 24 24", 2)
            : (isUnknownOutcome || isExpired)
              ? createSvgIcon([{ d: "M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" }], 13, "0 0 24 24", 2)
              : createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 12, "0 0 24 24", 2)
      );
    }
    const labelText = structuredWrite
      ? translate(
          isExecuted
            ? `${writeNs}.approvedStatus`
            : isExecuting
              ? `${writeNs}.executingStatus`
              : isFailed
                ? `${writeNs}.failedStatus`
                : isUnknownOutcome
                  ? `${writeNs}.unknownOutcomeStatus`
                  : isExpired
                    ? `${writeNs}.expiredStatus`
                    : `${writeNs}.cancelledStatus`
        )
      : (isExecuted
        ? translate("agent.approvals.externalApprovedStatus", { integration })
        : isExecuting
          ? translate("agent.approvals.externalExecutingStatus", { integration })
          : isFailed
            ? translate("agent.approvals.externalFailedStatus", { integration })
            : isUnknownOutcome
              ? translate("agent.approvals.externalUnknownOutcomeStatus", { integration })
              : isExpired
                ? translate("agent.approvals.externalExpiredStatus", { integration })
                : translate("agent.approvals.externalRejectedStatus"));
    settled.append(iconWrap, makeEl("span", "agent-ext-approval-status-text", labelText));

    if (typeof markEntrance === "function" && action?.actionId) {
      markEntrance(settled, `ext-status:${action.actionId}:${statusClass}`);
    }
    return settled;
  }

  const card = makeEl("section", `agent-ext-approval-card is-pending${structuredWrite ? " is-gmail-write" : ""}${isBusy ? " is-busy" : ""}`);
  card.setAttribute("role", "region");
  card.setAttribute("data-action-id", action?.actionId || "");
  card.setAttribute("data-connector", connector);

  const questionText = action?.titleKey
    ? translate(action.titleKey, action.titleParams || { integration })
    : (notionWrite
      ? translate("agent.approvals.notionWrite.actions.updatePage")
      : (gmailWrite
        ? translate("agent.approvals.gmailWrite.actions.sendEmail")
        : translate("agent.approvals.externalTitle", { integration })));
  card.setAttribute("aria-label", questionText);

  const row = makeEl("div", "agent-ext-approval-row");
  if (typeof createBrandSvg === "function" && connector) {
    const iconWrap = makeEl("span", "agent-ext-approval-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(createBrandSvg(connector, 18));
    row.appendChild(iconWrap);
  }

  const copy = makeEl("div", "agent-ext-approval-copy");
  if (structuredWrite) {
    const headLine = makeEl("div", "agent-gmail-approval-headline");
    headLine.appendChild(makeEl("p", "agent-ext-approval-question", questionText));
    const badge = makeEl("span", "agent-status-pill is-awaiting_approval agent-gmail-approval-badge");
    badge.append(makeEl("span", "agent-status-dot"), makeEl("span", "", translate("agent.approvals.badge")));
    headLine.appendChild(badge);
    copy.appendChild(headLine);
  } else {
    copy.appendChild(makeEl("p", "agent-ext-approval-question", questionText));
    const detailText = action?.detailKey
      ? translate(action.detailKey, action.detailParams || {})
      : sanitizeA2UIText(action?.summary || "", { maxLen: 200 });
    if (detailText) {
      const detailEl = makeEl("p", "agent-ext-approval-detail", detailText);
      detailEl.title = detailText;
      copy.appendChild(detailEl);
    }
  }
  row.appendChild(copy);
  card.appendChild(row);

  if (structuredWrite) {
    const preview = action?.preview && typeof action.preview === "object" ? action.preview : {};
    const fieldsWrap = makeEl("div", "agent-gmail-approval-fields");
    const formatNotionChangeSpec = (spec, fallback) => {
      if (!spec || typeof spec !== "object" || !spec.op) return fallback;
      const baseKey = "agent.approvals.notionWrite.changeSummary";
      const count = Number.isInteger(spec.blockCount) && spec.blockCount > 0 ? spec.blockCount : 0;
      if (spec.op === "createChildPage" || spec.op === "createDbRow") {
        const parts = [translate(spec.op === "createDbRow" ? `${baseKey}.newDatabaseRow` : `${baseKey}.newChildPage`)];
        if (spec.hasProperties) parts.push(translate(`${baseKey}.withProperties`));
        if (count > 0) parts.push(translate(`${baseKey}.plusBlocks`, { count }));
        return parts.join(" · ");
      }
      if (spec.op === "updatePage") {
        const fieldMap = {
          title: `${baseKey}.fieldTitle`,
          properties: `${baseKey}.fieldProperties`,
          archive: `${baseKey}.fieldArchive`,
          restore: `${baseKey}.fieldRestore`,
        };
        const labels = Array.isArray(spec.fields)
          ? spec.fields.map((f) => (fieldMap[f] ? translate(fieldMap[f]) : "")).filter(Boolean)
          : [];
        return labels.length > 0
          ? translate(`${baseKey}.updateWithFields`, { fields: labels.join(", ") })
          : translate(`${baseKey}.updatePage`);
      }
      if (spec.op === "appendBlocks") {
        return translate(`${baseKey}.appendBlocks`, { count });
      }
      return fallback;
    };
    const addField = (labelKey, rawValue, { isPreview = false, maxLen = 254 } = {}) => {
      const cleanVal = isPreview
        ? String(rawValue || "").trim().slice(0, 340)
        : sanitizeA2UIText(rawValue || "", { maxLen });
      if (!cleanVal) return;
      const item = makeEl("div", `agent-gmail-approval-field${isPreview ? " is-preview" : ""}`);
      item.append(
        makeEl("span", "agent-gmail-approval-label", translate(labelKey)),
        makeEl("span", `agent-gmail-approval-value${isPreview ? " agent-gmail-approval-preview" : ""}`, cleanVal)
      );
      fieldsWrap.appendChild(item);
    };
    const addRecipientListField = (labelKey, rawList, fallbackStr) => {
      const list = Array.isArray(rawList) && rawList.length > 0
        ? rawList.map((addr) => sanitizeA2UIText(addr || "", { maxLen: 320 })).filter(Boolean)
        : (typeof fallbackStr === "string" && fallbackStr.trim()
          ? fallbackStr.split(",").map((addr) => sanitizeA2UIText(addr || "", { maxLen: 320 })).filter(Boolean)
          : []);
      if (list.length === 0) return;
      const item = makeEl("div", "agent-gmail-approval-field");
      const valWrap = makeEl("span", "agent-gmail-approval-value agent-gmail-recipient-list");
      list.forEach((addr, idx) => {
        if (idx > 0) valWrap.appendChild(makeEl("span", "agent-gmail-recipient-sep", ", "));
        valWrap.appendChild(makeEl("span", "agent-gmail-recipient-item", addr));
      });
      item.append(
        makeEl("span", "agent-gmail-approval-label", translate(labelKey)),
        valWrap
      );
      fieldsWrap.appendChild(item);
    };
    if (notionWrite) {
      addField("agent.approvals.notionWrite.fields.target", preview.target || preview.resource);
      addField("agent.approvals.notionWrite.fields.title", preview.title);
      addField("agent.approvals.notionWrite.fields.changes", formatNotionChangeSpec(preview.changeSpec, preview.changeSummary), { maxLen: 400 });
      addField("agent.approvals.notionWrite.fields.preview", preview.contentPreview, { isPreview: true });
    } else {
      addRecipientListField("agent.approvals.gmailWrite.fields.to", preview.toList, preview.to);
      addRecipientListField("agent.approvals.gmailWrite.fields.cc", preview.ccList, preview.cc);
      addRecipientListField("agent.approvals.gmailWrite.fields.bcc", preview.bccList, preview.bcc);
      addField("agent.approvals.gmailWrite.fields.subject", preview.subject, { maxLen: 300 });
      if (!preview.subject && preview.targetRef) {
        addField("agent.approvals.gmailWrite.fields.thread", preview.targetRef);
      }
      addField("agent.approvals.gmailWrite.fields.preview", preview.bodyPreview, { isPreview: true });
    }
    if (fieldsWrap.childNodes.length > 0) {
      card.appendChild(fieldsWrap);
    }
  }

  if (action?.approvalToken) {
    const actionsRow = makeEl("div", "agent-ext-approval-actions");
    const approveBtn = /** @type {HTMLButtonElement} */ (makeEl(
      "button",
      "agent-pill-btn is-primary agent-ext-approval-btn",
      structuredWrite
        ? translate(isBusy ? `${writeNs}.approving` : `${writeNs}.approve`)
        : translate(isBusy ? "agent.approvals.externalApproving" : "agent.approvals.externalApprove")
    ));
    approveBtn.type = "button";
    approveBtn.disabled = isBusy;
    approveBtn.addEventListener("click", () => onApprove(run, action));

    const rejectBtn = /** @type {HTMLButtonElement} */ (makeEl(
      "button",
      "agent-pill-btn agent-ext-approval-btn",
      translate(structuredWrite ? `${writeNs}.cancel` : "agent.approvals.externalReject")
    ));
    rejectBtn.type = "button";
    rejectBtn.disabled = isBusy;
    rejectBtn.addEventListener("click", () => onReject(run, action));

    actionsRow.append(approveBtn, rejectBtn);
    card.appendChild(actionsRow);
  }

  if (typeof markEntrance === "function" && action?.actionId) {
    markEntrance(card, `ext-approval:${action.actionId}`);
  }
  return card;
}

/**
 * Groups consecutive / same-batch external tool approvals sharing a connector
 * (and batchId when provided) so multiple read requests from the same turn
 * render as one clean batch approval card. Single requests stay untouched.
 */
export function groupAgentApprovals(approvals) {
  if (!Array.isArray(approvals) || approvals.length === 0) return [];
  /** @type {Array<{ kind: "single", action: any } | { kind: "batch", groupKey: string, connector: string, batchId: string | null, actions: any[] }>} */
  const groups = [];
  /** @type {Map<string, any[]>} */
  const buckets = new Map();
  /** @type {Array<{ kind: "single", action: any } | { kind: "bucket", key: string, connector: string, batchId: string | null }>} */
  const order = [];

  for (const action of approvals) {
    if (!action || action.kind !== "external_tool" || isGmailWriteApproval(action) || isNotionWriteApproval(action)) {
      order.push({ kind: "single", action });
      continue;
    }
    const connector = typeof action.connector === "string" ? action.connector : "";
    const batchId = typeof action.batchId === "string" && action.batchId ? action.batchId : null;
    if (!connector) {
      order.push({ kind: "single", action });
      continue;
    }
    const key = batchId ? `batch:${batchId}:${connector}` : `legacy:${connector}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
      order.push({ kind: "bucket", key, connector, batchId });
    }
    list.push(action);
  }

  for (const entry of order) {
    if (entry.kind === "single") {
      groups.push(entry);
      continue;
    }
    const list = buckets.get(entry.key) || [];
    if (list.length <= 1) {
      if (list.length === 1) groups.push({ kind: "single", action: list[0] });
    } else {
      const groupKey = entry.batchId
        ? `${entry.batchId}:${entry.connector}`
        : `${entry.connector}:${list.map((a) => a.actionId || "").sort().join(",")}`;
      groups.push({
        kind: "batch",
        groupKey,
        connector: entry.connector,
        batchId: entry.batchId,
        actions: list,
      });
    }
  }
  return groups;
}

/**
 * Renders a combined (batch) approval card for multiple external read requests
 * (e.g. multiple GitHub reads in the same run/turn), allowing partial or full
 * approval, decline-all, and settling to a compact status line once decided.
 */
export function renderA2UIBatchApprovalCard(run, group, {
  t = (k, _params = undefined) => k,
  isBusy = false,
  selectedIds = null,
  createBrandSvg = null,
  createSvgIcon = null,
  onToggleItem = (_group, _actionId, _checked) => {},
  onToggleAll = (_group, _checked) => {},
  onApproveSelected = (_run, _group) => {},
  onRejectAll = (_run, _group) => {},
  markEntrance = null,
} = {}) {
  const translate = typeof t === "function" ? t : (k) => k;
  const actions = Array.isArray(group?.actions) ? group.actions : [];
  const connector = typeof group?.connector === "string" ? group.connector : "";
  const integration = actions[0]?.integrationName
    || (connector === "github"
      ? translate("agent.connectors.thirdParty.github.name")
      : connector === "google-drive"
        ? translate("agent.connectors.thirdParty.googleDrive.name")
        : connector === "gmail"
          ? translate("agent.connectors.thirdParty.gmail.name")
          : connector === "notion"
            ? translate("agent.connectors.thirdParty.notion.name")
            : connector);

  const pendingActions = actions.filter((a) => String(a?.status || "pending") === "pending");
  const isSettled = pendingActions.length === 0;

  if (isSettled) {
    let approvedCount = 0;
    let rejectedCount = 0;
    for (const a of actions) {
      const s = String(a?.status || "");
      if (s === "rejected") rejectedCount += 1;
      else if (s === "approved" || s === "executed" || s === "executing") approvedCount += 1;
    }
    const toneClass = approvedCount > 0 ? "is-approved" : "is-rejected";
    const settled = makeEl("div", `agent-ext-approval-status agent-ext-batch-status ${toneClass}`);
    settled.setAttribute("role", "status");
    settled.setAttribute("data-batch-key", group?.groupKey || "");
    settled.setAttribute("data-connector", connector);

    if (typeof createBrandSvg === "function" && connector) {
      const brandWrap = makeEl("span", "agent-ext-approval-status-brand");
      brandWrap.setAttribute("aria-hidden", "true");
      brandWrap.appendChild(createBrandSvg(connector, 14));
      settled.appendChild(brandWrap);
    }

    const iconWrap = makeEl("span", "agent-ext-approval-status-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    if (typeof createSvgIcon === "function") {
      iconWrap.appendChild(
        approvedCount > 0
          ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.2)
          : createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 12, "0 0 24 24", 2)
      );
    }

    const labelText = rejectedCount === 0
      ? translate("agent.approvals.batchApprovedStatus", { integration, count: approvedCount })
      : approvedCount === 0
        ? translate("agent.approvals.batchRejectedStatus", { integration, count: rejectedCount })
        : translate("agent.approvals.batchPartialStatus", { approved: approvedCount, rejected: rejectedCount });

    settled.append(iconWrap, makeEl("span", "agent-ext-approval-status-text", labelText));

    if (typeof markEntrance === "function" && group?.groupKey) {
      markEntrance(settled, `ext-batch-status:${group.groupKey}:${approvedCount}:${rejectedCount}`);
    }
    return settled;
  }

  const totalPending = pendingActions.length;
  const activeSet = selectedIds instanceof Set
    ? selectedIds
    : new Set(pendingActions.map((a) => a.actionId));

  const card = makeEl("section", `agent-ext-approval-card agent-ext-batch-card is-pending${isBusy ? " is-busy" : ""}`);
  card.setAttribute("role", "region");
  card.setAttribute("data-batch-key", group?.groupKey || "");
  card.setAttribute("data-connector", connector);

  const questionText = translate("agent.approvals.batchTitle", { integration, count: totalPending });
  card.setAttribute("aria-label", questionText);

  const head = makeEl("div", "agent-ext-approval-row agent-ext-batch-head");
  if (typeof createBrandSvg === "function" && connector) {
    const iconWrap = makeEl("span", "agent-ext-approval-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(createBrandSvg(connector, 18));
    head.appendChild(iconWrap);
  }

  const copy = makeEl("div", "agent-ext-approval-copy");
  copy.appendChild(makeEl("p", "agent-ext-approval-question", questionText));
  head.appendChild(copy);
  card.appendChild(head);

  const createBatchCheckboxVisual = (svgIconFn) => {
    const box = makeEl("span", "agent-ext-batch-checkbox-box");
    box.setAttribute("aria-hidden", "true");
    const checkIcon = typeof svgIconFn === "function"
      ? svgIconFn([{ d: "M20 6 9 17l-5-5" }], 12, "0 0 24 24", 2.2)
      : makeEl("span", "agent-ext-batch-glyph-check", "✓");
    checkIcon.classList?.add("agent-ext-batch-icon-check");
    const dashIcon = typeof svgIconFn === "function"
      ? svgIconFn([{ d: "M5 12h14" }], 12, "0 0 24 24", 2.2)
      : makeEl("span", "agent-ext-batch-glyph-dash", "–");
    dashIcon.classList?.add("agent-ext-batch-icon-dash");
    box.append(checkIcon, dashIcon);
    return box;
  };

  const splitBatchDetailParts = (rawText) => {
    const clean = String(rawText || "").trim();
    const sepIdx = clean.indexOf(" · ");
    if (sepIdx <= 0) return { title: clean, meta: "" };
    return {
      title: clean.slice(0, sepIdx).trim(),
      meta: clean.slice(sepIdx + 3).trim(),
    };
  };

  const toolbar = makeEl("div", "agent-ext-batch-toolbar");
  const selectAllRow = makeEl("label", "agent-ext-batch-select-all");
  const selectAllInput = /** @type {HTMLInputElement} */ (makeEl("input", "agent-ext-batch-checkbox-input"));
  selectAllInput.type = "checkbox";
  selectAllInput.disabled = isBusy;
  selectAllInput.setAttribute("data-batch-select-all", "true");
  const selectAllBox = createBatchCheckboxVisual(createSvgIcon);
  const selectAllLabel = makeEl("span", "agent-ext-batch-select-all-label", translate("agent.approvals.batchSelectAll"));
  selectAllRow.append(selectAllInput, selectAllBox, selectAllLabel);
  const countBadge = makeEl("span", "agent-ext-batch-count", "");
  toolbar.append(selectAllRow, countBadge);
  card.appendChild(toolbar);

  const listEl = makeEl("div", "agent-ext-batch-list");
  listEl.setAttribute("role", "group");
  listEl.setAttribute("aria-label", questionText);

  /** @type {HTMLInputElement[]} */
  const itemCheckboxes = [];
  for (const action of pendingActions) {
    const detailText = action?.detailKey
      ? translate(action.detailKey, action.detailParams || {})
      : sanitizeA2UIText(action?.summary || "", { maxLen: 200 });
    const parts = splitBatchDetailParts(detailText);

    const rowLabel = makeEl("label", "agent-ext-batch-item");
    rowLabel.setAttribute("data-action-id", action?.actionId || "");

    const cb = /** @type {HTMLInputElement} */ (makeEl("input", "agent-ext-batch-checkbox-input"));
    cb.type = "checkbox";
    cb.checked = activeSet.has(action.actionId);
    cb.disabled = isBusy;
    cb.setAttribute("aria-label", translate("agent.approvals.batchItemAria", { label: detailText }));
    cb.setAttribute("data-batch-action-id", action?.actionId || "");
    itemCheckboxes.push(cb);

    const cbBox = createBatchCheckboxVisual(createSvgIcon);

    const textWrap = makeEl("span", "agent-ext-batch-item-text");
    textWrap.title = detailText;
    textWrap.appendChild(makeEl("span", "agent-ext-batch-item-op", parts.title));
    if (parts.meta) {
      textWrap.appendChild(makeEl("span", "agent-ext-batch-item-meta", parts.meta));
    }
    if (cb.checked) rowLabel.classList.add("is-selected");

    cb.addEventListener("change", () => {
      if (cb.checked) activeSet.add(action.actionId);
      else activeSet.delete(action.actionId);
      rowLabel.classList.toggle("is-selected", cb.checked);
      onToggleItem(group, action.actionId, cb.checked);
      syncBatchControls();
    });

    rowLabel.append(cb, cbBox, textWrap);
    listEl.appendChild(rowLabel);
  }
  card.appendChild(listEl);

  const hasTokens = pendingActions.every((a) => Boolean(a?.approvalToken));
  /** @type {HTMLButtonElement | null} */
  let approveBtn = null;
  /** @type {HTMLButtonElement | null} */
  let rejectBtn = null;

  if (hasTokens) {
    const actionsRow = makeEl("div", "agent-ext-approval-actions agent-ext-batch-actions");
    approveBtn = /** @type {HTMLButtonElement} */ (makeEl("button", "agent-pill-btn is-primary agent-ext-approval-btn", ""));
    approveBtn.type = "button";
    approveBtn.setAttribute("data-batch-approve", "true");
    approveBtn.addEventListener("click", () => onApproveSelected(run, group));

    rejectBtn = /** @type {HTMLButtonElement} */ (makeEl(
      "button",
      "agent-pill-btn agent-ext-approval-btn",
      translate("agent.approvals.batchRejectAll")
    ));
    rejectBtn.type = "button";
    rejectBtn.disabled = isBusy;
    rejectBtn.setAttribute("data-batch-reject", "true");
    rejectBtn.addEventListener("click", () => onRejectAll(run, group));

    actionsRow.append(approveBtn, rejectBtn);
    card.appendChild(actionsRow);
  }

  const syncBatchControls = () => {
    let selectedCount = 0;
    for (const a of pendingActions) {
      if (activeSet.has(a.actionId)) selectedCount += 1;
    }
    const allSelected = selectedCount === totalPending;
    selectAllInput.checked = allSelected;
    selectAllInput.indeterminate = selectedCount > 0 && selectedCount < totalPending;
    countBadge.textContent = translate("agent.approvals.batchSelectedCount", {
      selected: selectedCount,
      total: totalPending,
    });
    if (approveBtn) {
      approveBtn.textContent = isBusy
        ? translate("agent.approvals.externalApproving")
        : allSelected
          ? translate("agent.approvals.batchApproveAll")
          : translate("agent.approvals.batchApproveSelected", { count: selectedCount });
      approveBtn.disabled = isBusy || selectedCount === 0;
    }
  };

  selectAllInput.addEventListener("change", () => {
    const nextChecked = selectAllInput.checked;
    for (let i = 0; i < pendingActions.length; i += 1) {
      const a = pendingActions[i];
      const cb = itemCheckboxes[i];
      if (nextChecked) activeSet.add(a.actionId);
      else activeSet.delete(a.actionId);
      if (cb) {
        cb.checked = nextChecked;
        cb.closest(".agent-ext-batch-item")?.classList.toggle("is-selected", nextChecked);
      }
    }
    onToggleAll(group, nextChecked);
    syncBatchControls();
  });

  syncBatchControls();

  if (typeof markEntrance === "function" && group?.groupKey) {
    markEntrance(card, `ext-batch:${group.groupKey}`);
  }
  return card;
}
