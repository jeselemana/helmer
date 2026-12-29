import os from "node:os";
import path from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { TenantLockManager } from "../../repositories/tenant-lock.js";
import {
  normalizeResponseHeaders,
  parseRetryAfterMs,
  withRetry,
} from "./reader-utils.js";

export const NOTION_API_ORIGIN = "https://api.notion.com";
export const NOTION_API_BASE = `${NOTION_API_ORIGIN}/v1`;
export const NOTION_API_VERSION = "2025-09-03";
export const NOTION_OAUTH_AUTHORIZE_URL = `${NOTION_API_BASE}/oauth/authorize`;
export const NOTION_OAUTH_TOKEN_URL = `${NOTION_API_BASE}/oauth/token`;
export const NOTION_OAUTH_REVOKE_URL = `${NOTION_API_BASE}/oauth/revoke`;
export const OAUTH_STATE_TTL_SECONDS = 600;
export const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_QUERY_CHARS = 300;
export const MAX_TITLE_CHARS = 300;
export const MAX_BLOCK_TEXT_CHARS = 2_000;
export const MAX_BLOCKS_PER_WRITE = 50;
export const MAX_READ_BLOCKS = 100;
export const MAX_READ_TEXT_CHARS = 16_000;
export const MAX_FILTER_JSON_CHARS = 4_000;
export const MAX_SORTS_JSON_CHARS = 2_000;
export const MAX_PROPERTIES_KEYS = 30;
export const DEFAULT_SEARCH_PAGE_SIZE = 10;
export const MAX_SEARCH_PAGE_SIZE = 25;
export const DEFAULT_QUERY_PAGE_SIZE = 15;
export const MAX_QUERY_PAGE_SIZE = 25;
export const DEFAULT_BLOCKS_PAGE_SIZE = 30;
export const MAX_BLOCKS_PAGE_SIZE = 50;
export const DEFAULT_BLOCKS_MAX_PAGES = 2;
export const MAX_BLOCKS_MAX_PAGES = 3;

export const NOTION_ID_RE = /^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
export const NOTION_CURSOR_RE = /^[A-Za-z0-9_=:+./-]{1,256}$/;

const REVOKE_TIMEOUT_MS = 10_000;
const ENVELOPE_CACHE_TTL_SECONDS = 60;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_ARRAY_LENGTH = 100;
const MAX_JSON_NODES = 500;
const MAX_JSON_STRING_CHARS = 4_000;
const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const NONE_SENTINEL = "__HELMER_NONE__";
const CALLBACK_PATH = "/api/connectors/notion/callback";
const EMAIL_RE = /^[^\s@<>"'\r\n]{1,64}@[^\s@<>"'\r\n]{1,190}\.[^\s@<>"'\r\n]{2,63}$/;
const ALLOWED_WRITE_BLOCK_TYPES = new Set([
  "paragraph",
  "heading_1",
  "heading_2",
  "heading_3",
  "bulleted_list_item",
  "numbered_list_item",
  "to_do",
  "quote",
  "callout",
  "code",
  "divider",
]);

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || Boolean(env.K_SERVICE);
}

function isTombstone(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && val._tombstone === true);
}

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function sanitizeControlChars(value, { preserveNewlines = true } = {}) {
  const str = String(value ?? "");
  if (preserveNewlines) {
    return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  }
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeSecret(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (/placeholder|example|your_|changeme|\*\*\*|\.\.\./i.test(clean)) return "";
  return clean;
}

function sanitizeAccountEmail(raw) {
  if (typeof raw !== "string") return null;
  const clean = sanitizeControlChars(raw, { preserveNewlines: false }).slice(0, 254);
  if (!clean || !EMAIL_RE.test(clean)) return null;
  return clean;
}

function sanitizeWorkspaceIcon(raw) {
  if (typeof raw !== "string") return null;
  const clean = sanitizeControlChars(raw, { preserveNewlines: false }).slice(0, 500);
  if (!clean) return null;
  if (clean.length <= 16 && !/[:/\\<>]/.test(clean)) return clean;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeNotionUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function assertSafeOwnerId(ownerId) {
  if (typeof ownerId !== "string") {
    throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
  }
  const clean = ownerId.trim();
  if (
    !clean ||
    clean.length > 200 ||
    clean.toLowerCase() === "default" ||
    /[\x00-\x1f\x7f]/.test(clean)
  ) {
    throw Object.assign(new Error("Authentication required"), { code: "AUTH_REQUIRED", status: 401 });
  }
  return clean;
}

export function normalizeNotionId(rawId, fieldLabel = "id") {
  const clean = String(rawId || "").trim();
  if (!NOTION_ID_RE.test(clean)) {
    throw Object.assign(new Error(`Invalid Notion ${fieldLabel}`), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  const hex = clean.replace(/-/g, "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sanitizeCursor(rawCursor) {
  if (rawCursor === null || rawCursor === undefined || rawCursor === "") return null;
  const clean = String(rawCursor).trim();
  if (!NOTION_CURSOR_RE.test(clean)) {
    throw Object.assign(new Error("Invalid Notion cursor"), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  return clean;
}

export function validateCallbackUrl(rawUrl, env = process.env) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.username || parsed.password || parsed.hash) return null;
    if (isProductionRuntime(env)) {
      if (parsed.protocol !== "https:") return null;
    } else if (parsed.protocol !== "https:") {
      if (parsed.protocol !== "http:") return null;
      const host = parsed.hostname.toLowerCase();
      if (host !== "localhost" && host !== "127.0.0.1") return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function deriveEncryptionKey(env = process.env) {
  const secret =
    env.NOTION_TOKEN_ENCRYPTION_KEY ||
    env.AUTH_SECRET ||
    env.SESSION_SECRET ||
    (isProductionRuntime(env) ? "" : "local-dev-notion-connector-key");
  if (!secret) {
    throw new Error("NOTION_TOKEN_ENCRYPTION_KEY, AUTH_SECRET, or SESSION_SECRET is required in production.");
  }
  return createHash("sha256").update(`helmer:notion-connector:v1:${secret}`).digest();
}

function encryptPayload(payloadObj, aadContext, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(aadContext), "utf8"));
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((buf) => buf.toString("base64")).join(".");
}

function decryptPayload(ciphertext, aadContext, key) {
  if (typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(".");
  if (parts.length !== 3) return null;
  const [iv, tag, body] = parts.map((part) => Buffer.from(part, "base64"));
  if (iv.length !== 12 || tag.length !== 16) return null;
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(String(aadContext), "utf8"));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(body), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

function buildTimedSignal(externalSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(Object.assign(new Error("Notion API timeout"), {
      code: "NOTION_TIMEOUT",
      status: 504,
    }));
  }, timeoutMs);
  timer.unref?.();

  let cleanupExternal = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      timeoutController.abort(externalSignal.reason);
      return { signal: timeoutController.signal, cleanup: () => {} };
    }
    const onAbort = () => timeoutController.abort(externalSignal.reason);
    externalSignal.addEventListener("abort", onAbort, { once: true });
    cleanupExternal = () => externalSignal.removeEventListener("abort", onAbort);
  }

  return {
    signal: timeoutController.signal,
    cleanup: () => {
      clearTimeout(timer);
      cleanupExternal?.();
    },
  };
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== "") {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw Object.assign(new Error("Notion response exceeded size limit"), {
        code: "NOTION_API_ERROR",
        status: 502,
      });
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const buf = Buffer.from(value);
        total += buf.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw Object.assign(new Error("Notion response exceeded size limit"), {
            code: "NOTION_API_ERROR",
            status: 502,
          });
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  if (typeof response.text === "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw Object.assign(new Error("Notion response exceeded size limit"), {
        code: "NOTION_API_ERROR",
        status: 502,
      });
    }
    return text;
  }

  return "";
}

function extractRichTextPlain(richTextArray, { maxChars = 1_000, preserveNewlines = false } = {}) {
  if (!Array.isArray(richTextArray)) return "";
  const raw = richTextArray
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      if (typeof item.plain_text === "string") return item.plain_text;
      if (typeof item.text?.content === "string") return item.text.content;
      return "";
    })
    .join("");
  return sanitizeControlChars(raw, { preserveNewlines }).slice(0, maxChars);
}

