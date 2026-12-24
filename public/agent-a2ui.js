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

const SUMMARY_TONES = new Set(["neutral", "info", "success", "warning"]);
const INFO_TONES = new Set(["neutral", "accent", "success", "warning", "danger"]);
const LIST_VARIANTS = new Set(["bullet", "numbered", "checklist", "sources"]);
const LIST_ITEM_STATUSES = new Set(["todo", "in_progress", "done"]);
const STATUS_STATES = new Set(["working", "pending", "success", "warning", "error", "neutral"]);
const ACTION_STYLES = new Set(["primary", "secondary"]);
const CHART_TYPE_SET = new Set(A2UI_CHART_TYPES);

let chartIdSeq = 0;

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
export function sanitizeA2UIBlock(raw, fallbackId = "a2ui-0") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = typeof raw.type === "string" ? raw.type.trim() : "";
  if (!A2UI_MODEL_COMPONENT_TYPES.includes(type)) return null;
  const id = safeId(raw.id, fallbackId);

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
    const fields = [];
    if (Array.isArray(raw.fields)) {
      for (const f of raw.fields.slice(0, 8)) {
        if (!f || typeof f !== "object") continue;
        const label = sanitizeA2UIText(f.label, { maxLen: 80 });
        const value = sanitizeA2UIText(f.value, { maxLen: 300 });
        if (label && value) fields.push({ label, value });
      }
    }
    return { id, type: "info_card", title, subtitle, badge, body, tone, fields };
  }

  if (type === "list") {
    if (!Array.isArray(raw.items)) return null;
    const variant = LIST_VARIANTS.has(raw.variant) ? raw.variant : "bullet";
    const title = sanitizeA2UIText(raw.title, { maxLen: 200 }) || null;
    const items = [];
    for (const item of raw.items.slice(0, 20)) {
      if (!item || typeof item !== "object") continue;
      const url = sanitizeA2UIUrl(item.url);
      if (variant === "sources" && !url) continue;
      const itemTitle = sanitizeA2UIText(item.title, { maxLen: 260 }) || (url ? safeDomain(url) : "");
      if (!itemTitle) continue;
      const description = sanitizeA2UIText(item.description, { maxLen: 400 }) || null;
      const meta = sanitizeA2UIText(item.meta, { maxLen: 120 }) || (variant === "sources" && url ? safeDomain(url) : null);
      const status = LIST_ITEM_STATUSES.has(item.status) ? item.status : null;
      items.push({ title: itemTitle, description, meta, status, url });
    }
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
    const actions = [];
    for (const act of raw.actions.slice(0, 4)) {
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
    if (actions.length === 0) return null;
    return { id, type: "actions", title, actions };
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

export function sanitizeA2UIBlocks(rawBlocks, maxBlocks = 12) {
  if (!Array.isArray(rawBlocks)) return [];
  const limit = Math.max(1, Math.min(24, Number(maxBlocks) || 12));
  const out = [];
  for (let i = 0; i < rawBlocks.length && out.length < limit; i += 1) {
    const clean = sanitizeA2UIBlock(rawBlocks[i], `a2ui-${i}`);
    if (clean) out.push(clean);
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
          const mark = item.status === "done" ? "[x]" : item.status === "in_progress" ? "[~]" : "[ ]";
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

function syncStackChecklistProgress(stackEl, translate) {
  if (!stackEl) return;
  const checks = [...stackEl.querySelectorAll(".agent-a2ui-list.is-variant-checklist .agent-a2ui-check")];
  if (checks.length === 0) return;
  const doneCount = checks.filter((c) => c.getAttribute("aria-checked") === "true").length;
  const totalCount = checks.length;
  const percent = Math.round((doneCount / totalCount) * 100);

  const statusBlock = stackEl.querySelector('.agent-a2ui-block[data-a2ui-type="status"]');
  if (!statusBlock) return;
  const fill = /** @type {HTMLElement | null} */ (statusBlock.querySelector(".agent-a2ui-progress-fill"));
  const track = statusBlock.querySelector(".agent-a2ui-progress-track");
  if (!fill || !track) return;

  fill.style.width = `${percent}%`;
  track.setAttribute("aria-valuenow", String(percent));
  track.setAttribute("aria-label", translate("agent.a2ui.progressAria", { percent }));

  const pctEl = statusBlock.querySelector(".agent-a2ui-status-percent");
  if (pctEl) pctEl.textContent = `${percent}%`;

  const detailEl = statusBlock.querySelector(".agent-a2ui-status-detail");
  if (detailEl && typeof detailEl.textContent === "string") {
    const m = /^(\s*)\d+(\s*\/\s*)\d+(.*)$/.exec(detailEl.textContent);
    if (m) {
      detailEl.textContent = `${m[1]}${doneCount}${m[2]}${totalCount}${m[3]}`;
    }
  }

  const allDone = doneCount === totalCount;
  statusBlock.classList.toggle("is-state-success", allDone);
  statusBlock.classList.toggle("is-state-pending", !allDone && doneCount === 0);
  statusBlock.classList.toggle("is-state-neutral", !allDone && doneCount > 0);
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

  safeBlocks.forEach((block, idx) => {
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
        const dl = makeEl("dl", "agent-a2ui-fields");
        for (const f of block.fields) {
          const row = makeEl("div", "agent-a2ui-field-row");
          row.append(
            makeEl("dt", "agent-a2ui-field-label", f.label),
            makeEl("dd", "agent-a2ui-field-value", f.value)
          );
          dl.appendChild(row);
        }
        node.appendChild(dl);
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
        if (row.childElementCount === 0) return;
        node.appendChild(row);
      } else {
        const listEl = makeEl(block.variant === "numbered" ? "ol" : "ul", `agent-a2ui-list is-variant-${block.variant}`);
        block.items.forEach((item, itemIdx) => {
          const li = makeEl("li", `agent-a2ui-list-item${item.status ? ` is-status-${item.status}` : ""}`);
          if (block.variant === "numbered") {
            li.appendChild(makeEl("span", "agent-a2ui-list-num", String(itemIdx + 1)));
          } else if (block.variant === "checklist") {
            const initialStatus = item.status || "todo";
            const indicator = /** @type {HTMLButtonElement} */ (makeEl("button", `agent-a2ui-check is-${initialStatus}`));
            indicator.type = "button";
            indicator.setAttribute("role", "checkbox");
            indicator.setAttribute("aria-checked", String(initialStatus === "done"));
            const updateIndicator = (nextStatus) => {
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
            };
            updateIndicator(initialStatus);
            const toggleChecklistItem = () => {
              const nextStatus = indicator.getAttribute("aria-checked") === "true" ? "todo" : "done";
              updateIndicator(nextStatus);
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
          if (item.meta) topLine.appendChild(makeEl("span", "agent-a2ui-list-meta", item.meta));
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
    } else if (block.type === "actions") {
      node.classList.add("agent-a2ui-actions-block");
      if (block.title) node.appendChild(makeEl("div", "agent-a2ui-section-title", block.title));
      const row = makeEl("div", "agent-a2ui-actions");
      const appendActionContent = (target, labelText) => {
        const iconWrap = makeEl("span", "agent-a2ui-action-icon");
        iconWrap.setAttribute("aria-hidden", "true");
        iconWrap.appendChild(makeEnterSvg());
        const labelSpan = makeEl("span", "agent-a2ui-action-label", labelText);
        target.append(iconWrap, labelSpan);
        return labelSpan;
      };
      for (const act of block.actions) {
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
          btn.addEventListener("click", async () => {
            const payload = act.copyText || act.label;
            try {
              if (typeof onCopy === "function") await onCopy(payload);
              else await navigator.clipboard?.writeText(payload);
              labelSpan.textContent = translate("agent.copied");
              btn.classList.add("is-copied");
              setTimeout(() => {
                labelSpan.textContent = act.label;
                btn.classList.remove("is-copied");
              }, 1600);
            } catch {}
          });
          row.appendChild(btn);
        } else if (act.actionType === "follow_up") {
          const btn = /** @type {HTMLButtonElement} */ (makeEl("button", cls));
          btn.type = "button";
          appendActionContent(btn, act.label);
          btn.addEventListener("click", () => onFollowUp(act.prompt));
          row.appendChild(btn);
        } else if (act.actionType === "open_connectors") {
          const btn = /** @type {HTMLButtonElement} */ (makeEl("button", cls));
          btn.type = "button";
          appendActionContent(btn, act.label);
          btn.addEventListener("click", () => onOpenConnectors());
          row.appendChild(btn);
        }
      }
      if (row.childElementCount === 0) return;
      node.appendChild(row);
    }

    if (typeof markEntrance === "function" && seenPrefix) {
      markEntrance(node, `${seenPrefix}:${block.id || idx}`);
    }
    stack.appendChild(node);
  });

  return stack.childElementCount > 0 ? stack : null;
}

/**
 * Renders the minimalist animated approval card for third-party tool calls
 * (GitHub, Google Drive, etc.), and settles quietly into a single status line
 * once approved/executed or rejected.
 */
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
        : connector);

  const status = String(action?.status || "pending");
  const isPending = status === "pending";
  const isRejected = status === "rejected";
  const isApproved = status === "approved" || status === "executed" || status === "executing";

  if (!isPending && (isApproved || isRejected)) {
    const settled = makeEl("div", `agent-ext-approval-status is-${isApproved ? "approved" : "rejected"}`);
    settled.setAttribute("role", "status");
    settled.setAttribute("data-action-id", action?.actionId || "");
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
        isApproved
          ? createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.2)
          : createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 12, "0 0 24 24", 2)
      );
    }
    const labelText = isApproved
      ? translate("agent.approvals.externalApprovedStatus", { integration })
      : translate("agent.approvals.externalRejectedStatus");
    settled.append(iconWrap, makeEl("span", "agent-ext-approval-status-text", labelText));

    if (typeof markEntrance === "function" && action?.actionId) {
      markEntrance(settled, `ext-status:${action.actionId}:${isApproved ? "approved" : "rejected"}`);
    }
    return settled;
  }

  const card = makeEl("section", `agent-ext-approval-card is-pending${isBusy ? " is-busy" : ""}`);
  card.setAttribute("role", "region");
  card.setAttribute("data-action-id", action?.actionId || "");
  card.setAttribute("data-connector", connector);

  const questionText = action?.titleKey
    ? translate(action.titleKey, action.titleParams || { integration })
    : translate("agent.approvals.externalTitle", { integration });
  card.setAttribute("aria-label", questionText);

  const row = makeEl("div", "agent-ext-approval-row");
  if (typeof createBrandSvg === "function" && connector) {
    const iconWrap = makeEl("span", "agent-ext-approval-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(createBrandSvg(connector, 18));
    row.appendChild(iconWrap);
  }

  const copy = makeEl("div", "agent-ext-approval-copy");
  copy.appendChild(makeEl("p", "agent-ext-approval-question", questionText));

  const detailText = action?.detailKey
    ? translate(action.detailKey, action.detailParams || {})
    : sanitizeA2UIText(action?.summary || "", { maxLen: 200 });
  if (detailText) {
    const detailEl = makeEl("p", "agent-ext-approval-detail", detailText);
    detailEl.title = detailText;
    copy.appendChild(detailEl);
  }
  row.appendChild(copy);
  card.appendChild(row);

  if (action?.approvalToken) {
    const actionsRow = makeEl("div", "agent-ext-approval-actions");
    const approveBtn = /** @type {HTMLButtonElement} */ (makeEl(
      "button",
      "agent-pill-btn is-primary agent-ext-approval-btn",
      translate(isBusy ? "agent.approvals.externalApproving" : "agent.approvals.externalApprove")
    ));
    approveBtn.type = "button";
    approveBtn.disabled = isBusy;
    approveBtn.addEventListener("click", () => onApprove(run, action));

    const rejectBtn = /** @type {HTMLButtonElement} */ (makeEl(
      "button",
      "agent-pill-btn agent-ext-approval-btn",
      translate("agent.approvals.externalReject")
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
