const GITHUB_API_ORIGIN = "https://api.github.com";

export const LARGE_SOURCE_THRESHOLDS = Object.freeze({
  GITHUB_FILE_COUNT: 250,
  GITHUB_TOTAL_BYTES: 5 * 1024 * 1024,
  GITHUB_SINGLE_FILE_CHARS: 80_000,
  GITHUB_PAGINATION_PAGES: 4,
  DRIVE_FILE_COUNT: 30,
  DRIVE_PAGINATION_PAGES: 3,
  DRIVE_TOTAL_BYTES: 5 * 1024 * 1024,
  DRIVE_SINGLE_FILE_CHARS: 80_000,
  DRIVE_PDF_PAGES: 50,
});

export const NOISE_DIRECTORY_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  "coverage",
  "out",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  ".pytest_cache",
  "vendor",
  ".gradle",
  ".idea",
  ".vscode",
]);

export const NOISE_FILENAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "podfile.lock",
  "pubspec.lock",
  "uv.lock",
  "npm-shrinkwrap.json",
  "shrinkwrap.json",
  ".ds_store",
  "thumbs.db",
]);

export const NOISE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tiff",
  ".avif",
  ".heic",
  ".svgz",
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".mp3",
  ".wav",
  ".flac",
  ".ogg",
  ".m4a",
  ".aac",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".jar",
  ".war",
  ".ear",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".class",
  ".pyc",
  ".pyo",
  ".o",
  ".a",
  ".wasm",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".psd",
  ".ai",
  ".sketch",
  ".fig",
  ".dmg",
  ".iso",
  ".apk",
  ".ipa",
  ".map",
]);

const EXPLICIT_NOISE_PROMPT_RE = /(?:^|[\s"'`(,/])(?:node_modules|\.git|dist\/|build\/|lockfile|package-lock\.json|package-lock|yarn\.lock|pnpm-lock|bun\.lock|go\.sum|cargo\.lock|vendor\/|coverage\/|\.min\.js|\.min\.css|\.zip\b|arxiv\s+fayl[a-zəıiöüçşğ]*|archive\s+file|binary\s+file|media\s+file)(?:$|[\s"'`),.;:!?\]]|\b)/i;

const NON_RETRYABLE_CODES = new Set([
  "AGENT_CANCELLED",
  "ACCOUNT_DELETED",
  "GITHUB_INSTALLATION_REVOKED",
  "GITHUB_NOT_CONNECTED",
  "GITHUB_REPO_NOT_AUTHORIZED",
  "GITHUB_FORBIDDEN",
  "GOOGLE_DRIVE_NEEDS_REAUTH",
  "GOOGLE_DRIVE_NOT_CONNECTED",
  "GOOGLE_DRIVE_FILE_NOT_AUTHORIZED",
  "GOOGLE_DRIVE_FILE_ACCESS_DENIED",
  "VALIDATION_ERROR",
  "UNSUPPORTED_FILE_TYPE",
  "FILE_TOO_LARGE",
  "NOT_FOUND",
]);

export function isNoiseDirectoryName(name) {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return false;
  return NOISE_DIRECTORY_NAMES.has(clean);
}

export function isNoisePath(rawPath, { allowPdf = false } = {}) {
  const clean = String(rawPath || "").trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!clean) return false;
  const segments = clean.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const segLower = segments[i].toLowerCase();
    if (NOISE_DIRECTORY_NAMES.has(segLower)) return true;
  }
  const fileName = segments[segments.length - 1].toLowerCase();
  if (NOISE_FILENAMES.has(fileName)) return true;
  if (fileName.endsWith(".min.js") || fileName.endsWith(".min.css")) return true;
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx > 0) {
    const ext = fileName.slice(dotIdx);
    if (!allowPdf && ext === ".pdf") return true;
    if (NOISE_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

export function promptExplicitlyRequestsNoise(prompt) {
  const text = String(prompt || "");
  if (!text) return false;
  return EXPLICIT_NOISE_PROMPT_RE.test(text);
}

export function sleepAbortable(ms, signal = undefined) {
  const waitMs = Math.max(0, Number(ms) || 0);
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 })
    );
  }
  if (waitMs === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, waitMs);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 })
      );
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function getHeaderValue(headers, name) {
  if (!headers || !name) return null;
  const lower = String(name).toLowerCase();
  if (typeof headers.get === "function") {
    const v = headers.get(name) ?? headers.get(lower);
    return v !== null && v !== undefined ? String(v) : null;
  }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower && v !== null && v !== undefined) {
        return String(v);
      }
    }
  }
  return null;
}