function flattenPropertyValue(prop) {
  if (!prop || typeof prop !== "object") return null;
  const type = typeof prop.type === "string" ? prop.type : "";
  switch (type) {
    case "title":
      return extractRichTextPlain(prop.title, { maxChars: 300 });
    case "rich_text":
      return extractRichTextPlain(prop.rich_text, { maxChars: 600, preserveNewlines: true });
    case "number":
      return typeof prop.number === "number" && Number.isFinite(prop.number) ? prop.number : null;
    case "checkbox":
      return typeof prop.checkbox === "boolean" ? prop.checkbox : false;
    case "select":
      return typeof prop.select?.name === "string"
        ? sanitizeControlChars(prop.select.name, { preserveNewlines: false }).slice(0, 120)
        : null;
    case "status":
      return typeof prop.status?.name === "string"
        ? sanitizeControlChars(prop.status.name, { preserveNewlines: false }).slice(0, 120)
        : null;
    case "multi_select":
      return Array.isArray(prop.multi_select)
        ? prop.multi_select
            .map((opt) => (typeof opt?.name === "string" ? sanitizeControlChars(opt.name, { preserveNewlines: false }).slice(0, 80) : ""))
            .filter(Boolean)
            .slice(0, 15)
        : [];
    case "date":
      if (!prop.date || typeof prop.date !== "object") return null;
      return prop.date.end
        ? `${sanitizeControlChars(prop.date.start || "", { preserveNewlines: false }).slice(0, 40)} -> ${sanitizeControlChars(prop.date.end, { preserveNewlines: false }).slice(0, 40)}`
        : sanitizeControlChars(prop.date.start || "", { preserveNewlines: false }).slice(0, 40);
    case "url":
      return sanitizeNotionUrl(prop.url);
    case "email":
      return sanitizeAccountEmail(prop.email);
    case "phone_number":
      return typeof prop.phone_number === "string"
        ? sanitizeControlChars(prop.phone_number, { preserveNewlines: false }).slice(0, 40)
        : null;
    case "people":
      return Array.isArray(prop.people)
        ? prop.people
            .map((p) => sanitizeControlChars(p?.name || p?.person?.email || "", { preserveNewlines: false }).slice(0, 100))
            .filter(Boolean)
            .slice(0, 10)
        : [];
    case "relation":
      return Array.isArray(prop.relation)
        ? prop.relation.map((r) => (typeof r?.id === "string" ? r.id.slice(0, 64) : "")).filter(Boolean).slice(0, 15)
        : [];
    case "files":
      return Array.isArray(prop.files)
        ? prop.files.map((f) => sanitizeControlChars(f?.name || "", { preserveNewlines: false }).slice(0, 120)).filter(Boolean).slice(0, 10)
        : [];
    case "formula":
      if (!prop.formula || typeof prop.formula !== "object") return null;
      if (prop.formula.type === "string") return sanitizeControlChars(prop.formula.string || "", { preserveNewlines: false }).slice(0, 200);
      if (prop.formula.type === "number") return typeof prop.formula.number === "number" ? prop.formula.number : null;
      if (prop.formula.type === "boolean") return Boolean(prop.formula.boolean);
      if (prop.formula.type === "date") return sanitizeControlChars(prop.formula.date?.start || "", { preserveNewlines: false }).slice(0, 40);
      return null;
    case "created_time":
    case "last_edited_time":
      return typeof prop[type] === "string" ? prop[type].slice(0, 40) : null;
    case "unique_id":
      if (!prop.unique_id || typeof prop.unique_id !== "object") return null;
      return `${prop.unique_id.prefix ? `${sanitizeControlChars(prop.unique_id.prefix, { preserveNewlines: false })}-` : ""}${prop.unique_id.number ?? ""}`;
    default:
      return null;
  }
}

function flattenProperties(properties) {
  const out = {};
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return out;
  const entries = Object.entries(properties).slice(0, MAX_PROPERTIES_KEYS);
  for (const [key, val] of entries) {
    const cleanKey = sanitizeControlChars(key, { preserveNewlines: false }).slice(0, 100);
    if (!cleanKey || cleanKey === "__proto__" || cleanKey === "constructor" || cleanKey === "prototype") continue;
    const flat = flattenPropertyValue(val);
    if (flat !== null && flat !== "" && (!Array.isArray(flat) || flat.length > 0)) {
      out[cleanKey] = flat;
    }
  }
  return out;
}

function extractObjectTitle(item) {
  if (!item || typeof item !== "object") return "";
  if (Array.isArray(item.title)) {
    return extractRichTextPlain(item.title, { maxChars: MAX_TITLE_CHARS });
  }
  if (item.properties && typeof item.properties === "object") {
    for (const prop of Object.values(item.properties)) {
      if (prop && prop.type === "title") {
        return extractRichTextPlain(prop.title, { maxChars: MAX_TITLE_CHARS });
      }
    }
  }
  return "";
}

function extractParentInfo(parent) {
  if (!parent || typeof parent !== "object") return { type: null, id: null, databaseId: null };
  const type = typeof parent.type === "string" ? parent.type : null;
  const id = type && typeof parent[type] === "string" ? parent[type].slice(0, 64) : null;
  const databaseId = typeof parent.database_id === "string" ? parent.database_id.slice(0, 64) : null;
  return { type, id, databaseId };
}

function findTitlePropertyKey(properties, fallback = "title") {
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    for (const [key, val] of Object.entries(properties)) {
      if (val && typeof val === "object" && val.type === "title") {
        return key;
      }
    }
  }
  return fallback;
}

function summarizeBlock(block) {
  if (!block || typeof block !== "object") return null;
  const type = typeof block.type === "string" ? sanitizeControlChars(block.type, { preserveNewlines: false }).slice(0, 50) : "unknown";
  const body = block[type] && typeof block[type] === "object" ? block[type] : null;
  let text = "";
  if (body?.rich_text) {
    text = extractRichTextPlain(body.rich_text, { maxChars: MAX_BLOCK_TEXT_CHARS, preserveNewlines: true });
  } else if (type === "child_page" && typeof body?.title === "string") {
    text = sanitizeControlChars(body.title, { preserveNewlines: false }).slice(0, 300);
  } else if (type === "child_database" && typeof body?.title === "string") {
    text = sanitizeControlChars(body.title, { preserveNewlines: false }).slice(0, 300);
  } else if (type === "bookmark" && typeof body?.url === "string") {
    text = sanitizeNotionUrl(body.url) || "";
  } else if (type === "equation" && typeof body?.expression === "string") {
    text = sanitizeControlChars(body.expression, { preserveNewlines: false }).slice(0, 500);
  } else if (type === "divider") {
    text = "---";
  }
  const out = {
    id: typeof block.id === "string" ? block.id.slice(0, 64) : "",
    type,
    text,
    hasChildren: Boolean(block.has_children),
  };
  if (type === "to_do" && typeof body?.checked === "boolean") {
    out.checked = body.checked;
  }
  return out;
}

function assertSafeJsonTree(value, { fieldName, depth = 0, seen = new WeakSet(), counter = { nodes: 0 } }) {
  if (depth > MAX_JSON_DEPTH) {
    throw Object.assign(new Error(`${fieldName} exceeds maximum nesting depth`), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_JSON_NODES) {
    throw Object.assign(new Error(`${fieldName} exceeds maximum complexity`), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  if (value === null || value === undefined) return;
  const t = typeof value;
  if (t === "string") {
    if (value.length > MAX_JSON_STRING_CHARS) {
      throw Object.assign(new Error(`${fieldName} string exceeds maximum length`), {
        code: "VALIDATION_ERROR",
        status: 400,
      });
    }
    return;
  }
  if (t === "number") {
    if (!Number.isFinite(value)) {
      throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
    }
    return;
  }
  if (t === "boolean") return;
  if (t !== "object") {
    throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (seen.has(value)) {
    throw Object.assign(new Error(`Circular reference in ${fieldName}`), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_JSON_ARRAY_LENGTH) {
        throw Object.assign(new Error(`${fieldName} array exceeds maximum length`), {
          code: "VALIDATION_ERROR",
          status: 400,
        });
      }
      for (const item of value) {
        assertSafeJsonTree(item, { fieldName, depth: depth + 1, seen, counter });
      }
      return;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
    }
    for (const key of Object.keys(value)) {
      if (DANGEROUS_PROTO_KEYS.has(key)) {
        throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
      }
      assertSafeJsonTree(value[key], { fieldName, depth: depth + 1, seen, counter });
    }
  } finally {
    seen.delete(value);
  }
}

function buildNotionBlockChildren(rawBlocks) {
  if (rawBlocks === null || rawBlocks === undefined) return [];
  if (!Array.isArray(rawBlocks)) {
    throw Object.assign(new Error("blocks must be an array"), { code: "VALIDATION_ERROR", status: 400 });
  }
  assertSafeJsonTree(rawBlocks, { fieldName: "blocks" });
  if (rawBlocks.length > MAX_BLOCKS_PER_WRITE) {
    throw Object.assign(new Error(`Too many blocks (max ${MAX_BLOCKS_PER_WRITE})`), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  const children = [];
  for (const item of rawBlocks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw Object.assign(new Error("Invalid block item"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const type = typeof item.type === "string" ? item.type.trim() : "paragraph";
    if (!ALLOWED_WRITE_BLOCK_TYPES.has(type)) {
      throw Object.assign(new Error(`Unsupported block type: ${type}`), {
        code: "VALIDATION_ERROR",
        status: 400,
      });
    }
    if (type === "divider") {
      children.push({ object: "block", type: "divider", divider: {} });
      continue;
    }
    const text = sanitizeControlChars(item.text ?? "", { preserveNewlines: true }).slice(0, MAX_BLOCK_TEXT_CHARS);
    const richText = text ? [{ type: "text", text: { content: text } }] : [];
    if (type === "to_do") {
      children.push({
        object: "block",
        type: "to_do",
        to_do: { rich_text: richText, checked: Boolean(item.checked) },
      });
    } else if (type === "code") {
      const lang = typeof item.language === "string" && /^[a-z0-9_+.#-]{1,32}$/i.test(item.language.trim())
        ? item.language.trim().toLowerCase()
        : "plain text";
      children.push({
        object: "block",
        type: "code",
        code: { rich_text: richText, language: lang },
      });
    } else {
      children.push({
        object: "block",
        type,
        [type]: { rich_text: richText },
      });
    }
  }
  return children;
}

function validatePlainObject(raw, { fieldName, maxJsonChars, maxKeys = MAX_PROPERTIES_KEYS }) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  const keys = Object.keys(raw);
  if (keys.length > maxKeys || keys.some((k) => DANGEROUS_PROTO_KEYS.has(k))) {
    throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  assertSafeJsonTree(raw, { fieldName });
  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw Object.assign(new Error(`Invalid ${fieldName}`), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (serialized.length > maxJsonChars) {
    throw Object.assign(new Error(`${fieldName} exceeds maximum size`), { code: "VALIDATION_ERROR", status: 400 });
  }
  const parsed = JSON.parse(serialized);
  assertSafeJsonTree(parsed, { fieldName });
  return parsed;
}

function validateSortsArray(raw) {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length > 10) {
    throw Object.assign(new Error("Invalid sorts"), { code: "VALIDATION_ERROR", status: 400 });
  }
  assertSafeJsonTree(raw, { fieldName: "sorts" });
  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw Object.assign(new Error("Invalid sorts"), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (serialized.length > MAX_SORTS_JSON_CHARS) {
    throw Object.assign(new Error("sorts exceeds maximum size"), { code: "VALIDATION_ERROR", status: 400 });
  }
  const parsed = JSON.parse(serialized);
  assertSafeJsonTree(parsed, { fieldName: "sorts" });
  return parsed;
}

export function createNotionConnector({
  buildJobStore = null,
  redis = null,
  authStore = null,
  env = process.env,
  appUrl = null,
  fetchFn = globalThis.fetch,
  encryptionKey = null,
  lockDir = null,
  retryOptions = null,
} = {}) {
  const clientId = sanitizeSecret(env.NOTION_CLIENT_ID);
  const clientSecret = sanitizeSecret(env.NOTION_CLIENT_SECRET);
  const resolvedBaseUrl = appUrl || env.APP_URL || "";
  const rawRedirectUri = String(
    env.NOTION_REDIRECT_URI ||
    (resolvedBaseUrl ? (() => {
      try {
        return new URL(CALLBACK_PATH, resolvedBaseUrl).toString();
      } catch {
        return "";
      }
    })() : "")
  ).trim();
  const callbackUrl = validateCallbackUrl(rawRedirectUri, env);
  const resolvedKey = encryptionKey || deriveEncryptionKey(env);
  const resolvedRetryOptions = {
    maxRetries: Number.isFinite(Number(retryOptions?.maxRetries))
      ? Math.max(0, Math.min(3, Math.trunc(Number(retryOptions.maxRetries))))
      : 2,
    baseDelayMs: Number.isFinite(Number(retryOptions?.baseDelayMs))
      ? Math.max(0, Number(retryOptions.baseDelayMs))
      : 250,
    maxDelayMs: Number.isFinite(Number(retryOptions?.maxDelayMs))
      ? Math.max(0, Number(retryOptions.maxDelayMs))
      : 4_000,
  };
  const lockManager = new TenantLockManager(
    lockDir || buildJobStore?.directory || path.join(os.tmpdir(), "helmer-notion-connector-locks")
  );
  const ownerQueues = new Map();
  const memoryRecords = new Map();
  const deletedOwners = new Set();
  const inFlightTokenRefreshes = new Map();
  const recentDisconnects = new Map();
  const isRecentDisconnect = (ownerId) => {
    const exp = recentDisconnects.get(ownerId);
    if (!exp) return false;
    if (exp <= Date.now()) {
      recentDisconnects.delete(ownerId);
      return false;
    }
    return true;
  };

  const hasPersistentStore = () => Boolean(buildJobStore || (redis && typeof redis.get === "function"));
  const storeKey = (ownerId) => `notion-connectors/${sha256(ownerId)}`;
  const redisKey = (ownerId) => `helmer:notion-connector:v1:${sha256(ownerId)}`;
  const redisStateKey = (stateHash) => `helmer:notion-oauth-state:v1:${stateHash}`;

  const withOwnerLock = (ownerId, fn) => {
    const prev = ownerQueues.get(ownerId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    ownerQueues.set(ownerId, next);
    const clear = () => {
      if (ownerQueues.get(ownerId) === next) ownerQueues.delete(ownerId);
    };
    next.then(clear, clear);
    return next;
  };

  function isConfigured() {
    return Boolean(clientId && clientSecret && callbackUrl);
  }

  function assertConfigured() {
    if (!isConfigured()) {
      throw Object.assign(new Error("Notion connector is not configured"), {
        code: "NOTION_NOT_CONFIGURED",
        status: 503,
      });
    }
  }

  function getBasicAuthHeader() {
    return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
  }

  function getAuthorizeUrl({ state }) {
    assertConfigured();
    const cleanState = String(state || "").trim();
    if (!cleanState || cleanState.length < 16) {
      throw Object.assign(new Error("Invalid OAuth state"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const url = new URL(NOTION_OAUTH_AUTHORIZE_URL);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("owner", "user");
    url.searchParams.set("redirect_uri", callbackUrl);
    url.searchParams.set("state", cleanState);
    return url.toString();
  }

  async function saveOAuthState({ state, userId, sessionId = null, authVersion = 1, returnToChat = false }) {
    const stateHash = sha256(String(state || ""));
    const payload = {
      purpose: "notion-connector-state",
      userId,
      sessionId: sessionId || null,
      authVersion: Number(authVersion) || 1,
      returnToChat: Boolean(returnToChat),
      createdAt: Date.now(),
    };
    if (redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisStateKey(stateHash), JSON.stringify(payload), { EX: OAUTH_STATE_TTL_SECONDS });
      return;
    }
    if (authStore?.createResetToken) {
      await authStore.createResetToken(stateHash, userId, OAUTH_STATE_TTL_SECONDS, payload);
      return;
    }
    throw Object.assign(new Error("OAuth state storage unavailable"), {
      code: "EXECUTION_UNAVAILABLE",
      status: 503,
    });
  }

  async function consumeOAuthState(state) {
    if (typeof state !== "string" || state.length < 16) return null;
    const stateHash = sha256(state);
    if (redis?.isReady) {
      const key = redisStateKey(stateHash);
      let raw;
      if (typeof redis.getDel === "function") {
        try {
          raw = await redis.getDel(key);
        } catch {
          raw = undefined;
        }
      }
      if (raw === undefined && typeof redis.eval === "function") {
        raw = await redis.eval(
          "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v;",
          { keys: [key], arguments: [] }
        );
      } else if (raw === undefined && typeof redis.get === "function" && typeof redis.del === "function") {
        raw = await redis.get(key);
        if (raw !== null && raw !== undefined) await redis.del(key);
      }
      if (!raw) return null;
      try {
        const parsed = JSON.parse(String(raw));
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    }
    if (authStore?.consumeResetToken) {
      return authStore.consumeResetToken(stateHash);
    }
    return null;
  }

  function isDisconnectedMarker(record) {
    return Boolean(
      record &&
      typeof record === "object" &&
      record.status === "disconnected" &&
      typeof record.encrypted !== "string" &&
      !isTombstone(record)
    );
  }

  function buildDisconnectedMarker(ownerId, { cacheSyncPending = false, version = null } = {}) {
    return {
      ownerId,
      status: "disconnected",
      disconnectedAt: new Date().toISOString(),
      version: version || randomUUID(),
      cacheSyncPending: Boolean(cacheSyncPending),
    };
  }

  async function reconcileDisconnectedRedis(ownerId, marker) {
    if (!redis?.isReady || typeof redis.set !== "function") return false;
    let synced = false;
    try {
      await redis.set(redisKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS });
      synced = true;
    } catch {
      if (typeof redis.del === "function") {
        try {
          await redis.del(redisKey(ownerId));
          synced = true;
        } catch {}
      }
    }
    if (synced && buildJobStore && isDisconnectedMarker(marker) && marker.cacheSyncPending === true) {
      await buildJobStore.mutate(storeKey(ownerId), (current) => {
        if (!isDisconnectedMarker(current) || current.version !== marker.version) {
          return { value: current, result: false };
        }
        return { value: { ...current, cacheSyncPending: false }, result: true };
      }).catch(() => {});
    }
    return synced;
  }

  async function readStoredEnvelope(ownerId) {
    if (!ownerId || typeof ownerId !== "string" || deletedOwners.has(ownerId)) return null;

    if (buildJobStore) {
      try {
        const stored = await buildJobStore.read(storeKey(ownerId));
        if (isTombstone(stored) || isDisconnectedMarker(stored)) {
          await reconcileDisconnectedRedis(ownerId, stored);
          return null;
        }
        if (stored && stored.ownerId === ownerId && typeof stored.encrypted === "string") {
          if (redis?.isReady && typeof redis.set === "function") {
            let needsSync = true;
            if (typeof redis.get === "function") {
              try {
                const raw = await redis.get(redisKey(ownerId));
                if (raw && raw !== NONE_SENTINEL) {
                  const parsed = JSON.parse(raw);
                  if (
                    parsed &&
                    parsed.ownerId === ownerId &&
                    parsed.connectionVersion === stored.connectionVersion &&
                    parsed.status === stored.status &&
                    parsed.updatedAt === stored.updatedAt
                  ) {
                    needsSync = false;
                  }
                }
              } catch {}
            }
            if (needsSync) {
              await redis.set(redisKey(ownerId), JSON.stringify(stored), { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
            }
          }
          return stored;
        }
        if (stored !== null && stored !== undefined) return null;
      } catch {
        return null;
      }
    }

    if (!isRecentDisconnect(ownerId) && redis?.isReady && typeof redis.get === "function") {
      try {
        const raw = await redis.get(redisKey(ownerId));
        if (raw === NONE_SENTINEL) return null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && !isTombstone(parsed) && !isDisconnectedMarker(parsed) && parsed.ownerId === ownerId && typeof parsed.encrypted === "string") {
            return parsed;
          }
        }
      } catch {}
    }

    if (!hasPersistentStore()) {
      const mem = memoryRecords.get(ownerId);
      if (mem && !isDisconnectedMarker(mem) && mem.ownerId === ownerId && typeof mem.encrypted === "string") {
        return mem;
      }
    }
    return null;
  }

  function decryptEnvelope(envelope, ownerId) {
    if (!envelope || isTombstone(envelope) || isDisconnectedMarker(envelope) || envelope.ownerId !== ownerId || typeof envelope.encrypted !== "string") {
      return null;
    }
    try {
      const data = decryptPayload(envelope.encrypted, ownerId, resolvedKey);
      if (!data || typeof data.accessToken !== "string" || !data.accessToken) return null;
      return {
        status: envelope.status === "needs_reauth" ? "needs_reauth" : "connected",
        connectionVersion: typeof envelope.connectionVersion === "string" && envelope.connectionVersion ? envelope.connectionVersion : null,
        accessToken: data.accessToken,
        refreshToken: typeof data.refreshToken === "string" && data.refreshToken ? data.refreshToken : null,
        workspaceId: typeof data.workspaceId === "string" ? data.workspaceId.slice(0, 128) : null,
        workspaceName: typeof data.workspaceName === "string" ? sanitizeControlChars(data.workspaceName, { preserveNewlines: false }).slice(0, 200) : null,
        workspaceIcon: sanitizeWorkspaceIcon(data.workspaceIcon),
        botId: typeof data.botId === "string" ? data.botId.slice(0, 128) : null,
        accountEmail: sanitizeAccountEmail(data.accountEmail),
        accountName: typeof data.accountName === "string" ? sanitizeControlChars(data.accountName, { preserveNewlines: false }).slice(0, 160) : null,
        connectedAt: typeof envelope.connectedAt === "string" ? envelope.connectedAt : null,
      };
    } catch {
      return null;
    }
  }

  function buildEnvelope(ownerId, { status = "connected", data, connectedAt = undefined, connectionVersion = null }) {
    const nowIso = connectedAt || new Date().toISOString();
    const safePayload = {
      accessToken: String(data.accessToken),
      refreshToken: typeof data.refreshToken === "string" && data.refreshToken ? data.refreshToken : null,
      workspaceId: typeof data.workspaceId === "string" ? data.workspaceId.slice(0, 128) : null,
      workspaceName: typeof data.workspaceName === "string" ? sanitizeControlChars(data.workspaceName, { preserveNewlines: false }).slice(0, 200) : null,
      workspaceIcon: sanitizeWorkspaceIcon(data.workspaceIcon),
      botId: typeof data.botId === "string" ? data.botId.slice(0, 128) : null,
      accountEmail: sanitizeAccountEmail(data.accountEmail),
      accountName: typeof data.accountName === "string" ? sanitizeControlChars(data.accountName, { preserveNewlines: false }).slice(0, 160) : null,
    };
    const envelope = {
      ownerId,
      version: 1,
      connectionVersion: typeof connectionVersion === "string" && connectionVersion ? connectionVersion : randomUUID(),
      status: status === "needs_reauth" ? "needs_reauth" : "connected",
      encrypted: encryptPayload(safePayload, ownerId, resolvedKey),
      connectedAt: nowIso,
      updatedAt: Date.now(),
    };
    return { safePayload, nowIso, envelope };
  }

  async function mutateEnvelope(ownerId, updater) {
    let outcome;
    if (buildJobStore) {
      outcome = await buildJobStore.mutate(storeKey(ownerId), (current) => {
        const step = updater(current);
        if (step?.error) {
          return { value: current, result: { wrote: false, envelope: null, error: step.error } };
        }
        if (step?.skip) {
          return { value: current, result: { wrote: false, envelope: null, result: step.result } };
        }
        return { value: step.value, result: { wrote: true, envelope: step.value, result: step.result } };
      });
    } else {
      const current = deletedOwners.has(ownerId)
        ? { _tombstone: true }
        : (memoryRecords.get(ownerId) ?? null);
      const step = updater(current);
      if (step?.error) {
        outcome = { wrote: false, envelope: null, error: step.error };
      } else if (step?.skip) {
        outcome = { wrote: false, envelope: null, result: step.result };
      } else {
        if (!hasPersistentStore()) memoryRecords.set(ownerId, step.value);
        outcome = { wrote: true, envelope: step.value, result: step.result };
      }
    }
    if (outcome?.error) throw outcome.error;
    if (outcome?.wrote && outcome.envelope && redis?.isReady && typeof redis.set === "function") {
      await redis.set(redisKey(ownerId), JSON.stringify(outcome.envelope), { EX: ENVELOPE_CACHE_TTL_SECONDS }).catch(() => {});
    }
    return outcome;
  }

  async function saveConnection(ownerId, connectionData) {
    if (deletedOwners.has(ownerId)) {
      throw Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 });
    }
    const lockKey = sha256(`notion-conn:${ownerId}`);
    return withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      const { result } = await mutateEnvelope(ownerId, (current) => {
        if (isTombstone(current)) {
          return {
            error: Object.assign(new Error("Account deleted"), { code: "ACCOUNT_DELETED", status: 403 }),
          };
        }
        const { safePayload, nowIso, envelope } = buildEnvelope(ownerId, {
          status: "connected",
          data: connectionData,
          connectionVersion: randomUUID(),
        });
        return {
          value: envelope,
          result: {
            configured: isConfigured(),
            status: "connected",
            connected: true,
            connectedAt: nowIso,
            workspaceId: safePayload.workspaceId,
            workspaceName: safePayload.workspaceName,
            workspaceIcon: safePayload.workspaceIcon,
            botId: safePayload.botId,
            accountEmail: safePayload.accountEmail,
            accountName: safePayload.accountName,
          },
        };
      });
      recentDisconnects.delete(ownerId);
      return result;
    }));
  }

  async function markNeedsReauth(ownerId) {
    if (!ownerId || deletedOwners.has(ownerId)) return;
    const lockKey = sha256(`notion-conn:${ownerId}`);
    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      await mutateEnvelope(ownerId, (current) => {
        if (isTombstone(current) || isDisconnectedMarker(current) || !current) return { skip: true, result: false };
        const decrypted = decryptEnvelope(current, ownerId);
        if (!decrypted) return { skip: true, result: false };
        const { envelope } = buildEnvelope(ownerId, {
          status: "needs_reauth",
          data: decrypted,
          connectedAt: decrypted.connectedAt || undefined,
          connectionVersion: decrypted.connectionVersion,
        });
        return { value: envelope, result: true };
      });
    }));
  }

  async function getStatus(ownerId) {
    if (!ownerId || typeof ownerId !== "string") {
      return {
        configured: isConfigured(),
        status: "disconnected",
        connected: false,
        connectedAt: null,
        workspaceId: null,
        workspaceName: null,
        workspaceIcon: null,
        botId: null,
        accountEmail: null,
        accountName: null,
      };
    }
    const envelope = await readStoredEnvelope(ownerId);
    const decrypted = decryptEnvelope(envelope, ownerId);
    if (!decrypted) {
      return {
        configured: isConfigured(),
        status: "disconnected",
        connected: false,
        connectedAt: null,
        workspaceId: null,
        workspaceName: null,
        workspaceIcon: null,
        botId: null,
        accountEmail: null,
        accountName: null,
      };
    }
    return {
      configured: isConfigured(),
      status: decrypted.status,
      connected: decrypted.status === "connected",
      connectedAt: decrypted.connectedAt,
      workspaceId: decrypted.workspaceId,
      workspaceName: decrypted.workspaceName,
      workspaceIcon: decrypted.workspaceIcon,
      botId: decrypted.botId,
      accountEmail: decrypted.accountEmail,
      accountName: decrypted.accountName,
    };
  }

  async function isConnected(ownerId) {
    const status = await getStatus(ownerId);
    return status.connected === true && status.status === "connected";
  }

  async function revokeTokenBestEffort(token) {
    if (!isConfigured() || typeof token !== "string" || !token) return false;
    const { signal: timedSignal, cleanup } = buildTimedSignal(null, REVOKE_TIMEOUT_MS);
    try {
      const res = await fetchFn(NOTION_OAUTH_REVOKE_URL, {
        method: "POST",
        headers: {
          Authorization: getBasicAuthHeader(),
          "Notion-Version": NOTION_API_VERSION,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token }),
        redirect: "error",
        signal: timedSignal,
      });
      return Boolean(res?.ok || res?.status === 200 || res?.status === 204);
    } catch {
      // Best-effort revocation; local deletion always proceeds.
      return false;
    } finally {
      cleanup();
    }
  }

  async function clearInvalidatedTokens(ownerId) {
    if (!ownerId || deletedOwners.has(ownerId)) return;
    const lockKey = sha256(`notion-conn:${ownerId}`);
    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      await mutateEnvelope(ownerId, (current) => {
        if (isTombstone(current) || isDisconnectedMarker(current) || !current) return { skip: true, result: false };
        const decrypted = decryptEnvelope(current, ownerId);
        if (!decrypted) return { skip: true, result: false };
        const { envelope } = buildEnvelope(ownerId, {
          status: "needs_reauth",
          data: {
            ...decrypted,
            accessToken: "__REVOKED__",
            refreshToken: null,
          },
          connectedAt: decrypted.connectedAt || undefined,
          connectionVersion: decrypted.connectionVersion,
        });
        return { value: envelope, result: true };
      });
    }));
  }

  async function refreshAccessToken(ownerId, currentCreds, { signal = undefined } = {}) {
    if (!isConfigured() || !currentCreds?.refreshToken) {
      await clearInvalidatedTokens(ownerId).catch(() => {});
      throw Object.assign(new Error("Notion authorization expired"), {
        code: "NOTION_NEEDS_REAUTH",
        status: 403,
      });
    }
    const existingFlight = inFlightTokenRefreshes.get(ownerId);
    if (existingFlight) {
      return existingFlight;
    }
    const flight = (async () => {
      const lockKey = sha256(`notion-conn:${ownerId}`);
      return withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
        const latestEnv = await readStoredEnvelope(ownerId);
        const latest = decryptEnvelope(latestEnv, ownerId);
        if (!latest) {
          throw Object.assign(new Error("Notion connector is not connected"), {
            code: "NOTION_NOT_CONNECTED",
            status: 403,
          });
        }
        if (latest.status === "needs_reauth") {
          throw Object.assign(new Error("Notion authorization expired"), {
            code: "NOTION_NEEDS_REAUTH",
            status: 403,
          });
        }
        const expectedVersion = latestEnv?.connectionVersion || latest.connectionVersion || null;
        const isStaleConnection = (current) => (
          !current ||
          isTombstone(current) ||
          isDisconnectedMarker(current) ||
          current.status === "disconnected" ||
          (expectedVersion && current.connectionVersion !== expectedVersion)
        );
        // Another replica/caller already rotated accessToken while we waited for the lock.
        if (latest.accessToken && latest.accessToken !== currentCreds.accessToken && latest.accessToken !== "__REVOKED__") {
          return latest;
        }
        const refreshToken = latest.refreshToken || currentCreds.refreshToken;
        if (!refreshToken) {
          const outcome = await mutateEnvelope(ownerId, (current) => {
            if (isStaleConnection(current)) return { skip: true, result: "stale_connection" };
            return {
              value: buildEnvelope(ownerId, {
                status: "needs_reauth",
                data: { ...latest, accessToken: "__REVOKED__", refreshToken: null },
                connectedAt: latest.connectedAt || undefined,
                connectionVersion: expectedVersion,
              }).envelope,
              result: true,
            };
          });
          if (outcome?.result === "stale_connection") {
            throw Object.assign(new Error("Notion connector is not connected"), {
              code: "NOTION_NOT_CONNECTED",
              status: 403,
            });
          }
          throw Object.assign(new Error("Notion authorization expired"), {
            code: "NOTION_NEEDS_REAUTH",
            status: 403,
          });
        }

        const { signal: timedSignal, cleanup } = buildTimedSignal(signal, REQUEST_TIMEOUT_MS);
        let response;
        let text = "";
        try {
          response = await fetchFn(NOTION_OAUTH_TOKEN_URL, {
            method: "POST",
            headers: {
              Authorization: getBasicAuthHeader(),
              "Notion-Version": NOTION_API_VERSION,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              grant_type: "refresh_token",
              refresh_token: refreshToken,
            }),
            redirect: "error",
            signal: timedSignal,
          });
          text = await readBoundedText(response, MAX_RESPONSE_BYTES);
        } catch (err) {
          if (signal?.aborted) {
            if (signal.reason instanceof Error) throw signal.reason;
            throw err;
          }
          if (timedSignal.aborted || err?.code === "NOTION_TIMEOUT" || err?.name === "AbortError") {
            throw Object.assign(new Error("Notion OAuth timeout"), { code: "NOTION_TIMEOUT", status: 504 });
          }
          throw Object.assign(new Error("Notion OAuth refresh failed"), { code: "NOTION_API_ERROR", status: 502 });
        } finally {
          cleanup();
        }

        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = null;
          }
        }
        if (!response.ok || !data || typeof data.access_token !== "string" || !data.access_token) {
          if (response.status === 400 || response.status === 401 || response.status === 403) {
            const outcome = await mutateEnvelope(ownerId, (current) => {
              if (isStaleConnection(current)) return { skip: true, result: "stale_connection" };
              return {
                value: buildEnvelope(ownerId, {
                  status: "needs_reauth",
                  data: { ...latest, accessToken: "__REVOKED__", refreshToken: null },
                  connectedAt: latest.connectedAt || undefined,
                  connectionVersion: expectedVersion,
                }).envelope,
                result: true,
              };
            });
            if (outcome?.result === "stale_connection") {
              throw Object.assign(new Error("Notion connector is not connected"), {
                code: "NOTION_NOT_CONNECTED",
                status: 403,
              });
            }
            throw Object.assign(new Error("Notion authorization expired"), {
              code: "NOTION_NEEDS_REAUTH",
              status: 403,
            });
          }
          throw Object.assign(new Error("Notion API error"), { code: "NOTION_API_ERROR", status: 502 });
        }

        const rotated = {
          ...latest,
          status: "connected",
          connectionVersion: expectedVersion,
          accessToken: data.access_token,
          refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : refreshToken,
        };
        const writeOutcome = await mutateEnvelope(ownerId, (current) => {
          if (isStaleConnection(current)) {
            return { skip: true, result: "stale_connection" };
          }
          const { envelope } = buildEnvelope(ownerId, {
            status: "connected",
            data: rotated,
            connectedAt: latest.connectedAt || undefined,
            connectionVersion: expectedVersion,
          });
          return { value: envelope, result: true };
        });
        if (writeOutcome?.result === "stale_connection") {
          throw Object.assign(new Error("Notion connector is not connected"), {
            code: "NOTION_NOT_CONNECTED",
            status: 403,
          });
        }
        return rotated;
      }));
    })();
    inFlightTokenRefreshes.set(ownerId, flight);
    try {
      return await flight;
    } finally {
      if (inFlightTokenRefreshes.get(ownerId) === flight) {
        inFlightTokenRefreshes.delete(ownerId);
      }
    }
  }

  async function exchangeCodeAndConnect({ ownerId, code, signal = undefined }) {
    const safeOwnerId = assertSafeOwnerId(ownerId);
    assertConfigured();
    const cleanCode = String(code || "").trim();
    if (!cleanCode || cleanCode.length > 1024) {
      throw Object.assign(new Error("Invalid OAuth code"), { code: "NOTION_OAUTH_FAILED", status: 400 });
    }
    const { signal: timedSignal, cleanup } = buildTimedSignal(signal, REQUEST_TIMEOUT_MS);
    let response;
    let text = "";
    try {
      response = await fetchFn(NOTION_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: getBasicAuthHeader(),
          "Notion-Version": NOTION_API_VERSION,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code: cleanCode,
          redirect_uri: callbackUrl,
        }),
        redirect: "error",
        signal: timedSignal,
      });
      text = await readBoundedText(response, MAX_RESPONSE_BYTES);
    } catch (err) {
      if (signal?.aborted) {
        if (signal.reason instanceof Error) throw signal.reason;
        throw err;
      }
      if (timedSignal.aborted || err?.code === "NOTION_TIMEOUT" || err?.name === "AbortError") {
        throw Object.assign(new Error("Notion OAuth timeout"), { code: "NOTION_TIMEOUT", status: 504 });
      }
      throw Object.assign(new Error("Notion OAuth failed"), { code: "NOTION_OAUTH_FAILED", status: 502 });
    } finally {
      cleanup();
    }

    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!response.ok || !data || typeof data.access_token !== "string" || !data.access_token) {
      const status = response.status === 429 ? 429 : (response.status >= 400 && response.status < 500 ? 400 : 502);
      throw Object.assign(new Error("Notion OAuth token exchange failed"), {
        code: response.status === 429 ? "RATE_LIMITED" : "NOTION_OAUTH_FAILED",
        status,
        httpStatus: response.status,
      });
    }

    const ownerUser = data.owner?.type === "user" && data.owner.user && typeof data.owner.user === "object"
      ? data.owner.user
      : null;

    return saveConnection(safeOwnerId, {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
      workspaceId: typeof data.workspace_id === "string" ? data.workspace_id : null,
      workspaceName: typeof data.workspace_name === "string" ? data.workspace_name : null,
      workspaceIcon: typeof data.workspace_icon === "string" ? data.workspace_icon : null,
      botId: typeof data.bot_id === "string" ? data.bot_id : null,
      accountEmail: ownerUser?.person?.email || null,
      accountName: ownerUser?.name || null,
    });
  }

  async function requireConnectedCredentials(ownerId) {
    const safeOwnerId = assertSafeOwnerId(ownerId);
    const envelope = await readStoredEnvelope(safeOwnerId);
    const decrypted = decryptEnvelope(envelope, safeOwnerId);
    if (!decrypted) {
      throw Object.assign(new Error("Notion connector is not connected"), {
        code: "NOTION_NOT_CONNECTED",
        status: 403,
      });
    }
    if (decrypted.status === "needs_reauth") {
      throw Object.assign(new Error("Notion requires re-authorization"), {
        code: "NOTION_NEEDS_REAUTH",
        status: 403,
      });
    }
    return decrypted;
  }

  async function callNotionApi(ownerId, apiPath, {
    method = "GET",
    body = undefined,
    retryable = false,
    signal = undefined,
  } = {}) {
    let creds = await requireConnectedCredentials(ownerId);
    let refreshedOnce = false;
    if (!apiPath.startsWith("/") || apiPath.startsWith("//") || apiPath.includes("..")) {
      throw Object.assign(new Error("Invalid Notion API path"), { code: "VALIDATION_ERROR", status: 400 });
    }
    const url = `${NOTION_API_BASE}${apiPath}`;

    const execOnce = async () => {
      const { signal: timedSignal, cleanup } = buildTimedSignal(signal, REQUEST_TIMEOUT_MS);
      let response;
      let text = "";
      try {
        response = await fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${creds.accessToken}`,
            "Notion-Version": NOTION_API_VERSION,
            Accept: "application/json",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          redirect: "error",
          signal: timedSignal,
        });
        text = await readBoundedText(response, MAX_RESPONSE_BYTES);
      } catch (err) {
        if (signal?.aborted) {
          if (signal.reason instanceof Error) throw signal.reason;
          throw err;
        }
        if (err?.code === "NOTION_API_ERROR") throw err;
        if (timedSignal.aborted || err?.code === "NOTION_TIMEOUT" || err?.name === "AbortError") {
          throw Object.assign(new Error("Notion API timeout"), { code: "NOTION_TIMEOUT", status: 504 });
        }
        throw Object.assign(new Error("Notion API unavailable"), { code: "NOTION_API_ERROR", status: 502 });
      } finally {
        cleanup();
      }

      const headers = normalizeResponseHeaders(response.headers);
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }

      if (response.ok) return data ?? {};

      if (response.status === 401) {
        if (creds.refreshToken && !refreshedOnce) {
          refreshedOnce = true;
          const rotated = await refreshAccessToken(ownerId, creds, { signal });
          creds = rotated;
          if (retryable) {
            return execOnce();
          }
          // Do NOT blindly retry mutating writes even after token refresh.
          throw Object.assign(new Error("Notion token refreshed; please retry write action"), {
            code: "NOTION_TOKEN_REFRESHED",
            status: 409,
          });
        }
        await clearInvalidatedTokens(ownerId).catch(() => {});
        throw Object.assign(new Error("Notion authorization expired"), {
          code: "NOTION_NEEDS_REAUTH",
          status: 403,
        });
      }
      if (response.status === 403) {
        throw Object.assign(new Error("Notion access denied"), {
          code: "NOTION_FORBIDDEN",
          status: 403,
        });
      }
      if (response.status === 404) {
        throw Object.assign(new Error("Notion resource not found"), {
          code: "NOT_FOUND",
          status: 404,
        });
      }
      if (response.status === 400) {
        throw Object.assign(new Error("Invalid Notion request"), {
          code: "VALIDATION_ERROR",
          status: 400,
        });
      }
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(headers, { maxDelayMs: resolvedRetryOptions.maxDelayMs });
        throw Object.assign(new Error("Notion rate limited"), {
          code: "RATE_LIMITED",
          status: 429,
          retryAfterMs,
          headers,
        });
      }
      throw Object.assign(new Error("Notion API error"), {
        code: "NOTION_API_ERROR",
        status: 502,
      });
    };

    if (!retryable) {
      return execOnce();
    }
    return withRetry(execOnce, {
      signal,
      maxRetries: resolvedRetryOptions.maxRetries,
      baseDelayMs: resolvedRetryOptions.baseDelayMs,
      maxDelayMs: resolvedRetryOptions.maxDelayMs,
      shouldRetry: (err) => {
        if (!err || err.code === "NOTION_TIMEOUT" || err.code === "NOTION_NEEDS_REAUTH" || err.code === "NOTION_FORBIDDEN" || err.code === "VALIDATION_ERROR" || err.code === "NOT_FOUND") {
          return false;
        }
        return err.status === 429 || err.status === 502 || err.status === 503 || err.status === 504;
      },
    });
  }

  async function clearConnection(ownerId, { tombstone = false } = {}) {
    if (!ownerId || typeof ownerId !== "string") {
      return { ok: true, status: "disconnected", connected: false, disconnected: true, remoteRevoked: false, cacheSyncPending: false };
    }

    const lockKey = sha256(`notion-conn:${ownerId}`);
    let tokensToRevoke = [];
    let cacheSyncPending = false;
    const markerVersion = randomUUID();

    await withOwnerLock(ownerId, () => lockManager.runInLock(lockKey, async () => {
      // P2-7: Capture tokens BEFORE adding owner to deletedOwners or purging local/durable state.
      let existingEnv = null;
      if (buildJobStore) {
        existingEnv = await buildJobStore.read(storeKey(ownerId)).catch(() => null);
      }
      if (!existingEnv && redis?.isReady && typeof redis.get === "function") {
        try {
          const raw = await redis.get(redisKey(ownerId));
          if (raw && raw !== NONE_SENTINEL) existingEnv = JSON.parse(raw);
        } catch {}
      }
      if (!existingEnv && !hasPersistentStore()) {
        existingEnv = memoryRecords.get(ownerId) || null;
      }
      const existing = decryptEnvelope(existingEnv, ownerId);
      if (existing?.accessToken && existing.accessToken !== "__REVOKED__") {
        tokensToRevoke.push(existing.accessToken);
      }
      if (existing?.refreshToken && existing.refreshToken !== existing.accessToken) {
        tokensToRevoke.push(existing.refreshToken);
      }

      memoryRecords.delete(ownerId);
      if (tombstone) deletedOwners.add(ownerId);

      if (redis && typeof redis.set === "function") {
        if (!redis.isReady) {
          cacheSyncPending = true;
          recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
          console.warn("[NotionConnector] Redis unavailable during disconnect; durable purge completed.");
        } else {
          try {
            await redis.set(redisKey(ownerId), NONE_SENTINEL, { EX: ENVELOPE_CACHE_TTL_SECONDS });
          } catch (err) {
            cacheSyncPending = true;
            recentDisconnects.set(ownerId, Date.now() + ENVELOPE_CACHE_TTL_SECONDS * 1000);
            if (typeof redis.del === "function") {
              await redis.del(redisKey(ownerId)).catch(() => {});
            }
            console.warn("[NotionConnector] Redis cache sync failed during disconnect:", { name: err?.name, code: err?.code });
          }
        }
      }

      if (buildJobStore) {
        await buildJobStore.mutate(storeKey(ownerId), (current) => {
          if (!tombstone && isTombstone(current)) {
            return { value: current, result: true };
          }
          return {
            value: tombstone
              ? { _tombstone: true, deletedAt: new Date().toISOString() }
              : buildDisconnectedMarker(ownerId, { cacheSyncPending, version: markerVersion }),
            result: true,
          };
        });
      }
    }));

    let remoteRevoked = false;
    if (tokensToRevoke.length > 0) {
      const outcomes = await Promise.allSettled(tokensToRevoke.map((tok) => revokeTokenBestEffort(tok)));
      remoteRevoked = outcomes.some((o) => o.status === "fulfilled" && o.value === true);
      if (!remoteRevoked) {
        console.warn("[NotionConnector] Remote token revocation failed (best-effort):", {
          ownerHash: sha256(ownerId).slice(0, 12),
          revokeFailed: true,
          tombstone,
        });
      }
    }

    return {
      ok: true,
      status: "disconnected",
      connected: false,
      disconnected: true,
      remoteRevoked,
      cacheSyncPending,
    };
  }

  // ── Read-Only Notion Operations ──────────────────────────────────────────

  async function search(ownerId, {
    query = "",
    filterObject = null,
    pageSize = DEFAULT_SEARCH_PAGE_SIZE,
    startCursor = null,
    signal = undefined,
  } = {}) {
    const cleanQuery = sanitizeControlChars(query || "", { preserveNewlines: false }).slice(0, MAX_QUERY_CHARS);
    const clampedSize = clampInt(pageSize, DEFAULT_SEARCH_PAGE_SIZE, 1, MAX_SEARCH_PAGE_SIZE);
    const cursor = sanitizeCursor(startCursor);
    const payload = {
      page_size: clampedSize,
      ...(cleanQuery ? { query: cleanQuery } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    };
    if (filterObject === "page") {
      payload.filter = { property: "object", value: "page" };
    } else if (filterObject === "database" || filterObject === "data_source") {
      payload.filter = { property: "object", value: "data_source" };
    } else if (filterObject !== null && filterObject !== undefined && filterObject !== "") {
      throw Object.assign(new Error("Invalid filterObject"), { code: "VALIDATION_ERROR", status: 400 });
    }

    const data = await callNotionApi(ownerId, "/search", {
      method: "POST",
      body: payload,
      retryable: true,
      signal,
    });
    const rawResults = Array.isArray(data.results) ? data.results.slice(0, clampedSize) : [];
    const results = rawResults.map((item) => {
      const parent = extractParentInfo(item?.parent);
      const isDb = item?.object === "data_source" || item?.object === "database";
      return {
        id: typeof item?.id === "string" ? item.id.slice(0, 64) : "",
        object: isDb ? "database" : "page",
        title: extractObjectTitle(item),
        url: sanitizeNotionUrl(item?.url),
        archived: Boolean(item?.in_trash ?? item?.archived),
        lastEditedTime: typeof item?.last_edited_time === "string" ? item.last_edited_time.slice(0, 40) : null,
        parentType: parent.type,
        parentId: parent.id,
        databaseId: parent.databaseId,
      };
    });
    return {
      count: results.length,
      results,
      hasMore: Boolean(data.has_more),
      nextCursor: typeof data.next_cursor === "string" ? data.next_cursor.slice(0, 256) : null,
    };
  }

  async function getPage(ownerId, { pageId, signal = undefined } = {}) {
    const cleanId = normalizeNotionId(pageId, "pageId");
    const data = await callNotionApi(ownerId, `/pages/${cleanId}`, {
      method: "GET",
      retryable: true,
      signal,
    });
    return {
      id: typeof data.id === "string" ? data.id.slice(0, 64) : cleanId,
      object: "page",
      title: extractObjectTitle(data),
      url: sanitizeNotionUrl(data.url),
      archived: Boolean(data.in_trash ?? data.archived),
      createdTime: typeof data.created_time === "string" ? data.created_time.slice(0, 40) : null,
      lastEditedTime: typeof data.last_edited_time === "string" ? data.last_edited_time.slice(0, 40) : null,
      parent: extractParentInfo(data.parent),
      properties: flattenProperties(data.properties),
    };
  }

  async function getBlockChildren(ownerId, {
    blockId,
    pageSize = DEFAULT_BLOCKS_PAGE_SIZE,
    startCursor = null,
    maxPages = DEFAULT_BLOCKS_MAX_PAGES,
    signal = undefined,
  } = {}) {
    const cleanId = normalizeNotionId(blockId, "blockId");
    const clampedPageSize = clampInt(pageSize, DEFAULT_BLOCKS_PAGE_SIZE, 1, MAX_BLOCKS_PAGE_SIZE);
    const clampedMaxPages = clampInt(maxPages, DEFAULT_BLOCKS_MAX_PAGES, 1, MAX_BLOCKS_MAX_PAGES);
    let cursor = sanitizeCursor(startCursor);

    const blocks = [];
    let totalChars = 0;
    let hasMore = false;
    let nextCursor = null;
    let truncated = false;

    for (let page = 0; page < clampedMaxPages; page += 1) {
      const qs = new URLSearchParams({ page_size: String(clampedPageSize) });
      if (cursor) qs.set("start_cursor", cursor);
      const data = await callNotionApi(ownerId, `/blocks/${cleanId}/children?${qs.toString()}`, {
        method: "GET",
        retryable: true,
        signal,
      });
      const rawResults = Array.isArray(data.results) ? data.results : [];
      for (const rawBlock of rawResults) {
        if (blocks.length >= MAX_READ_BLOCKS) {
          truncated = true;
          break;
        }
        const summary = summarizeBlock(rawBlock);
        if (!summary) continue;
        if (summary.text) {
          const remaining = MAX_READ_TEXT_CHARS - totalChars;
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          if (summary.text.length > remaining) {
            summary.text = summary.text.slice(0, remaining);
            truncated = true;
          }
          totalChars += summary.text.length + 1;
        }
        blocks.push(summary);
      }
      hasMore = Boolean(data.has_more);
      nextCursor = typeof data.next_cursor === "string" ? data.next_cursor.slice(0, 256) : null;
      if (truncated || !hasMore || !nextCursor) {
        if (hasMore && blocks.length >= MAX_READ_BLOCKS) truncated = true;
        break;
      }
      cursor = nextCursor;
    }

    return {
      blockId: cleanId,
      count: blocks.length,
      blocks,
      hasMore,
      nextCursor,
      truncated,
    };
  }

  async function resolveDataSourceForQuery(ownerId, id, signal) {
    const db = await callNotionApi(ownerId, `/databases/${id}`, {
      method: "GET",
      retryable: true,
      signal,
    });
    const firstSource = Array.isArray(db?.data_sources) ? db.data_sources[0] : null;
    if (!firstSource?.id || !NOTION_ID_RE.test(String(firstSource.id))) {
      throw Object.assign(new Error("Notion database data source not found"), {
        code: "NOT_FOUND",
        status: 404,
      });
    }
    return normalizeNotionId(firstSource.id, "dataSourceId");
  }

  async function queryDatabase(ownerId, {
    databaseId,
    filter = null,
    sorts = null,
    pageSize = DEFAULT_QUERY_PAGE_SIZE,
    startCursor = null,
    signal = undefined,
  } = {}) {
    const cleanId = normalizeNotionId(databaseId, "databaseId");
    const safeFilter = validatePlainObject(filter, {
      fieldName: "filter",
      maxJsonChars: MAX_FILTER_JSON_CHARS,
      maxKeys: 20,
    });
    const safeSorts = validateSortsArray(sorts);
    const clampedSize = clampInt(pageSize, DEFAULT_QUERY_PAGE_SIZE, 1, MAX_QUERY_PAGE_SIZE);
    const cursor = sanitizeCursor(startCursor);

    const payload = {
      page_size: clampedSize,
      ...(safeFilter ? { filter: safeFilter } : {}),
      ...(safeSorts ? { sorts: safeSorts } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    };

    let dataSourceId = cleanId;
    let data;
    try {
      data = await callNotionApi(ownerId, `/data_sources/${dataSourceId}/query`, {
        method: "POST",
        body: payload,
        retryable: true,
        signal,
      });
    } catch (err) {
      if (err?.code !== "NOT_FOUND") throw err;
      dataSourceId = await resolveDataSourceForQuery(ownerId, cleanId, signal);
      data = await callNotionApi(ownerId, `/data_sources/${dataSourceId}/query`, {
        method: "POST",
        body: payload,
        retryable: true,
        signal,
      });
    }

    const rawResults = Array.isArray(data.results) ? data.results.slice(0, clampedSize) : [];
    const results = rawResults.map((row) => ({
      id: typeof row?.id === "string" ? row.id.slice(0, 64) : "",
      title: extractObjectTitle(row),
      url: sanitizeNotionUrl(row?.url),
      archived: Boolean(row?.in_trash ?? row?.archived),
      lastEditedTime: typeof row?.last_edited_time === "string" ? row.last_edited_time.slice(0, 40) : null,
      properties: flattenProperties(row?.properties),
    }));
    return {
      databaseId: cleanId,
      dataSourceId,
      count: results.length,
      results,
      hasMore: Boolean(data.has_more),
      nextCursor: typeof data.next_cursor === "string" ? data.next_cursor.slice(0, 256) : null,
    };
  }

  // ── Mutating Notion Operations (ALWAYS approval-gated in AgentService) ──

  async function resolveDataSourceMeta(ownerId, id, signal) {
    try {
      const ds = await callNotionApi(ownerId, `/data_sources/${id}`, {
        method: "GET",
        retryable: true,
        signal,
      });
      return {
        dataSourceId: id,
        titlePropertyKey: findTitlePropertyKey(ds?.properties, "Name"),
      };
    } catch (err) {
      if (err?.code !== "NOT_FOUND") throw err;
      const dsId = await resolveDataSourceForQuery(ownerId, id, signal);
      const ds = await callNotionApi(ownerId, `/data_sources/${dsId}`, {
        method: "GET",
        retryable: true,
        signal,
      }).catch(() => null);
      return {
        dataSourceId: dsId,
        titlePropertyKey: findTitlePropertyKey(ds?.properties, "Name"),
      };
    }
  }

  async function createPage(ownerId, {
    parentType,
    parentId,
    title = "",
    properties = null,
    blocks = null,
    signal = undefined,
  } = {}) {
    if (parentType !== "page_id" && parentType !== "database_id") {
      throw Object.assign(new Error("parentType must be page_id or database_id"), {
        code: "VALIDATION_ERROR",
        status: 400,
      });
    }
    const cleanParentId = normalizeNotionId(parentId, "parentId");
    const cleanTitle = sanitizeControlChars(title || "", { preserveNewlines: false }).slice(0, MAX_TITLE_CHARS);
    const extraProperties = validatePlainObject(properties, {
      fieldName: "properties",
      maxJsonChars: MAX_FILTER_JSON_CHARS,
      maxKeys: MAX_PROPERTIES_KEYS,
    });
    const children = buildNotionBlockChildren(blocks);

    let parent;
    const mergedProperties = extraProperties ? { ...extraProperties } : {};
    if (parentType === "database_id") {
      const meta = await resolveDataSourceMeta(ownerId, cleanParentId, signal);
      parent = { type: "data_source_id", data_source_id: meta.dataSourceId };
      if (cleanTitle && !Object.hasOwn(mergedProperties, meta.titlePropertyKey)) {
        mergedProperties[meta.titlePropertyKey] = {
          title: [{ type: "text", text: { content: cleanTitle } }],
        };
      }
    } else {
      parent = { type: "page_id", page_id: cleanParentId };
      if (cleanTitle && !Object.hasOwn(mergedProperties, "title")) {
        mergedProperties.title = {
          title: [{ type: "text", text: { content: cleanTitle } }],
        };
      }
    }

    const body = {
      parent,
      properties: mergedProperties,
      ...(children.length > 0 ? { children } : {}),
    };
    const data = await callNotionApi(ownerId, "/pages", {
      method: "POST",
      body,
      retryable: false,
      signal,
    });
    return {
      created: true,
      id: typeof data.id === "string" ? data.id.slice(0, 64) : "",
      title: extractObjectTitle(data) || cleanTitle,
      url: sanitizeNotionUrl(data.url),
      parentType,
      parentId: cleanParentId,
      createdTime: typeof data.created_time === "string" ? data.created_time.slice(0, 40) : null,
    };
  }

  async function updatePage(ownerId, {
    pageId,
    title = null,
    properties = null,
    archived = null,
    signal = undefined,
  } = {}) {
    const cleanPageId = normalizeNotionId(pageId, "pageId");
    const hasTitle = typeof title === "string";
    const safeProperties = validatePlainObject(properties, {
      fieldName: "properties",
      maxJsonChars: MAX_FILTER_JSON_CHARS,
      maxKeys: MAX_PROPERTIES_KEYS,
    });
    const hasProps = Boolean(safeProperties && Object.keys(safeProperties).length > 0);
    const hasArchived = typeof archived === "boolean";
    if (!hasTitle && !hasProps && !hasArchived) {
      throw Object.assign(new Error("At least one update field is required"), {
        code: "VALIDATION_ERROR",
        status: 400,
      });
    }

    const mergedProperties = hasProps ? { ...safeProperties } : {};
    if (hasTitle) {
      const existing = await callNotionApi(ownerId, `/pages/${cleanPageId}`, {
        method: "GET",
        retryable: true,
        signal,
      });
      const titleKey = findTitlePropertyKey(existing?.properties, "title");
      const cleanTitle = sanitizeControlChars(title, { preserveNewlines: false }).slice(0, MAX_TITLE_CHARS);
      mergedProperties[titleKey] = {
        title: cleanTitle ? [{ type: "text", text: { content: cleanTitle } }] : [],
      };
    }

    const body = {
      ...(Object.keys(mergedProperties).length > 0 ? { properties: mergedProperties } : {}),
      ...(hasArchived ? { in_trash: archived } : {}),
    };
    const data = await callNotionApi(ownerId, `/pages/${cleanPageId}`, {
      method: "PATCH",
      body,
      retryable: false,
      signal,
    });
    return {
      updated: true,
      id: typeof data.id === "string" ? data.id.slice(0, 64) : cleanPageId,
      title: extractObjectTitle(data),
      url: sanitizeNotionUrl(data.url),
      archived: Boolean(data.in_trash ?? data.archived),
      lastEditedTime: typeof data.last_edited_time === "string" ? data.last_edited_time.slice(0, 40) : null,
    };
  }

  async function appendBlocks(ownerId, { blockId, blocks, signal = undefined } = {}) {
    const cleanBlockId = normalizeNotionId(blockId, "blockId");
    const children = buildNotionBlockChildren(blocks);
    if (children.length === 0) {
      throw Object.assign(new Error("At least one block is required"), {
        code: "VALIDATION_ERROR",
        status: 400,
      });
    }
    const data = await callNotionApi(ownerId, `/blocks/${cleanBlockId}/children`, {
      method: "PATCH",
      body: { children },
      retryable: false,
      signal,
    });
    const results = Array.isArray(data.results) ? data.results : [];
    return {
      appended: true,
      blockId: cleanBlockId,
      appendedCount: results.length || children.length,
      blockIds: results.map((b) => (typeof b?.id === "string" ? b.id.slice(0, 64) : "")).filter(Boolean).slice(0, MAX_BLOCKS_PER_WRITE),
    };
  }

  return {
    isConfigured,
    getAuthorizeUrl,
    saveOAuthState,
    consumeOAuthState,
    exchangeCodeAndConnect,
    getStatus,
    isConnected,
    disconnect: (ownerId) => clearConnection(ownerId, { tombstone: false }),
    deleteAllByOwner: (ownerId) => clearConnection(ownerId, { tombstone: true }),
    search,
    getPage,
    getBlockChildren,
    queryDatabase,
    createPage,
    updatePage,
    appendBlocks,
  };
}