export function normalizeResponseHeaders(headers) {
  return {
    link: getHeaderValue(headers, "link"),
    "retry-after": getHeaderValue(headers, "retry-after"),
    "x-ratelimit-remaining": getHeaderValue(headers, "x-ratelimit-remaining"),
    "x-ratelimit-reset": getHeaderValue(headers, "x-ratelimit-reset"),
    "content-length": getHeaderValue(headers, "content-length"),
  };
}

export function parseRetryAfterMs(headersOrValue, { maxDelayMs = 4000 } = {}) {
  const raw = typeof headersOrValue === "string" || typeof headersOrValue === "number"
    ? String(headersOrValue)
    : getHeaderValue(headersOrValue, "retry-after");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum >= 0) {
    const ms = Math.round(asNum * 1000);
    return Math.max(25, Math.min(maxDelayMs, ms));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - Date.now();
    if (diff > 0) return Math.max(25, Math.min(maxDelayMs, diff));
    return 25;
  }
  return null;
}

export function isGitHubRateLimitResponse(status, headers) {
  if (status === 429) return true;
  if (status !== 403) return false;
  const remaining = getHeaderValue(headers, "x-ratelimit-remaining");
  const retryAfter = getHeaderValue(headers, "retry-after");
  return remaining === "0" || Boolean(retryAfter);
}

export function defaultShouldRetry(err) {
  if (!err) return false;
  if (err.name === "AbortError") return false;
  const code = typeof err.code === "string" ? err.code : "";
  if (code && NON_RETRYABLE_CODES.has(code)) return false;
  const status = Number(err.status);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 413 || status === 415) {
    return false;
  }
  return code === "RATE_LIMITED" || code === "GITHUB_API_ERROR" || code === "GOOGLE_DRIVE_API_ERROR";
}

export async function withRetry(fn, {
  signal = undefined,
  maxRetries = 3,
  baseDelayMs = 250,
  maxDelayMs = 4000,
  shouldRetry = defaultShouldRetry,
} = {}) {
  const safeMaxRetries = Math.max(0, Math.trunc(Number(maxRetries) || 0));
  const safeBaseDelay = Math.max(0, Number(baseDelayMs) || 0);
  const safeMaxDelay = Math.max(safeBaseDelay, Number(maxDelayMs) || 4000);

  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 });
    }
    try {
      return await fn(attempt);
    } catch (err) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error("Cancelled"), { code: "AGENT_CANCELLED", status: 499 });
      }
      if (attempt >= safeMaxRetries || !shouldRetry(err, attempt)) {
        throw err;
      }
      const retryAfter = err?.retryAfterMs ?? parseRetryAfterMs(err?.headers, { maxDelayMs: safeMaxDelay });
      const expDelay = Math.min(safeMaxDelay, safeBaseDelay * (2 ** attempt));
      const jitter = safeBaseDelay > 0 ? Math.floor(Math.random() * Math.min(80, Math.max(1, Math.round(expDelay * 0.2)))) : 0;
      const delayMs = retryAfter !== null ? Math.min(safeMaxDelay, retryAfter) : Math.min(safeMaxDelay, expDelay + jitter);
      attempt += 1;
      await sleepAbortable(delayMs, signal);
    }
  }
}

export function chunkText(text, chunkChars = 12_000) {
  const full = String(text ?? "");
  const safeSize = Math.max(500, Math.trunc(Number(chunkChars) || 12_000));
  if (!full) return [""];
  if (full.length <= safeSize) return [full];

  const chunks = [];
  let cursor = 0;
  while (cursor < full.length) {
    const end = cursor + safeSize;
    if (end >= full.length) {
      chunks.push(full.slice(cursor));
      break;
    }
    const minBreak = cursor + Math.floor(safeSize * 0.6);
    const newlineIdx = full.lastIndexOf("\n", end);
    const splitAt = newlineIdx >= minBreak ? newlineIdx + 1 : end;
    chunks.push(full.slice(cursor, splitAt));
    cursor = splitAt;
  }
  return chunks;
}

const KEY_LINE_RE = /^(?:#{1,4}\s+\S|(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|const|let|var|enum)\s+[A-Za-z_$][\w$]*|(?:def|class|async\s+def)\s+[A-Za-z_]\w*|(?:router|app)\.(?:get|post|put|patch|delete|use)\s*\(|(?:pub\s+)?(?:fn|struct|enum|impl|trait)\s+[A-Za-z_]\w*|(?:func|type)\s+[A-Za-z_]\w*|import\s+.{1,120}\s+from\s+["']|module\.exports\s*=)/;

function extractChunkHighlights(chunk, { maxHighlights = 10, maxChars = 600 } = {}) {
  const lines = chunk.split(/\r?\n/);
  const highlights = [];
  const seen = new Set();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 240) continue;
    if (KEY_LINE_RE.test(line)) {
      const normalized = line.slice(0, 140);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        highlights.push(normalized);
        if (highlights.length >= maxHighlights) break;
      }
    }
  }

  const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim().slice(0, 160) || "";
  let lastNonEmpty = "";
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i].trim();
    if (candidate) {
      lastNonEmpty = candidate.slice(0, 160);
      break;
    }
  }

  const parts = [];
  if (highlights.length > 0) {
    parts.push(...highlights);
  } else {
    if (firstNonEmpty) parts.push(`start: ${firstNonEmpty}`);
    if (lastNonEmpty && lastNonEmpty !== firstNonEmpty) parts.push(`end: ${lastNonEmpty}`);
  }
  return parts.join("\n").slice(0, maxChars);
}

export function summarizeTextProgressively(fullText, {
  chunkChars = 12_000,
  singleChunkMaxChars = 16_000,
  maxOutputChars = 18_000,
  chunkIndex = null,
} = {}) {
  const text = String(fullText ?? "");
  const totalChars = text.length;
  const safeSingleMax = Math.max(200, Math.trunc(Number(singleChunkMaxChars) || 16_000));
  const safeMaxOut = Math.max(1_000, Math.trunc(Number(maxOutputChars) || 18_000));
  const chunks = chunkText(text, chunkChars);
  const totalChunks = chunks.length;

  if (Number.isInteger(chunkIndex) && chunkIndex >= 1) {
    const idx = Math.min(totalChunks, chunkIndex) - 1;
    return {
      chunked: totalChunks > 1,
      chunkIndex: idx + 1,
      totalChunks,
      chunksRead: 1,
      totalChars,
      truncated: false,
      content: chunks[idx],
    };
  }

  if (totalChars <= safeSingleMax) {
    return {
      chunked: false,
      totalChunks: 1,
      chunksRead: 1,
      totalChars,
      truncated: false,
      content: text,
    };
  }

  // Build progressive outline covering EVERY chunk 1..totalChunks
  const chunkOutline = [];
  const headerReserve = 180;
  const perChunkBudget = Math.max(
    110,
    Math.floor((safeMaxOut - headerReserve) / Math.max(1, totalChunks))
  );
  const highlightCharsBudget = Math.max(60, perChunkBudget - 40);
  const sections = [];

  for (let i = 0; i < totalChunks; i += 1) {
    const chunk = chunks[i];
    const summaryText = extractChunkHighlights(chunk, {
      maxHighlights: Math.max(2, Math.min(10, Math.floor(highlightCharsBudget / 65))),
      maxChars: highlightCharsBudget,
    });
    const entry = {
      index: i + 1,
      chars: chunk.length,
      excerpt: summaryText.slice(0, 220),
    };
    chunkOutline.push(entry);

    // Include slightly fuller opening & closing excerpts for small chunk counts
    if (totalChunks <= 4 && perChunkBudget >= 1_200) {
      const headBudget = Math.floor(perChunkBudget * 0.65);
      const tailBudget = Math.floor(perChunkBudget * 0.25);
      const head = chunk.slice(0, headBudget).trim();
      const tail = chunk.length > headBudget ? chunk.slice(Math.max(headBudget, chunk.length - tailBudget)).trim() : "";
      const body = tail ? `${head}\n[...]\n${tail}` : head;
      sections.push(`[Chunk ${i + 1}/${totalChunks} · ${chunk.length} chars]\n${body}`);
    } else {
      const body = summaryText || chunk.slice(0, highlightCharsBudget).trim();
      sections.push(`[Chunk ${i + 1}/${totalChunks} · ${chunk.length} chars]\n${body}`);
    }
  }

  const header = `Progressive summary (${totalChunks} chunks read, ${totalChars} total chars):`;
  let digest = `${header}\n\n${sections.join("\n\n")}`;
  if (digest.length > safeMaxOut) {
    // Re-pack proportionally so ALL chunks remain represented from 1..totalChunks
    const tightPerChunk = Math.max(60, Math.floor((safeMaxOut - header.length - 40) / totalChunks) - 36);
    const compactSections = chunks.map((chunk, i) => {
      const label = `[Chunk ${i + 1}/${totalChunks}]`;
      const excerpt = chunkOutline[i].excerpt.replace(/\s+/g, " ").trim().slice(0, tightPerChunk);
      return `${label} ${excerpt}`;
    });
    digest = `${header}\n${compactSections.join("\n")}`;
    if (digest.length > safeMaxOut) {
      digest = digest.slice(0, safeMaxOut);
    }
  }

  return {
    chunked: true,
    totalChunks,
    chunksRead: totalChunks,
    totalChars,
    truncated: false,
    content: digest,
    chunkOutline,
  };
}

export function summarizeTreeEntries(entries = [], { maxDirs = 40 } = {}) {
  const byDir = new Map();
  for (const item of entries) {
    if (!item || item.type === "dir" || item.type === "tree") continue;
    const rawPath = String(item.path || "");
    const slashIdx = rawPath.lastIndexOf("/");
    const dir = slashIdx > 0 ? rawPath.slice(0, slashIdx) : ".";
    const prev = byDir.get(dir) || { dir, fileCount: 0, totalBytes: 0 };
    prev.fileCount += 1;
    prev.totalBytes += Number.isFinite(Number(item.size)) && Number(item.size) > 0 ? Number(item.size) : 0;
    byDir.set(dir, prev);
  }
  return [...byDir.values()]
    .sort((a, b) => b.fileCount - a.fileCount || a.dir.localeCompare(b.dir))
    .slice(0, maxDirs);
}

export function parseNextLinkPath(linkHeader, { expectedPrefix = "" } = {}) {
  if (typeof linkHeader !== "string" || !linkHeader.trim()) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (!match) continue;
    const rawUrl = match[1].trim();
    if (/(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$|\?|#)/i.test(rawUrl)) return null;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.origin !== GITHUB_API_ORIGIN) return null;
      if (parsed.username || parsed.password) return null;
      const pathname = parsed.pathname || "";
      if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
      const segments = pathname.split("/");
      if (segments.some((seg) => seg === ".." || seg === "%2e%2e" || seg === "%2E%2E")) return null;
      if (expectedPrefix && !(pathname === expectedPrefix || pathname.startsWith(expectedPrefix))) {
        return null;
      }
      return `${pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }
  return null;
}
