/// <reference path="../types/browser.d.ts" />

import {
  adaptLegacyArtifactsToA2UI,
  closeActiveA2UIModals,
  formatA2UIBlocksAsText,
  groupAgentApprovals,
  parseA2UIContent,
  renderA2UIApprovalCard,
  renderA2UIBatchApprovalCard,
  renderA2UIBlocks,
  sanitizeA2UIBlocks,
  splitA2UIActionsBlocks,
} from "./agent-a2ui.js";

const SESSION_THREAD_KEY = "helmer_active_agent_thread";
const SESSION_PENDING_CONNECTOR_KEY = "helmer_agent_pending_connector_run";
const SESSION_BATCH_SELECTION_PREFIX = "helmer_agent_batch_sel:";
const SIDEBAR_COLLAPSED_KEY = "helmer_agent_sidebar_collapsed";
const RECOVERY_SEEN_KEY_PREFIX = "helmer_agent_recovery_seen_v1:";
const RECOVERY_SEEN_MAX_ENTRIES = 100;
const SIDEBAR_DRAWER_BREAKPOINT = 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONNECTOR_IDS = ["build", "planner", "ask"];
const THIRD_PARTY_CONNECTORS = Object.freeze([
  { id: "github", i18nKey: "github", brandKey: "github", active: true },
  { id: "google-drive", i18nKey: "googleDrive", brandKey: "googleDrive", active: true },
  { id: "gmail", i18nKey: "gmail", brandKey: "gmail", active: true },
  { id: "notion", i18nKey: "notion", brandKey: "notion", active: true },
  { id: "microsoftWord", i18nKey: "microsoftWord", brandKey: "microsoftWord", active: false },
  { id: "microsoftExcel", i18nKey: "microsoftExcel", brandKey: "microsoftExcel", active: false },
]);
const EXTERNAL_CONNECTOR_IDS = Object.freeze(["github", "google-drive", "gmail", "notion"]);
const CONNECTOR_DOCKED_QUERY = "(min-width: 1200px)";
const CONNECTOR_ENTER_MS = 800;
const CONNECTOR_CONTROL_MS = 400;
const CONNECTOR_MODULE_ICONS = Object.freeze({
  ask: ["M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z"],
  build: ["M12 3 3 8l9 5 9-5z", "m3 13 9 5 9-5"],
  planner: ["M9 6h12M9 12h12M9 18h12", "m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"],
});
const CONNECTOR_CAPABILITY_ICONS = Object.freeze({
  read: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"],
  write: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  send: ["m22 2-7 20-4-9-9-4z", "M22 2 11 13"],
});
const GITHUB_REPO_SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,120}$/;

function sanitizeCodingAgentHandoffClient(raw, usedConnectors) {
  if (!Array.isArray(usedConnectors) || !usedConnectors.includes("github")) return null;
  if (!raw || typeof raw !== "object") return null;
  if (raw.kind !== "coding_prompt" || raw.connector !== "github") return null;
  const summary = String(raw.summary || "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  if (!summary) return null;
  const rawRepo = typeof raw.repo === "string"
    ? raw.repo.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "").trim()
    : "";
  const repo = rawRepo && !rawRepo.includes("..") && GITHUB_REPO_SLUG_RE.test(rawRepo) ? rawRepo : null;
  return {
    kind: "coding_prompt",
    connector: "github",
    repo,
    summary,
    ...(raw.accepted === true ? { accepted: true } : {}),
  };
}
const GOOGLE_DRIVE_ALLOWED_PICKER_MIMES = [
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/pdf",
  "text/plain",
  "text/csv",
  "text/markdown",
].join(",");
const MENTION_QUERY_RE = /(?:^|\s)@([^\s@]{0,24})$/;
let gapiLoadPromise = null;

function defaultConnectors() {
  return {
    build: { enabled: true, requireApproval: true },
    planner: { enabled: true, requireApproval: true },
    ask: { enabled: true, requireApproval: true },
  };
}

function defaultGithubStatus() {
  return {
    configured: false,
    status: "disconnected",
    connected: false,
    accountLogin: null,
    accountType: null,
    repositorySelection: null,
    connectedAt: null,
  };
}

function defaultGoogleDriveStatus() {
  return {
    configured: false,
    pickerConfigured: false,
    status: "disconnected",
    connected: false,
    connectedAt: null,
    accountEmail: null,
  };
}

function defaultGmailStatus() {
  return {
    configured: false,
    status: "disconnected",
    connected: false,
    connectedAt: null,
    accountEmail: null,
  };
}

function defaultNotionStatus() {
  return {
    configured: false,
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

function loadGooglePickerApi() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Picker unavailable"));
  }
  if (window.google?.picker) {
    return Promise.resolve(window.google.picker);
  }
  if (gapiLoadPromise) return gapiLoadPromise;
  gapiLoadPromise = new Promise((resolve, reject) => {
    const loadPickerModule = () => {
      if (!window.gapi || typeof window.gapi.load !== "function") {
        gapiLoadPromise = null;
        reject(new Error("Google API loader unavailable"));
        return;
      }
      window.gapi.load("picker", {
        callback: () => {
          if (window.google?.picker) {
            resolve(window.google.picker);
          } else {
            gapiLoadPromise = null;
            reject(new Error("Google Picker module unavailable"));
          }
        },
        onerror: () => {
          gapiLoadPromise = null;
          reject(new Error("Failed to load Google Picker"));
        },
        timeout: 12000,
        ontimeout: () => {
          gapiLoadPromise = null;
          reject(new Error("Google Picker load timed out"));
        },
      });
    };

    if (window.gapi && typeof window.gapi.load === "function") {
      loadPickerModule();
      return;
    }

    const existing = document.querySelector('script[src="https://apis.google.com/js/api.js"]');
    if (existing) {
      existing.addEventListener("load", loadPickerModule, { once: true });
      existing.addEventListener("error", () => {
        gapiLoadPromise = null;
        reject(new Error("Failed to load Google API script"));
      }, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.defer = true;
    script.addEventListener("load", loadPickerModule, { once: true });
    script.addEventListener("error", () => {
      gapiLoadPromise = null;
      reject(new Error("Failed to load Google API script"));
    }, { once: true });
    document.head.appendChild(script);
  });
  return gapiLoadPromise;
}

function driveMimeBadgeLabel(mimeType) {
  if (mimeType === "application/vnd.google-apps.folder") return "FOLDER";
  if (mimeType === "application/vnd.google-apps.document") return "DOCS";
  if (mimeType === "application/vnd.google-apps.spreadsheet") return "SHEETS";
  if (mimeType === "application/pdf") return "PDF";
  if (mimeType === "text/csv") return "CSV";
  if (mimeType === "text/markdown") return "MD";
  return "TXT";
}

function createThirdPartyBrandSvg(key, size = 21) {
  const makeBrandSvg = (viewBox, iconSize) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(iconSize));
    svg.setAttribute("height", String(iconSize));
    svg.setAttribute("aria-hidden", "true");
    return svg;
  };
  const appendSvgEl = (parent, tag, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    parent.appendChild(node);
    return node;
  };

  if (key === "github") {
    const githubSvg = makeBrandSvg("0 0 24 24", size);
    githubSvg.setAttribute("fill", "currentColor");
    githubSvg.classList.add("agent-brand-github");
    appendSvgEl(githubSvg, "path", {
      d: "M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2z",
    });
    return githubSvg;
  }

  if (key === "googleDrive" || key === "google-drive") {
    const driveSvg = makeBrandSvg("0 0 87.3 78", size);
    driveSvg.classList.add("agent-brand-google-drive");
    appendSvgEl(driveSvg, "path", { d: "M6.6 66.85 10.45 73.5c.8 1.4 1.95 2.5 3.3 3.3L27.5 53H0c0 1.55.4 3.1 1.2 4.5z", fill: "#0066DA" });
    appendSvgEl(driveSvg, "path", { d: "M43.65 25 29.9 1.2c-1.35.8-2.5 1.9-3.3 3.3L1.2 48.5A9.06 9.06 0 0 0 0 53h27.5z", fill: "#00AC47" });
    appendSvgEl(driveSvg, "path", { d: "M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59.8l5.85 11.5z", fill: "#EA4335" });
    appendSvgEl(driveSvg, "path", { d: "M43.65 25 57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2z", fill: "#00832D" });
    appendSvgEl(driveSvg, "path", { d: "M59.8 53H27.5L13.75 76.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z", fill: "#2684FC" });
    appendSvgEl(driveSvg, "path", { d: "M73.4 26.5 60.7 4.5c-.8-1.4-1.95-2.5-3.3-3.3L43.65 25 59.8 53h27.45c0-1.55-.4-3.1-1.2-4.5z", fill: "#FFBA00" });
    return driveSvg;
  }

  if (key === "gmail") {
    const gmailSvg = makeBrandSvg("0 0 24 24", size);
    gmailSvg.classList.add("agent-brand-gmail");
    appendSvgEl(gmailSvg, "path", { d: "M2 7.2V18a2 2 0 0 0 2 2h2V11.3l6 4.5 6-4.5V20h2a2 2 0 0 0 2-2V7.2a2.2 2.2 0 0 0-3.52-1.76L12 10.3 5.52 5.44A2.2 2.2 0 0 0 2 7.2Z", fill: "#EA4335" });
    appendSvgEl(gmailSvg, "path", { d: "M2 7.2V18a2 2 0 0 0 2 2h2V11.3L2 8.3Z", fill: "#4285F4" });
    appendSvgEl(gmailSvg, "path", { d: "M22 7.2V18a2 2 0 0 1-2 2h-2V11.3l4-3Z", fill: "#34A853" });
    appendSvgEl(gmailSvg, "path", { d: "M18 11.3V5.44l.48-.36A2.2 2.2 0 0 1 22 6.84v1.46Z", fill: "#FBBC04" });
    appendSvgEl(gmailSvg, "path", { d: "M6 11.3V5.44l-.48-.36A2.2 2.2 0 0 0 2 6.84v1.46Z", fill: "#C5221F" });
    return gmailSvg;
  }

  if (key === "notion") {
    const notionSvg = makeBrandSvg("0 0 24 24", size);
    notionSvg.setAttribute("fill", "currentColor");
    notionSvg.classList.add("agent-brand-notion");
    appendSvgEl(notionSvg, "path", {
      d: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.98-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.84-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.14c-.093-.514.28-.887.747-.933zM2.636 1.158l13.26-.98c1.635-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.65c0-.839.374-1.494 1.497-1.494z",
    });
    return notionSvg;
  }

  if (key === "microsoftWord") {
    const wordSvg = makeBrandSvg("0 0 32 32", size);
    appendSvgEl(wordSvg, "rect", { x: 9, y: 3, width: 20, height: 6.5, rx: 1.5, fill: "#41A5EE" });
    appendSvgEl(wordSvg, "rect", { x: 9, y: 9.5, width: 20, height: 6.5, fill: "#2B7CD3" });
    appendSvgEl(wordSvg, "rect", { x: 9, y: 16, width: 20, height: 6.5, fill: "#185ABD" });
    appendSvgEl(wordSvg, "rect", { x: 9, y: 22.5, width: 20, height: 6.5, rx: 1.5, fill: "#103F91" });
    appendSvgEl(wordSvg, "rect", { x: 3, y: 8, width: 15, height: 16, rx: 2, fill: "#185ABD" });
    appendSvgEl(wordSvg, "path", { d: "M6.6 11.4h1.75l1.15 5.45 1.35-5.45h1.55l1.35 5.45 1.15-5.45h1.7l-1.95 8.95h-1.6l-1.42-5.4-1.42 5.4H8.6z", fill: "#FFFFFF" });
    return wordSvg;
  }

  const excelSvg = makeBrandSvg("0 0 32 32", size);
  appendSvgEl(excelSvg, "path", { d: "M10.5 3h17A1.5 1.5 0 0 1 29 4.5V9.5H9V4.5A1.5 1.5 0 0 1 10.5 3Z", fill: "#21A366" });
  appendSvgEl(excelSvg, "rect", { x: 19, y: 3, width: 10, height: 6.5, rx: 1.5, fill: "#33C481" });
  appendSvgEl(excelSvg, "rect", { x: 9, y: 9.5, width: 10, height: 6.5, fill: "#107C41" });
  appendSvgEl(excelSvg, "rect", { x: 19, y: 9.5, width: 10, height: 6.5, fill: "#21A366" });
  appendSvgEl(excelSvg, "rect", { x: 9, y: 16, width: 10, height: 6.5, fill: "#185C37" });
  appendSvgEl(excelSvg, "rect", { x: 19, y: 16, width: 10, height: 6.5, fill: "#107C41" });
  appendSvgEl(excelSvg, "path", { d: "M9 22.5h20v5a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 9 27.5Z", fill: "#185C37" });
  appendSvgEl(excelSvg, "rect", { x: 3, y: 8, width: 15, height: 16, rx: 2, fill: "#107C41" });
  appendSvgEl(excelSvg, "path", { d: "M7.2 11.4h1.95l1.35 2.75 1.35-2.75h1.9l-2.2 4.35 2.3 4.6h-1.95l-1.45-2.95-1.45 2.95H7.1l2.3-4.6z", fill: "#FFFFFF" });
  return excelSvg;
}

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  } catch {
    return false;
  }
}

function el(tag, className = "", text = undefined) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createSvgIcon(paths, size = 16, viewBox = "0 0 24 24", strokeWidth = 1.75) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const spec of paths) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", spec.tag || "path");
    for (const [k, v] of Object.entries(spec)) {
      if (k !== "tag") node.setAttribute(k, String(v));
    }
    svg.appendChild(node);
  }
  return svg;
}

function safeExternalUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatPluralKey(t, lang, baseKey, count) {
  const safeCount = Number.isFinite(Number(count)) ? Number(count) : 0;
  let form = "other";
  try {
    const rules = new Intl.PluralRules(lang || "az");
    const cat = rules.select(safeCount);
    if (["one", "few", "many", "other"].includes(cat)) form = cat;
  } catch {}
  return t(`${baseKey}.${form}`, { count: safeCount });
}

function getDateGroupKey(rawDate) {
  if (!rawDate) return "earlier";
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) return "earlier";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const ts = d.getTime();
  if (ts >= startOfToday) return "today";
  if (ts >= startOfYesterday) return "yesterday";
  return "earlier";
}

function moduleIcon(moduleName) {
  if (moduleName === "gmail") {
    return createThirdPartyBrandSvg("gmail", 14);
  }
  if (moduleName === "notion") {
    return createThirdPartyBrandSvg("notion", 14);
  }
  if (moduleName === "planner") {
    return createSvgIcon([
      { tag: "rect", x: 3, y: 4, width: 18, height: 18, rx: 2 },
      { d: "M8 2v4M16 2v4M3 10h18" },
    ], 14);
  }
  if (moduleName === "build") {
    return createSvgIcon([
      { tag: "rect", x: 4, y: 3, width: 16, height: 18, rx: 2 },
      { d: "M8 8h8M8 12h8M8 16h5" },
    ], 14);
  }
  if (moduleName === "research") {
    return createSvgIcon([
      { tag: "circle", cx: 11, cy: 11, r: 7 },
      { d: "m16.5 16.5 4 4" },
    ], 14);
  }
  if (moduleName === "ask") {
    return createSvgIcon([
      { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" },
    ], 14);
  }
  return createSvgIcon([{ tag: "polygon", points: "12 3 14.5 9.5 21 12 14.5 14.5 12 21 9.5 14.5 3 12 9.5 9.5" }], 14);
}

function cleanSingleLine(raw) {
  return String(raw || "").replace(/\s+/g, " ").trim();
}

function cleanDisplayTitle(raw) {
  return String(raw || "")
    .replace(/\s*(?:…|\.{3,})\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_CHAT_TITLE_RE = /^(yeni söhbət|new chat|yeni sohbet|nuevo chat|новый чат|salam|hello|hi|merhaba|hola|привет|ask|helmer|deep research)$/i;

/**
 * Pure JSON-first builder for the 3 dynamic Helmer Agent Zero State cards.
 * Zero model/API calls; strictly respects active connector permissions.
 */
export function buildDynamicZeroCards({
  state = null,
  connectors = null,
  t,
  lang = "az",
}) {
  const safeConnectors = connectors || defaultConnectors();
  const plannerEnabled = safeConnectors.planner?.enabled !== false;
  const researchEnabled = true;
  const buildEnabled = safeConnectors.build?.enabled !== false;
  const askEnabled = safeConnectors.ask?.enabled !== false;

  // 1. Planner card
  let plannerSubtitle = t("agent.zeroCards.planner.fallback");
  let plannerPrompt = t("agent.zeroCards.planner.fallbackPrompt");
  if (plannerEnabled && Array.isArray(state?.plannerTasks)) {
    const openTasks = state.plannerTasks.filter((task) => task && !task.completed);
    const priorityTasks = openTasks.filter((task) => task.isPriority === true || task.priority === "high");
    if (priorityTasks.length > 0) {
      plannerSubtitle = formatPluralKey(t, lang, "agent.zeroCards.planner.priorityCount", priorityTasks.length);
      plannerPrompt = t("agent.zeroCards.planner.priorityPrompt");
    } else if (openTasks.length > 0) {
      plannerSubtitle = formatPluralKey(t, lang, "agent.zeroCards.planner.openCount", openTasks.length);
      plannerPrompt = t("agent.zeroCards.planner.openPrompt");
    }
  }

  // 2. Research card (topic from Ask chat title -> Personalization industry/brand -> Build brief)
  let researchSubtitle = t("agent.zeroCards.research.fallback");
  let researchPrompt = t("agent.zeroCards.research.fallbackPrompt");
  if (researchEnabled) {
    let topic = "";
    if (askEnabled && Array.isArray(state?.savedChats)) {
      const candidates = [...state.savedChats]
        .filter((chat) => chat && typeof chat.title === "string" && chat.title.trim())
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime());
      const useful = candidates.find((chat) => !GENERIC_CHAT_TITLE_RE.test(chat.title.trim()));
      if (useful) topic = cleanSingleLine(useful.title);
    }
    if (!topic && askEnabled && state?.currentUser?.settings) {
      const s = state.currentUser.settings;
      const fromProfile = typeof s.industry === "string" && s.industry.trim()
        ? s.industry.trim()
        : (typeof s.brandName === "string" && s.brandName.trim() ? s.brandName.trim() : "");
      if (fromProfile) topic = cleanSingleLine(fromProfile);
    }
    if (!topic && buildEnabled && Array.isArray(state?.savedStrategies)) {
      const sortedBriefs = [...state.savedStrategies]
        .filter((item) => item && (item.title || item.brief))
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime());
      if (sortedBriefs[0]) topic = cleanSingleLine(sortedBriefs[0].title || sortedBriefs[0].brief);
    }
    if (topic) {
      researchSubtitle = t("agent.zeroCards.research.topicSubtitle", { topic });
      researchPrompt = t("agent.zeroCards.research.topicPrompt", { topic });
    }
  }

  // 3. Build card
  let buildSubtitle = t("agent.zeroCards.build.fallback");
  let buildPrompt = t("agent.zeroCards.build.fallbackPrompt");
  if (buildEnabled && Array.isArray(state?.savedStrategies)) {
    const sortedBriefs = [...state.savedStrategies]
      .filter((item) => item && (item.title || item.brief))
      .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime());
    if (sortedBriefs[0]) {
      const name = cleanSingleLine(sortedBriefs[0].title || sortedBriefs[0].brief);
      if (name) {
        buildSubtitle = t("agent.zeroCards.build.continueBrief", { name });
        buildPrompt = t("agent.zeroCards.build.continuePrompt", { name });
      }
    }
  }

  return [
    { id: "planner", title: t("agent.zeroCards.planner.title"), subtitle: plannerSubtitle, prompt: plannerPrompt },
    { id: "research", title: t("agent.zeroCards.research.title"), subtitle: researchSubtitle, prompt: researchPrompt },
    { id: "build", title: t("agent.zeroCards.build.title"), subtitle: buildSubtitle, prompt: buildPrompt },
  ];
}

function zeroCardIcon(cardId) {
  if (cardId === "planner") {
    return createSvgIcon([{ d: "M4 7h16M4 12h12M4 17h8" }], 20, "0 0 24 24", 1.75);
  }
  if (cardId === "research") {
    return createSvgIcon([
      { tag: "circle", cx: 11, cy: 11, r: 7 },
      { d: "m20 20-3.5-3.5" },
    ], 20, "0 0 24 24", 1.75);
  }
  return createSvgIcon([
    { tag: "rect", x: 5, y: 3, width: 14, height: 18, rx: 2.5 },
    { d: "M9 8h6M9 12h6M9 16h3" },
  ], 20, "0 0 24 24", 1.75);
}

/**
 * Isolated Helmer Agent Workspace controller.
 */
export function createAgentWorkspace({
  api,
  t,
  getLanguage,
  formatDate,
  formatTime,
  showToast,
  renderRichText,
  isIdentityStale,
  getState,
  onMutationCommitted = (_payload) => {},
  onStatusIndicatorChange = (_indicator) => {},
  onFeedback = (_interactionId, _signal) => {},
  openAuthModal = () => {},
  openPersonalizationSettings = () => {},
  onNavigate = (_target, _anchorEl) => {},
}) {
  function readSidebarCollapsed() {
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function isDrawerViewport() {
    return typeof window !== "undefined" && window.innerWidth <= SIDEBAR_DRAWER_BREAKPOINT;
  }

  let rootContainer = null;
  let sidebarCollapsed = readSidebarCollapsed();
  let sidebarDrawerOpen = false;
  let sidebarMoreOpen = false;
  let threads = [];
  let activeThreadId = null;
  let activeThread = null;
  let activeRuns = [];
  let activityOpen = false;
  let connectorsOpen = false;
  let expandedConnectorId = null;
  let plusMenuOpen = false;
  let connectors = defaultConnectors();
  let connectorsLoadedForUser = null;
  let githubStatus = defaultGithubStatus();
  let githubStatusLoadedForUser = null;
  let githubBusy = false;
  let githubConnecting = false;
  let googleDriveStatus = defaultGoogleDriveStatus();
  let googleDriveStatusLoadedForUser = null;
  let googleDriveBusy = false;
  let googleDriveConnecting = false;
  let googleDriveFiles = [];
  let googleDriveFilesLoading = false;
  let googleDriveModalOpen = false;
  let googleDrivePickerBusy = false;
  const googleDriveRemovingFileIds = new Set();
  let gmailStatus = defaultGmailStatus();
  let gmailStatusLoadedForUser = null;
  let gmailBusy = false;
  let gmailConnecting = false;
  let notionStatus = defaultNotionStatus();
  let notionStatusLoadedForUser = null;
  let notionBusy = false;
  let notionConnecting = false;
  const selectedConnectors = new Set();
  const inlineRepoFilterByRun = new Map();
  let inlineActionBusyRunId = null;
  const inlineActionErrorByRun = new Map();
  let mentionMenuOpen = false;
  let mentionQuery = "";
  let mentionStartIndex = -1;
  let mentionActiveIndex = 0;
  let openConnectedAppRunId = null;
  let searchQuery = "";
  let draft = "";
  let submitting = false;
  let loadingThread = false;
  let lastError = null;
  let streamController = null;
  let streamRunId = null;
  let pollTimer = null;
  let animateDockEnter = false;
  let animateZeroEnter = false;
  let animateConnectorsEnter = false;
  let connectorsEnterStartedAt = 0;
  let connectorControlChange = null;
  let ambientIntroStartedAt = 0;
  let currentZeroCards = [];
  let recoveryNotice = null;
  let recoveryRetrying = false;
  let recoveryCloseTimer = null;
  let recoveryAnimatedRunId = null;
  let viewTransitionTimer = null;
  let lastKnownOwnerId = null;
  const recoverySeenFallbackByOwner = new Map();
  const slotSigMap = new WeakMap();
  const historySigMap = new WeakMap();
  const activityLiveSigMap = new WeakMap();
  const sidebarRunsSigMap = new WeakMap();
  const composerSubmitStateMap = new WeakMap();
  const msgSigMap = new WeakMap();

  function stableSig(value) {
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }

  function isComposerWorking() {
    if (!activeThread && !loadingThread && !connectorsOpen) return false;
    const latestRun = getLatestRunFromThread();
    return Boolean(latestRun && isRunExecuting(latestRun.status));
  }

  function migrateSeenRunKeys(fromRunId, toRunId) {
    if (!fromRunId || !toRunId || fromRunId === toRunId) return;
    if (seenBlocks.has(`run:${fromRunId}`)) {
      seenBlocks.add(`run:${toRunId}`);
    }
  }

  function cancelViewTransitionTimer() {
    if (viewTransitionTimer) {
      clearTimeout(viewTransitionTimer);
      viewTransitionTimer = null;
    }
  }

  function recoveryStorageKey(ownerId) {
    if (!ownerId) return null;
    return `${RECOVERY_SEEN_KEY_PREFIX}${encodeURIComponent(String(ownerId))}`;
  }

  function readRecoverySeenEntries(ownerId) {
    if (ownerId) lastKnownOwnerId = ownerId;
    const key = recoveryStorageKey(ownerId);
    if (!key) return [];
    const fallback = recoverySeenFallbackByOwner.get(ownerId) || [];
    try {
      if (typeof localStorage === "undefined") return fallback;
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : []);
      const valid = list.filter((item) => item && typeof item.runId === "string" && UUID_RE.test(item.runId));
      recoverySeenFallbackByOwner.set(ownerId, valid);
      return valid;
    } catch {
      return fallback;
    }
  }

  function hasSeenRecoveryRun(ownerId, runId) {
    if (!ownerId || !runId) return true;
    return readRecoverySeenEntries(ownerId).some((item) => item.runId === runId);
  }

  function markRecoveryRunSeen(ownerId, runId, reason = "shown") {
    if (!ownerId || !runId || !UUID_RE.test(runId)) return;
    lastKnownOwnerId = ownerId;
    const safeReason = reason === "dismissed" || reason === "retried" ? reason : "shown";
    const entries = readRecoverySeenEntries(ownerId).filter((item) => item.runId !== runId);
    entries.push({ runId, state: safeReason, at: Date.now() });
    const pruned = entries.slice(-RECOVERY_SEEN_MAX_ENTRIES);
    recoverySeenFallbackByOwner.set(ownerId, pruned);
    const key = recoveryStorageKey(ownerId);
    if (!key) return;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(key, JSON.stringify({ entries: pruned }));
      }
    } catch {
      // Ignore storage quota / privacy mode failures
    }
  }

  function cancelRecoveryCloseTimer() {
    if (recoveryCloseTimer) {
      clearTimeout(recoveryCloseTimer);
      recoveryCloseTimer = null;
    }
  }

  function evaluateRecoveryNotice() {
    const state = getState();
    const ownerId = state?.currentUser?.id || null;
    if (!ownerId || !isPersonalizationEnabled()) {
      recoveryNotice = null;
      return;
    }
    lastKnownOwnerId = ownerId;
    const isZero = !activeThread && !loadingThread && !connectorsOpen;
    if (!isZero) return;
    if (activeRuns.some((r) => r?.status === "working" || r?.status === "awaiting_approval")) return;

    if (!Array.isArray(threads) || threads.length === 0) return;
    if (threads.some((th) => th?.status === "working" || th?.status === "awaiting_approval")) return;
    const sorted = [...threads].sort((a, b) => {
      const aTime = Number(new Date(a?.updatedAt || a?.createdAt || 0).getTime()) || 0;
      const bTime = Number(new Date(b?.updatedAt || b?.createdAt || 0).getTime()) || 0;
      return bTime - aTime;
    });
    const latest = sorted[0];
    if (!latest || latest.status !== "failed") return;
    const runId = typeof latest.activeRunId === "string" ? latest.activeRunId : "";
    const threadId = typeof latest.id === "string" ? latest.id : "";
    if (!UUID_RE.test(runId) || !UUID_RE.test(threadId)) return;

    if (recoveryNotice && recoveryNotice.runId === runId && recoveryNotice.ownerId === ownerId) {
      return;
    }
    if (hasSeenRecoveryRun(ownerId, runId)) return;

    cancelRecoveryCloseTimer();
    recoveryNotice = { runId, threadId, ownerId, closing: false };
    markRecoveryRunSeen(ownerId, runId, "shown");
  }

  function dismissRecoveryNotice() {
    if (!recoveryNotice || recoveryNotice.closing) return;
    const { ownerId, runId } = recoveryNotice;
    markRecoveryRunSeen(ownerId, runId, "dismissed");
    recoveryNotice = { ...recoveryNotice, closing: true };
    const bannerEl = rootContainer?.querySelector(".agent-recovery-banner");
    if (!bannerEl || prefersReducedMotion()) {
      cancelRecoveryCloseTimer();
      recoveryNotice = null;
      if (bannerEl) bannerEl.remove();
      else repaint();
      return;
    }
    bannerEl.classList.add("is-closing");
    cancelRecoveryCloseTimer();
    recoveryCloseTimer = setTimeout(() => {
      recoveryCloseTimer = null;
      if (recoveryNotice?.runId === runId && recoveryNotice.closing) {
        recoveryNotice = null;
      }
      const liveEl = rootContainer?.querySelector(".agent-recovery-banner");
      if (liveEl) liveEl.remove();
    }, 200);
  }

  async function retryFromRecoveryNotice() {
    if (!recoveryNotice || recoveryRetrying) return;
    const { ownerId, runId } = recoveryNotice;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || expectedUserId !== ownerId || !isPersonalizationEnabled()) {
      recoveryNotice = null;
      repaint();
      return;
    }

    recoveryRetrying = true;
    cancelRecoveryCloseTimer();
    markRecoveryRunSeen(ownerId, runId, "retried");
    recoveryNotice = null;
    repaint();

    try {
      const data = await api(`/api/agent/runs/${encodeURIComponent(runId)}`);
      if (isIdentityStale(epoch, expectedUserId)) {
        recoveryRetrying = false;
        return;
      }
      const run = data?.run;
      const prompt = typeof run?.prompt === "string" ? run.prompt.trim() : "";
      if (!run || run.status !== "failed" || !prompt) {
        recoveryRetrying = false;
        showToast(t("agent.errors.loadFailed"), "error");
        return;
      }
      const connectorsOverride = Array.isArray(run.requestedConnectors) && run.requestedConnectors.length > 0
        ? run.requestedConnectors.filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id))
        : null;
      recoveryRetrying = false;
      await submitPrompt(prompt, {
        ...(connectorsOverride && connectorsOverride.length > 0 ? { connectorsOverride } : {}),
      });
    } catch {
      recoveryRetrying = false;
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.errors.loadFailed"), "error");
      }
    }
  }

  function buildRecoveryBanner() {
    if (!recoveryNotice) return null;
    const shouldAnimate = recoveryAnimatedRunId !== recoveryNotice.runId && !recoveryNotice.closing && !prefersReducedMotion();
    if (shouldAnimate) {
      recoveryAnimatedRunId = recoveryNotice.runId;
    }
    const classes = ["agent-recovery-banner"];
    if (shouldAnimate) classes.push("is-entering");
    if (recoveryNotice.closing) classes.push("is-closing");

    const banner = el("div", classes.join(" "));
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    banner.dataset.runId = recoveryNotice.runId;

    const content = el("div", "agent-recovery-banner-content");
    const iconWrap = el("span", "agent-recovery-banner-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(createSvgIcon([
      { d: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" },
    ], 19, "0 0 24 24", 1.65));

    const message = el("span", "agent-recovery-banner-text");
    message.append(
      el("span", "agent-recovery-banner-lead", t("agent.recoveryBanner.lead")),
      document.createTextNode(" "),
      el("span", "agent-recovery-banner-cta-text", t("agent.recoveryBanner.prompt"))
    );
    content.append(iconWrap, message);

    const actions = el("div", "agent-recovery-banner-actions");

    const retryBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-recovery-banner-retry", t("agent.recoveryBanner.retry")));
    retryBtn.type = "button";
    retryBtn.addEventListener("click", () => {
      void retryFromRecoveryNotice();
    });

    const closeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-recovery-banner-close"));
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", t("agent.recoveryBanner.closeLabel"));
    closeBtn.appendChild(createSvgIcon([
      { d: "M18 6 6 18" },
      { d: "m6 6 12 12" },
    ], 14, "0 0 24 24", 1.75));
    closeBtn.addEventListener("click", () => {
      dismissRecoveryNotice();
    });

    actions.append(retryBtn, closeBtn);
    banner.append(content, actions);
    return banner;
  }
  const expandedRuns = new Set();
  const expandedTools = new Set();
  const seenBlocks = new Set();
  const decidingActions = new Set();
  const savingConnectors = new Set();
  const notifiedDirectSteps = new Set();
  const approvalNotes = new Map();
  /** @type {Map<string, Set<string>>} */
  const batchSelections = new Map();
  const runFeedback = new Map();
  const codingHandoffStates = new Map();

  function batchSelectionStorageKey(runId, groupKey) {
    const userId = getState().currentUser?.id || "";
    if (!userId || !runId || !groupKey) return "";
    return `${SESSION_BATCH_SELECTION_PREFIX}${userId}:${runId}:${groupKey}`;
  }

  function getBatchSelection(run, group) {
    const pendingActions = (group?.actions || []).filter((a) => String(a?.status || "pending") === "pending");
    const pendingIds = pendingActions.map((a) => a.actionId).filter(Boolean);
    const cacheKey = `${run?.runId || ""}:${group?.groupKey || ""}`;
    if (batchSelections.has(cacheKey)) {
      const existing = batchSelections.get(cacheKey);
      const valid = new Set(pendingIds.filter((id) => existing.has(id)));
      batchSelections.set(cacheKey, valid);
      return valid;
    }
    const storageKey = batchSelectionStorageKey(run?.runId, group?.groupKey);
    if (storageKey) {
      try {
        const raw = sessionStorage.getItem(storageKey);
        if (raw !== null) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const allowed = new Set(pendingIds);
            const restored = new Set(parsed.filter((id) => typeof id === "string" && allowed.has(id)));
            batchSelections.set(cacheKey, restored);
            return restored;
          }
        }
      } catch {
        // Ignore storage read errors and default to all selected.
      }
    }
    const initial = new Set(pendingIds);
    batchSelections.set(cacheKey, initial);
    return initial;
  }

  function persistBatchSelection(run, group, selectedSet) {
    const cacheKey = `${run?.runId || ""}:${group?.groupKey || ""}`;
    batchSelections.set(cacheKey, selectedSet);
    const storageKey = batchSelectionStorageKey(run?.runId, group?.groupKey);
    if (!storageKey) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify([...selectedSet]));
    } catch {
      // Ignore storage quota errors.
    }
  }

  function clearBatchSelection(runId, groupKey) {
    batchSelections.delete(`${runId || ""}:${groupKey || ""}`);
    const storageKey = batchSelectionStorageKey(runId, groupKey);
    if (!storageKey) return;
    try {
      sessionStorage.removeItem(storageKey);
    } catch {}
  }

  function clearAllStoredBatchSelections() {
    batchSelections.clear();
    try {
      const toRemove = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(SESSION_BATCH_SELECTION_PREFIX)) toRemove.push(k);
      }
      for (const k of toRemove) sessionStorage.removeItem(k);
    } catch {}
  }

  function refreshZeroCards() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const grid = rootContainer.querySelector(".agent-zero-cards");
    if (!grid) return;
    const cards = buildDynamicZeroCards({
      state: getState(),
      connectors,
      t,
      lang: getLanguage(),
    });
    currentZeroCards = cards;
    for (const card of cards) {
      const node = grid.querySelector(`[data-agent-zero-card="${card.id}"]`);
      if (!(node instanceof HTMLElement)) continue;
      node.dataset.prompt = card.prompt;
      const titleEl = node.querySelector(".agent-zero-card-title");
      const subEl = node.querySelector(".agent-zero-card-subtitle");
      if (titleEl && titleEl.textContent !== card.title) titleEl.textContent = card.title;
      if (subEl && subEl.textContent !== card.subtitle) subEl.textContent = card.subtitle;
    }
  }

  function setPlusMenuOpen(nextOpen) {
    plusMenuOpen = Boolean(nextOpen);
    if (!rootContainer || !rootContainer.isConnected) return;
    const popover = rootContainer.querySelector(".agent-plus-popover");
    const trigger = rootContainer.querySelector(".agent-plus-btn");
    if (popover instanceof HTMLElement) {
      popover.classList.toggle("is-open", plusMenuOpen);
      popover.setAttribute("aria-hidden", String(!plusMenuOpen));
      if ("inert" in popover) popover.inert = !plusMenuOpen;
    }
    if (trigger instanceof HTMLElement) {
      trigger.setAttribute("aria-expanded", String(plusMenuOpen));
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (plusMenuOpen && rootContainer && target instanceof Node && !rootContainer.querySelector(".agent-plus-wrap")?.contains(target)) {
        setPlusMenuOpen(false);
      }
      if (openConnectedAppRunId && rootContainer && target instanceof Node && !rootContainer.querySelector(".agent-connected-apps-wrap.is-open")?.contains(target)) {
        setOpenConnectedAppRun(null);
      }
      if (mentionMenuOpen && rootContainer && target instanceof Node && !rootContainer.querySelector(".agent-ask-composer")?.contains(target)) {
        closeMentionMenu();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (googleDriveModalOpen) closeGoogleDriveManageModal();
        else if (connectorsOpen && expandedConnectorId && !isConnectorPanelDocked()) {
          /** @type {HTMLElement | null | undefined} */ (rootContainer?.querySelector(".agent-connectors-close"))?.click();
        }
        else if (mentionMenuOpen) closeMentionMenu();
        else if (openConnectedAppRunId) setOpenConnectedAppRun(null);
        else if (plusMenuOpen) setPlusMenuOpen(false);
        else if (activityOpen) setActivityOpen(false);
        else if (sidebarDrawerOpen) setSidebarDrawerOpen(false);
      }
    });
    if (typeof window !== "undefined") {
      window.addEventListener("resize", () => {
        if (!isDrawerViewport() && sidebarDrawerOpen) {
          setSidebarDrawerOpen(false);
        }
      });
    }
  }

  function setSidebarCollapsed(nextCollapsed) {
    sidebarCollapsed = Boolean(nextCollapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      // Ignore storage quota / privacy mode failures
    }
    if (sidebarCollapsed) {
      sidebarMoreOpen = false;
    }
    if (!rootContainer || !rootContainer.isConnected) return;
    const shell = rootContainer.querySelector(".agent-shell");
    const sb = rootContainer.querySelector(".agent-adaptive-sidebar");
    const collapseBtn = rootContainer.querySelector(".agent-sb-collapse-btn");
    const moreMenu = rootContainer.querySelector(".agent-sb-more-menu");
    const moreToggle = rootContainer.querySelector(".agent-sb-more-toggle");
    if (shell instanceof HTMLElement) {
      shell.classList.toggle("is-sidebar-collapsed", sidebarCollapsed);
    }
    if (sb instanceof HTMLElement) {
      sb.classList.toggle("is-collapsed", sidebarCollapsed);
    }
    if (collapseBtn instanceof HTMLElement) {
      const label = t(sidebarCollapsed ? "agent.sidebar.expand" : "agent.sidebar.collapse");
      collapseBtn.setAttribute("aria-label", label);
      collapseBtn.setAttribute("aria-expanded", String(!sidebarCollapsed));
      collapseBtn.setAttribute("data-tooltip", label);
    }
    if (sidebarCollapsed && moreMenu instanceof HTMLElement) {
      moreMenu.hidden = true;
    }
    if (sidebarCollapsed && moreToggle instanceof HTMLElement) {
      moreToggle.setAttribute("aria-expanded", "false");
    }
  }

  function setSidebarDrawerOpen(nextOpen) {
    sidebarDrawerOpen = Boolean(nextOpen);
    if (!rootContainer || !rootContainer.isConnected) return;
    const sb = rootContainer.querySelector(".agent-adaptive-sidebar");
    const backdrop = rootContainer.querySelector(".agent-sb-backdrop");
    const menuBtn = rootContainer.querySelector(".agent-sb-menu-btn");
    if (sb instanceof HTMLElement) {
      sb.classList.toggle("is-drawer-open", sidebarDrawerOpen);
      if (isDrawerViewport()) {
        sb.setAttribute("aria-hidden", String(!sidebarDrawerOpen));
        if ("inert" in sb) sb.inert = !sidebarDrawerOpen;
      }
    }
    if (backdrop instanceof HTMLElement) {
      backdrop.classList.toggle("is-open", sidebarDrawerOpen);
      backdrop.setAttribute("aria-hidden", String(!sidebarDrawerOpen));
    }
    if (menuBtn instanceof HTMLElement) {
      menuBtn.setAttribute("aria-expanded", String(sidebarDrawerOpen));
    }
    if (sidebarDrawerOpen) {
      const closeBtn = rootContainer.querySelector(".agent-sb-close-btn");
      if (closeBtn instanceof HTMLElement) {
        requestAnimationFrame(() => closeBtn.focus());
      }
    }
  }

  function handleSidebarNav(target, anchorEl) {
    if (isDrawerViewport()) setSidebarDrawerOpen(false);
    onNavigate(target, anchorEl);
  }

  function setOpenConnectedAppRun(runId) {
    openConnectedAppRunId = runId || null;
    if (!rootContainer || !rootContainer.isConnected) return;
    rootContainer.querySelectorAll(".agent-connected-apps-wrap").forEach((wrap) => {
      if (!(wrap instanceof HTMLElement)) return;
      const isOpen = Boolean(openConnectedAppRunId && wrap.dataset.runId === openConnectedAppRunId);
      wrap.classList.toggle("is-open", isOpen);
      const trigger = wrap.querySelector(".agent-connected-apps-trigger");
      const popover = wrap.querySelector(".agent-connected-apps-popover");
      if (trigger instanceof HTMLElement) trigger.setAttribute("aria-expanded", String(isOpen));
      if (popover instanceof HTMLElement) {
        popover.setAttribute("aria-hidden", String(!isOpen));
        if ("inert" in popover) popover.inert = !isOpen;
      }
    });
  }

  function getFilteredMentionItems(query = mentionQuery) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [...THIRD_PARTY_CONNECTORS];
    return THIRD_PARTY_CONNECTORS.filter((item) => {
      const i18nKey = item.i18nKey || item.id;
      const name = t(`agent.connectors.thirdParty.${i18nKey}.name`).toLowerCase();
      return name.includes(q) || item.id.toLowerCase().includes(q) || i18nKey.toLowerCase().includes(q);
    });
  }

  function closeMentionMenu() {
    mentionMenuOpen = false;
    mentionQuery = "";
    mentionStartIndex = -1;
    mentionActiveIndex = 0;
    if (!rootContainer) return;
    const menu = rootContainer.querySelector(".agent-mention-menu");
    if (menu instanceof HTMLElement) {
      menu.classList.remove("is-open");
      menu.setAttribute("aria-hidden", "true");
      if ("inert" in menu) menu.inert = true;
      menu.replaceChildren();
    }
  }

  function renderMentionMenuInPlace(menuEl, textarea) {
    if (!(menuEl instanceof HTMLElement)) return;
    if (!mentionMenuOpen) {
      menuEl.classList.remove("is-open");
      menuEl.setAttribute("aria-hidden", "true");
      if ("inert" in menuEl) menuEl.inert = true;
      menuEl.replaceChildren();
      return;
    }
    const items = getFilteredMentionItems(mentionQuery);
    if (items.length === 0) {
      closeMentionMenu();
      return;
    }
    if (mentionActiveIndex < 0 || mentionActiveIndex >= items.length || !items[mentionActiveIndex]?.active) {
      const firstActive = items.findIndex((i) => i.active);
      mentionActiveIndex = firstActive >= 0 ? firstActive : -1;
    }

    menuEl.replaceChildren();
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const i18nKey = item.i18nKey || item.id;
      const btn = /** @type {HTMLButtonElement} */ (el("button", `agent-mention-item${item.active ? "" : " is-disabled"}${idx === mentionActiveIndex ? " is-active" : ""}`));
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(idx === mentionActiveIndex));
      if (!item.active) {
        btn.disabled = true;
        btn.setAttribute("aria-disabled", "true");
      }

      const iconWrap = el("span", "agent-mention-item-icon");
      iconWrap.appendChild(createThirdPartyBrandSvg(item.brandKey || item.id, 17));
      const label = el("span", "agent-mention-item-name", t(`agent.connectors.thirdParty.${i18nKey}.name`));
      btn.append(iconWrap, label);

      if (!item.active) {
        btn.appendChild(el("span", "agent-coming-soon-pill agent-mention-meta", t("agent.connectors.comingSoon")));
      } else if (item.id === "github") {
        const statusText = githubStatus.status === "connected" || githubStatus.connected
          ? (githubStatus.accountLogin ? `@${githubStatus.accountLogin}` : t("agent.connectors.connected"))
          : (githubStatus.status === "needs_reauth"
            ? t("agent.connectors.needsReauth")
            : t("agent.connectors.connectHint"));
        btn.appendChild(el("span", `agent-mention-status${githubStatus.connected ? " is-connected" : ""}`, statusText));
      } else if (item.id === "google-drive") {
        const statusText = googleDriveStatus.status === "connected"
          ? (googleDriveStatus.accountEmail || t("agent.connectors.connected"))
          : (googleDriveStatus.status === "needs_reauth"
            ? t("agent.connectors.needsReauth")
            : t("agent.connectors.connectHint"));
        btn.appendChild(el("span", `agent-mention-status${googleDriveStatus.status === "connected" ? " is-connected" : ""}`, statusText));
      } else if (item.id === "gmail") {
        const statusText = gmailStatus.status === "connected"
          ? (gmailStatus.accountEmail || t("agent.connectors.connected"))
          : (gmailStatus.status === "needs_reauth"
            ? t("agent.connectors.needsReauth")
            : t("agent.connectors.connectHint"));
        btn.appendChild(el("span", `agent-mention-status${gmailStatus.status === "connected" ? " is-connected" : ""}`, statusText));
      } else if (item.id === "notion") {
        const statusText = notionStatus.status === "connected"
          ? (notionStatus.workspaceName || notionStatus.accountEmail || t("agent.connectors.connected"))
          : (notionStatus.status === "needs_reauth"
            ? t("agent.connectors.needsReauth")
            : t("agent.connectors.connectHint"));
        btn.appendChild(el("span", `agent-mention-status${notionStatus.status === "connected" ? " is-connected" : ""}`, statusText));
      }

      if (item.active) {
        btn.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        btn.addEventListener("click", () => {
          selectMentionItem(item, textarea);
        });
      }
      menuEl.appendChild(btn);
    }

    menuEl.classList.add("is-open");
    menuEl.setAttribute("aria-hidden", "false");
    if ("inert" in menuEl) menuEl.inert = false;
  }

  function stripMentionToken(textarea) {
    const val = textarea.value;
    const cursor = typeof textarea.selectionStart === "number" ? textarea.selectionStart : val.length;
    if (mentionStartIndex < 0 || mentionStartIndex >= cursor) return val;
    const before = val.slice(0, mentionStartIndex);
    const after = val.slice(cursor);
    const nextVal = `${before}${after}`.replace(/  +/g, " ");
    textarea.value = nextVal;
    draft = nextVal;
    const nextCursor = Math.min(nextVal.length, before.length);
    try { textarea.setSelectionRange(nextCursor, nextCursor); } catch {}
    return nextVal;
  }

  function renderComposerConnectorsInPlace(stripEl) {
    if (!(stripEl instanceof HTMLElement)) return;
    stripEl.replaceChildren();
    if (selectedConnectors.size === 0) {
      stripEl.hidden = true;
      return;
    }
    stripEl.hidden = false;
    for (const id of selectedConnectors) {
      if (!EXTERNAL_CONNECTOR_IDS.includes(id)) continue;
      const meta = THIRD_PARTY_CONNECTORS.find((item) => item.id === id);
      const i18nKey = meta?.i18nKey || id;
      const chip = el("span", "agent-composer-connector-chip");
      const iconWrap = el("span", "agent-composer-connector-chip-icon");
      iconWrap.appendChild(createThirdPartyBrandSvg(meta?.brandKey || id, 13));
      const name = t(`agent.connectors.thirdParty.${i18nKey}.name`);
      const removeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-composer-connector-remove"));
      removeBtn.type = "button";
      removeBtn.setAttribute("aria-label", t("agent.connectors.removeConnector", { name }));
      removeBtn.appendChild(createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 11, "0 0 24 24", 2));
      removeBtn.addEventListener("click", () => {
        selectedConnectors.delete(id);
        renderComposerConnectorsInPlace(stripEl);
      });
      chip.append(iconWrap, el("span", "", name), removeBtn);
      stripEl.appendChild(chip);
    }
  }

  function selectMentionItem(item, textarea) {
    if (!item || !item.active) return;
    stripMentionToken(textarea);
    closeMentionMenu();
    selectedConnectors.add(item.id);
    const stripEl = rootContainer?.querySelector(".agent-composer-connectors");
    renderComposerConnectorsInPlace(stripEl);
    textarea?.focus();
    if (item.id === "github") void loadGithubStatus();
    if (item.id === "google-drive") void loadGoogleDriveStatus();
    if (item.id === "gmail") void loadGmailStatus();
    if (item.id === "notion") void loadNotionStatus();
  }

  function syncMentionFromTextarea(textarea, menuEl) {
    const cursor = typeof textarea.selectionStart === "number" ? textarea.selectionStart : textarea.value.length;
    const beforeCursor = textarea.value.slice(0, cursor);
    const match = beforeCursor.match(MENTION_QUERY_RE);
    if (!match) {
      if (mentionMenuOpen) closeMentionMenu();
      return;
    }
    const query = match[1] || "";
    const atIndex = beforeCursor.lastIndexOf("@");
    mentionStartIndex = atIndex;
    mentionQuery = query;
    mentionMenuOpen = true;
    const items = getFilteredMentionItems(query);
    if (!items.some((_, idx) => idx === mentionActiveIndex && items[idx]?.active)) {
      mentionActiveIndex = items.findIndex((i) => i.active);
    }
    renderMentionMenuInPlace(menuEl, textarea);
    void loadGithubStatus();
    void loadGoogleDriveStatus();
    void loadGmailStatus();
    void loadNotionStatus();
  }

  function isPersonalizationEnabled() {
    return getState()?.currentUser?.settings?.personalIntelligence === true;
  }

  function isMobileViewport() {
    return typeof window !== "undefined" && window.innerWidth <= 767;
  }

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      const mobileMq = window.matchMedia("(max-width: 767px)");
      const onMobileChange = () => {
        if (rootContainer && rootContainer.isConnected) repaint();
      };
      if (typeof mobileMq.addEventListener === "function") {
        mobileMq.addEventListener("change", onMobileChange);
        // The permissions panel switches between docked and sheet semantics here.
        window.matchMedia(CONNECTOR_DOCKED_QUERY).addEventListener?.("change", onMobileChange);
      }
    } catch {}
  }

  async function loadConnectors({ force = false } = {}) {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      connectors = defaultConnectors();
      connectorsLoadedForUser = null;
      return connectors;
    }
    if (!force && connectorsLoadedForUser === expectedUserId) return connectors;
    try {
      const data = await api("/api/agent/connectors");
      if (isIdentityStale(epoch, expectedUserId)) return connectors;
      if (data?.connectors && typeof data.connectors === "object") {
        connectors = { ...defaultConnectors(), ...data.connectors };
        connectorsLoadedForUser = expectedUserId;
        if (connectorsOpen) repaint();
        else patchInPlace();
      }
    } catch {}
    return connectors;
  }

  async function updateConnectorSetting(connectorId, patch) {
    if (!CONNECTOR_IDS.includes(connectorId) || savingConnectors.has(connectorId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    const prev = { ...connectors[connectorId] };
    connectors = {
      ...connectors,
      [connectorId]: {
        enabled: typeof patch.enabled === "boolean" ? patch.enabled : prev.enabled,
        requireApproval: typeof patch.requireApproval === "boolean" ? patch.requireApproval : prev.requireApproval,
      },
    };
    savingConnectors.add(connectorId);
    repaint();

    try {
      const res = await api(`/api/agent/connectors/${encodeURIComponent(connectorId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      if (res?.connectors && typeof res.connectors === "object") {
        connectors = { ...defaultConnectors(), ...res.connectors };
        connectorsLoadedForUser = expectedUserId;
      }
      showToast(t("agent.connectors.savedToast"), "success");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        connectors = { ...connectors, [connectorId]: prev };
        showToast(t("agent.connectors.saveError"), "error");
      }
    } finally {
      savingConnectors.delete(connectorId);
      repaint();
    }
  }

  async function loadGithubStatus({ force = false } = {}) {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      githubStatus = defaultGithubStatus();
      githubStatusLoadedForUser = null;
      selectedConnectors.clear();
      return githubStatus;
    }
    if (!force && githubStatusLoadedForUser === expectedUserId) return githubStatus;
    try {
      const data = await api("/api/connectors/github/status");
      if (isIdentityStale(epoch, expectedUserId)) return githubStatus;
      if (data && typeof data === "object") {
        const status = data.status === "connected" || data.status === "needs_reauth"
          ? data.status
          : (data.connected ? "connected" : "disconnected");
        githubStatus = {
          configured: Boolean(data.configured),
          status,
          connected: status === "connected",
          accountLogin: typeof data.accountLogin === "string" ? data.accountLogin : null,
          accountType: typeof data.accountType === "string" ? data.accountType : null,
          repositorySelection: typeof data.repositorySelection === "string" ? data.repositorySelection : null,
          connectedAt: typeof data.connectedAt === "string" ? data.connectedAt : null,
        };
        githubStatusLoadedForUser = expectedUserId;
        if (!githubStatus.connected) selectedConnectors.delete("github");
        if (mentionMenuOpen && rootContainer) {
          const menuEl = rootContainer.querySelector(".agent-mention-menu");
          const textarea = /** @type {HTMLTextAreaElement | null} */ (rootContainer.querySelector("textarea.ask-input"));
          if (menuEl && textarea) renderMentionMenuInPlace(menuEl, textarea);
        } else if (connectorsOpen) {
          repaint();
        }
      }
    } catch {}
    return githubStatus;
  }

  async function disconnectGithub() {
    if (githubBusy) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;
    githubBusy = true;
    repaint();
    try {
      await api("/api/connectors/github/disconnect", {
        method: "POST",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      githubStatus = { ...defaultGithubStatus(), configured: githubStatus.configured };
      githubStatusLoadedForUser = expectedUserId;
      selectedConnectors.delete("github");
      showToast(t("agent.connectors.githubDisconnectedToast"), "neutral");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.githubDisconnectError"), "error");
      }
    } finally {
      githubBusy = false;
      repaint();
    }
  }

  function savePendingConnectorRun(payload) {
    try {
      sessionStorage.setItem(SESSION_PENDING_CONNECTOR_KEY, JSON.stringify(payload));
    } catch {}
  }

  function consumePendingConnectorRun(expectedOwnerId) {
    try {
      const raw = sessionStorage.getItem(SESSION_PENDING_CONNECTOR_KEY);
      sessionStorage.removeItem(SESSION_PENDING_CONNECTOR_KEY);
      if (!raw || !expectedOwnerId) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.ownerId !== expectedOwnerId || typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
        return null;
      }
      return {
        prompt: parsed.prompt.trim(),
        connectors: Array.isArray(parsed.connectors)
          ? parsed.connectors.filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id))
          : [],
        threadId: parsed.threadId && UUID_RE.test(parsed.threadId) ? parsed.threadId : null,
      };
    } catch {
      try { sessionStorage.removeItem(SESSION_PENDING_CONNECTOR_KEY); } catch {}
      return null;
    }
  }

  function startInlineConnectorOAuth(connectorId, run, { manage = false } = {}) {
    const userId = getState()?.currentUser?.id || null;
    if (!userId || !EXTERNAL_CONNECTOR_IDS.includes(connectorId)) return;
    if (connectorId === "github" && githubConnecting) return;
    if (connectorId === "google-drive" && googleDriveConnecting) return;
    if (connectorId === "gmail" && gmailConnecting) return;
    if (connectorId === "notion" && notionConnecting) return;
    if (connectorId === "github") githubConnecting = true;
    if (connectorId === "google-drive") googleDriveConnecting = true;
    if (connectorId === "gmail") gmailConnecting = true;
    if (connectorId === "notion") notionConnecting = true;
    repaint();
    const connectorsList = Array.isArray(run?.requestedConnectors) && run.requestedConnectors.length > 0
      ? [...new Set(run.requestedConnectors.filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id)))]
      : [connectorId];
    savePendingConnectorRun({
      ownerId: userId,
      prompt: String(run?.prompt || "").trim(),
      connectors: connectorsList,
      threadId: activeThreadId && UUID_RE.test(activeThreadId) ? activeThreadId : null,
    });
    window.location.href = `/api/connectors/${connectorId}/connect?from=chat${manage ? "&manage=1" : ""}`;
  }

  function handleConnectorCallback(ghStatus, gdriveStatus = null, { openConnectorsPanel = true, gmailStatus: gmailCbStatus = null, notionStatus: notionCbStatus = null } = {}) {
    const state = getState();
    const expectedUserId = state.currentUser?.id || null;
    if (!openConnectorsPanel) {
      connectorsOpen = false;
      const isNotion = notionCbStatus === "connected" || notionCbStatus === "error";
      const isGmail = gmailCbStatus === "connected" || gmailCbStatus === "error";
      const isGdrive = gdriveStatus === "connected" || gdriveStatus === "error";
      const connected = isNotion
        ? notionCbStatus === "connected"
        : isGmail
          ? gmailCbStatus === "connected"
          : (isGdrive ? gdriveStatus === "connected" : ghStatus === "connected");
      if (isNotion) {
        showToast(t(connected ? "agent.connectors.notionConnectedToast" : "agent.connectors.notionConnectError"), connected ? "success" : "error");
      } else if (isGmail) {
        showToast(t(connected ? "agent.connectors.gmailConnectedToast" : "agent.connectors.gmailConnectError"), connected ? "success" : "error");
      } else if (isGdrive) {
        showToast(t(connected ? "agent.connectors.googleDriveConnectedToast" : "agent.connectors.googleDriveConnectError"), connected ? "success" : "error");
      } else {
        showToast(t(connected ? "agent.connectors.githubConnectedToast" : "agent.connectors.githubConnectError"), connected ? "success" : "error");
      }
      const pending = consumePendingConnectorRun(expectedUserId);
      const epoch = state.identityEpoch;
      void (async () => {
        await Promise.allSettled([
          loadGithubStatus({ force: true }),
          loadGoogleDriveStatus({ force: true }),
          loadGmailStatus({ force: true }),
          loadNotionStatus({ force: true }),
        ]);
        if (isIdentityStale(epoch, expectedUserId)) return;
        if (connected && pending) {
          if (pending.threadId) {
            await openThread(pending.threadId);
            if (isIdentityStale(epoch, expectedUserId)) return;
          }
          await submitPrompt(pending.prompt, { connectorsOverride: pending.connectors });
        } else {
          repaint();
        }
      })();
      return;
    }

    if (notionCbStatus === "connected" || notionCbStatus === "error") {
      openConnectors("notion");
      if (notionCbStatus === "connected") {
        showToast(t("agent.connectors.notionConnectedToast"), "success");
      } else {
        showToast(t("agent.connectors.notionConnectError"), "error");
      }
      return;
    }
    if (gmailCbStatus === "connected" || gmailCbStatus === "error") {
      openConnectors("gmail");
      if (gmailCbStatus === "connected") {
        showToast(t("agent.connectors.gmailConnectedToast"), "success");
      } else {
        showToast(t("agent.connectors.gmailConnectError"), "error");
      }
      return;
    }
    if (gdriveStatus === "connected" || gdriveStatus === "error") {
      openConnectors("google-drive");
      if (gdriveStatus === "connected") {
        showToast(t("agent.connectors.googleDriveConnectedToast"), "success");
      } else {
        showToast(t("agent.connectors.googleDriveConnectError"), "error");
      }
      return;
    }
    openConnectors("github");
    if (ghStatus === "connected") {
      showToast(t("agent.connectors.githubConnectedToast"), "success");
    } else if (ghStatus === "error") {
      showToast(t("agent.connectors.githubConnectError"), "error");
    }
  }

  async function loadGmailStatus({ force = false } = {}) {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      gmailStatus = defaultGmailStatus();
      gmailStatusLoadedForUser = null;
      selectedConnectors.delete("gmail");
      return gmailStatus;
    }
    if (!force && gmailStatusLoadedForUser === expectedUserId) return gmailStatus;
    try {
      const data = await api("/api/connectors/gmail/status");
      if (isIdentityStale(epoch, expectedUserId)) return gmailStatus;
      if (data && typeof data === "object") {
        const status = data.status === "connected" || data.status === "needs_reauth"
          ? data.status
          : "disconnected";
        gmailStatus = {
          configured: Boolean(data.configured),
          status,
          connected: status === "connected",
          connectedAt: typeof data.connectedAt === "string" ? data.connectedAt : null,
          accountEmail: typeof data.accountEmail === "string" ? data.accountEmail : null,
        };
        gmailStatusLoadedForUser = expectedUserId;
        if (status !== "connected") selectedConnectors.delete("gmail");
        if (mentionMenuOpen && rootContainer) {
          const menuEl = rootContainer.querySelector(".agent-mention-menu");
          const textarea = /** @type {HTMLTextAreaElement | null} */ (rootContainer.querySelector("textarea.ask-input"));
          if (menuEl && textarea) renderMentionMenuInPlace(menuEl, textarea);
        } else if (connectorsOpen) {
          repaint();
        }
      }
    } catch {}
    return gmailStatus;
  }

  async function disconnectGmail() {
    if (gmailBusy) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;
    gmailBusy = true;
    repaint();
    try {
      await api("/api/connectors/gmail", {
        method: "DELETE",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      gmailStatus = { ...defaultGmailStatus(), configured: gmailStatus.configured };
      gmailStatusLoadedForUser = expectedUserId;
      selectedConnectors.delete("gmail");
      showToast(t("agent.connectors.gmailDisconnectedToast"), "neutral");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.gmailDisconnectError"), "error");
      }
    } finally {
      gmailBusy = false;
      repaint();
    }
  }

  async function loadNotionStatus({ force = false } = {}) {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      notionStatus = defaultNotionStatus();
      notionStatusLoadedForUser = null;
      selectedConnectors.delete("notion");
      return notionStatus;
    }
    if (!force && notionStatusLoadedForUser === expectedUserId) return notionStatus;
    try {
      const data = await api("/api/connectors/notion/status");
      if (isIdentityStale(epoch, expectedUserId)) return notionStatus;
      if (data && typeof data === "object") {
        const status = data.status === "connected" || data.status === "needs_reauth"
          ? data.status
          : "disconnected";
        notionStatus = {
          configured: Boolean(data.configured),
          status,
          connected: status === "connected",
          connectedAt: typeof data.connectedAt === "string" ? data.connectedAt : null,
          workspaceId: typeof data.workspaceId === "string" ? data.workspaceId : null,
          workspaceName: typeof data.workspaceName === "string" ? data.workspaceName : null,
          workspaceIcon: typeof data.workspaceIcon === "string" ? data.workspaceIcon : null,
          botId: typeof data.botId === "string" ? data.botId : null,
          accountEmail: typeof data.accountEmail === "string" ? data.accountEmail : null,
          accountName: typeof data.accountName === "string" ? data.accountName : null,
        };
        notionStatusLoadedForUser = expectedUserId;
        if (status !== "connected") selectedConnectors.delete("notion");
        if (mentionMenuOpen && rootContainer) {
          const menuEl = rootContainer.querySelector(".agent-mention-menu");
          const textarea = /** @type {HTMLTextAreaElement | null} */ (rootContainer.querySelector("textarea.ask-input"));
          if (menuEl && textarea) renderMentionMenuInPlace(menuEl, textarea);
        } else if (connectorsOpen) {
          repaint();
        }
      }
    } catch {}
    return notionStatus;
  }

  async function disconnectNotion() {
    if (notionBusy) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;
    notionBusy = true;
    repaint();
    try {
      await api("/api/connectors/notion", {
        method: "DELETE",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      notionStatus = { ...defaultNotionStatus(), configured: notionStatus.configured };
      notionStatusLoadedForUser = expectedUserId;
      selectedConnectors.delete("notion");
      showToast(t("agent.connectors.notionDisconnectedToast"), "neutral");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.notionDisconnectError"), "error");
      }
    } finally {
      notionBusy = false;
      repaint();
    }
  }

  async function loadGoogleDriveStatus({ force = false } = {}) {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      googleDriveStatus = defaultGoogleDriveStatus();
      googleDriveStatusLoadedForUser = null;
      selectedConnectors.delete("google-drive");
      return googleDriveStatus;
    }
    if (!force && googleDriveStatusLoadedForUser === expectedUserId) return googleDriveStatus;
    try {
      const data = await api("/api/connectors/google-drive/status");
      if (isIdentityStale(epoch, expectedUserId)) return googleDriveStatus;
      if (data && typeof data === "object") {
        const status = data.status === "connected" || data.status === "needs_reauth"
          ? data.status
          : "disconnected";
        googleDriveStatus = {
          configured: Boolean(data.configured),
          pickerConfigured: Boolean(data.pickerConfigured),
          status,
          connected: status === "connected",
          connectedAt: typeof data.connectedAt === "string" ? data.connectedAt : null,
          accountEmail: typeof data.accountEmail === "string" ? data.accountEmail : null,
        };
        googleDriveStatusLoadedForUser = expectedUserId;
        if (status !== "connected") selectedConnectors.delete("google-drive");
        if (mentionMenuOpen && rootContainer) {
          const menuEl = rootContainer.querySelector(".agent-mention-menu");
          const textarea = /** @type {HTMLTextAreaElement | null} */ (rootContainer.querySelector("textarea.ask-input"));
          if (menuEl && textarea) renderMentionMenuInPlace(menuEl, textarea);
        } else if (connectorsOpen) {
          repaint();
        }
      }
    } catch {}
    return googleDriveStatus;
  }

  async function loadGoogleDriveFiles() {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return [];
    googleDriveFilesLoading = true;
    repaint();
    try {
      const data = await api("/api/connectors/google-drive/files");
      if (isIdentityStale(epoch, expectedUserId)) return [];
      googleDriveFiles = Array.isArray(data?.files) ? data.files : [];
      return googleDriveFiles;
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.googleDriveFilesError"), "error");
      }
      return googleDriveFiles;
    } finally {
      googleDriveFilesLoading = false;
      repaint();
    }
  }

  function openGoogleDriveManageModal() {
    googleDriveModalOpen = true;
    repaint();
    void loadGoogleDriveFiles();
  }

  function closeGoogleDriveManageModal() {
    if (!googleDriveModalOpen) return;
    googleDriveModalOpen = false;
    repaint();
  }

  function driveFileErrorMessage(err) {
    const code = typeof err?.code === "string" ? err.code : "";
    if (code === "FILE_TOO_LARGE") return t("agent.connectors.googleDriveFileTooLargeError");
    if (code === "UNSUPPORTED_FILE_TYPE") return t("agent.connectors.googleDriveUnsupportedFileError");
    return t("agent.connectors.googleDriveFilesError");
  }

  async function openGoogleDrivePicker() {
    if (googleDrivePickerBusy || googleDriveStatus.status !== "connected") return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    googleDrivePickerBusy = true;
    repaint();
    try {
      const tokenPayload = await api("/api/connectors/google-drive/picker-token");
      if (isIdentityStale(epoch, expectedUserId)) return;
      const ephemeralAccessToken = typeof tokenPayload?.accessToken === "string" ? tokenPayload.accessToken : "";
      const developerKey = typeof tokenPayload?.developerKey === "string" ? tokenPayload.developerKey : "";
      const appId = typeof tokenPayload?.appId === "string" ? tokenPayload.appId : "";
      if (!ephemeralAccessToken || !developerKey) {
        throw new Error("Picker token payload incomplete");
      }

      const pickerApi = await loadGooglePickerApi();
      if (isIdentityStale(epoch, expectedUserId)) return;

      const view = new pickerApi.DocsView(pickerApi.ViewId.DOCS);
      view.setMimeTypes(GOOGLE_DRIVE_ALLOWED_PICKER_MIMES);
      if (typeof view.setIncludeFolders === "function") view.setIncludeFolders(false);
      if (typeof view.setSelectFolderEnabled === "function") view.setSelectFolderEnabled(false);

      const builder = new pickerApi.PickerBuilder()
        .addView(view)
        .enableFeature(pickerApi.Feature.MULTISELECT_ENABLED)
        .setOAuthToken(ephemeralAccessToken)
        .setDeveloperKey(developerKey)
        .setOrigin(`${window.location.protocol}//${window.location.host}`)
        .setLocale(getLanguage() || "en")
        .setCallback(async (data) => {
          if (isIdentityStale(epoch, expectedUserId)) return;
          if (!data || data.action !== pickerApi.Action.PICKED) return;
          const docs = Array.isArray(data.docs) ? data.docs : [];
          const pickedFiles = docs
            .map((doc) => ({
              fileId: typeof doc?.id === "string" ? doc.id.trim() : "",
              name: typeof doc?.name === "string" ? doc.name.trim().slice(0, 255) : "",
              mimeType: typeof doc?.mimeType === "string" ? doc.mimeType.trim() : "",
            }))
            .filter((f) => f.fileId && f.name && f.mimeType);
          if (!pickedFiles.length) return;
          try {
            const res = await api("/api/connectors/google-drive/files", {
              method: "POST",
              body: JSON.stringify({ files: pickedFiles }),
            });
            if (isIdentityStale(epoch, expectedUserId)) return;
            if (Array.isArray(res?.files)) {
              googleDriveFiles = res.files;
            } else {
              await loadGoogleDriveFiles();
            }
            showToast(t("agent.connectors.googleDriveFilesAddedToast"), "success");
            repaint();
          } catch (uploadErr) {
            if (!isIdentityStale(epoch, expectedUserId)) {
              showToast(driveFileErrorMessage(uploadErr), "error");
            }
          }
        });

      if (appId && typeof builder.setAppId === "function") {
        builder.setAppId(appId);
      }

      const picker = builder.build();
      picker.setVisible(true);
    } catch (err) {
      if (!isIdentityStale(epoch, expectedUserId)) {
        if (err?.code === "GOOGLE_DRIVE_NEEDS_REAUTH") {
          googleDriveStatus = { ...googleDriveStatus, status: "needs_reauth", connected: false };
          selectedConnectors.delete("google-drive");
          showToast(t("agent.connectors.googleDriveNeedsReauthHint"), "error");
        } else {
          showToast(t("agent.connectors.googleDrivePickerError"), "error");
        }
      }
    } finally {
      googleDrivePickerBusy = false;
      repaint();
    }
  }

  async function removeGoogleDriveFile(fileId) {
    if (!fileId || googleDriveRemovingFileIds.has(fileId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    googleDriveRemovingFileIds.add(fileId);
    repaint();
    try {
      const res = await api(`/api/connectors/google-drive/files/${encodeURIComponent(fileId)}`, {
        method: "DELETE",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      if (Array.isArray(res?.files)) {
        googleDriveFiles = res.files;
      } else {
        googleDriveFiles = googleDriveFiles.filter((f) => f.fileId !== fileId);
      }
      showToast(t("agent.connectors.googleDriveFileRemovedToast"), "neutral");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.googleDriveFilesError"), "error");
      }
    } finally {
      googleDriveRemovingFileIds.delete(fileId);
      repaint();
    }
  }

  async function disconnectGoogleDrive() {
    if (googleDriveBusy) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    googleDriveBusy = true;
    repaint();
    try {
      await api("/api/connectors/google-drive", {
        method: "DELETE",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      googleDriveStatus = {
        ...defaultGoogleDriveStatus(),
        configured: googleDriveStatus.configured,
        pickerConfigured: googleDriveStatus.pickerConfigured,
      };
      googleDriveStatusLoadedForUser = expectedUserId;
      googleDriveFiles = [];
      googleDriveModalOpen = false;
      selectedConnectors.delete("google-drive");
      showToast(t("agent.connectors.googleDriveDisconnectedToast"), "neutral");
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.connectors.googleDriveDisconnectError"), "error");
      }
    } finally {
      googleDriveBusy = false;
      repaint();
    }
  }

  function openConnectors(focusConnectorId = null) {
    setPlusMenuOpen(false);
    setActivityOpen(false);
    closeMentionMenu();
    connectorsOpen = true;
    animateConnectorsEnter = true;
    if (focusConnectorId && CONNECTOR_IDS.includes(focusConnectorId)) {
      expandedConnectorId = focusConnectorId;
    }
    void loadConnectors({ force: true });
    void loadGithubStatus({ force: true });
    void loadGmailStatus({ force: true });
    void loadNotionStatus({ force: true });
    void loadGoogleDriveStatus({ force: true }).then((st) => {
      if (st?.status === "connected" && connectorsOpen) {
        void loadGoogleDriveFiles();
      }
    });
    repaint();
  }

  function closeConnectors() {
    if (!connectorsOpen) return;
    const doClose = () => {
      connectorsOpen = false;
      expandedConnectorId = null;
      if (!activeThread) animateZeroEnter = true;
      repaint();
    };
    if (prefersReducedMotion() || !rootContainer) {
      doClose();
      return;
    }
    const view = rootContainer.querySelector(".agent-connectors-view");
    if (view instanceof HTMLElement) {
      view.classList.add("is-exiting");
      cancelViewTransitionTimer();
      viewTransitionTimer = setTimeout(() => {
        viewTransitionTimer = null;
        doClose();
      }, 175);
    } else {
      doClose();
    }
  }

  function setActivityOpen(nextOpen) {
    activityOpen = Boolean(nextOpen);
    if (activityOpen) void loadThreads();
    if (!rootContainer || !rootContainer.isConnected) return;
    const panel = rootContainer.querySelector(".agent-activity-panel");
    const backdrop = rootContainer.querySelector(".agent-activity-backdrop");
    const toggleBtn = rootContainer.querySelector("[data-agent-activity-toggle]");
    if (panel instanceof HTMLElement) {
      panel.classList.toggle("is-open", activityOpen);
      panel.setAttribute("aria-hidden", String(!activityOpen));
      if ("inert" in panel) panel.inert = !activityOpen;
    }
    if (backdrop instanceof HTMLElement) {
      backdrop.classList.toggle("is-open", activityOpen);
      backdrop.setAttribute("aria-hidden", String(!activityOpen));
    }
    if (toggleBtn instanceof HTMLElement) {
      toggleBtn.classList.toggle("is-active", activityOpen);
      toggleBtn.setAttribute("aria-expanded", String(activityOpen));
    }
  }

  function markEntrance(node, key) {
    if (!key) return node;
    if (!seenBlocks.has(key)) {
      seenBlocks.add(key);
      node.classList.add("is-entering");
    }
    return node;
  }

  function isDesktop() {
    return typeof window !== "undefined" && window.innerWidth > 960;
  }

  function rememberThread(threadId) {
    const userId = getState()?.currentUser?.id || null;
    try {
      if (userId && threadId && UUID_RE.test(threadId)) {
        sessionStorage.setItem(SESSION_THREAD_KEY, JSON.stringify({ ownerId: userId, threadId }));
      } else {
        sessionStorage.removeItem(SESSION_THREAD_KEY);
      }
    } catch {}
  }

  function stopLiveSync() {
    if (streamController) {
      try { streamController.abort(); } catch {}
      streamController = null;
      streamRunId = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function isRunExecuting(status) {
    return status === "working" || status === "queued" || status === "retry_pending";
  }

  function getIndicatorState() {
    const hasAwaiting = activeRuns.some((r) => r?.status === "awaiting_approval");
    const hasWorking = activeRuns.some((r) => isRunExecuting(r?.status));
    const status = hasAwaiting ? "awaiting_approval" : hasWorking ? "working" : "idle";
    return { active: hasAwaiting || hasWorking, status, count: activeRuns.length };
  }

  function emitIndicator() {
    try { onStatusIndicatorChange(getIndicatorState()); } catch {}
  }

  function getLatestRunFromThread() {
    if (!activeThread || !Array.isArray(activeThread.messages)) return null;
    for (let i = activeThread.messages.length - 1; i >= 0; i--) {
      const m = activeThread.messages[i];
      if (m?.type === "agent_run" && m?.agentRun) return m.agentRun;
    }
    return null;
  }

  function upsertRunSnapshot(updatedRun) {
    if (!updatedRun?.runId) return;
    const isActive = isRunExecuting(updatedRun.status) || updatedRun.status === "awaiting_approval";
    const others = activeRuns.filter((r) => r.runId !== updatedRun.runId);
    activeRuns = isActive ? [updatedRun, ...others] : others;
    emitIndicator();

    if (activeThread && activeThread.id === updatedRun.threadId) {
      const msgs = Array.isArray(activeThread.messages) ? [...activeThread.messages] : [];
      const idx = msgs.findIndex((m) => m?.type === "agent_run" && m?.agentRunId === updatedRun.runId);
      const nextMsg = {
        role: "assistant",
        type: "agent_run",
        agentRunId: updatedRun.runId,
        content: updatedRun.summary || "",
        agentRun: updatedRun,
      };
      if (idx >= 0) msgs[idx] = { ...msgs[idx], ...nextMsg };
      else msgs.push(nextMsg);
      activeThread = {
        ...activeThread,
        status: updatedRun.status,
        activeRunId: isActive ? updatedRun.runId : null,
        pendingApprovalCount: (updatedRun.approvals || []).filter((a) => a.status === "pending").length,
        messages: msgs,
      };
    }

    if (Array.isArray(updatedRun.steps)) {
      for (const step of updatedRun.steps) {
        if (step?.autoExecuted && step.status === "done" && step.id && !notifiedDirectSteps.has(step.id)) {
          notifiedDirectSteps.add(step.id);
          try { onMutationCommitted({ toolName: step.toolName }); } catch {}
        }
      }
    }

    const threadIdx = threads.findIndex((item) => item.id === updatedRun.threadId);
    if (threadIdx >= 0) {
      const next = [...threads];
      next[threadIdx] = {
        ...next[threadIdx],
        status: updatedRun.status,
        activeRunId: isActive ? updatedRun.runId : null,
        pendingApprovalCount: (updatedRun.approvals || []).filter((a) => a.status === "pending").length,
        updatedAt: new Date(updatedRun.updatedAt || Date.now()).toISOString(),
      };
      threads = next;
    }
  }

  function repaint() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const activeEl = document.activeElement;
    const focusKey = activeEl instanceof HTMLElement ? activeEl.getAttribute("data-agent-focus") : null;
    const isTextControl = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
    const selectionStart = isTextControl ? activeEl.selectionStart : null;
    const selectionEnd = isTextControl ? activeEl.selectionEnd : null;

    const prevScroll = rootContainer.querySelector(".agent-scroll");
    const prevScrollTop = prevScroll ? prevScroll.scrollTop : 0;
    const wasNearBottom = prevScroll
      ? prevScroll.scrollHeight - prevScroll.scrollTop - prevScroll.clientHeight < 56
      : true;
    const prevActivityBody = rootContainer.querySelector(".agent-activity-body");
    const prevActivityScrollTop = prevActivityBody ? prevActivityBody.scrollTop : 0;
    const prevSidebarRunsList = rootContainer.querySelector(".agent-sb-runs-list");
    const prevSidebarRunsScrollTop = prevSidebarRunsList ? prevSidebarRunsList.scrollTop : 0;
    const prevSidebarScroll = rootContainer.querySelector(".agent-sb-scroll");
    const prevSidebarScrollTop = prevSidebarScroll ? prevSidebarScroll.scrollTop : 0;

    render(rootContainer);

    const nextScroll = rootContainer.querySelector(".agent-scroll");
    if (nextScroll) {
      const latestRun = getLatestRunFromThread();
      if (rootContainer.classList.contains("is-empty")) {
        nextScroll.scrollTop = 0;
      } else if (wasNearBottom && isRunExecuting(latestRun?.status)) {
        nextScroll.scrollTop = nextScroll.scrollHeight;
      } else {
        nextScroll.scrollTop = prevScrollTop;
      }
      const nextTopbar = rootContainer.querySelector(".agent-topbar");
      if (nextTopbar) {
        nextTopbar.classList.toggle("is-scrolled", nextScroll.scrollTop > 4);
      }
    }
    const nextActivityBody = rootContainer.querySelector(".agent-activity-body");
    if (nextActivityBody) {
      nextActivityBody.scrollTop = prevActivityScrollTop;
    }
    const nextSidebarRunsList = rootContainer.querySelector(".agent-sb-runs-list");
    if (nextSidebarRunsList) {
      nextSidebarRunsList.scrollTop = prevSidebarRunsScrollTop;
    }
    const nextSidebarScroll = rootContainer.querySelector(".agent-sb-scroll");
    if (nextSidebarScroll) {
      nextSidebarScroll.scrollTop = prevSidebarScrollTop;
    }
    if (focusKey) {
      const match = [...rootContainer.querySelectorAll("[data-agent-focus]")].find(
        (node) => node.getAttribute("data-agent-focus") === focusKey
      );
      if (match instanceof HTMLElement) {
        try {
          match.focus({ preventScroll: true });
        } catch {
          match.focus();
        }
        if (
          (match instanceof HTMLInputElement || match instanceof HTMLTextAreaElement) &&
          typeof selectionStart === "number" &&
          typeof selectionEnd === "number"
        ) {
          try {
            match.setSelectionRange(selectionStart, selectionEnd);
          } catch {}
        }
      }
    }
  }

  function applyComposerSubmitState(submitBtn, activeRun) {
    const isWorking = Boolean(activeRun && isRunExecuting(activeRun.status));
    const canCancel = Boolean(isWorking && activeRun?.runId && UUID_RE.test(activeRun.runId));
    const mode = isWorking ? "stop" : "send";
    const disabled = isWorking ? !canCancel : (submitting || !draft.trim());
    const lang = getLanguage();
    const runId = canCancel ? activeRun.runId : null;
    const prev = composerSubmitStateMap.get(submitBtn);
    if (
      prev &&
      prev.mode === mode &&
      prev.disabled === disabled &&
      prev.runId === runId &&
      prev.lang === lang
    ) {
      return;
    }

    submitBtn.classList.toggle("is-stop", isWorking);
    submitBtn.classList.toggle("is-generating", isWorking);
    submitBtn.disabled = disabled;

    if (!prev || prev.mode !== mode || prev.lang !== lang) {
      if (isWorking) {
        submitBtn.type = "button";
        submitBtn.setAttribute("aria-label", t("agent.stop"));
        submitBtn.title = t("agent.stop");
        const stopIcon = createAskStopSvg();
        stopIcon.setAttribute("fill", "currentColor");
        stopIcon.classList.add("ask-stop-icon");
        submitBtn.replaceChildren(stopIcon);
      } else {
        submitBtn.type = "submit";
        submitBtn.setAttribute("aria-label", t("agent.send"));
        submitBtn.title = t("agent.send");
        submitBtn.replaceChildren(el("span", "ask-submit-icon", "↑"));
      }
    }

    composerSubmitStateMap.set(submitBtn, { mode, canCancel, disabled, runId, lang });
  }

  function patchComposerSubmit(activeRun) {
    if (!rootContainer || !rootContainer.isConnected) return;
    const submitBtn = rootContainer.querySelector(".agent-ask-composer .ask-submit");
    if (submitBtn instanceof HTMLElement && submitBtn.tagName === "BUTTON") {
      applyComposerSubmitState(submitBtn, activeRun);
    }
  }

  function patchComposerPlusCount() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const countEl = rootContainer.querySelector(".agent-plus-item-count");
    if (countEl instanceof HTMLElement) {
      const activeCount = CONNECTOR_IDS.filter((id) => connectors[id]?.enabled).length;
      const nextText = t("agent.connectors.activeCount", { active: activeCount, total: CONNECTOR_IDS.length });
      if (countEl.textContent !== nextText) countEl.textContent = nextText;
    }
  }

  function patchTopbar() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const state = getState();
    const isGuest = !state?.currentUser;
    const personalizationOff = !isGuest && !isPersonalizationEnabled();
    const hasRunWorkspace = !isGuest && !personalizationOff;

    const left = rootContainer.querySelector(".agent-topbar-left");
    if (left instanceof HTMLElement) {
      const wantTitle = Boolean(hasRunWorkspace && activeThread && activeThread.title);
      const existingTitle = left.querySelector(".agent-topbar-title");
      if (wantTitle) {
        const nextTitle = cleanDisplayTitle(activeThread.title);
        if (existingTitle instanceof HTMLElement) {
          if (existingTitle.textContent !== nextTitle) existingTitle.textContent = nextTitle;
        } else {
          const titleEl = el("span", "agent-topbar-title", nextTitle);
          const existingPill = left.querySelector(".agent-status-pill");
          if (existingPill) left.insertBefore(titleEl, existingPill);
          else left.appendChild(titleEl);
        }
      } else if (existingTitle) {
        existingTitle.remove();
      }

      const wantStatus = Boolean(hasRunWorkspace && activeThread && activeThread.status && activeThread.status !== "idle");
      const existingPill = left.querySelector(".agent-status-pill");
      if (wantStatus) {
        const nextClass = `agent-status-pill is-${activeThread.status}`;
        const nextDotClass = `agent-status-dot is-${activeThread.status}`;
        const nextText = t(`agent.status.${activeThread.status}`);
        if (existingPill instanceof HTMLElement) {
          if (existingPill.className !== nextClass) existingPill.className = nextClass;
          const dot = existingPill.querySelector(".agent-status-dot");
          if (dot instanceof HTMLElement && dot.className !== nextDotClass) dot.className = nextDotClass;
          const label = existingPill.lastElementChild;
          if (label instanceof HTMLElement && label !== dot && label.textContent !== nextText) {
            label.textContent = nextText;
          }
        } else {
          left.appendChild(buildStatusPill(activeThread.status));
        }
      } else if (existingPill) {
        existingPill.remove();
      }
    }

    const actions = rootContainer.querySelector(".agent-topbar-actions");
    if (actions instanceof HTMLElement && hasRunWorkspace) {
      const wantNewBtn = Boolean(activeThread || connectorsOpen);
      const existingNewBtn = actions.querySelector(".agent-new-chat-btn");
      if (wantNewBtn && !existingNewBtn) {
        const newBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-icon-btn agent-new-chat-btn"));
        newBtn.type = "button";
        newBtn.setAttribute("aria-label", t("agent.newChat"));
        newBtn.append(
          createSvgIcon([
            { d: "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" },
            { d: "M7 5a9 9 0 0 0-4 8 9 9 0 0 0 9 9 9 9 0 0 0 8.5-5" },
          ], 17, "0 0 24 24", 1.75),
          el("span", "agent-icon-tooltip", t("agent.newChat"))
        );
        newBtn.addEventListener("click", startNewThreadAnimated);
        const actBtn = actions.querySelector("[data-agent-activity-toggle]");
        if (actBtn) actions.insertBefore(newBtn, actBtn);
        else actions.appendChild(newBtn);
      } else if (!wantNewBtn && existingNewBtn) {
        existingNewBtn.remove();
      }

      const actBtn = actions.querySelector("[data-agent-activity-toggle]");
      if (actBtn instanceof HTMLElement) {
        actBtn.classList.toggle("is-active", activityOpen);
        actBtn.setAttribute("aria-expanded", String(activityOpen));
        const existingCount = actBtn.querySelector(".agent-activity-count");
        if (activeRuns.length > 0) {
          const nextCount = String(activeRuns.length);
          if (existingCount instanceof HTMLElement) {
            if (existingCount.textContent !== nextCount) existingCount.textContent = nextCount;
          } else {
            actBtn.appendChild(el("span", "agent-activity-count", nextCount));
          }
        } else if (existingCount) {
          existingCount.remove();
        }
      }
    }
  }

  function patchSidebar() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const aside = rootContainer.querySelector(".agent-adaptive-sidebar");
    if (!(aside instanceof HTMLElement)) return;
    const state = getState();
    const isGuest = !state?.currentUser;
    const personalizationOff = !isGuest && !isPersonalizationEnabled();
    const hasRunWorkspace = !isGuest && !personalizationOff;

    const agentItem = aside.querySelector(".agent-sb-item.is-active[aria-current='page']");
    if (agentItem instanceof HTMLElement) {
      const existingDot = agentItem.querySelector(".agent-sb-live-dot");
      if (activeRuns.length > 0 && hasRunWorkspace) {
        const liveStatus = activeRuns.some((r) => r.status === "awaiting_approval") ? "awaiting_approval" : "working";
        const nextClass = `agent-sb-live-dot is-${liveStatus}`;
        if (existingDot instanceof HTMLElement) {
          if (existingDot.className !== nextClass) existingDot.className = nextClass;
        } else {
          agentItem.appendChild(el("span", nextClass));
        }
      } else if (existingDot) {
        existingDot.remove();
      }
    }

    const railActBtn = aside.querySelector(".agent-sb-rail-activity");
    if (railActBtn instanceof HTMLElement) {
      const existingBadge = railActBtn.querySelector(".agent-sb-rail-badge");
      if (activeRuns.length > 0 && hasRunWorkspace) {
        const nextText = String(activeRuns.length);
        if (existingBadge instanceof HTMLElement) {
          if (existingBadge.textContent !== nextText) existingBadge.textContent = nextText;
        } else {
          railActBtn.appendChild(el("span", "agent-sb-rail-badge", nextText));
        }
      } else if (existingBadge) {
        existingBadge.remove();
      }
    }

    const runsLabelWrap = aside.querySelector(".agent-sb-runs-label-wrap");
    if (runsLabelWrap instanceof HTMLElement) {
      const existingPill = runsLabelWrap.querySelector(".agent-sb-live-pill");
      if (activeRuns.length > 0 && hasRunWorkspace) {
        const nextText = String(activeRuns.length);
        if (existingPill instanceof HTMLElement) {
          if (existingPill.textContent !== nextText) existingPill.textContent = nextText;
        } else {
          runsLabelWrap.appendChild(el("span", "agent-sb-live-pill", nextText));
        }
      } else if (existingPill) {
        existingPill.remove();
      }
    }

    const runsList = aside.querySelector(".agent-sb-runs-list");
    if (runsList instanceof HTMLElement) {
      populateSidebarRunsList(runsList, { isGuest, personalizationOff });
    }

    const runsSection = aside.querySelector(".agent-sb-runs");
    if (runsSection instanceof HTMLElement) {
      const existingViewAll = runsSection.querySelector(".agent-sb-view-all");
      if (hasRunWorkspace && threads.length > 8) {
        const nextText = `${t("agent.sidebar.viewAllActivity")} (${threads.length})`;
        if (existingViewAll instanceof HTMLElement) {
          if (existingViewAll.textContent !== nextText) existingViewAll.textContent = nextText;
        } else {
          const viewAllBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-view-all", nextText));
          viewAllBtn.type = "button";
          viewAllBtn.addEventListener("click", () => {
            if (isDrawerViewport()) setSidebarDrawerOpen(false);
            setActivityOpen(true);
          });
          runsSection.appendChild(viewAllBtn);
        }
      } else if (existingViewAll) {
        existingViewAll.remove();
      }
    }
  }

  function patchActivityPanel() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const panel = rootContainer.querySelector(".agent-activity-panel");
    if (!(panel instanceof HTMLElement)) return;
    const body = panel.querySelector(".agent-activity-body");
    if (body instanceof HTMLElement) {
      const existingLive = body.querySelector("[data-agent-activity-live]");
      if (activeRuns.length > 0) {
        const lang = getLanguage();
        const sig = stableSig({
          lang,
          activeThreadId,
          runs: activeRuns.slice(0, 4).map((run) => ({
            id: run.runId,
            threadId: run.threadId,
            status: run.status || "working",
            prompt: cleanDisplayTitle(run.prompt),
            stepsCount: Array.isArray(run.steps) ? run.steps.length : 0,
          })),
        });
        if (existingLive instanceof HTMLElement) {
          if (activityLiveSigMap.get(existingLive) !== sig) {
            const nextLive = buildActivityLiveSection();
            if (nextLive) {
              activityLiveSigMap.set(nextLive, sig);
              body.replaceChild(nextLive, existingLive);
            }
          }
        } else {
          const nextLive = buildActivityLiveSection();
          if (nextLive) {
            activityLiveSigMap.set(nextLive, sig);
            body.insertBefore(nextLive, body.firstChild);
          }
        }
      } else if (existingLive) {
        existingLive.remove();
      }
    }
    const liveGroups = panel.querySelector(".agent-history-groups");
    if (liveGroups instanceof HTMLElement) {
      renderHistoryRows(liveGroups);
    }
  }

  function patchZeroState() {
    if (!rootContainer || !rootContainer.isConnected) return;
    const zero = rootContainer.querySelector(".agent-zero-state");
    if (!(zero instanceof HTMLElement)) return;
    refreshZeroCards();

    const existingErr = zero.querySelector(":scope > .agent-error-card");
    if (lastError) {
      if (existingErr instanceof HTMLElement) {
        const span = existingErr.querySelector("span");
        if (span && span.textContent !== lastError) span.textContent = lastError;
      } else {
        const err = el("div", "agent-error-card");
        err.style.marginTop = "16px";
        err.style.width = "100%";
        err.appendChild(el("span", "", lastError));
        const resumeBtn = zero.querySelector("[data-agent-resume-run]");
        if (resumeBtn) zero.insertBefore(err, resumeBtn);
        else zero.appendChild(err);
      }
    } else if (existingErr) {
      existingErr.remove();
    }

    const existingResume = zero.querySelector("[data-agent-resume-run]");
    if (activeRuns.length > 0) {
      const nextText = `${t("agent.openActiveRun")} (${activeRuns.length})`;
      if (existingResume instanceof HTMLElement) {
        if (existingResume.textContent !== nextText) existingResume.textContent = nextText;
      } else {
        const resumeBtn = el("button", "agent-pill-btn", nextText);
        resumeBtn.type = "button";
        resumeBtn.setAttribute("data-agent-resume-run", "true");
        resumeBtn.style.marginTop = "20px";
        resumeBtn.addEventListener("click", () => {
          if (activeRuns[0]?.threadId) void openThread(activeRuns[0].threadId);
        });
        zero.appendChild(resumeBtn);
      }
    } else if (existingResume) {
      existingResume.remove();
    }

    const dockInner = rootContainer.querySelector(".agent-composer-dock-inner");
    if (dockInner instanceof HTMLElement) {
      const existingBanner = dockInner.querySelector(".agent-recovery-banner");
      if (recoveryNotice) {
        const existingRunId = existingBanner instanceof HTMLElement ? existingBanner.dataset.runId : null;
        if (!existingBanner || existingRunId !== recoveryNotice.runId) {
          const nextBanner = buildRecoveryBanner();
          if (nextBanner) {
            if (existingBanner) dockInner.replaceChild(nextBanner, existingBanner);
            else dockInner.insertBefore(nextBanner, dockInner.firstChild);
          }
        }
      } else if (existingBanner) {
        existingBanner.remove();
      }
    }
  }

  function patchThreadMessages(threadWrap) {
    const activeMessages = Array.isArray(activeThread?.messages) ? activeThread.messages : [];
    /** @type {Array<{ key: string, kind: "user", content: any, sig: string, idx: number } | { key: string, kind: "run", run: any, idx: number } | { key: string, kind: "error", error: any, sig: string }>} */
    const desired = [];
    activeMessages.forEach((msg, idx) => {
      if (msg.role === "user") {
        desired.push({
          key: `user:${idx}`,
          kind: "user",
          content: msg.content,
          sig: stableSig({ role: "user", content: msg.content }),
          idx,
        });
      } else if (msg.type === "agent_run" && msg.agentRun) {
        desired.push({
          key: `run:${idx}`,
          kind: "run",
          run: msg.agentRun,
          idx,
        });
      }
    });
    if (lastError) {
      desired.push({
        key: "thread-error",
        kind: "error",
        error: lastError,
        sig: stableSig({ error: lastError }),
      });
    }

    const existingByKey = new Map();
    for (const child of [...threadWrap.children]) {
      const key = child.getAttribute("data-agent-msg-key");
      if (key) existingByKey.set(key, child);
      else child.remove();
    }

    const desiredKeys = new Set(desired.map((item) => item.key));
    for (const [key, node] of existingByKey) {
      if (!desiredKeys.has(key)) {
        node.remove();
        existingByKey.delete(key);
      }
    }

    let cursor = threadWrap.firstElementChild;
    for (const item of desired) {
      const existing = existingByKey.get(item.key);
      if (existing) {
        if (item.kind === "run") {
          const prevRunId = existing.getAttribute("data-agent-run-id");
          if (prevRunId && item.run.runId && prevRunId !== item.run.runId) {
            migrateSeenRunKeys(prevRunId, item.run.runId);
          }
          patchRunBlock(existing, item.run);
        } else if (item.kind === "user") {
          if (msgSigMap.get(existing) !== item.sig) {
            existing.textContent = item.content;
            msgSigMap.set(existing, item.sig);
          }
        } else if (item.kind === "error") {
          if (msgSigMap.get(existing) !== item.sig) {
            const span = existing.querySelector("span");
            if (span) span.textContent = item.error;
            msgSigMap.set(existing, item.sig);
          }
        }
        if (existing !== cursor) {
          threadWrap.insertBefore(existing, cursor);
        } else {
          cursor = cursor.nextElementSibling;
        }
      } else {
        let nextNode;
        if (item.kind === "user") {
          nextNode = el("div", "agent-user-request", item.content);
          nextNode.setAttribute("data-agent-msg-key", item.key);
          msgSigMap.set(nextNode, item.sig);
          markEntrance(nextNode, `user:${activeThread?.id || "new"}:${item.idx}`);
        } else if (item.kind === "run") {
          nextNode = buildRunBlock(item.run);
          nextNode.setAttribute("data-agent-msg-key", item.key);
        } else {
          nextNode = el("div", "agent-error-card");
          nextNode.setAttribute("data-agent-msg-key", item.key);
          msgSigMap.set(nextNode, item.sig);
          nextNode.appendChild(el("span", "", item.error));
        }
        threadWrap.insertBefore(nextNode, cursor);
      }
    }
  }

  function patchInPlace() {
    if (!rootContainer || !rootContainer.isConnected) return false;
    const state = getState();
    const isGuest = !state?.currentUser;
    const personalizationOff = !isGuest && !isPersonalizationEnabled();
    const isZeroState = !activeThread && !loadingThread && !connectorsOpen;
    const hasRunWorkspace = !isGuest && !personalizationOff;

    if (!hasRunWorkspace || connectorsOpen || loadingThread) return false;
    if (!rootContainer.querySelector(".agent-shell")) return false;
    const scroll = rootContainer.querySelector(".agent-scroll");
    if (!(scroll instanceof HTMLElement)) return false;

    const currentlyZero = rootContainer.classList.contains("is-empty");
    const currentlyMessages = rootContainer.classList.contains("has-messages");

    if (isZeroState) {
      if (!currentlyZero || !rootContainer.querySelector(".agent-zero-state")) return false;
      patchTopbar();
      patchZeroState();
      patchComposerPlusCount();
      patchComposerSubmit(null);
      patchSidebar();
      patchActivityPanel();
      return true;
    }

    if (!currentlyMessages) return false;
    const threadWrap = scroll.querySelector(".agent-thread");
    if (!(threadWrap instanceof HTMLElement)) return false;
    if (!rootContainer.querySelector(".agent-ask-composer")) return false;

    const wasNearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 56;

    patchTopbar();
    patchThreadMessages(threadWrap);
    const latestRun = getLatestRunFromThread();
    patchComposerSubmit(latestRun);
    patchComposerPlusCount();
    patchSidebar();
    patchActivityPanel();

    if (wasNearBottom && isRunExecuting(latestRun?.status)) {
      const targetTop = scroll.scrollHeight;
      if (targetTop - scroll.scrollTop - scroll.clientHeight > 2) {
        scroll.scrollTop = targetTop;
      }
    }
    const topbar = rootContainer.querySelector(".agent-topbar");
    if (topbar) {
      topbar.classList.toggle("is-scrolled", scroll.scrollTop > 4);
    }
    return true;
  }

  function patchInPlaceOrRepaint() {
    if (!patchInPlace()) {
      repaint();
    }
  }

  function ensureStreamForRun(runId) {
    if (!runId || !UUID_RE.test(runId) || streamRunId === runId) return;
    stopLiveSync();
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) return;

    streamRunId = runId;
    const controller = new AbortController();
    streamController = controller;

    const startPollingFallback = () => {
      if (isIdentityStale(epoch, expectedUserId) || controller.signal.aborted || pollTimer) return;
      pollTimer = setInterval(async () => {
        if (isIdentityStale(epoch, expectedUserId)) {
          stopLiveSync();
          return;
        }
        try {
          const data = await api(`/api/agent/runs/${encodeURIComponent(runId)}`, { signal: controller.signal });
          if (isIdentityStale(epoch, expectedUserId)) return;
          if (data?.run) {
            upsertRunSnapshot(data.run);
            patchInPlaceOrRepaint();
            if (["completed", "stopped", "failed"].includes(data.run.status)) {
              stopLiveSync();
              void loadThreads();
            }
          }
        } catch {}
      }, 2200);
    };

    (async () => {
      try {
        const response = await fetch(`/api/agent/runs/${encodeURIComponent(runId)}/stream`, {
          method: "GET",
          signal: controller.signal,
          headers: {
            Accept: "text/event-stream",
            "X-Helmer-Language": getLanguage(),
          },
        });
        if (!response.ok || !response.body) {
          startPollingFallback();
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (isIdentityStale(epoch, expectedUserId)) {
            await reader.cancel().catch(() => {});
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";
          for (const frame of frames) {
            const line = frame.split("\n").find((l) => l.startsWith("data:"));
            if (!line) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const payload = JSON.parse(raw);
              if (payload?.run) {
                upsertRunSnapshot(payload.run);
                patchInPlaceOrRepaint();
                if (
                  ["done", "cancelled", "failed", "awaiting_approval"].includes(payload.type) ||
                  payload.run.status === "awaiting_approval"
                ) {
                  stopLiveSync();
                  void loadThreads();
                  return;
                }
              }
            } catch {}
          }
        }
        // Clean SSE EOF: clear stale streamRunId and poll if the run is still executing (e.g. Cloud Tasks retry).
        if (!controller.signal.aborted && !isIdentityStale(epoch, expectedUserId) && streamRunId === runId) {
          streamController = null;
          streamRunId = null;
          const current = getLatestRunFromThread();
          if (current && current.runId === runId && isRunExecuting(current.status)) {
            startPollingFallback();
          }
        }
      } catch (err) {
        if (err?.name !== "AbortError" && !isIdentityStale(epoch, expectedUserId)) {
          startPollingFallback();
        }
      }
    })();
  }

  async function loadThreads() {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      threads = [];
      repaint();
      return [];
    }
    try {
      const data = await api("/api/agent/threads");
      if (isIdentityStale(epoch, expectedUserId)) return [];
      threads = Array.isArray(data?.threads) ? data.threads : [];
      evaluateRecoveryNotice();
      if (!patchInPlace()) {
        const liveGroups = rootContainer?.querySelector(".agent-activity-panel .agent-history-groups");
        if (activityOpen && liveGroups instanceof HTMLElement) {
          renderHistoryRows(liveGroups);
        } else if (!activityOpen) {
          repaint();
        }
      }
      return threads;
    } catch {
      return threads;
    }
  }

  async function syncActiveRuns() {
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) {
      stopLiveSync();
      activeRuns = [];
      emitIndicator();
      return [];
    }
    try {
      const data = await api("/api/agent/runs/active");
      if (isIdentityStale(epoch, expectedUserId)) return [];
      activeRuns = Array.isArray(data?.runs) ? data.runs : [];
      emitIndicator();
      void loadConnectors();
      patchInPlaceOrRepaint();
      return activeRuns;
    } catch {
      return activeRuns;
    }
  }

  async function openThread(threadId) {
    if (!threadId || !UUID_RE.test(threadId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    closeActiveA2UIModals();
    stopLiveSync();
    loadingThread = true;
    connectorsOpen = false;
    expandedConnectorId = null;
    plusMenuOpen = false;
    lastError = null;
    activeThreadId = threadId;
    seenBlocks.clear();
    expandedRuns.clear();
    expandedTools.clear();
    rememberThread(threadId);
    activityOpen = false;
    repaint();

    try {
      const data = await api(`/api/agent/threads/${encodeURIComponent(threadId)}`);
      if (isIdentityStale(epoch, expectedUserId)) return;
      loadingThread = false;
      if (data?.thread) {
        activeThread = data.thread;
        const latest = getLatestRunFromThread();
        if (latest && isRunExecuting(latest.status)) {
          ensureStreamForRun(latest.runId);
        }
      }
      repaint();
    } catch {
      if (isIdentityStale(epoch, expectedUserId)) return;
      loadingThread = false;
      lastError = t("agent.errors.loadFailed");
      repaint();
    }
  }

  function startNewThread() {
    closeActiveA2UIModals();
    stopLiveSync();
    activeThreadId = null;
    activeThread = null;
    connectorsOpen = false;
    expandedConnectorId = null;
    plusMenuOpen = false;
    draft = "";
    lastError = null;
    expandedRuns.clear();
    expandedTools.clear();
    seenBlocks.clear();
    ambientIntroStartedAt = 0;
    rememberThread(null);
    if (!isDesktop()) activityOpen = false;
    evaluateRecoveryNotice();
    repaint();
  }

  function startNewThreadAnimated() {
    if ((!activeThread && !connectorsOpen) || prefersReducedMotion() || !rootContainer) {
      startNewThread();
      return;
    }
    setPlusMenuOpen(false);
    setActivityOpen(false);
    const exitingNodes = rootContainer.querySelectorAll(".agent-thread, .agent-connectors-view, .agent-composer-dock");
    if (!exitingNodes.length) {
      animateZeroEnter = true;
      startNewThread();
      return;
    }
    exitingNodes.forEach((node) => node.classList.add("is-exiting"));
    cancelViewTransitionTimer();
    viewTransitionTimer = setTimeout(() => {
      viewTransitionTimer = null;
      animateZeroEnter = true;
      startNewThread();
    }, 175);
  }

  async function triggerInlineGoogleDrivePicker(run) {
    if (!run || inlineActionBusyRunId) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    inlineActionBusyRunId = run.runId;
    inlineActionErrorByRun.delete(run.runId);
    repaint();
    let pickerOpened = false;
    try {
      const tokenPayload = await api("/api/connectors/google-drive/picker-token");
      if (isIdentityStale(epoch, expectedUserId)) return;
      const ephemeralAccessToken = typeof tokenPayload?.accessToken === "string" ? tokenPayload.accessToken : "";
      const developerKey = typeof tokenPayload?.developerKey === "string" ? tokenPayload.developerKey : "";
      const appId = typeof tokenPayload?.appId === "string" ? tokenPayload.appId : "";
      if (!ephemeralAccessToken || !developerKey) {
        throw new Error("Picker token payload incomplete");
      }

      const pickerApi = await loadGooglePickerApi();
      if (isIdentityStale(epoch, expectedUserId)) return;

      const view = new pickerApi.DocsView(pickerApi.ViewId.DOCS);
      view.setMimeTypes(GOOGLE_DRIVE_ALLOWED_PICKER_MIMES);
      if (typeof view.setIncludeFolders === "function") view.setIncludeFolders(false);
      if (typeof view.setSelectFolderEnabled === "function") view.setSelectFolderEnabled(false);

      const builder = new pickerApi.PickerBuilder()
        .addView(view)
        .enableFeature(pickerApi.Feature.MULTISELECT_ENABLED)
        .setOAuthToken(ephemeralAccessToken)
        .setDeveloperKey(developerKey)
        .setOrigin(`${window.location.protocol}//${window.location.host}`)
        .setLocale(getLanguage() || "en")
        .setCallback(async (data) => {
          if (isIdentityStale(epoch, expectedUserId)) return;
          if (!data || data.action === pickerApi.Action.CANCEL) {
            if (inlineActionBusyRunId === run.runId) {
              inlineActionBusyRunId = null;
              patchInPlaceOrRepaint();
            }
            return;
          }
          if (data.action !== pickerApi.Action.PICKED) return;
          const docs = Array.isArray(data.docs) ? data.docs : [];
          const pickedFiles = docs
            .map((doc) => ({
              fileId: typeof doc?.id === "string" ? doc.id.trim() : "",
              name: typeof doc?.name === "string" ? doc.name.trim().slice(0, 255) : "",
              mimeType: typeof doc?.mimeType === "string" ? doc.mimeType.trim() : "",
            }))
            .filter((f) => f.fileId && f.name && f.mimeType);
          if (!pickedFiles.length) {
            if (inlineActionBusyRunId === run.runId) {
              inlineActionBusyRunId = null;
              patchInPlaceOrRepaint();
            }
            return;
          }
          try {
            const res = await api("/api/connectors/google-drive/files", {
              method: "POST",
              body: JSON.stringify({ files: pickedFiles }),
            });
            if (isIdentityStale(epoch, expectedUserId)) return;
            const added = Array.isArray(res?.added) && res.added.length > 0 ? res.added : pickedFiles;
            if (Array.isArray(res?.files)) {
              googleDriveFiles = res.files;
            }
            const nextAction = {
              ...(run.connectorAction || { connector: "google-drive", kind: "select_files" }),
              status: "selected",
              selectedLabels: added.map((f) => f.name).filter(Boolean),
            };
            upsertRunSnapshot({ ...run, connectorAction: nextAction });
            patchInPlaceOrRepaint();

            const connectorsList = Array.isArray(run.requestedConnectors) && run.requestedConnectors.length > 0
              ? run.requestedConnectors
              : ["google-drive"];
            await submitPrompt(run.prompt, {
              connectorsOverride: connectorsList,
              continuationOfRunId: UUID_RE.test(run.runId) ? run.runId : null,
              connectorContext: { driveFileIds: added.map((f) => f.fileId) },
              skipUserBubble: true,
            });
          } catch (uploadErr) {
            if (!isIdentityStale(epoch, expectedUserId)) {
              const msg = driveFileErrorMessage(uploadErr);
              inlineActionErrorByRun.set(run.runId, msg);
              showToast(msg, "error");
              patchInPlaceOrRepaint();
            }
          } finally {
            if (!isIdentityStale(epoch, expectedUserId) && inlineActionBusyRunId === run.runId) {
              inlineActionBusyRunId = null;
              patchInPlaceOrRepaint();
            }
          }
        });

      if (appId && typeof builder.setAppId === "function") {
        builder.setAppId(appId);
      }
      const picker = builder.build();
      picker.setVisible(true);
      pickerOpened = true;
    } catch (err) {
      if (!isIdentityStale(epoch, expectedUserId)) {
        if (err?.code === "GOOGLE_DRIVE_NEEDS_REAUTH") {
          googleDriveStatus = { ...googleDriveStatus, status: "needs_reauth", connected: false };
          upsertRunSnapshot({
            ...run,
            connectorAction: {
              connector: "google-drive",
              kind: "reconnect",
              status: "pending",
              selectedLabels: [],
            },
          });
        } else {
          inlineActionErrorByRun.set(run.runId, t("agent.connectors.googleDrivePickerError"));
          showToast(t("agent.connectors.googleDrivePickerError"), "error");
        }
      }
    } finally {
      if (!pickerOpened) {
        inlineActionBusyRunId = null;
        patchInPlaceOrRepaint();
      }
    }
  }

  async function selectInlineGoogleDriveFile(run, file) {
    if (!run || !file?.fileId || inlineActionBusyRunId) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    inlineActionBusyRunId = run.runId;
    inlineActionErrorByRun.delete(run.runId);
    const label = String(file.name || file.fileId).trim().slice(0, 180);
    upsertRunSnapshot({
      ...run,
      connectorAction: {
        ...(run.connectorAction || { connector: "google-drive", kind: "choose_files" }),
        status: "selected",
        selectedLabels: [label],
      },
    });
    patchInPlaceOrRepaint();
    try {
      const connectorsList = Array.isArray(run.requestedConnectors) && run.requestedConnectors.length > 0
        ? run.requestedConnectors
        : ["google-drive"];
      await submitPrompt(run.prompt, {
        connectorsOverride: connectorsList,
        continuationOfRunId: UUID_RE.test(run.runId) ? run.runId : null,
        connectorContext: { driveFileIds: [file.fileId] },
        skipUserBubble: true,
      });
    } finally {
      if (!isIdentityStale(epoch, expectedUserId)) {
        inlineActionBusyRunId = null;
        patchInPlaceOrRepaint();
      }
    }
  }

  async function selectInlineGithubRepo(run, repo) {
    if (!run || !repo?.owner || !repo?.name || inlineActionBusyRunId) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId || !isPersonalizationEnabled()) return;

    inlineActionBusyRunId = run.runId;
    inlineActionErrorByRun.delete(run.runId);
    const label = repo.fullName || `${repo.owner}/${repo.name}`;
    upsertRunSnapshot({
      ...run,
      connectorAction: {
        ...(run.connectorAction || { connector: "github", kind: "select_repo" }),
        status: "selected",
        selectedLabels: [label],
      },
    });
    patchInPlaceOrRepaint();
    try {
      const connectorsList = Array.isArray(run.requestedConnectors) && run.requestedConnectors.length > 0
        ? run.requestedConnectors
        : ["github"];
      await submitPrompt(run.prompt, {
        connectorsOverride: connectorsList,
        continuationOfRunId: UUID_RE.test(run.runId) ? run.runId : null,
        connectorContext: { githubRepo: { owner: repo.owner, name: repo.name } },
        skipUserBubble: true,
      });
    } finally {
      if (!isIdentityStale(epoch, expectedUserId)) {
        inlineActionBusyRunId = null;
        patchInPlaceOrRepaint();
      }
    }
  }

  function appendInlineConnectRun(prompt, requestedConnectors, connectorId, kind, { prevThread, prevThreadId, existingMsgs, nowIso }) {
    const localRunId = `inline-${crypto.randomUUID()}`;
    const localThreadId = prevThreadId || `inline-thread-${crypto.randomUUID()}`;
    const localRun = {
      runId: localRunId,
      threadId: localThreadId,
      status: "completed",
      prompt,
      requestedConnectors,
      usedConnectors: [],
      steps: [],
      approvals: [],
      artifacts: [],
      summary: "",
      connectorAction: {
        connector: connectorId,
        kind,
        status: "pending",
        selectedLabels: [],
      },
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };
    activeThreadId = localThreadId;
    activeThread = {
      id: localThreadId,
      title: prevThread?.title || cleanSingleLine(prompt),
      status: "completed",
      activeRunId: null,
      pendingApprovalCount: prevThread?.pendingApprovalCount || 0,
      messages: [
        ...existingMsgs,
        { role: "user", content: prompt, createdAt: nowIso },
        { role: "assistant", type: "agent_run", agentRunId: localRunId, content: "", agentRun: localRun },
      ],
    };
    submitting = false;
    patchInPlaceOrRepaint();
  }

  async function submitPrompt(rawText = draft, options = {}) {
    const {
      connectorsOverride = null,
      continuationOfRunId = null,
      acceptedCodingHandoffRunId = null,
      connectorContext = null,
      skipUserBubble = false,
    } = options || {};
    const prompt = String(rawText || "").trim();
    if (!prompt || submitting) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) {
      openAuthModal();
      return;
    }
    if (!isPersonalizationEnabled()) {
      repaint();
      return;
    }

    const prevThreadId = activeThreadId;
    const prevThread = activeThread;
    const wasZero = !prevThreadId;
    const existingMsgs = prevThread?.id === prevThreadId && Array.isArray(prevThread.messages)
      ? [...prevThread.messages]
      : [];
    const nowIso = new Date().toISOString();

    const requestedExternal = Array.isArray(connectorsOverride)
      ? [...new Set(connectorsOverride.filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id)))]
      : [...selectedConnectors].filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id));

    const prevSelectedConnectors = [...selectedConnectors];
    if (!Array.isArray(connectorsOverride)) {
      selectedConnectors.clear();
    }
    closeMentionMenu();

    // Ensure connector statuses are loaded in parallel before deciding inline Connect card vs run start.
    const statusLoads = [];
    if (requestedExternal.includes("github") && githubStatusLoadedForUser !== expectedUserId) {
      statusLoads.push(loadGithubStatus());
    }
    if (requestedExternal.includes("google-drive") && googleDriveStatusLoadedForUser !== expectedUserId) {
      statusLoads.push(loadGoogleDriveStatus());
    }
    if (requestedExternal.includes("gmail") && gmailStatusLoadedForUser !== expectedUserId) {
      statusLoads.push(loadGmailStatus());
    }
    if (requestedExternal.includes("notion") && notionStatusLoadedForUser !== expectedUserId) {
      statusLoads.push(loadNotionStatus());
    }
    if (statusLoads.length > 0) {
      await Promise.allSettled(statusLoads);
      if (isIdentityStale(epoch, expectedUserId)) return;
    }

    if (requestedExternal.includes("google-drive") && googleDriveStatus.status !== "connected") {
      draft = "";
      connectorsOpen = false;
      expandedConnectorId = null;
      plusMenuOpen = false;
      activityOpen = false;
      loadingThread = false;
      lastError = null;
      appendInlineConnectRun(
        prompt,
        requestedExternal,
        "google-drive",
        googleDriveStatus.status === "needs_reauth" ? "reconnect" : "connect",
        { prevThread, prevThreadId, existingMsgs, nowIso }
      );
      return;
    }
    if (requestedExternal.includes("gmail") && gmailStatus.status !== "connected") {
      draft = "";
      connectorsOpen = false;
      expandedConnectorId = null;
      plusMenuOpen = false;
      activityOpen = false;
      loadingThread = false;
      lastError = null;
      appendInlineConnectRun(
        prompt,
        requestedExternal,
        "gmail",
        gmailStatus.status === "needs_reauth" ? "reconnect" : "connect",
        { prevThread, prevThreadId, existingMsgs, nowIso }
      );
      return;
    }
    if (requestedExternal.includes("notion") && notionStatus.status !== "connected") {
      draft = "";
      connectorsOpen = false;
      expandedConnectorId = null;
      plusMenuOpen = false;
      activityOpen = false;
      loadingThread = false;
      lastError = null;
      appendInlineConnectRun(
        prompt,
        requestedExternal,
        "notion",
        notionStatus.status === "needs_reauth" ? "reconnect" : "connect",
        { prevThread, prevThreadId, existingMsgs, nowIso }
      );
      return;
    }
    if (requestedExternal.includes("github") && !githubStatus.connected) {
      draft = "";
      connectorsOpen = false;
      expandedConnectorId = null;
      plusMenuOpen = false;
      activityOpen = false;
      loadingThread = false;
      lastError = null;
      appendInlineConnectRun(
        prompt,
        requestedExternal,
        "github",
        githubStatus.status === "needs_reauth" ? "reconnect" : "connect",
        { prevThread, prevThreadId, existingMsgs, nowIso }
      );
      return;
    }

    const optimisticRunId = `optimistic-${crypto.randomUUID()}`;
    const optimisticThreadId = prevThreadId || `optimistic-thread-${crypto.randomUUID()}`;
    const optimisticRun = {
      runId: optimisticRunId,
      threadId: optimisticThreadId,
      status: "working",
      statusHintKey: requestedExternal.includes("google-drive")
        ? "agent.statusHints.readingGoogleDrive"
        : (requestedExternal.includes("github")
          ? "agent.statusHints.readingGithub"
          : (requestedExternal.includes("notion") ? "agent.statusHints.readingNotion" : "agent.statusHints.responding")),
      workingNote: "",
      steps: [],
      approvals: [],
      artifacts: [],
      requestedConnectors: requestedExternal,
      usedConnectors: [],
      connectorAction: null,
      summary: "",
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };

    submitting = true;
    lastError = null;
    cancelRecoveryCloseTimer();
    recoveryNotice = null;
    if (!skipUserBubble) draft = "";
    connectorsOpen = false;
    expandedConnectorId = null;
    plusMenuOpen = false;
    activityOpen = false;
    loadingThread = false;
    if (wasZero) {
      seenBlocks.clear();
    }
    activeThreadId = optimisticThreadId;
    activeThread = {
      id: optimisticThreadId,
      title: prevThread?.title || cleanSingleLine(prompt),
      status: "working",
      activeRunId: optimisticRunId,
      pendingApprovalCount: prevThread?.pendingApprovalCount || 0,
      messages: [
        ...existingMsgs,
        ...(skipUserBubble ? [] : [{ role: "user", content: prompt, createdAt: nowIso }]),
        { role: "assistant", type: "agent_run", agentRunId: optimisticRunId, content: "", agentRun: optimisticRun },
      ],
    };
    patchInPlaceOrRepaint();

    try {
      const idempotencyKey = window.helmerSecurity?.idempotencyKey?.() || crypto.randomUUID().replaceAll("-", "");
      const payload = {
        prompt,
        mode: "auto",
        language: getLanguage(),
        ...(prevThreadId && UUID_RE.test(prevThreadId) ? { threadId: prevThreadId } : {}),
        ...(requestedExternal.length > 0 ? { connectors: requestedExternal } : {}),
        ...(continuationOfRunId && UUID_RE.test(continuationOfRunId) ? { continuationOfRunId } : {}),
        ...(acceptedCodingHandoffRunId && UUID_RE.test(acceptedCodingHandoffRunId) ? { acceptedCodingHandoffRunId } : {}),
        ...(connectorContext ? { connectorContext } : {}),
      };
      const res = await api("/api/agent/runs", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      });
      if (isIdentityStale(epoch, expectedUserId)) return;

      const threadId = res?.threadId || res?.run?.threadId || prevThreadId;
      const run = res?.run;
      activeThreadId = threadId;
      rememberThread(threadId);
      activeThread = {
        id: threadId,
        title: prevThread?.title || cleanSingleLine(prompt),
        status: run?.status || "working",
        activeRunId: run?.runId || null,
        pendingApprovalCount: 0,
        messages: [
          ...existingMsgs,
          ...(skipUserBubble ? [] : [{ role: "user", content: prompt, createdAt: nowIso }]),
          ...(run ? [{ role: "assistant", type: "agent_run", agentRunId: run.runId, content: "", agentRun: run }] : []),
        ],
      };
      submitting = false;
      if (run) {
        migrateSeenRunKeys(optimisticRunId, run.runId);
        upsertRunSnapshot(run);
        if (isRunExecuting(run.status)) {
          ensureStreamForRun(run.runId);
        }
      }
      patchInPlaceOrRepaint();
      void loadThreads();
    } catch (err) {
      if (isIdentityStale(epoch, expectedUserId)) return;
      const code = typeof err?.code === "string" ? err.code : "";
      if (code === "GOOGLE_DRIVE_NOT_CONNECTED" || code === "GOOGLE_DRIVE_NEEDS_REAUTH") {
        const isReauth = code === "GOOGLE_DRIVE_NEEDS_REAUTH";
        googleDriveStatus = { ...googleDriveStatus, status: isReauth ? "needs_reauth" : "disconnected", connected: false };
        appendInlineConnectRun(
          prompt,
          requestedExternal,
          "google-drive",
          isReauth ? "reconnect" : "connect",
          { prevThread, prevThreadId, existingMsgs, nowIso }
        );
        return;
      }
      if (code === "GITHUB_NOT_CONNECTED" || code === "GITHUB_INSTALLATION_REVOKED") {
        const isReauth = code === "GITHUB_INSTALLATION_REVOKED";
        githubStatus = { ...githubStatus, status: isReauth ? "needs_reauth" : "disconnected", connected: false, accountLogin: isReauth ? githubStatus.accountLogin : null };
        appendInlineConnectRun(
          prompt,
          requestedExternal,
          "github",
          isReauth ? "reconnect" : "connect",
          { prevThread, prevThreadId, existingMsgs, nowIso }
        );
        return;
      }
      if (code === "GMAIL_NOT_CONNECTED" || code === "GMAIL_NEEDS_REAUTH") {
        const isReauth = code === "GMAIL_NEEDS_REAUTH";
        gmailStatus = { ...gmailStatus, status: isReauth ? "needs_reauth" : "disconnected", connected: false, accountEmail: isReauth ? gmailStatus.accountEmail : null };
        appendInlineConnectRun(
          prompt,
          requestedExternal,
          "gmail",
          isReauth ? "reconnect" : "connect",
          { prevThread, prevThreadId, existingMsgs, nowIso }
        );
        return;
      }
      if (code === "NOTION_NOT_CONNECTED" || code === "NOTION_NEEDS_REAUTH") {
        const isReauth = code === "NOTION_NEEDS_REAUTH";
        notionStatus = { ...notionStatus, status: isReauth ? "needs_reauth" : "disconnected", connected: false, workspaceName: isReauth ? notionStatus.workspaceName : null, accountEmail: isReauth ? notionStatus.accountEmail : null };
        appendInlineConnectRun(
          prompt,
          requestedExternal,
          "notion",
          isReauth ? "reconnect" : "connect",
          { prevThread, prevThreadId, existingMsgs, nowIso }
        );
        return;
      }
      submitting = false;
      activeThreadId = prevThreadId;
      activeThread = prevThread;
      if (!skipUserBubble) draft = prompt;
      if (!Array.isArray(connectorsOverride)) {
        for (const id of prevSelectedConnectors) selectedConnectors.add(id);
      }
      lastError = t("agent.errors.runFailed");
      patchInPlaceOrRepaint();
    }
  }

  async function cancelActiveRun(runId) {
    if (!runId || !UUID_RE.test(runId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) return;

    try {
      const res = await api(`/api/agent/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      if (res?.run) upsertRunSnapshot(res.run);
      stopLiveSync();
      patchInPlaceOrRepaint();
      void loadThreads();
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.errors.runFailed"), "error");
      }
    }
  }

  async function decideApproval(run, action, decision) {
    if (!run?.runId || !action?.actionId || !action?.approvalToken) return;
    if (decidingActions.has(action.actionId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) return;

    decidingActions.add(action.actionId);
    patchInPlaceOrRepaint();

    try {
      const idempotencyKey = window.helmerSecurity?.idempotencyKey?.() || crypto.randomUUID().replaceAll("-", "");
      const note = String(approvalNotes.get(action.actionId) || "").trim();
      const endpoint = `/api/agent/runs/${encodeURIComponent(run.runId)}/approvals/${encodeURIComponent(action.actionId)}/${decision}`;
      const isExternal = action.kind === "external_tool";
      const bodyPayload = {
        approvalToken: action.approvalToken,
        ...(isExternal ? {
          toolName: action.toolName,
          connector: action.connector,
          ...(action.paramsHash ? { paramsHash: action.paramsHash } : {}),
        } : {}),
        ...(note ? { note } : {}),
      };
      const res = await api(endpoint, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(bodyPayload),
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      approvalNotes.delete(action.actionId);
      if (res?.run) {
        upsertRunSnapshot(res.run);
        if (isRunExecuting(res.run.status)) {
          ensureStreamForRun(res.run.runId);
        }
      }
      if (!isExternal) {
        showToast(
          t(decision === "approve" ? "agent.approvals.approvedToast" : "agent.approvals.rejectedToast"),
          decision === "approve" ? "success" : "neutral"
        );
        if (decision === "approve") {
          onMutationCommitted({ toolName: action.toolName });
        }
      }
      void loadThreads();
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.errors.approvalFailed"), "error");
      }
    } finally {
      decidingActions.delete(action.actionId);
      patchInPlaceOrRepaint();
    }
  }

  async function decideApprovalBatch(run, group, mode) {
    const pendingActions = (group?.actions || []).filter((a) => String(a?.status || "pending") === "pending");
    if (!run?.runId || !run?.threadId || pendingActions.length === 0) return;
    if (pendingActions.some((a) => !a?.actionId || !a?.approvalToken || decidingActions.has(a.actionId))) return;

    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) return;

    const selectedSet = mode === "reject_all" ? new Set() : getBatchSelection(run, group);
    if (mode !== "reject_all" && selectedSet.size === 0) return;

    for (const a of pendingActions) decidingActions.add(a.actionId);
    patchInPlaceOrRepaint();

    try {
      const idempotencyKey = window.helmerSecurity?.idempotencyKey?.() || crypto.randomUUID().replaceAll("-", "");
      const decisions = pendingActions.map((a) => ({
        actionId: a.actionId,
        approvalToken: a.approvalToken,
        decision: selectedSet.has(a.actionId) ? "approve" : "reject",
        threadId: run.threadId,
        toolName: a.toolName,
        connector: a.connector,
        paramsHash: a.paramsHash,
      }));
      const endpoint = `/api/agent/runs/${encodeURIComponent(run.runId)}/approvals/batch`;
      const res = await api(endpoint, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          threadId: run.threadId,
          decisions,
        }),
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      clearBatchSelection(run.runId, group.groupKey);
      if (res?.run) {
        upsertRunSnapshot(res.run);
        if (isRunExecuting(res.run.status)) {
          ensureStreamForRun(res.run.runId);
        }
      }
      void loadThreads();
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.errors.approvalFailed"), "error");
      }
    } finally {
      for (const a of pendingActions) decidingActions.delete(a.actionId);
      patchInPlaceOrRepaint();
    }
  }

  async function deleteThread(threadId, event) {
    event?.stopPropagation();
    if (!threadId || !UUID_RE.test(threadId)) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) return;

    try {
      await api(`/api/agent/threads/${encodeURIComponent(threadId)}`, {
        method: "DELETE",
        body: "{}",
      });
      if (isIdentityStale(epoch, expectedUserId)) return;
      threads = threads.filter((item) => item.id !== threadId);
      if (activeThreadId === threadId) {
        stopLiveSync();
        activeThreadId = null;
        activeThread = null;
        rememberThread(null);
      }
      showToast(t("agent.activity.deletedToast"), "neutral");
      void syncActiveRuns();
      patchInPlaceOrRepaint();
    } catch {
      if (!isIdentityStale(epoch, expectedUserId)) {
        showToast(t("agent.errors.loadFailed"), "error");
      }
    }
  }

  function clearUserState() {
    closeActiveA2UIModals();
    stopLiveSync();
    threads = [];
    activeThreadId = null;
    activeThread = null;
    activeRuns = [];
    searchQuery = "";
    draft = "";
    submitting = false;
    loadingThread = false;
    lastError = null;
    expandedRuns.clear();
    expandedTools.clear();
    seenBlocks.clear();
    decidingActions.clear();
    savingConnectors.clear();
    notifiedDirectSteps.clear();
    approvalNotes.clear();
    clearAllStoredBatchSelections();
    runFeedback.clear();
    codingHandoffStates.clear();
    activityOpen = false;
    connectorsOpen = false;
    expandedConnectorId = null;
    plusMenuOpen = false;
    connectors = defaultConnectors();
    connectorsLoadedForUser = null;
    githubStatus = defaultGithubStatus();
    githubStatusLoadedForUser = null;
    githubBusy = false;
    githubConnecting = false;
    googleDriveStatus = defaultGoogleDriveStatus();
    googleDriveStatusLoadedForUser = null;
    googleDriveBusy = false;
    googleDriveConnecting = false;
    googleDriveFiles = [];
    googleDriveFilesLoading = false;
    googleDriveModalOpen = false;
    googleDrivePickerBusy = false;
    googleDriveRemovingFileIds.clear();
    gmailStatus = defaultGmailStatus();
    gmailStatusLoadedForUser = null;
    gmailBusy = false;
    gmailConnecting = false;
    notionStatus = defaultNotionStatus();
    notionStatusLoadedForUser = null;
    notionBusy = false;
    notionConnecting = false;
    selectedConnectors.clear();
    inlineRepoFilterByRun.clear();
    inlineActionBusyRunId = null;
    inlineActionErrorByRun.clear();
    mentionMenuOpen = false;
    mentionQuery = "";
    mentionStartIndex = -1;
    mentionActiveIndex = 0;
    openConnectedAppRunId = null;
    animateDockEnter = false;
    animateZeroEnter = false;
    animateConnectorsEnter = false;
    connectorsEnterStartedAt = 0;
    connectorControlChange = null;
    ambientIntroStartedAt = 0;
    cancelViewTransitionTimer();
    cancelRecoveryCloseTimer();
    recoveryNotice = null;
    recoveryRetrying = false;
    recoveryAnimatedRunId = null;
    const ownerToClear = lastKnownOwnerId;
    lastKnownOwnerId = null;
    recoverySeenFallbackByOwner.clear();
    try {
      if (typeof localStorage !== "undefined") {
        const keysToRemove = [];
        if (typeof localStorage.length === "number" && typeof localStorage.key === "function") {
          for (let i = 0; i < localStorage.length; i += 1) {
            const k = localStorage.key(i);
            if (typeof k === "string" && k.startsWith(RECOVERY_SEEN_KEY_PREFIX)) {
              keysToRemove.push(k);
            }
          }
        }
        for (const k of keysToRemove) {
          localStorage.removeItem(k);
        }
        if (ownerToClear) {
          const explicitKey = recoveryStorageKey(ownerToClear);
          if (explicitKey) localStorage.removeItem(explicitKey);
        }
      }
    } catch {}
    try { sessionStorage.removeItem(SESSION_THREAD_KEY); } catch {}
    try { sessionStorage.removeItem(SESSION_PENDING_CONNECTOR_KEY); } catch {}
    emitIndicator();
  }

  function buildStatusPill(status) {
    const safeStatus = ["idle", "queued", "retry_pending", "working", "awaiting_approval", "completed", "stopped", "failed"].includes(status) ? status : "idle";
    const pill = el("span", `agent-status-pill is-${safeStatus}`);
    pill.append(el("span", "agent-status-dot"), el("span", "", t(`agent.status.${safeStatus}`)));
    return pill;
  }

  function createAskStopSvg() {
    return createSvgIcon([{ tag: "rect", x: 6, y: 6, width: 12, height: 12, rx: 2 }], 14, "0 0 24 24", 0);
  }

  function buildComposer({ isZeroState = false, activeRun = null } = {}) {
    const form = /** @type {HTMLFormElement} */ (el("form", "ask-composer agent-ask-composer"));
    form.setAttribute("novalidate", "");

    // Left + button (matches Ask .ask-composer-leading / .ask-context-trigger)
    const composerLeading = el("div", "ask-composer-leading agent-plus-wrap");
    const plusBtn = /** @type {HTMLButtonElement} */ (el("button", "ask-context-trigger agent-plus-btn"));
    plusBtn.type = "button";
    plusBtn.setAttribute("aria-haspopup", "menu");
    plusBtn.setAttribute("aria-expanded", String(plusMenuOpen));
    plusBtn.setAttribute("aria-label", t("agent.plusMenuLabel"));
    plusBtn.title = t("agent.plusMenuLabel");
    plusBtn.appendChild(createSvgIcon([{ d: "M12 5v14M5 12h14" }], 18, "0 0 24 24", 2));
    plusBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      setPlusMenuOpen(!plusMenuOpen);
    });

    const plusPopover = el("div", `agent-plus-popover${plusMenuOpen ? " is-open" : ""}`);
    plusPopover.setAttribute("role", "menu");
    plusPopover.setAttribute("aria-hidden", String(!plusMenuOpen));
    if ("inert" in plusPopover) plusPopover.inert = !plusMenuOpen;

    const activeCount = CONNECTOR_IDS.filter((id) => connectors[id]?.enabled).length;
    const connectorsItem = /** @type {HTMLButtonElement} */ (el("button", "agent-plus-item"));
    connectorsItem.type = "button";
    connectorsItem.setAttribute("role", "menuitem");
    const connIcon = el("span", "agent-plus-item-icon");
    connIcon.appendChild(createSvgIcon([
      { d: "M12 22v-5" },
      { d: "M9 8V2M15 8V2" },
      { d: "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" },
    ], 15));
    const connLabel = el("span", "agent-plus-item-label", t("agent.connectors.openButton"));
    const connCount = el("span", "agent-plus-item-count", t("agent.connectors.activeCount", { active: activeCount, total: CONNECTOR_IDS.length }));
    connectorsItem.append(connIcon, connLabel, connCount);
    connectorsItem.addEventListener("click", () => openConnectors());
    plusPopover.appendChild(connectorsItem);
    composerLeading.append(plusBtn, plusPopover);

    const composerBody = el("div", "ask-composer-body");
    const connectorsStrip = el("div", "agent-composer-connectors");
    renderComposerConnectorsInPlace(connectorsStrip);

    const mentionMenu = el("div", "agent-mention-menu");
    mentionMenu.setAttribute("role", "listbox");
    mentionMenu.setAttribute("aria-label", t("agent.connectors.mentionMenuLabel"));
    mentionMenu.setAttribute("aria-hidden", "true");
    if ("inert" in mentionMenu) mentionMenu.inert = true;

    const placeholderKey = isMobileViewport()
      ? (isZeroState ? "agent.mobilePlaceholder" : "agent.mobileFollowUpPlaceholder")
      : (isZeroState ? "agent.placeholder" : "agent.followUpPlaceholder");
    const label = /** @type {HTMLLabelElement} */ (el("label", "sr-only", t(placeholderKey)));
    const inputId = isZeroState ? "agentInputZero" : "agentInputActive";
    label.htmlFor = inputId;

    const inputWrap = el("div", "ask-input-wrap");
    inputWrap.classList.toggle("has-value", Boolean(draft));

    const textarea = /** @type {HTMLTextAreaElement} */ (el("textarea", "ask-input"));
    textarea.id = inputId;
    textarea.name = "message";
    textarea.rows = 1;
    textarea.maxLength = 8000;
    textarea.setAttribute("data-agent-focus", "composer");
    textarea.placeholder = t(placeholderKey);
    textarea.setAttribute("aria-label", textarea.placeholder);
    textarea.value = draft;

    const autoResize = () => {
      if (!textarea.value) {
        textarea.style.height = "";
        return;
      }
      const mobile = isMobileViewport();
      const minH = mobile ? 40 : 38;
      const maxH = mobile ? 144 : 160;
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(maxH, Math.max(minH, textarea.scrollHeight))}px`;
    };
    if (draft) {
      queueMicrotask(autoResize);
    }

    const composerActions = el("div", "ask-composer-actions");

    // Locked Auto selector — matches Ask's .ask-model-selector-trigger 1:1 (no dropdown, no effort slider).
    const autoTrigger = el("div", "ask-model-selector-trigger agent-auto-pill");
    autoTrigger.setAttribute("tabindex", "0");
    autoTrigger.setAttribute("role", "note");
    autoTrigger.setAttribute("aria-label", `${t("agent.autoLabel")} — ${t("agent.autoTooltip")}`);
    autoTrigger.append(
      el("span", "ask-model-name", t("agent.autoLabel")),
      el("span", "agent-auto-tooltip", t("agent.autoTooltip"))
    );

    const submit = /** @type {HTMLButtonElement} */ (el("button", "ask-submit"));
    applyComposerSubmitState(submit, activeRun);
    submit.addEventListener("click", () => {
      const st = composerSubmitStateMap.get(submit);
      if (st?.mode === "stop" && st.canCancel && st.runId) {
        void cancelActiveRun(st.runId);
      }
    });

    textarea.addEventListener("input", () => {
      draft = textarea.value;
      const isTyping = draft.trim().length > 0;
      inputWrap.classList.toggle("has-value", Boolean(draft));
      if (!isComposerWorking()) {
        submit.disabled = submitting || !isTyping;
        const st = composerSubmitStateMap.get(submit);
        if (st && st.mode === "send") {
          composerSubmitStateMap.set(submit, { ...st, disabled: submit.disabled });
        }
      }
      const zeroEl = rootContainer?.querySelector(".agent-zero-state");
      if (zeroEl instanceof HTMLElement) {
        zeroEl.classList.toggle("is-typing", isTyping);
        const cardsWrap = zeroEl.querySelector(".agent-zero-cards-wrap");
        if (cardsWrap instanceof HTMLElement) {
          cardsWrap.setAttribute("aria-hidden", String(isTyping));
          if ("inert" in cardsWrap) cardsWrap.inert = isTyping;
        }
      }
      autoResize();
      syncMentionFromTextarea(textarea, mentionMenu);
    });

    textarea.addEventListener("click", () => {
      syncMentionFromTextarea(textarea, mentionMenu);
    });

    textarea.addEventListener("keyup", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        syncMentionFromTextarea(textarea, mentionMenu);
      }
    });

    textarea.addEventListener("keydown", (event) => {
      if (mentionMenuOpen) {
        const items = getFilteredMentionItems(mentionQuery);
        const selectableIndices = items
          .map((item, idx) => (item.active ? idx : -1))
          .filter((idx) => idx >= 0);

        if (event.key === "Escape") {
          event.preventDefault();
          closeMentionMenu();
          return;
        }
        if (event.key === "ArrowDown") {
          event.preventDefault();
          if (selectableIndices.length > 0) {
            const pos = selectableIndices.indexOf(mentionActiveIndex);
            mentionActiveIndex = selectableIndices[(pos + 1) % selectableIndices.length];
            renderMentionMenuInPlace(mentionMenu, textarea);
          }
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          if (selectableIndices.length > 0) {
            const pos = selectableIndices.indexOf(mentionActiveIndex);
            mentionActiveIndex = selectableIndices[(pos - 1 + selectableIndices.length) % selectableIndices.length];
            renderMentionMenuInPlace(mentionMenu, textarea);
          }
          return;
        }
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          const chosen = items[mentionActiveIndex];
          if (chosen && chosen.active) {
            selectMentionItem(chosen, textarea);
          } else {
            closeMentionMenu();
          }
          return;
        }
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!submitting && textarea.value.trim()) {
          void submitPrompt(textarea.value);
        }
      }
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!isComposerWorking() && !submitting && textarea.value.trim()) {
        void submitPrompt(textarea.value);
      }
    });

    inputWrap.appendChild(textarea);
    composerBody.append(connectorsStrip, label, inputWrap);
    composerActions.append(autoTrigger, submit);
    form.append(mentionMenu, composerLeading, composerBody, composerActions);
    return form;
  }

  function isConnectorPanelDocked() {
    return typeof window === "undefined" || typeof window.matchMedia !== "function"
      || window.matchMedia(CONNECTOR_DOCKED_QUERY).matches;
  }

  /** Normalised view model for one third-party connector. */
  function describeExternalConnector(id) {
    const connectedText = t("agent.connectors.connected");
    if (id === "github") {
      const isConnected = Boolean(githubStatus.status === "connected" || githubStatus.connected);
      return {
        i18nKey: "github",
        brand: "github",
        isConnected,
        needsReauth: githubStatus.status === "needs_reauth",
        identity: githubStatus.accountLogin ? `@${githubStatus.accountLogin}` : "",
        busy: githubBusy || githubConnecting,
        startConnect: () => {
          if (githubConnecting) return;
          githubConnecting = true;
          repaint();
          window.location.href = "/api/connectors/github/connect";
        },
        disconnect: () => void disconnectGithub(),
        readOnly: true,
        capabilities: [["read", "githubRead", "ask"], ["write", "githubWrite", "unavailable"]],
      };
    }
    if (id === "google-drive") {
      return {
        i18nKey: "googleDrive",
        brand: "google-drive",
        isConnected: googleDriveStatus.status === "connected",
        needsReauth: googleDriveStatus.status === "needs_reauth",
        identity: googleDriveStatus.accountEmail || "",
        busy: googleDriveBusy || googleDriveConnecting,
        startConnect: () => {
          if (googleDriveConnecting) return;
          googleDriveConnecting = true;
          repaint();
          window.location.href = "/api/connectors/google-drive/connect";
        },
        disconnect: () => void disconnectGoogleDrive(),
        readOnly: true,
        capabilities: [["read", "driveRead", "ask"], ["write", "driveWrite", "unavailable"]],
      };
    }
    if (id === "gmail") {
      return {
        i18nKey: "gmail",
        brand: "gmail",
        isConnected: gmailStatus.status === "connected",
        needsReauth: gmailStatus.status === "needs_reauth",
        identity: gmailStatus.accountEmail || "",
        busy: gmailBusy || gmailConnecting,
        startConnect: () => {
          if (gmailConnecting) return;
          gmailConnecting = true;
          repaint();
          window.location.href = "/api/connectors/gmail/connect";
        },
        disconnect: () => void disconnectGmail(),
        statusKey: "agent.connectors.access.gmail",
        capabilities: [["read", "gmailRead", "ask"], ["send", "gmailSend", "ask"]],
      };
    }
    const identity = [notionStatus.workspaceName, notionStatus.accountEmail].filter(Boolean).join(" · ");
    return {
      i18nKey: "notion",
      brand: "notion",
      isConnected: notionStatus.status === "connected",
      needsReauth: notionStatus.status === "needs_reauth",
      identity: identity === connectedText ? "" : identity,
      busy: notionBusy || notionConnecting,
      startConnect: () => {
        if (notionConnecting) return;
        notionConnecting = true;
        repaint();
        window.location.href = "/api/connectors/notion/connect";
      },
      disconnect: () => void disconnectNotion(),
      statusKey: "agent.connectors.access.notion",
      capabilities: [["read", "notionRead", "allowed"], ["write", "notionWrite", "ask"]],
    };
  }

  function buildConnectorsView() {
    if (animateConnectorsEnter) {
      connectorsEnterStartedAt = Date.now();
      animateConnectorsEnter = false;
    }
    // Async status loads repaint the view; resume the entrance instead of cutting it off.
    const enterElapsed = Date.now() - connectorsEnterStartedAt;
    const isEntering = enterElapsed < CONNECTOR_ENTER_MS;
    const view = el("section", `agent-connectors-view${isEntering ? " is-entering" : ""}`);
    if (isEntering) view.style.setProperty("--enter-elapsed", `${enterElapsed}ms`);
    view.setAttribute("aria-label", t("agent.connectors.title"));

    const layout = el("div", "agent-connectors-layout");
    const main = el("div", "agent-connectors-main");
    const scrim = el("div", "agent-connectors-scrim");
    const panel = el("aside", "agent-connectors-panel");

    const externals = EXTERNAL_CONNECTOR_IDS.map((id) => ({ id, info: describeExternalConnector(id) }));
    const linked = externals.filter(({ info }) => info.isConnected || info.needsReauth);
    const active = externals.filter(({ info }) => info.isConnected);
    const isSelectable = (id) => CONNECTOR_IDS.includes(id) || linked.some((entry) => entry.id === id);
    if (expandedConnectorId && !isSelectable(expandedConnectorId)) expandedConnectorId = null;
    const defaultConnectorId = linked[0]?.id || null;
    const selectedId = () => expandedConnectorId || defaultConnectorId;

    const moduleIcon = (id) => createSvgIcon(CONNECTOR_MODULE_ICONS[id].map((d) => ({ d })), 19, "0 0 24 24", 1.6);
    const iconTile = (child, className = "") => {
      const tile = el("span", `agent-connector-external-icon${className}`);
      tile.setAttribute("aria-hidden", "true");
      tile.appendChild(child);
      return tile;
    };
    const helmerLogo = () => {
      const logo = /** @type {HTMLImageElement} */ (el("img", "brand-logo agent-connector-logo"));
      logo.src = "/MarketifyAINewFavicon.png?v=4";
      logo.alt = "";
      logo.width = 28;
      logo.height = 28;
      logo.decoding = "async";
      return logo;
    };
    const copyBlock = (name, meta) => {
      const copy = el("span", "agent-connector-copy");
      copy.append(el("span", "agent-connector-name", name), el("span", "agent-connector-desc", meta));
      return copy;
    };
    const pill = (label, className, onClick, disabled, focusKey) => {
      const btn = /** @type {HTMLButtonElement} */ (el("button", `agent-pill-btn ${className}`, label));
      btn.type = "button";
      btn.disabled = Boolean(disabled);
      btn.setAttribute("data-agent-focus", focusKey);
      btn.addEventListener("click", onClick);
      return btn;
    };

    // Toggles docked/sheet semantics without a repaint so CSS transitions can run.
    const syncPanel = () => {
      const docked = isConnectorPanelDocked();
      const open = Boolean(expandedConnectorId);
      layout.classList.toggle("is-open", open);
      main.inert = !docked && open;
      panel.setAttribute("role", docked ? "complementary" : "dialog");
      if (docked) panel.removeAttribute("aria-modal");
      else panel.setAttribute("aria-modal", "true");
      for (const item of main.querySelectorAll("[data-connector-id]")) {
        const isSelected = (docked || open) && item.getAttribute("data-connector-id") === selectedId();
        item.classList.toggle("is-selected", isSelected);
        if (isSelected) item.querySelector("button.agent-connector-row")?.setAttribute("aria-current", "true");
        else item.querySelector("button.agent-connector-row")?.removeAttribute("aria-current");
      }
    };

    const closePanel = () => {
      const previous = expandedConnectorId;
      expandedConnectorId = null;
      syncPanel();
      const row = main.querySelector(`[data-connector-id="${previous}"] button.agent-connector-row`);
      if (row instanceof HTMLElement) row.focus();
    };
    scrim.addEventListener("click", closePanel);

    const buildHelmerDetail = (id, body) => {
      const cfg = connectors[id] || { enabled: true, requireApproval: true };
      const isSaving = savingConnectors.has(id);
      const change = connectorControlChange?.id === id ? connectorControlChange : null;
      const changeElapsed = change ? Date.now() - change.at : Infinity;
      const applyChange = (node, key) => {
        if (change?.key !== key || changeElapsed >= CONNECTOR_CONTROL_MS) return;
        node.classList.add("is-changed");
        node.style.setProperty("--enter-elapsed", `${changeElapsed}ms`);
      };
      const save = (key, patch) => {
        connectorControlChange = { id, key, at: Date.now() };
        const focusKey = document.activeElement?.getAttribute("data-agent-focus");
        void updateConnectorSetting(id, patch).then(() => {
          // Controls are disabled while saving, which drops keyboard focus; hand it back.
          if (!focusKey || (document.activeElement && document.activeElement !== document.body)) return;
          /** @type {HTMLElement | null | undefined} */ (rootContainer?.querySelector(`[data-agent-focus="${focusKey}"]`))?.focus({ preventScroll: true });
        });
      };

      const accessRow = el("div", "agent-connector-switch-row");
      accessRow.appendChild(el("span", "agent-connector-setting-label", t("agent.connectors.accessToggle")));
      const switchBtn = /** @type {HTMLButtonElement} */ (el("button", `agent-switch${cfg.enabled ? " is-on" : ""}`));
      switchBtn.type = "button";
      switchBtn.disabled = isSaving;
      switchBtn.setAttribute("role", "switch");
      switchBtn.setAttribute("aria-checked", String(cfg.enabled));
      switchBtn.setAttribute("aria-label", t("agent.connectors.accessToggle"));
      switchBtn.setAttribute("data-agent-focus", `connector-switch-${id}`);
      switchBtn.appendChild(el("span", "agent-switch-thumb"));
      switchBtn.addEventListener("click", () => save("enabled", { enabled: !cfg.enabled }));
      applyChange(switchBtn, "enabled");
      accessRow.appendChild(switchBtn);
      body.appendChild(accessRow);

      if (id !== "ask") {
        const approvalSection = el("div", `agent-approval-choice-group${!cfg.enabled ? " is-muted" : ""}`);
        approvalSection.appendChild(el("div", "agent-section-label", t("agent.connectors.approvalTitle")));
        const segmented = el("div", `agent-segmented${cfg.requireApproval ? "" : " is-second"}`);
        segmented.setAttribute("role", "radiogroup");
        segmented.setAttribute("aria-label", t("agent.connectors.approvalTitle"));
        const thumb = el("span", "agent-segmented-thumb");
        thumb.setAttribute("aria-hidden", "true");
        segmented.appendChild(thumb);
        for (const [isRequire, titleKey] of [[true, "agent.connectors.approvalOnTitle"], [false, "agent.connectors.approvalOffTitle"]]) {
          const selected = cfg.requireApproval === isRequire;
          const opt = /** @type {HTMLButtonElement} */ (el("button", `agent-choice-option${selected ? " is-selected" : ""}`, t(String(titleKey))));
          opt.type = "button";
          opt.disabled = isSaving || !cfg.enabled;
          opt.setAttribute("role", "radio");
          opt.setAttribute("aria-checked", String(selected));
          opt.setAttribute("data-agent-focus", `connector-approval-${id}-${isRequire}`);
          opt.addEventListener("click", () => {
            if (cfg.requireApproval !== isRequire) save("requireApproval", { requireApproval: Boolean(isRequire) });
          });
          segmented.appendChild(opt);
        }
        applyChange(segmented, "requireApproval");
        approvalSection.append(
          segmented,
          el("p", "agent-connectors-note", t(cfg.requireApproval ? "agent.connectors.approvalOnDesc" : "agent.connectors.approvalOffDesc"))
        );
        body.appendChild(approvalSection);
      }
    };

    const buildExternalDetail = (id, info, body) => {
      const stateLabel = info.needsReauth
        ? t("agent.connectors.needsReauth")
        : (info.identity ? `${t("agent.connectors.connected")} · ${info.identity}` : t("agent.connectors.connected"));
      body.appendChild(el("p", `agent-connector-state ${info.needsReauth ? "is-warn" : "is-on"}`, stateLabel));
      body.appendChild(el("div", "agent-section-label", t("agent.connectors.capabilitiesTitle")));

      const list = el("ul", "agent-capability-list");
      for (const [icon, labelKey, permission] of info.capabilities) {
        const item = el("li", "agent-capability");
        item.append(
          createSvgIcon(CONNECTOR_CAPABILITY_ICONS[icon].map((d) => ({ d })), 17, "0 0 24 24", 1.6),
          el("span", "agent-capability-label", t(`agent.connectors.capabilities.${labelKey}`)),
          el("span", `agent-capability-badge is-${permission}`, t(`agent.connectors.permission.${permission}`))
        );
        list.appendChild(item);
      }
      body.appendChild(list);

      const metaRow = el("div", "agent-connector-meta-row");
      if (id === "github" && info.isConnected) {
        if (githubStatus.repositorySelection === "all" || githubStatus.repositorySelection === "selected") {
          metaRow.appendChild(el(
            "span",
            "agent-connector-meta-text",
            t(githubStatus.repositorySelection === "all" ? "agent.connectors.githubScopeAll" : "agent.connectors.githubScopeSelected")
          ));
        }
        const manageReposLink = /** @type {HTMLAnchorElement} */ (el(
          "a",
          "agent-connector-manage-link",
          t("agent.connectors.manageReposAction")
        ));
        manageReposLink.href = "/api/connectors/github/connect?manage=1";
        metaRow.appendChild(manageReposLink);
      } else if (id === "google-drive" && info.isConnected) {
        metaRow.appendChild(el(
          "span",
          "agent-connector-meta-text",
          formatPluralKey(t, getLanguage(), "agent.connectors.googleDriveFilesCount", googleDriveFiles.length)
        ));
      } else if (id === "gmail") {
        metaRow.appendChild(el("span", "agent-connector-meta-text", t("agent.connectors.thirdParty.gmail.viaComposio")));
      }
      if (metaRow.childElementCount) body.appendChild(metaRow);

      const actions = el("div", "agent-connector-actions-group");
      actions.appendChild(pill(
        t("agent.connectors.disconnectAction"),
        "agent-connector-connect-btn is-danger",
        info.disconnect,
        info.busy,
        `connector-disconnect-${id}`
      ));
      if (id === "google-drive") {
        actions.appendChild(pill(
          t("agent.connectors.manageAction"),
          "agent-connector-connect-btn agent-connector-manage-btn",
          () => openGoogleDriveManageModal(),
          info.busy,
          "connector-manage-google-drive"
        ));
      }
      if (info.needsReauth) {
        actions.appendChild(pill(
          t("agent.connectors.reconnectAction"),
          "agent-connector-connect-btn is-primary",
          info.startConnect,
          info.busy,
          `connector-reconnect-${id}`
        ));
      }
      body.appendChild(actions);
    };

    // Docked panel default while no app is linked: invite the user to connect one.
    const renderConnectCard = () => {
      const body = el("div", "agent-connectors-panel-body");
      const title = el("h3", "agent-connectors-panel-title", t("agent.connectors.connectCardTitle"));
      const list = el("ul", "agent-capability-list");
      for (const id of EXTERNAL_CONNECTOR_IDS) {
        const info = describeExternalConnector(id);
        const item = el("li", "agent-capability");
        item.append(
          iconTile(createThirdPartyBrandSvg(info.brand, 20)),
          el("span", "agent-capability-label", t(`agent.connectors.thirdParty.${info.i18nKey}.name`)),
          pill(t("agent.connectors.connectAction"), "agent-connector-connect-btn", info.startConnect, info.busy, `connector-panel-connect-${id}`)
        );
        list.appendChild(item);
      }
      body.append(title, el("p", "agent-connectors-panel-desc", t("agent.connectors.connectCardDescription")), list);
      panel.setAttribute("aria-label", title.textContent || "");
      panel.replaceChildren(body);
    };

    const renderPanel = ({ swap = false } = {}) => {
      const id = selectedId();
      if (!id) {
        renderConnectCard();
        return;
      }
      const isModule = CONNECTOR_IDS.includes(id);
      const info = isModule ? null : describeExternalConnector(id);
      const body = el("div", `agent-connectors-panel-body${swap ? " is-swapping" : ""}`);

      const grab = el("span", "agent-connectors-grab");
      grab.setAttribute("aria-hidden", "true");
      const closeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-icon-btn agent-connectors-close"));
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", t("agent.connectors.closeModal"));
      closeBtn.setAttribute("data-agent-focus", "connector-panel-close");
      closeBtn.appendChild(createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 16, "0 0 24 24", 1.75));
      closeBtn.addEventListener("click", closePanel);

      const head = el("div", "agent-connectors-panel-head");
      const titles = el("div", "agent-connector-copy");
      titles.append(
        el("h3", "agent-connectors-panel-title", t(isModule ? `agent.connectors.items.${id}.name` : `agent.connectors.thirdParty.${info.i18nKey}.name`)),
        el("p", "agent-connectors-panel-desc", t(isModule ? `agent.connectors.items.${id}.description` : `agent.connectors.thirdParty.${info.i18nKey}.description`))
      );
      head.append(iconTile(isModule ? moduleIcon(id) : createThirdPartyBrandSvg(info.brand, 24)), titles);
      body.append(grab, closeBtn, head);

      if (isModule) buildHelmerDetail(id, body);
      else buildExternalDetail(id, info, body);
      panel.setAttribute("aria-label", titles.firstElementChild?.textContent || "");
      panel.replaceChildren(body);
    };

    const selectConnector = (id) => {
      const changed = selectedId() !== id;
      expandedConnectorId = id;
      renderPanel({ swap: changed });
      syncPanel();
      if (!isConnectorPanelDocked()) {
        panel.querySelector(".agent-connectors-close")?.focus();
      }
    };

    const buildSelectableRow = (id, iconNode, name, meta, statusText, tone) => {
      const item = el("div", `agent-connector-item agent-connector-${id} is-${tone}`);
      item.setAttribute("data-connector-id", id);
      const row = /** @type {HTMLButtonElement} */ (el("button", "agent-connector-row"));
      row.type = "button";
      row.setAttribute("data-agent-focus", `connector-row-${id}`);
      const status = el("span", "agent-connector-status");
      const dot = el("span", "agent-connector-dot");
      dot.setAttribute("aria-hidden", "true");
      status.append(dot, el("span", "agent-connector-status-text", statusText));
      const chevron = createSvgIcon([{ d: "m9 6 6 6-6 6" }], 15);
      chevron.classList.add("agent-connector-chevron");
      row.append(iconTile(iconNode), copyBlock(name, meta), status, chevron);
      row.addEventListener("click", () => selectConnector(id));
      item.appendChild(row);
      return item;
    };

    const buildModuleRow = (id) => {
      const cfg = connectors[id] || { enabled: true, requireApproval: true };
      let statusKey = "agent.connectors.disabled";
      if (cfg.enabled) {
        if (id === "ask") statusKey = "agent.connectors.enabled";
        else statusKey = cfg.requireApproval ? "agent.connectors.approvalOnTitle" : "agent.connectors.approvalOffTitle";
      }
      return buildSelectableRow(
        id,
        moduleIcon(id),
        t(`agent.connectors.items.${id}.name`),
        t(`agent.connectors.items.${id}.description`),
        t(statusKey),
        cfg.enabled ? "enabled" : "disabled"
      );
    };

    const buildExternalRow = (id) => {
      const info = describeExternalConnector(id);
      const name = t(`agent.connectors.thirdParty.${info.i18nKey}.name`);
      const description = t(`agent.connectors.thirdParty.${info.i18nKey}.description`);
      const icon = createThirdPartyBrandSvg(info.brand, 22);
      if (info.isConnected || info.needsReauth) {
        let meta = info.identity || description;
        if (id === "google-drive" && info.isConnected) {
          meta = formatPluralKey(t, getLanguage(), "agent.connectors.googleDriveFilesCount", googleDriveFiles.length);
        }
        const statusText = info.needsReauth
          ? t("agent.connectors.needsReauth")
          : t(info.readOnly ? "agent.connectors.readOnlyBadge" : info.statusKey);
        return buildSelectableRow(id, icon, name, meta, statusText, info.needsReauth ? "needs-reauth" : "connected");
      }
      const item = el("div", `agent-connector-item agent-connector-${id}`);
      item.setAttribute("data-connector-id", id);
      const row = el("div", "agent-connector-row");
      row.append(
        iconTile(icon),
        copyBlock(name, description),
        pill(t("agent.connectors.connectAction"), "agent-connector-connect-btn", info.startConnect, info.busy, `connector-connect-${id}`)
      );
      item.appendChild(row);
      return item;
    };
    const buildGithubConnectorRow = () => buildExternalRow("github");
    const buildGoogleDriveConnectorRow = () => buildExternalRow("google-drive");
    const buildGmailConnectorRow = () => buildExternalRow("gmail");
    const buildNotionConnectorRow = () => buildExternalRow("notion");

    const buildComingSoonRow = (key, iconSvg) => {
      const card = el("div", "agent-connector-item is-coming-soon");
      card.setAttribute("aria-disabled", "true");
      const row = el("div", "agent-connector-row");
      row.append(
        iconTile(iconSvg),
        copyBlock(t(`agent.connectors.thirdParty.${key}.name`), t(`agent.connectors.thirdParty.${key}.description`)),
        el("span", "agent-coming-soon-pill", t("agent.connectors.comingSoon"))
      );
      card.appendChild(row);
      return card;
    };

    const head = el("div", "agent-connectors-head");
    const backBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-ghost-btn agent-connectors-back"));
    backBtn.type = "button";
    backBtn.setAttribute("data-agent-focus", "connectors-back");
    backBtn.append(
      createSvgIcon([{ d: "M19 12H5m6 6-6-6 6-6" }], 14),
      el("span", "", t("agent.back"))
    );
    backBtn.addEventListener("click", closeConnectors);
    head.append(
      backBtn,
      el("h2", "agent-connectors-title", t("agent.connectors.title")),
      el("p", "agent-connectors-subtitle", t("agent.connectors.subtitle"))
    );

    const summary = el("div", "agent-connectors-summary");
    const flow = el("div", "agent-connectors-flow");
    flow.setAttribute("aria-hidden", "true");
    flow.appendChild(iconTile(helmerLogo()));
    if (active.length) {
      const stack = el("span", "agent-connectors-stack");
      for (const { info } of active) stack.appendChild(iconTile(createThirdPartyBrandSvg(info.brand, 20)));
      flow.append(el("span", "agent-connectors-wire"), stack);
    }
    const summaryCopy = el("div", "agent-connector-copy");
    summaryCopy.append(
      el("strong", "agent-connectors-summary-title", active.length
        ? formatPluralKey(t, getLanguage(), "agent.connectors.connectedApps", active.length)
        : t("agent.connectors.summaryNone")),
      el("span", "agent-connectors-summary-note", t("agent.connectors.summaryNote"))
    );
    summary.append(flow, summaryCopy);

    const buildSection = (labelKey, rows) => {
      const section = el("div", "agent-connectors-section");
      const list = el("div", "agent-connectors-list");
      list.append(...rows);
      section.append(el("h3", "agent-section-label agent-connectors-section-label", t(labelKey)), list);
      return section;
    };

    const blocks = [head, summary];
    if (linked.length) {
      const externalRowBuilders = {
        github: buildGithubConnectorRow,
        "google-drive": buildGoogleDriveConnectorRow,
        gmail: buildGmailConnectorRow,
        notion: buildNotionConnectorRow,
      };
      blocks.push(buildSection("agent.connectors.sections.connected", linked.map(({ id }) => externalRowBuilders[id]())));
    }

    const helmerSection = buildSection("agent.connectors.sections.helmer", CONNECTOR_IDS.map(buildModuleRow));
    helmerSection.appendChild(el("p", "agent-connectors-note", t("agent.connectors.backgroundNote")));

    const isUnlinked = (id) => !linked.some((entry) => entry.id === id);
    const thirdPartySection = buildSection("agent.connectors.sections.thirdParty", [
      ...(isUnlinked("github") ? [buildGithubConnectorRow()] : []),
      ...(isUnlinked("google-drive") ? [buildGoogleDriveConnectorRow()] : []),
      ...(isUnlinked("gmail") ? [buildGmailConnectorRow()] : []),
      ...(isUnlinked("notion") ? [buildNotionConnectorRow()] : []),
      buildComingSoonRow("microsoftWord", createThirdPartyBrandSvg("microsoftWord", 22)),
      buildComingSoonRow("microsoftExcel", createThirdPartyBrandSvg("microsoftExcel", 22)),
    ]);
    blocks.push(helmerSection, thirdPartySection);

    const buildGoogleDriveManageModal = () => {
      const overlay = el("div", "agent-gdrive-modal-backdrop");
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", t("agent.connectors.googleDriveManageTitle"));
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeGoogleDriveManageModal();
      });

      const dialog = el("div", "agent-gdrive-modal");

      const head = el("div", "agent-gdrive-modal-head");
      const titleGroup = el("div", "agent-gdrive-modal-title-group");
      const iconWrap = el("span", "agent-connector-external-icon agent-gdrive-modal-icon");
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.appendChild(createThirdPartyBrandSvg("google-drive", 20));
      const titleText = el("div", "agent-gdrive-modal-title-copy");
      titleText.appendChild(el("h3", "agent-gdrive-modal-title", t("agent.connectors.googleDriveManageTitle")));
      if (googleDriveStatus.accountEmail) {
        titleText.appendChild(el("p", "agent-gdrive-modal-email", googleDriveStatus.accountEmail));
      }
      titleGroup.append(iconWrap, titleText);

      const closeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-icon-btn"));
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", t("agent.connectors.closeModal"));
      closeBtn.appendChild(createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 16, "0 0 24 24", 1.75));
      closeBtn.addEventListener("click", closeGoogleDriveManageModal);
      head.append(titleGroup, closeBtn);
      dialog.appendChild(head);

      const body = el("div", "agent-gdrive-modal-body");
      body.appendChild(el("p", "agent-gdrive-modal-subtitle", t("agent.connectors.googleDriveManageSubtitle")));

      if (googleDriveStatus.status === "needs_reauth") {
        const warnBox = el("div", "agent-gdrive-reauth-banner");
        warnBox.appendChild(el("span", "", t("agent.connectors.googleDriveNeedsReauthHint")));
        const reconnectBtn = /** @type {HTMLButtonElement} */ (el(
          "button",
          "agent-pill-btn is-primary",
          t("agent.connectors.reconnectAction")
        ));
        reconnectBtn.type = "button";
        reconnectBtn.addEventListener("click", () => {
          window.location.href = "/api/connectors/google-drive/connect";
        });
        warnBox.appendChild(reconnectBtn);
        body.appendChild(warnBox);
      } else {
        const toolbar = el("div", "agent-gdrive-modal-toolbar");
        toolbar.appendChild(el("span", "agent-section-label agent-gdrive-files-heading", t("agent.connectors.googleDriveSelectedFiles")));
        const addBtn = /** @type {HTMLButtonElement} */ (el(
          "button",
          "agent-pill-btn is-primary agent-gdrive-add-btn",
          googleDrivePickerBusy ? t("agent.connectors.googleDriveAddingFiles") : t("agent.connectors.googleDriveAddFiles")
        ));
        addBtn.type = "button";
        addBtn.disabled = googleDrivePickerBusy || googleDriveBusy;
        addBtn.addEventListener("click", () => void openGoogleDrivePicker());
        toolbar.appendChild(addBtn);
        body.appendChild(toolbar);
      }

      const filesContainer = el("div", "agent-gdrive-files-list");
      if (googleDriveFilesLoading && googleDriveFiles.length === 0) {
        filesContainer.appendChild(el("p", "agent-gdrive-files-empty", t("agent.connectors.googleDriveLoadingFiles")));
      } else if (googleDriveFiles.length === 0) {
        filesContainer.appendChild(el("p", "agent-gdrive-files-empty", t("agent.connectors.googleDriveNoFiles")));
      } else {
        for (const file of googleDriveFiles) {
          const item = el("div", "agent-gdrive-file-row");
          item.dataset.fileId = file.fileId;
          const badge = el("span", "agent-gdrive-file-badge", driveMimeBadgeLabel(file.mimeType));
          const nameEl = el("span", "agent-gdrive-file-name", file.name);
          const removeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-icon-btn agent-gdrive-file-remove"));
          removeBtn.type = "button";
          removeBtn.disabled = googleDriveRemovingFileIds.has(file.fileId) || googleDriveBusy;
          removeBtn.setAttribute("aria-label", t("agent.connectors.googleDriveRemoveFile", { name: file.name }));
          removeBtn.title = t("agent.connectors.googleDriveRemoveFile", { name: file.name });
          removeBtn.appendChild(createSvgIcon([
            { d: "M3 6h18" },
            { d: "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" },
            { d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" },
          ], 14, "0 0 24 24", 1.65));
          removeBtn.addEventListener("click", () => void removeGoogleDriveFile(file.fileId));
          item.append(badge, nameEl, removeBtn);
          filesContainer.appendChild(item);
        }
      }
      body.appendChild(filesContainer);
      dialog.appendChild(body);

      const footer = el("div", "agent-gdrive-modal-footer");
      const disconnectBtn = /** @type {HTMLButtonElement} */ (el(
        "button",
        "agent-pill-btn is-danger",
        t("agent.connectors.disconnectAction")
      ));
      disconnectBtn.type = "button";
      disconnectBtn.disabled = googleDriveBusy;
      disconnectBtn.addEventListener("click", () => void disconnectGoogleDrive());
      const doneBtn = /** @type {HTMLButtonElement} */ (el(
        "button",
        "agent-pill-btn",
        t("agent.connectors.closeModal")
      ));
      doneBtn.type = "button";
      doneBtn.addEventListener("click", closeGoogleDriveManageModal);
      footer.append(disconnectBtn, doneBtn);
      dialog.appendChild(footer);

      overlay.appendChild(dialog);
      return overlay;
    };

    const noteWrap = el("div", "agent-connectors-note-wrap");
    noteWrap.appendChild(el("p", "agent-connectors-note", t("agent.connectors.privacyNote")));
    const legalLinks = el("div", "agent-connectors-legal-links");
    const privacyLink = /** @type {HTMLAnchorElement} */ (el("a", "agent-connectors-legal-link", t("agent.connectors.privacyPolicyLink")));
    privacyLink.href = "/privacy";
    privacyLink.target = "_blank";
    privacyLink.rel = "noopener noreferrer";
    const sep = el("span", "agent-connectors-legal-sep", "·");
    sep.setAttribute("aria-hidden", "true");
    const termsLink = /** @type {HTMLAnchorElement} */ (el("a", "agent-connectors-legal-link", t("agent.connectors.termsLink")));
    termsLink.href = "/terms";
    termsLink.target = "_blank";
    termsLink.rel = "noopener noreferrer";
    legalLinks.append(privacyLink, sep, termsLink);
    noteWrap.appendChild(legalLinks);
    blocks.push(noteWrap);

    blocks.forEach((block, index) => block.style.setProperty("--i", String(index)));
    main.append(...blocks);
    layout.append(main, scrim, panel);
    view.appendChild(layout);
    renderPanel();
    syncPanel();
    if (googleDriveModalOpen) {
      view.appendChild(buildGoogleDriveManageModal());
    }

    return view;
  }

  function buildToolRow(step) {
    const lang = getLanguage();
    const hasDetail = Boolean(step.detail && String(step.detail).trim());
    const isExpanded = hasDetail && expandedTools.has(step.id);
    const wrap = el("div", `agent-tool-item${isExpanded ? " is-expanded" : ""}`);
    const row = el("button", "agent-tool-row");
    row.type = "button";
    row.disabled = !hasDetail;
    row.setAttribute("aria-expanded", String(isExpanded));

    const iconWrap = el("span", "agent-tool-icon");
    iconWrap.appendChild(moduleIcon(step.module));

    const toolTitle = t(`agent.tools.${step.toolName}`);
    const countLabel = step.count > 0 ? ` · ${formatPluralKey(t, lang, "agent.tools.count", step.count)}` : "";
    const label = el("span", "agent-tool-label", `${toolTitle}${countLabel}`);

    row.append(iconWrap, label);
    if (hasDetail) {
      const chevron = createSvgIcon([{ d: "m6 9 6 6 6-6" }], 13);
      chevron.classList.add("agent-tool-chevron");
      row.appendChild(chevron);
      row.addEventListener("click", () => {
        const nextOpen = !expandedTools.has(step.id);
        if (nextOpen) expandedTools.add(step.id);
        else expandedTools.delete(step.id);
        wrap.classList.toggle("is-expanded", nextOpen);
        row.setAttribute("aria-expanded", String(nextOpen));
      });
    }

    wrap.appendChild(row);
    if (hasDetail) {
      const collapse = el("div", "agent-accordion-panel");
      const inner = el("div", "agent-accordion-inner");
      inner.appendChild(el("div", "agent-tool-detail", step.detail));
      collapse.appendChild(inner);
      wrap.appendChild(collapse);
    }
    return wrap;
  }

  function buildApprovalCard(run, action) {
    const isPending = action.status === "pending";
    const isBusy = decidingActions.has(action.actionId);
    const card = el("section", `agent-approval-card is-${action.status}`);

    const head = el("div", "agent-approval-head");
    const title = el("h3", "agent-approval-title", t(action.titleKey, action.titleParams || {}));
    const badge = isPending
      ? buildStatusPill("awaiting_approval")
      : action.status === "executed"
        ? el("span", "agent-status-pill is-completed", t("agent.approvals.approvedBadge"))
        : el("span", "agent-status-pill is-stopped", t("agent.approvals.rejectedBadge"));
    head.append(title, badge);
    card.appendChild(head);

    if (action.preview) {
      const previewLabel = el("div", "agent-section-label agent-preview-label", t("agent.approvals.changesPreview"));
      card.appendChild(previewLabel);
      const previewBox = el("div", "agent-approval-preview");
      if (action.preview.kind === "planner_add" || action.preview.kind === "planner_delete") {
        const isAdd = action.preview.kind === "planner_add";
        const opTitle = t(isAdd ? "agent.approvals.newTaskLabel" : "agent.approvals.removeTaskLabel");
        for (const item of action.preview.items || []) {
          const row = el("div", "agent-preview-item");
          const leftWrap = el("div", "agent-preview-item-main");
          const opBadge = el("span", `agent-preview-op ${isAdd ? "is-add" : "is-delete"}`, isAdd ? "+" : "−");
          opBadge.setAttribute("aria-label", opTitle);
          opBadge.title = opTitle;
          leftWrap.append(opBadge, el("span", "", item.title));
          const tag = el(
            "span",
            `agent-preview-tag${item.priority === "high" ? " is-high" : ""}`,
            item.timeframe || (item.priority === "high" ? t("agent.approvals.priorityHigh") : t("agent.approvals.priorityNormal"))
          );
          row.append(leftWrap, tag);
          previewBox.appendChild(row);
        }
      } else if (action.preview.kind === "diff") {
        for (const diff of action.preview.diffs || []) {
          const row = el("div", "agent-diff-row");
          const fieldName = ["title", "brief", "summary", "timeframe", "status", "priority"].includes(diff.field)
            ? t(`agent.approvals.fields.${diff.field}`)
            : diff.field;
          row.appendChild(el("span", "agent-diff-field", fieldName));
          const grid = el("div", "agent-diff-grid");
          const beforeCell = el("div", "agent-diff-cell is-before");
          beforeCell.append(el("span", "agent-diff-cell-label", t("agent.approvals.before")), document.createTextNode(diff.before || "—"));
          const afterCell = el("div", "agent-diff-cell is-after");
          afterCell.append(el("span", "agent-diff-cell-label", t("agent.approvals.after")), document.createTextNode(diff.after || "—"));
          grid.append(beforeCell, afterCell);
          row.appendChild(grid);
          previewBox.appendChild(row);
        }
      }
      card.appendChild(previewBox);
    }

    if (isPending && action.approvalToken) {
      const noteInput = /** @type {HTMLInputElement} */ (el("input", "agent-approval-note"));
      noteInput.type = "text";
      noteInput.maxLength = 500;
      noteInput.setAttribute("data-agent-focus", `approval-note:${action.actionId}`);
      noteInput.placeholder = t("agent.approvals.notePlaceholder");
      noteInput.setAttribute("aria-label", noteInput.placeholder);
      noteInput.value = approvalNotes.get(action.actionId) || "";
      noteInput.addEventListener("input", () => {
        approvalNotes.set(action.actionId, noteInput.value);
      });
      card.appendChild(noteInput);

      const actions = el("div", "agent-approval-actions");
      const approveBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-pill-btn is-primary", isBusy ? t("agent.approvals.approving") : t("agent.approvals.approve")));
      approveBtn.type = "button";
      approveBtn.disabled = isBusy;
      approveBtn.addEventListener("click", () => void decideApproval(run, action, "approve"));

      const rejectBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-pill-btn", t("agent.approvals.reject")));
      rejectBtn.type = "button";
      rejectBtn.disabled = isBusy;
      rejectBtn.addEventListener("click", () => void decideApproval(run, action, "reject"));

      actions.append(approveBtn, rejectBtn);
      card.appendChild(actions);
    } else if (action.note) {
      card.appendChild(el("div", "agent-activity-empty", action.note));
    }

    return card;
  }

  function formatRunAsCopyText(run) {
    const parts = [];
    const uiBlocks = sanitizeA2UIBlocks(run.ui, 16);
    const structuredBlocks = uiBlocks.length > 0
      ? uiBlocks
      : adaptLegacyArtifactsToA2UI(run.artifacts, t);
    if (structuredBlocks.length > 0) {
      const uiText = formatA2UIBlocksAsText(structuredBlocks, t);
      if (uiText) parts.push(uiText);
    }
    if (run.summary && run.summary.trim()) {
      const segments = parseA2UIContent(run.summary, { isStreaming: false });
      for (const seg of segments) {
        if (seg.kind === "blocks") {
          const text = formatA2UIBlocksAsText(seg.blocks, t);
          if (text) parts.push(text);
        } else if (seg.kind === "text" && seg.text.trim()) {
          parts.push(seg.text.trim());
        }
      }
    }
    return parts.join("\n\n").trim();
  }

  function buildRunResponseActions(run) {
    const copyText = formatRunAsCopyText(run);
    if (!copyText) return null;

    const actions = el("div", "ask-message-actions");
    actions.setAttribute("aria-label", t("ui.responseActions"));

    const makeCopyIcon = () => createSvgIcon([
      { tag: "rect", width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 },
      { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" },
    ], 16, "0 0 24 24", 1.85);

    const makeCheckIcon = () => createSvgIcon([
      { tag: "polyline", points: "20 6 9 17 4 12" },
    ], 16, "0 0 24 24", 2.2);

    const copyBtn = /** @type {HTMLButtonElement} */ (el("button", "ask-response-action ask-response-copy-btn"));
    copyBtn.type = "button";
    copyBtn.setAttribute("aria-label", t("ui.copyResponse"));
    copyBtn.title = t("ui.copy");
    copyBtn.appendChild(makeCopyIcon());
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard?.writeText(copyText);
        if (run.interactionId) onFeedback(run.interactionId, { copied: true });
        copyBtn.classList.add("is-copied");
        copyBtn.title = t("ui.copied");
        copyBtn.replaceChildren(makeCheckIcon());
        setTimeout(() => {
          copyBtn.classList.remove("is-copied");
          copyBtn.title = t("ui.copy");
          copyBtn.replaceChildren(makeCopyIcon());
        }, 1800);
      } catch {
        showToast(t("agent.errors.loadFailed"), "error");
      }
    });

    const currentVote = runFeedback.get(run.runId) || null;
    const positiveBtn = /** @type {HTMLButtonElement} */ (
      el("button", `ask-response-action ask-response-positive-btn${currentVote === "positive" ? " is-selected" : ""}`)
    );
    positiveBtn.type = "button";
    positiveBtn.title = t("ui.helpfulResponse");
    positiveBtn.setAttribute("aria-label", t("ui.helpfulResponse"));
    positiveBtn.appendChild(createSvgIcon([
      { d: "M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" },
    ], 16, "0 0 24 24", 1.85));

    const negativeBtn = /** @type {HTMLButtonElement} */ (
      el("button", `ask-response-action ask-response-negative-btn${currentVote === "negative" ? " is-selected" : ""}`)
    );
    negativeBtn.type = "button";
    negativeBtn.title = t("ui.unhelpfulResponse");
    negativeBtn.setAttribute("aria-label", t("ui.unhelpfulResponse"));
    negativeBtn.appendChild(createSvgIcon([
      { d: "M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3" },
    ], 16, "0 0 24 24", 1.85));

    positiveBtn.addEventListener("click", () => {
      const next = runFeedback.get(run.runId) === "positive" ? null : "positive";
      runFeedback.set(run.runId, next);
      if (next && run.interactionId) {
        onFeedback(run.interactionId, { explicitRating: "positive", accepted: true });
      }
      positiveBtn.classList.toggle("is-selected", next === "positive");
      negativeBtn.classList.remove("is-selected");
    });

    negativeBtn.addEventListener("click", () => {
      const next = runFeedback.get(run.runId) === "negative" ? null : "negative";
      runFeedback.set(run.runId, next);
      if (next && run.interactionId) {
        onFeedback(run.interactionId, { explicitRating: "negative" });
      }
      negativeBtn.classList.toggle("is-selected", next === "negative");
      positiveBtn.classList.remove("is-selected");
    });

    actions.append(copyBtn, positiveBtn, negativeBtn);
    return actions;
  }

  function buildInlineConnectorActionCard(run) {
    const action = run?.connectorAction;
    if (!action || !EXTERNAL_CONNECTOR_IDS.includes(action.connector)) return null;
    const isSelected = action.status === "selected";
    const isDrive = action.connector === "google-drive";
    const isBusy = inlineActionBusyRunId === run.runId;
    const errorMsg = inlineActionErrorByRun.get(run.runId) || "";

    if (isSelected) {
      const chip = el("div", "agent-inline-connector-card is-selected");
      const iconWrap = el("span", "agent-inline-connector-icon");
      iconWrap.appendChild(createThirdPartyBrandSvg(action.connector, 14));
      const checkWrap = el("span", "agent-inline-connector-check");
      checkWrap.appendChild(createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.2));
      const labels = Array.isArray(action.selectedLabels) ? action.selectedLabels : [];
      const text = isDrive
        ? (labels.length === 1
          ? t("agent.connectors.inline.driveFilesSelected", { names: labels[0] })
          : labels.length > 1
            ? t("agent.connectors.inline.driveFilesSelectedCount", { count: labels.length })
            : t("agent.connectors.inline.driveFilesSelected", { names: t("agent.connectors.thirdParty.googleDrive.name") }))
        : t("agent.connectors.inline.githubRepoSelected", { repo: labels[0] || "" });
      chip.append(iconWrap, el("span", "agent-inline-connector-selected-text", text), checkWrap);
      return chip;
    }

    const card = el("div", `agent-inline-connector-card is-kind-${action.kind}`);
    const head = el("div", "agent-inline-connector-head");
    const left = el("div", "agent-inline-connector-main");
    const iconWrap = el("span", "agent-inline-connector-icon");
    iconWrap.appendChild(createThirdPartyBrandSvg(action.connector, 16));
    const copy = el("div", "agent-inline-connector-copy");

    if (action.kind === "choose_files") {
      const titleEl = el("span", "agent-inline-connector-title", t("agent.connectors.inline.chooseDriveFileQuestion"));
      copy.appendChild(titleEl);
      left.append(iconWrap, copy);
      head.appendChild(left);
      card.appendChild(head);

      const grid = el("div", "agent-inline-drive-grid");
      const files = Array.isArray(action.files) ? action.files : [];
      for (const file of files.slice(0, 20)) {
        if (!file || typeof file.fileId !== "string" || typeof file.name !== "string") continue;
        const tile = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-drive-tile"));
        tile.type = "button";
        tile.disabled = isBusy;
        tile.title = file.name;
        const nameEl = el("span", "agent-inline-drive-tile-name", file.name);
        const kindEl = el("span", "agent-inline-drive-tile-kind", driveMimeBadgeLabel(file.mimeType));
        tile.append(nameEl, kindEl);
        tile.addEventListener("click", () => void selectInlineGoogleDriveFile(run, file));
        grid.appendChild(tile);
      }

      const addTile = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-drive-tile is-add"));
      addTile.type = "button";
      addTile.disabled = isBusy;
      const addAria = t("agent.connectors.inline.addDriveFileTileAria");
      addTile.setAttribute("aria-label", addAria);
      addTile.title = addAria;
      const plusWrap = el("span", "agent-inline-drive-add-plus");
      plusWrap.appendChild(createSvgIcon([{ d: "M12 5v14" }, { d: "M5 12h14" }], 20, "0 0 24 24", 2));
      const addLabel = el("span", "agent-inline-drive-add-label", t("agent.connectors.inline.addDriveFileTileLabel"));
      addTile.append(plusWrap, addLabel);
      addTile.addEventListener("click", () => void triggerInlineGoogleDrivePicker(run));
      grid.appendChild(addTile);

      card.appendChild(grid);
      if (errorMsg) {
        card.appendChild(el("p", "agent-inline-connector-error", errorMsg));
      }
      return card;
    }

    let titleKey = "";
    let descKey = "";
    if (action.kind === "connect" && action.connector === "gmail") {
      copy.append(
        el("span", "agent-inline-connector-title", t("agent.connectors.inline.connectGmailTitle")),
        el("p", "agent-inline-connector-desc", t("agent.connectors.inline.connectGmailDesc"))
      );
      left.append(iconWrap, copy);
      head.appendChild(left);
      const btn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn is-primary", t("agent.connectors.inline.connectGmailBtn")));
      btn.type = "button";
      btn.disabled = gmailConnecting;
      btn.addEventListener("click", () => startInlineConnectorOAuth("gmail", run));
      head.appendChild(btn);
      card.appendChild(head);
      return card;
    }
    if (action.kind === "reconnect" && action.connector === "gmail") {
      copy.append(
        el("span", "agent-inline-connector-title", t("agent.connectors.inline.reconnectGmailTitle")),
        el("p", "agent-inline-connector-desc", t("agent.connectors.inline.reconnectGmailDesc"))
      );
      left.append(iconWrap, copy);
      head.appendChild(left);
      const btn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn is-primary", t("agent.connectors.inline.reconnectGmailBtn")));
      btn.type = "button";
      btn.disabled = gmailConnecting;
      btn.addEventListener("click", () => startInlineConnectorOAuth("gmail", run));
      head.appendChild(btn);
      card.appendChild(head);
      return card;
    }
    if (action.kind === "connect" && action.connector === "notion") {
      copy.append(
        el("span", "agent-inline-connector-title", t("agent.connectors.inline.connectNotionTitle")),
        el("p", "agent-inline-connector-desc", t("agent.connectors.inline.connectNotionDesc"))
      );
      left.append(iconWrap, copy);
      head.appendChild(left);
      const btn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn is-primary", t("agent.connectors.inline.connectNotionBtn")));
      btn.type = "button";
      btn.disabled = notionConnecting;
      btn.addEventListener("click", () => startInlineConnectorOAuth("notion", run));
      head.appendChild(btn);
      card.appendChild(head);
      return card;
    }
    if (action.kind === "reconnect" && action.connector === "notion") {
      copy.append(
        el("span", "agent-inline-connector-title", t("agent.connectors.inline.reconnectNotionTitle")),
        el("p", "agent-inline-connector-desc", t("agent.connectors.inline.reconnectNotionDesc"))
      );
      left.append(iconWrap, copy);
      head.appendChild(left);
      const btn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn is-primary", t("agent.connectors.inline.reconnectNotionBtn")));
      btn.type = "button";
      btn.disabled = notionConnecting;
      btn.addEventListener("click", () => startInlineConnectorOAuth("notion", run));
      head.appendChild(btn);
      card.appendChild(head);
      return card;
    }
    if (action.kind === "connect" && isDrive) {
      titleKey = "agent.connectors.inline.connectGoogleDriveTitle";
      descKey = "agent.connectors.inline.connectGoogleDriveDesc";
    } else if (action.kind === "reconnect" && isDrive) {
      titleKey = "agent.connectors.inline.reconnectGoogleDriveTitle";
      descKey = "agent.connectors.inline.reconnectGoogleDriveDesc";
    } else if (action.kind === "connect" && !isDrive) {
      titleKey = "agent.connectors.inline.connectGithubTitle";
      descKey = "agent.connectors.inline.connectGithubDesc";
    } else if (action.kind === "reconnect" && !isDrive) {
      titleKey = "agent.connectors.inline.reconnectGithubTitle";
      descKey = "agent.connectors.inline.reconnectGithubDesc";
    } else if (action.kind === "select_files") {
      titleKey = "agent.connectors.inline.selectDriveFilesTitle";
      descKey = "agent.connectors.inline.selectDriveFilesDesc";
    } else if (action.kind === "select_repo") {
      titleKey = "agent.connectors.inline.selectGithubRepoTitle";
      descKey = "agent.connectors.inline.selectGithubRepoDesc";
    }

    copy.append(
      el("span", "agent-inline-connector-title", t(titleKey)),
      el("p", "agent-inline-connector-desc", t(descKey))
    );
    left.append(iconWrap, copy);
    head.appendChild(left);

    if (action.kind === "connect" || action.kind === "reconnect") {
      const btnKey = isDrive
        ? (action.kind === "reconnect" ? "agent.connectors.inline.reconnectGoogleDriveBtn" : "agent.connectors.inline.connectGoogleDriveBtn")
        : (action.kind === "reconnect" ? "agent.connectors.inline.reconnectGithubBtn" : "agent.connectors.inline.connectGithubBtn");
      const btn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn is-primary", t(btnKey)));
      btn.type = "button";
      btn.disabled = isDrive ? googleDriveConnecting : githubConnecting;
      btn.addEventListener("click", () => startInlineConnectorOAuth(action.connector, run));
      head.appendChild(btn);
      card.appendChild(head);
      return card;
    }

    if (action.kind === "select_files") {
      const btn = /** @type {HTMLButtonElement} */ (el(
        "button",
        "agent-inline-connector-btn is-primary",
        t(isBusy ? "agent.connectors.inline.selectingDriveFilesBtn" : "agent.connectors.inline.selectDriveFilesBtn")
      ));
      btn.type = "button";
      btn.disabled = isBusy;
      btn.addEventListener("click", () => void triggerInlineGoogleDrivePicker(run));
      head.appendChild(btn);
      card.appendChild(head);
      if (errorMsg) {
        card.appendChild(el("p", "agent-inline-connector-error", errorMsg));
      }
      return card;
    }

    card.appendChild(head);
    const repos = Array.isArray(action.repositories) ? action.repositories : [];
    if (repos.length === 0) {
      const emptyWrap = el("div", "agent-inline-repo-empty");
      emptyWrap.appendChild(el("span", "", t("agent.connectors.inline.selectGithubRepoEmpty")));
      const updateBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-connector-btn", t("agent.connectors.inline.selectGithubRepoUpdateAccess")));
      updateBtn.type = "button";
      updateBtn.disabled = githubConnecting;
      updateBtn.addEventListener("click", () => startInlineConnectorOAuth("github", run, { manage: true }));
      emptyWrap.appendChild(updateBtn);
      card.appendChild(emptyWrap);
      return card;
    }

    const listEl = el("div", "agent-inline-repo-list");
    const renderRows = (filterText) => {
      listEl.replaceChildren();
      const q = String(filterText || "").trim().toLowerCase();
      const filtered = q ? repos.filter((r) => String(r.fullName || "").toLowerCase().includes(q)) : repos;
      for (const repo of filtered.slice(0, 12)) {
        const rowBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-inline-repo-row"));
        rowBtn.type = "button";
        rowBtn.disabled = isBusy;
        rowBtn.appendChild(el("span", "agent-inline-repo-name", repo.fullName || `${repo.owner}/${repo.name}`));
        const meta = repo.language || (repo.private ? t("agent.connectors.inline.githubRepoPrivate") : "");
        if (meta) rowBtn.appendChild(el("span", "agent-inline-repo-meta", meta));
        rowBtn.addEventListener("click", () => void selectInlineGithubRepo(run, repo));
        listEl.appendChild(rowBtn);
      }
    };

    if (repos.length > 5) {
      const filterInput = /** @type {HTMLInputElement} */ (el("input", "agent-inline-repo-filter"));
      filterInput.type = "search";
      filterInput.placeholder = t("agent.connectors.inline.selectGithubRepoFilter");
      filterInput.setAttribute("aria-label", filterInput.placeholder);
      const initial = inlineRepoFilterByRun.get(run.runId) || "";
      filterInput.value = initial;
      filterInput.addEventListener("input", () => {
        inlineRepoFilterByRun.set(run.runId, filterInput.value);
        renderRows(filterInput.value);
      });
      card.appendChild(filterInput);
      renderRows(initial);
    } else {
      renderRows("");
    }
    card.appendChild(listEl);
    return card;
  }

  async function triggerCodingAgentHandoff(run, handoff) {
    const runId = run?.runId;
    if (!runId || submitting) return;
    const currentState = codingHandoffStates.get(runId);
    if (currentState === "busy" || currentState === "completed" || handoff?.accepted === true) return;
    const state = getState();
    const epoch = state.identityEpoch;
    const expectedUserId = state.currentUser?.id || null;
    if (!expectedUserId) {
      openAuthModal();
      return;
    }

    codingHandoffStates.set(runId, "busy");
    patchInPlaceOrRepaint();

    const followUpPrompt = handoff.repo
      ? t("agent.codingHandoff.promptWithRepo", { repo: handoff.repo, summary: handoff.summary })
      : t("agent.codingHandoff.promptWithoutRepo", { summary: handoff.summary });

    await submitPrompt(followUpPrompt, {
      connectorsOverride: [],
      acceptedCodingHandoffRunId: UUID_RE.test(runId) ? runId : null,
    });
    if (isIdentityStale(epoch, expectedUserId)) return;

    if (lastError) {
      codingHandoffStates.delete(runId);
    } else {
      codingHandoffStates.set(runId, "completed");
      if (run.codingAgentHandoff && typeof run.codingAgentHandoff === "object") {
        run.codingAgentHandoff = { ...run.codingAgentHandoff, accepted: true };
      }
    }
    patchInPlaceOrRepaint();
  }

  function buildCodingAgentHandoffBar(run) {
    if (!run || run.status !== "completed") return null;
    const handoff = sanitizeCodingAgentHandoffClient(run.codingAgentHandoff, run.usedConnectors);
    if (!handoff) return null;

    const handoffState = codingHandoffStates.get(run.runId) || "idle";
    const isBusy = handoffState === "busy";
    const isDone = handoffState === "completed" || handoff.accepted === true;

    const bar = el("div", `agent-coding-handoff${isDone ? " is-completed" : ""}${isBusy ? " is-busy" : ""}`);
    bar.dataset.runId = run.runId || "";
    const text = el("p", "agent-coding-handoff-text", t("agent.codingHandoff.question"));
    const btn = /** @type {HTMLButtonElement} */ (el(
      "button",
      `agent-coding-handoff-btn${isBusy ? " is-busy" : ""}`,
      t("agent.codingHandoff.confirm")
    ));
    btn.type = "button";
    btn.disabled = isBusy || isDone;
    if (isBusy || isDone) btn.setAttribute("aria-disabled", "true");
    if (isBusy) btn.setAttribute("aria-busy", "true");
    btn.addEventListener("click", () => {
      void triggerCodingAgentHandoff(run, handoff);
    });
    bar.append(text, btn);
    return bar;
  }

  function buildLargeSourceNotice(run) {
    const noticeData = run?.largeSourceNotice;
    if (!noticeData || typeof noticeData !== "object") return null;
    const source = noticeData.source === "google-drive"
      ? "google-drive"
      : (noticeData.source === "github" ? "github" : null);
    if (!source) return null;
    if (!isRunExecuting(run.status) && run.status !== "awaiting_approval") return null;

    const notice = el("div", "agent-large-source-notice");
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.dataset.source = source;
    markEntrance(notice, run.runId ? `large-source:${run.runId}:${source}` : null);

    const icon = createSvgIcon([
      { tag: "circle", cx: 12, cy: 12, r: 9.5 },
      { d: "M12 11v5" },
      { d: "M12 8h.01" },
    ], 16, "0 0 24 24", 1.6);
    icon.classList.add("agent-large-source-notice-icon");

    const text = el(
      "p",
      "agent-large-source-notice-text",
      t(source === "google-drive" ? "agent.largeSourceNotice.googleDrive" : "agent.largeSourceNotice.github")
    );
    notice.append(icon, text);
    return notice;
  }

  function buildRunSlotDescriptors(run) {
    const lang = getLanguage();
    /** @type {Array<{ key: string, sig: string, create: () => Element, patch?: (existing: Element) => boolean }>} */
    const slots = [];

    const noticeData = run?.largeSourceNotice;
    const noticeSource = noticeData && typeof noticeData === "object"
      ? (noticeData.source === "google-drive" ? "google-drive" : (noticeData.source === "github" ? "github" : null))
      : null;
    if (noticeSource && (isRunExecuting(run.status) || run.status === "awaiting_approval")) {
      slots.push({
        key: "large-source",
        sig: stableSig({ source: noticeSource, lang }),
        create: () => buildLargeSourceNotice(run),
      });
    }

    const steps = Array.isArray(run.steps) ? run.steps : [];
    const visibleCompletedSteps = steps.filter((s) => s?.module !== "github" && s?.module !== "google-drive");
    const usedConnectors = Array.isArray(run.usedConnectors)
      ? [...new Set(run.usedConnectors.filter((id) => EXTERNAL_CONNECTOR_IDS.includes(id)))]
      : [];

    // 1. Live single-line working indicator (shows context only when actually reading context)
    if (isRunExecuting(run.status)) {
      const latestStep = steps.length > 0 ? steps[steps.length - 1] : null;
      const hintText = run.statusHintKey && run.statusHintKey.startsWith("agent.statusHints.")
        ? t(run.statusHintKey)
        : "";
      const liveText = run.status === "queued"
        ? t("agent.status.queued")
        : run.status === "retry_pending"
          ? t("agent.status.retry_pending")
          : ((run.workingNote && run.workingNote.trim())
            || (latestStep ? t(`agent.tools.${latestStep.toolName}`) : hintText || t("agent.statusHints.responding")));
      slots.push({
        key: "live-status",
        sig: stableSig({ status: run.status, liveText }),
        create: () => {
          const liveRow = el("div", "agent-live-status");
          const liveLeft = el("div", "agent-live-status-left");
          liveLeft.append(
            el("span", `agent-status-dot is-${run.status}`),
            el("span", "agent-live-status-text", liveText)
          );
          liveRow.appendChild(liveLeft);
          return liveRow;
        },
        patch: (existing) => {
          const dot = existing.querySelector(".agent-status-dot");
          const textEl = existing.querySelector(".agent-live-status-text");
          if (!(dot instanceof HTMLElement) || !(textEl instanceof HTMLElement)) return false;
          const nextDotClass = `agent-status-dot is-${run.status}`;
          if (dot.className !== nextDotClass) dot.className = nextDotClass;
          if (textEl.textContent !== liveText) textEl.textContent = liveText;
          return true;
        },
      });
    } else if (usedConnectors.length > 0) {
      // Minimal single-line indicator above the assistant message; popover contains ONLY connector logo(s).
      slots.push({
        key: "connected-apps",
        sig: stableSig({ runId: run.runId, usedConnectors, lang }),
        create: () => {
          const isOpen = openConnectedAppRunId === run.runId;
          const wrap = el("div", `agent-connected-apps-wrap${isOpen ? " is-open" : ""}`);
          wrap.dataset.runId = run.runId || "";
          const trigger = /** @type {HTMLButtonElement} */ (el(
            "button",
            "agent-connected-apps-trigger",
            formatPluralKey(t, lang, "agent.connectors.connectedApps", usedConnectors.length)
          ));
          trigger.type = "button";
          trigger.setAttribute("aria-expanded", String(isOpen));
          trigger.setAttribute("aria-haspopup", "true");
          trigger.addEventListener("click", (event) => {
            event.stopPropagation();
            setOpenConnectedAppRun(openConnectedAppRunId === run.runId ? null : run.runId);
          });

          const popover = el("div", "agent-connected-apps-popover");
          popover.setAttribute("role", "dialog");
          popover.setAttribute("aria-label", t("agent.connectors.connectedAppsMenuLabel"));
          popover.setAttribute("aria-hidden", String(!isOpen));
          if ("inert" in popover) popover.inert = !isOpen;
          for (const id of usedConnectors) {
            const meta = THIRD_PARTY_CONNECTORS.find((item) => item.id === id);
            const name = t(`agent.connectors.thirdParty.${meta?.i18nKey || id}.name`);
            const logoWrap = el("span", "agent-connected-apps-logo");
            logoWrap.setAttribute("role", "img");
            logoWrap.setAttribute("aria-label", name);
            logoWrap.title = name;
            logoWrap.appendChild(createThirdPartyBrandSvg(id, 18));
            popover.appendChild(logoWrap);
          }

          wrap.append(trigger, popover);
          return wrap;
        },
      });
    }

    if (!isRunExecuting(run.status) && visibleCompletedSteps.length > 0) {
      // 2. Collapsed-by-default thin disclosure row once finished or paused (non-GitHub steps only)
      const isExpanded = expandedRuns.has(run.runId);
      const expandedToolIds = visibleCompletedSteps.filter((s) => expandedTools.has(s.id)).map((s) => s.id);
      slots.push({
        key: "steps",
        sig: stableSig({
          runId: run.runId,
          status: run.status,
          lang,
          isExpanded,
          expandedToolIds,
          steps: visibleCompletedSteps.map((s) => ({
            id: s.id,
            module: s.module,
            toolName: s.toolName,
            count: s.count,
            detail: s.detail,
            status: s.status,
          })),
        }),
        create: () => {
          const disclosure = el("div", `agent-steps-disclosure${isExpanded ? " is-expanded" : ""}`);
          const trigger = el("button", "agent-steps-trigger");
          trigger.type = "button";
          trigger.setAttribute("aria-expanded", String(isExpanded));

          const dotStatus = run.status === "awaiting_approval"
            ? "awaiting_approval"
            : run.status === "failed" || run.status === "stopped"
              ? run.status
              : "completed";
          const labelText = visibleCompletedSteps.length === 1
            ? t(`agent.tools.${visibleCompletedSteps[0].toolName}`)
            : formatPluralKey(t, lang, "agent.stepsDone", visibleCompletedSteps.length);
          const chevron = createSvgIcon([{ d: "m6 9 6 6 6-6" }], 13);
          chevron.classList.add("agent-tool-chevron");

          trigger.append(
            el("span", `agent-status-dot is-${dotStatus}`),
            el("span", "agent-steps-trigger-label", labelText),
            chevron
          );

          trigger.addEventListener("click", () => {
            const nextOpen = !expandedRuns.has(run.runId);
            if (nextOpen) expandedRuns.add(run.runId);
            else expandedRuns.delete(run.runId);
            disclosure.classList.toggle("is-expanded", nextOpen);
            trigger.setAttribute("aria-expanded", String(nextOpen));
          });

          const collapse = el("div", "agent-accordion-panel");
          const inner = el("div", "agent-accordion-inner");
          const list = el("div", "agent-tools-list");
          for (const step of visibleCompletedSteps) list.appendChild(buildToolRow(step));
          inner.appendChild(list);
          collapse.appendChild(inner);

          disclosure.append(trigger, collapse);
          return disclosure;
        },
      });
    }

    // 3. Direct-executed mutations (when requireApproval is explicitly off)
    const directSteps = steps.filter((s) => s?.autoExecuted && s.status === "done");
    if (directSteps.length > 0) {
      slots.push({
        key: "direct",
        sig: stableSig({
          lang,
          steps: directSteps.map((s) => ({ id: s.id, toolName: s.toolName, count: s.count })),
        }),
        create: () => {
          const directList = el("div", "agent-direct-actions");
          for (const step of directSteps) {
            const row = el("div", "agent-direct-action-row");
            markEntrance(row, step.id ? `direct:${step.id}` : null);
            const iconWrap = el("span", "agent-direct-check");
            iconWrap.appendChild(createSvgIcon([{ d: "M20 6 9 17l-5-5" }], 13, "0 0 24 24", 2.2));
            const label = t(`agent.tools.${step.toolName}`);
            const countPart = step.count > 0 ? ` · ${formatPluralKey(t, lang, "agent.tools.count", step.count)}` : "";
            row.append(
              iconWrap,
              el("span", "agent-direct-action-text", `${label}${countPart}`),
              el("span", "agent-direct-action-tag", t("agent.directExecuted"))
            );
            directList.appendChild(row);
          }
          return directList;
        },
      });
    }

    // 3b. Blocked connector notice with quick link to Connectors
    const blockedIds = Array.isArray(run.blockedConnectors)
      ? run.blockedConnectors.filter((id) => CONNECTOR_IDS.includes(id))
      : [];
    if (blockedIds.length > 0) {
      slots.push({
        key: "blocked",
        sig: stableSig({ runId: run.runId, blockedIds, lang }),
        create: () => {
          const names = blockedIds.map((id) => t(`agent.connectors.items.${id}.name`)).join(", ");
          const notice = el("div", "agent-connector-notice");
          markEntrance(notice, run.runId ? `blocked:${run.runId}:${blockedIds.join(",")}` : null);
          notice.appendChild(el("span", "agent-connector-notice-text", t("agent.connectors.blockedNotice", { names })));
          const openConnBtn = el("button", "agent-pill-btn", t("agent.connectors.openButton"));
          openConnBtn.type = "button";
          openConnBtn.addEventListener("click", () => openConnectors(blockedIds[0]));
          notice.appendChild(openConnBtn);
          return notice;
        },
      });
    }

    // 4. Inline approval cards — batch card for multiple external requests from the same turn/connector,
    //    minimalist single card for single third-party tools, diff card for workspace writes
    if (Array.isArray(run.approvals) && run.approvals.length > 0) {
      const groupedApprovals = groupAgentApprovals(run.approvals);
      for (const entry of groupedApprovals) {
        if (entry.kind === "batch") {
          const isBatchBusy = entry.actions.some((a) => decidingActions.has(a.actionId));
          const key = `approval-batch:${entry.groupKey || entry.actions.map((a) => a.actionId).join(",")}`;
          slots.push({
            key,
            sig: stableSig({
              runId: run.runId,
              threadId: run.threadId,
              groupKey: entry.groupKey,
              isBatchBusy,
              lang,
              actions: entry.actions,
            }),
            create: () => {
              const selectedIds = getBatchSelection(run, entry);
              return renderA2UIBatchApprovalCard(run, entry, {
                t,
                isBusy: isBatchBusy,
                selectedIds,
                createBrandSvg: createThirdPartyBrandSvg,
                createSvgIcon,
                onToggleItem: (g) => persistBatchSelection(run, g, selectedIds),
                onToggleAll: (g) => persistBatchSelection(run, g, selectedIds),
                onApproveSelected: (r, g) => void decideApprovalBatch(r, g, "selected"),
                onRejectAll: (r, g) => void decideApprovalBatch(r, g, "reject_all"),
                markEntrance,
              });
            },
          });
        } else {
          const action = entry.action;
          const isBusy = decidingActions.has(action.actionId);
          const key = `approval:${action.actionId || "unknown"}`;
          slots.push({
            key,
            sig: stableSig({
              runId: run.runId,
              isBusy,
              lang,
              action,
            }),
            create: () => {
              if (action.kind === "external_tool") {
                return renderA2UIApprovalCard(run, action, {
                  t,
                  isBusy,
                  createBrandSvg: createThirdPartyBrandSvg,
                  createSvgIcon,
                  onApprove: (r, a) => void decideApproval(r, a, "approve"),
                  onReject: (r, a) => void decideApproval(r, a, "reject"),
                  markEntrance,
                });
              }
              const card = buildApprovalCard(run, action);
              markEntrance(card, action.actionId ? `approval:${action.actionId}` : null);
              return card;
            },
          });
        }
      }
    }

    // 4a. Locked-catalog A2UI blocks (structured run.ui, with legacy run.artifacts adapter)
    //     Separate `actions` / handoff blocks so they always render beneath the final text and above copy/like/dislike.
    const structuredUi = sanitizeA2UIBlocks(run.ui, 16);
    const a2uiBlocks = structuredUi.length > 0
      ? structuredUi
      : adaptLegacyArtifactsToA2UI(run.artifacts, t);
    const a2uiOptions = {
      t,
      renderRichText,
      createSvgIcon,
      onFollowUp: (followUpPrompt) => void submitPrompt(followUpPrompt),
      onOpenConnectors: () => openConnectors(),
      markEntrance,
      seenPrefix: run.runId ? `a2ui:${run.runId}` : "a2ui",
    };
    const { contentBlocks: mainA2uiBlocks, actionBlocks: uiActionBlocks } = splitA2UIActionsBlocks(a2uiBlocks);
    /** @type {any[]} */
    const deferredActionBlocks = [...uiActionBlocks];
    if (mainA2uiBlocks.length > 0) {
      slots.push({
        key: "a2ui-main",
        sig: stableSig({ blocks: mainA2uiBlocks, lang }),
        create: () => renderA2UIBlocks(mainA2uiBlocks, a2uiOptions) || el("div", "agent-a2ui-empty"),
      });
    }

    // 4b. Inline connector action card (Connect / Select files / Select repo)
    if (run.status !== "working" && run.connectorAction && EXTERNAL_CONNECTOR_IDS.includes(run.connectorAction.connector)) {
      const isBusy = inlineActionBusyRunId === run.runId;
      const errorMsg = inlineActionErrorByRun.get(run.runId) || "";
      slots.push({
        key: "inline-connector",
        sig: stableSig({
          runId: run.runId,
          connectorAction: run.connectorAction,
          isBusy,
          errorMsg,
          githubConnecting,
          googleDriveConnecting,
          gmailConnecting,
          notionConnecting,
          lang,
        }),
        create: () => buildInlineConnectorActionCard(run),
      });
    }

    // 5. Summary & inline fenced ```a2ui``` blocks (graceful plain-text fallback on parse errors)
    const hasSummary = Boolean(run.summary && run.summary.trim());
    if (hasSummary) {
      const segments = parseA2UIContent(run.summary, { isStreaming: run.status === "working" });
      if (run.status === "working") {
        // Only render closed inline A2UI blocks or streaming placeholder while working.
        segments.forEach((seg, segIdx) => {
          if (seg.kind === "blocks") {
            const { contentBlocks: inlineContent, actionBlocks: inlineActions } = splitA2UIActionsBlocks(seg.blocks);
            if (inlineActions.length > 0) deferredActionBlocks.push(...inlineActions);
            if (inlineContent.length > 0) {
              slots.push({
                key: `summary-inline:${segIdx}:blocks`,
                sig: stableSig({ blocks: inlineContent, lang }),
                create: () => renderA2UIBlocks(inlineContent, { ...a2uiOptions, seenPrefix: `${a2uiOptions.seenPrefix}:inline:${segIdx}` }) || el("div", "agent-a2ui-empty"),
              });
            }
          } else if (seg.kind === "streaming_placeholder") {
            slots.push({
              key: `summary-inline:${segIdx}:placeholder`,
              sig: stableSig({ lang }),
              create: () => {
                const ph = el("div", "agent-a2ui-streaming", t("agent.a2ui.streamingBlock"));
                ph.setAttribute("role", "status");
                return ph;
              },
            });
          }
        });
      } else {
        segments.forEach((seg, segIdx) => {
          if (seg.kind === "blocks") {
            const { contentBlocks: inlineContent, actionBlocks: inlineActions } = splitA2UIActionsBlocks(seg.blocks);
            if (inlineActions.length > 0) deferredActionBlocks.push(...inlineActions);
            if (inlineContent.length > 0) {
              slots.push({
                key: `summary-inline:${segIdx}:blocks`,
                sig: stableSig({ blocks: inlineContent, lang }),
                create: () => renderA2UIBlocks(inlineContent, { ...a2uiOptions, seenPrefix: `${a2uiOptions.seenPrefix}:inline:${segIdx}` }) || el("div", "agent-a2ui-empty"),
              });
            }
          } else if (seg.kind === "text" && seg.text.trim()) {
            slots.push({
              key: `summary:${segIdx}:text`,
              sig: stableSig({ text: seg.text, lang }),
              create: () => {
                const summaryWrap = el("div", "agent-summary-block");
                markEntrance(summaryWrap, run.runId ? `summary:${run.runId}:${segIdx}` : null);
                summaryWrap.appendChild(renderRichText(seg.text));
                return summaryWrap;
              },
              patch: (existing) => {
                if (!existing.classList.contains("agent-summary-block")) return false;
                existing.replaceChildren(renderRichText(seg.text));
                return true;
              },
            });
          }
        });
      }
    }

    // 5b. Handoff / follow-up actions block — always beneath final text and immediately above copy/like/dislike
    if (deferredActionBlocks.length > 0) {
      slots.push({
        key: "deferred-actions",
        sig: stableSig({ blocks: deferredActionBlocks, lang }),
        create: () => {
          const actionsEl = renderA2UIBlocks(deferredActionBlocks, {
            ...a2uiOptions,
            seenPrefix: `${a2uiOptions.seenPrefix}:actions`,
          });
          if (!actionsEl) return null;
          actionsEl.classList.add("agent-a2ui-actions-region");
          return actionsEl;
        },
      });
    }

    // 5c. Minimal GitHub serious code-issue handoff card — always above copy/like/dislike (desktop & mobile)
    const handoff = run.status === "completed" ? sanitizeCodingAgentHandoffClient(run.codingAgentHandoff, run.usedConnectors) : null;
    if (handoff) {
      const handoffState = codingHandoffStates.get(run.runId) || "idle";
      slots.push({
        key: "handoff",
        sig: stableSig({ runId: run.runId, handoff, handoffState, lang }),
        create: () => buildCodingAgentHandoffBar(run),
      });
    }

    // 6. Ask-identical reaction icons (Copy, Like, Dislike) under completed responses
    if (run.status !== "working" && (!run.connectorAction || hasSummary || a2uiBlocks.length > 0)) {
      const copyText = formatRunAsCopyText(run);
      if (copyText) {
        const currentVote = runFeedback.get(run.runId) || null;
        slots.push({
          key: "response-actions",
          sig: stableSig({ runId: run.runId, copyText, interactionId: run.interactionId || null, currentVote, lang }),
          create: () => buildRunResponseActions(run),
        });
      }
    }

    if (run.status === "failed" || run.status === "stopped") {
      const isActionCancelled = run.status === "stopped" && (run.error?.code === "GMAIL_ACTION_CANCELLED" || run.error?.code === "NOTION_ACTION_CANCELLED");
      slots.push({
        key: "error",
        sig: stableSig({ status: run.status, code: run.error?.code || null, messageKey: run.error?.messageKey || null, prompt: run.prompt || "", lang }),
        create: () => {
          const errCard = el("div", `agent-error-card${isActionCancelled ? " is-cancelled" : ""}`);
          if (isActionCancelled) {
            errCard.appendChild(buildStatusPill("stopped"));
          } else {
            errCard.appendChild(el("span", "", t(run.error?.messageKey || (run.status === "stopped" ? "agent.errors.stoppedMessage" : "agent.errors.runFailed"))));
          }
          const retryBtn = el("button", "agent-pill-btn", t("agent.retry"));
          retryBtn.type = "button";
          retryBtn.addEventListener("click", () => void submitPrompt(run.prompt));
          errCard.appendChild(retryBtn);
          return errCard;
        },
      });
    }

    return slots;
  }

  function patchRunBlock(block, run) {
    block.setAttribute("data-agent-run-id", run.runId || "");
    const slots = buildRunSlotDescriptors(run);
    const existingByKey = new Map();
    for (const child of [...block.children]) {
      const key = child.getAttribute("data-agent-slot");
      if (key) existingByKey.set(key, child);
      else child.remove();
    }

    const desiredKeys = new Set(slots.map((slot) => slot.key));
    for (const [key, node] of existingByKey) {
      if (!desiredKeys.has(key)) {
        node.remove();
        existingByKey.delete(key);
      }
    }

    let cursor = block.firstElementChild;
    for (const slot of slots) {
      let existing = existingByKey.get(slot.key);
      if (existing) {
        if (slotSigMap.get(existing) !== slot.sig) {
          const patched = typeof slot.patch === "function" ? slot.patch(existing) : false;
          if (patched) {
            slotSigMap.set(existing, slot.sig);
          } else {
            const nextNode = slot.create();
            if (!nextNode) {
              if (cursor === existing) cursor = existing.nextElementSibling;
              existing.remove();
              continue;
            }
            nextNode.setAttribute("data-agent-slot", slot.key);
            slotSigMap.set(nextNode, slot.sig);
            if (cursor === existing) cursor = nextNode;
            block.replaceChild(nextNode, existing);
            existing = nextNode;
          }
        }
        if (existing !== cursor) {
          block.insertBefore(existing, cursor);
        } else {
          cursor = cursor.nextElementSibling;
        }
      } else {
        const nextNode = slot.create();
        if (!nextNode) continue;
        nextNode.setAttribute("data-agent-slot", slot.key);
        slotSigMap.set(nextNode, slot.sig);
        block.insertBefore(nextNode, cursor);
      }
    }
  }

  function buildRunBlock(run) {
    const block = el("div", "agent-run-card");
    block.setAttribute("data-agent-run-id", run.runId || "");
    markEntrance(block, run.runId ? `run:${run.runId}` : null);
    for (const slot of buildRunSlotDescriptors(run)) {
      const node = slot.create();
      if (!node) continue;
      node.setAttribute("data-agent-slot", slot.key);
      slotSigMap.set(node, slot.sig);
      block.appendChild(node);
    }
    return block;
  }

  function buildActivityLiveSection() {
    const lang = getLanguage();
    const liveSection = el("div", "agent-activity-section");
    liveSection.setAttribute("data-agent-activity-live", "true");
    liveSection.appendChild(el("div", "agent-section-label", t("agent.activity.liveSection")));
    const liveList = el("div", "agent-history-list");
    for (const run of activeRuns.slice(0, 4)) {
      const row = el("div", `agent-history-item agent-live-row${run.threadId === activeThreadId ? " is-active" : ""}`);
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      row.addEventListener("click", () => void openThread(run.threadId));
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void openThread(run.threadId);
        }
      });
      const dot = el("span", `agent-status-dot is-${run.status || "working"}`);
      const copy = el("div", "agent-history-item-copy");
      copy.appendChild(el("span", "agent-history-item-title", cleanDisplayTitle(run.prompt)));
      const stepsCount = Array.isArray(run.steps) ? run.steps.length : 0;
      const statusText = t(`agent.status.${run.status || "working"}`);
      const metaParts = [statusText];
      if (stepsCount > 0) metaParts.push(formatPluralKey(t, lang, "agent.stepsCount", stepsCount));
      copy.appendChild(el("span", "agent-history-item-meta", metaParts.join(" · ")));
      row.append(dot, copy);
      liveList.appendChild(row);
    }
    liveSection.appendChild(liveList);
    return liveSection;
  }

  function buildActivityPanel() {
    const lang = getLanguage();
    const panel = el("aside", `agent-activity-panel${activityOpen ? " is-open" : ""}`);
    panel.setAttribute("aria-label", t("agent.activity.title"));
    panel.setAttribute("aria-hidden", String(!activityOpen));
    if ("inert" in panel) panel.inert = !activityOpen;

    panel.appendChild(el("div", "agent-sheet-handle"));

    const header = el("div", "agent-activity-header");
    header.appendChild(el("h2", "agent-activity-title", t("agent.activity.title")));
    const closeBtn = el("button", "agent-icon-btn agent-activity-close-btn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", t("agent.activity.close"));
    closeBtn.appendChild(createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 16, "0 0 24 24", 1.75));
    closeBtn.addEventListener("click", () => setActivityOpen(false));
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const body = el("div", "agent-activity-body");

    // Active background runs (only render section when runs exist, keeping panel calm)
    if (activeRuns.length > 0) {
      const liveSection = buildActivityLiveSection();
      activityLiveSigMap.set(liveSection, stableSig({
        lang,
        activeThreadId,
        runs: activeRuns.slice(0, 4).map((run) => ({
          id: run.runId,
          threadId: run.threadId,
          status: run.status || "working",
          prompt: cleanDisplayTitle(run.prompt),
          stepsCount: Array.isArray(run.steps) ? run.steps.length : 0,
        })),
      }));
      body.appendChild(liveSection);
    }

    // Isolated Agent History section with date groups
    const histSection = el("div", "agent-activity-section");
    const searchInput = /** @type {HTMLInputElement} */ (el("input", "agent-search-input"));
    searchInput.type = "search";
    searchInput.setAttribute("data-agent-focus", "activity-search");
    searchInput.placeholder = t("agent.activity.searchPlaceholder");
    searchInput.setAttribute("aria-label", searchInput.placeholder);
    searchInput.value = searchQuery;
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      renderHistoryRows(listWrap);
    });
    histSection.appendChild(searchInput);

    const listWrap = el("div", "agent-history-groups");
    renderHistoryRows(listWrap);
    histSection.appendChild(listWrap);

    body.appendChild(histSection);
    panel.appendChild(body);
    return panel;
  }

  function renderHistoryRows(listWrap) {
    const lang = getLanguage();
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? threads.filter((item) => String(item.title || "").toLowerCase().includes(q))
      : threads;
    const sig = stableSig({
      lang,
      q,
      activeThreadId,
      items: filtered.map((item) => ({
        id: item.id,
        title: item.title || "",
        status: item.status || "idle",
        updatedAt: item.updatedAt || item.createdAt || "",
        pendingApprovalCount: item.pendingApprovalCount || 0,
      })),
    });
    if (historySigMap.get(listWrap) === sig && listWrap.childNodes.length > 0) return;
    historySigMap.set(listWrap, sig);
    listWrap.replaceChildren();

    if (!filtered.length) {
      listWrap.appendChild(el("div", "agent-activity-empty", t(q ? "agent.activity.emptySearch" : "agent.activity.emptyHistory")));
      return;
    }

    const buckets = { today: [], yesterday: [], earlier: [] };
    for (const item of filtered) {
      const bucket = getDateGroupKey(item.updatedAt || item.createdAt);
      buckets[bucket].push(item);
    }

    for (const key of ["today", "yesterday", "earlier"]) {
      const items = buckets[key];
      if (!items.length) continue;
      const group = el("div", "agent-history-group");
      group.appendChild(el("div", "agent-section-label agent-history-group-label", t(`agent.activity.groups.${key}`)));
      const list = el("div", "agent-history-list");

      for (const item of items) {
        const row = el("div", `agent-history-item${item.id === activeThreadId ? " is-active" : ""}`);
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        row.addEventListener("click", () => void openThread(item.id));
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            void openThread(item.id);
          }
        });

        const dot = el("span", `agent-status-dot is-${item.status || "idle"}`);
        const copy = el("div", "agent-history-item-copy");
        copy.appendChild(el("span", "agent-history-item-title", cleanDisplayTitle(item.title) || t("agent.activity.threadDefault")));
        const timeStr = item.updatedAt
          ? (key === "earlier" ? formatDate(new Date(item.updatedAt)) : formatTime(new Date(item.updatedAt)))
          : "";
        const metaParts = [timeStr];
        if (item.pendingApprovalCount > 0) metaParts.unshift(t("agent.activity.pendingCount", { count: item.pendingApprovalCount }));
        copy.appendChild(el("span", "agent-history-item-meta", metaParts.filter(Boolean).join(" · ")));

        const delBtn = el("button", "agent-history-delete");
        delBtn.type = "button";
        delBtn.setAttribute("aria-label", t("agent.activity.deleteThread"));
        delBtn.append(
          createSvgIcon([
            { d: "M3 6h18" },
            { d: "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" },
            { d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" },
            { d: "M10 11v6M14 11v6" },
          ], 14, "0 0 24 24", 1.5),
          el("span", "agent-delete-tooltip", t("agent.activity.deleteThread"))
        );
        delBtn.addEventListener("click", (event) => void deleteThread(item.id, event));

        row.append(dot, copy, delBtn);
        list.appendChild(row);
      }

      group.appendChild(list);
      listWrap.appendChild(group);
    }
  }

  function populateSidebarRunsList(runsList, { isGuest, personalizationOff }) {
    const lang = getLanguage();
    const seenIds = new Set();
    const liveRuns = (!isGuest && !personalizationOff) ? activeRuns.filter((r) => r?.threadId).slice(0, 3) : [];
    for (const run of liveRuns) seenIds.add(run.threadId);
    const recentThreads = (!isGuest && !personalizationOff)
      ? threads.filter((item) => item?.id && !seenIds.has(item.id)).slice(0, 8)
      : [];
    const sig = stableSig({
      lang,
      isGuest,
      personalizationOff,
      activeThreadId,
      liveRuns: liveRuns.map((run) => ({
        threadId: run.threadId,
        status: run.status || "working",
        prompt: cleanDisplayTitle(run.prompt) || "",
      })),
      recentThreads: recentThreads.map((item) => ({
        id: item.id,
        title: item.title || "",
        status: item.status || "idle",
        updatedAt: item.updatedAt || item.createdAt || "",
        pendingApprovalCount: item.pendingApprovalCount || 0,
      })),
    });
    if (sidebarRunsSigMap.get(runsList) === sig && runsList.childNodes.length > 0) return;
    sidebarRunsSigMap.set(runsList, sig);
    runsList.replaceChildren();

    if (isGuest) {
      runsList.appendChild(el("div", "agent-sb-empty", t("agent.sidebar.emptyGuest")));
    } else if (personalizationOff) {
      runsList.appendChild(el("div", "agent-sb-empty", t("agent.activity.noLiveRun")));
    } else if (!liveRuns.length && !recentThreads.length) {
      runsList.appendChild(el("div", "agent-sb-empty", t("agent.activity.emptyHistory")));
    } else {
      for (const run of liveRuns) {
        const row = el("div", `agent-sb-run-item is-live${run.threadId === activeThreadId ? " is-active" : ""}`);
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        row.addEventListener("click", () => {
          if (isDrawerViewport()) setSidebarDrawerOpen(false);
          void openThread(run.threadId);
        });
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (isDrawerViewport()) setSidebarDrawerOpen(false);
            void openThread(run.threadId);
          }
        });
        row.appendChild(el("span", `agent-status-dot is-${run.status || "working"}`));
        const copy = el("div", "agent-sb-run-copy");
        copy.append(
          el("span", "agent-sb-run-title", cleanDisplayTitle(run.prompt) || t("agent.activity.threadDefault")),
          el("span", "agent-sb-run-meta", t(`agent.status.${run.status || "working"}`))
        );
        row.appendChild(copy);
        runsList.appendChild(row);
      }

      for (const item of recentThreads) {
        const row = el("div", `agent-sb-run-item${item.id === activeThreadId ? " is-active" : ""}`);
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        row.addEventListener("click", () => {
          if (isDrawerViewport()) setSidebarDrawerOpen(false);
          void openThread(item.id);
        });
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (isDrawerViewport()) setSidebarDrawerOpen(false);
            void openThread(item.id);
          }
        });
        row.appendChild(el("span", `agent-status-dot is-${item.status || "idle"}`));
        const copy = el("div", "agent-sb-run-copy");
        const bucket = getDateGroupKey(item.updatedAt || item.createdAt);
        const timeStr = item.updatedAt
          ? (bucket === "earlier" ? formatDate(new Date(item.updatedAt)) : formatTime(new Date(item.updatedAt)))
          : "";
        const metaParts = [timeStr];
        if (item.pendingApprovalCount > 0) metaParts.unshift(t("agent.activity.pendingCount", { count: item.pendingApprovalCount }));
        copy.append(
          el("span", "agent-sb-run-title", cleanDisplayTitle(item.title) || t("agent.activity.threadDefault")),
          el("span", "agent-sb-run-meta", metaParts.filter(Boolean).join(" · "))
        );
        const delBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-run-delete"));
        delBtn.type = "button";
        delBtn.setAttribute("aria-label", t("agent.activity.deleteThread"));
        delBtn.appendChild(createSvgIcon([{ d: "M18 6 6 18M6 6l12 12" }], 13, "0 0 24 24", 2));
        delBtn.addEventListener("click", (event) => void deleteThread(item.id, event));
        row.append(copy, delBtn);
        runsList.appendChild(row);
      }
    }
  }

  function buildAdaptiveSidebar() {
    const state = getState();
    const user = state?.currentUser || null;
    const isGuest = !user;
    const personalizationOff = !isGuest && !isPersonalizationEnabled();
    const lang = getLanguage();
    const isDrawer = isDrawerViewport();
    const savedStrategiesCount = Array.isArray(state?.savedStrategies) ? state.savedStrategies.length : 0;

    const aside = el(
      "aside",
      `agent-adaptive-sidebar${sidebarCollapsed ? " is-collapsed" : ""}${sidebarDrawerOpen ? " is-drawer-open" : ""}`
    );
    aside.setAttribute("aria-label", t("agent.sidebar.label"));
    if (isDrawer) {
      aside.setAttribute("aria-hidden", String(!sidebarDrawerOpen));
      if ("inert" in aside) aside.inert = !sidebarDrawerOpen;
    }

    // Top bar: Brand + Desktop collapse toggle / Mobile close button
    const top = el("div", "agent-sb-top");
    const brandBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-brand"));
    brandBtn.type = "button";
    brandBtn.setAttribute("aria-label", "Helmer");
    brandBtn.addEventListener("click", () => handleSidebarNav("home"));
    const brandLogo = /** @type {HTMLImageElement} */ (el("img", "agent-sb-brand-logo"));
    brandLogo.src = "/MarketifyAINewFavicon.png?v=4";
    brandLogo.alt = "Helmer";
    brandLogo.width = 24;
    brandLogo.height = 24;
    brandLogo.decoding = "async";
    const brandWord = el("span", "agent-sb-brand-word", "Helmer");
    brandBtn.append(brandLogo, brandWord);

    const collapseBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-icon-btn agent-sb-collapse-btn"));
    collapseBtn.type = "button";
    const collapseLabel = t(sidebarCollapsed ? "agent.sidebar.expand" : "agent.sidebar.collapse");
    collapseBtn.setAttribute("aria-label", collapseLabel);
    collapseBtn.setAttribute("aria-expanded", String(!sidebarCollapsed));
    collapseBtn.setAttribute("data-tooltip", collapseLabel);
    collapseBtn.appendChild(createSvgIcon([
      { tag: "rect", x: 3, y: 3, width: 18, height: 18, rx: 2 },
      { d: "M9 3v18" },
      { d: "m16 15-3-3 3-3", class: "agent-sb-collapse-arrow" },
    ], 17, "0 0 24 24", 1.75));
    collapseBtn.addEventListener("click", () => setSidebarCollapsed(!sidebarCollapsed));

    const closeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-icon-btn agent-sb-close-btn"));
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", t("agent.sidebar.closeMenu"));
    closeBtn.appendChild(createSvgIcon([{ d: "m18 6-12 12M6 6l12 12" }], 18, "0 0 24 24", 1.9));
    closeBtn.addEventListener("click", () => setSidebarDrawerOpen(false));

    top.append(brandBtn, collapseBtn, closeBtn);
    aside.appendChild(top);

    // Scrollable inner region
    const scrollWrap = el("div", "agent-sb-scroll");

    // Primary navigation: compact & clear (Chat, Planner, Deep Research, Agent active, More)
    const nav = el("nav", "agent-sb-nav");
    nav.setAttribute("aria-label", t("agent.sidebar.label"));

    const makeNavItem = ({ label, iconNodes, active = false, onClick, badgeText = "", className = "" }) => {
      const btn = /** @type {HTMLButtonElement} */ (el("button", `agent-sb-item${active ? " is-active" : ""}${className ? ` ${className}` : ""}`));
      btn.type = "button";
      btn.setAttribute("data-tooltip", label);
      btn.setAttribute("aria-label", label);
      if (active) btn.setAttribute("aria-current", "page");
      btn.append(
        createSvgIcon(iconNodes, 18, "0 0 24 24", 1.75),
        el("span", "agent-sb-item-label", label)
      );
      if (badgeText) {
        btn.appendChild(el("span", "agent-sb-item-count", badgeText));
      }
      btn.addEventListener("click", onClick);
      return btn;
    };

    nav.appendChild(makeNavItem({
      label: t("nav.askChat"),
      iconNodes: [{ d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
      onClick: () => handleSidebarNav("chat"),
    }));
    nav.appendChild(makeNavItem({
      label: t("nav.planner"),
      iconNodes: [
        { tag: "rect", x: 3, y: 4, width: 18, height: 18, rx: 2 },
        { d: "M8 2v4M16 2v4M3 10h18" },
        { d: "M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01" },
      ],
      onClick: () => handleSidebarNav("planner"),
    }));
    nav.appendChild(makeNavItem({
      label: t("nav.deepResearch"),
      iconNodes: [
        { d: "m10.065 12.493-6.18 1.318a.934.934 0 0 1-1.108-.702l-.537-2.15a1.07 1.07 0 0 1 .691-1.265l13.504-4.44" },
        { d: "m13.56 11.747 4.332-.924" },
        { d: "m16 21-3.105-6.21" },
        { d: "M16.485 5.94a2 2 0 0 1 1.455-2.425l1.09-.272a1 1 0 0 1 1.212.727l1.515 6.06a1 1 0 0 1-.727 1.213l-1.09.272a2 2 0 0 1-2.425-1.455z" },
        { d: "m6.158 8.633 1.114 4.456" },
        { d: "m8 21 3.105-6.21" },
        { tag: "circle", cx: 12, cy: 13, r: 2 },
      ],
      onClick: () => handleSidebarNav("deep-research"),
    }));
    // Calm, minimalist active Agent item — NO New / Beta badge clutter
    const agentItem = makeNavItem({
      label: t("nav.agent"),
      active: true,
      iconNodes: [{ tag: "polygon", points: "12 2.5 14.6 9.4 21.5 12 14.6 14.6 12 21.5 9.4 14.6 2.5 12 9.4 9.4" }],
      onClick: () => {
        if (isDrawerViewport()) setSidebarDrawerOpen(false);
        if (activeThread || connectorsOpen) startNewThreadAnimated();
      },
    });
    if (activeRuns.length > 0 && !isGuest && !personalizationOff) {
      const liveStatus = activeRuns.some((r) => r.status === "awaiting_approval") ? "awaiting_approval" : "working";
      agentItem.appendChild(el("span", `agent-sb-live-dot is-${liveStatus}`));
    }
    nav.appendChild(agentItem);

    // More group (Archive folded here contextually, plus Search, Install, What's new, FAQ)
    const moreGroup = el("div", "agent-sb-more-group");
    const moreToggle = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-item agent-sb-more-toggle"));
    moreToggle.type = "button";
    moreToggle.setAttribute("aria-expanded", String(sidebarMoreOpen));
    moreToggle.setAttribute("data-tooltip", t("agent.sidebar.more"));
    moreToggle.setAttribute("aria-label", t("agent.sidebar.more"));
    moreToggle.append(
      createSvgIcon([
        { tag: "circle", cx: 5, cy: 12, r: 1.5, fill: "currentColor" },
        { tag: "circle", cx: 12, cy: 12, r: 1.5, fill: "currentColor" },
        { tag: "circle", cx: 19, cy: 12, r: 1.5, fill: "currentColor" },
      ], 18, "0 0 24 24", 1.75),
      el("span", "agent-sb-item-label", t("agent.sidebar.more")),
      createSvgIcon([{ d: "m6 9 6 6 6-6" }], 14, "0 0 24 24", 2)
    );
    const moreMenu = el("div", "agent-sb-more-menu");
    moreMenu.hidden = !sidebarMoreOpen || sidebarCollapsed;

    moreToggle.addEventListener("click", () => {
      if (sidebarCollapsed && !isDrawerViewport()) {
        setSidebarCollapsed(false);
        sidebarMoreOpen = true;
        moreMenu.hidden = false;
        moreToggle.setAttribute("aria-expanded", "true");
        return;
      }
      sidebarMoreOpen = !sidebarMoreOpen;
      moreMenu.hidden = !sidebarMoreOpen;
      moreToggle.setAttribute("aria-expanded", String(sidebarMoreOpen));
    });

    moreMenu.appendChild(makeNavItem({
      label: t("nav.archive"),
      badgeText: savedStrategiesCount > 0 ? String(savedStrategiesCount) : "",
      className: "is-sub",
      iconNodes: [
        { tag: "rect", x: 2, y: 3, width: 20, height: 5, rx: 1 },
        { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" },
        { d: "M10 12h4" },
      ],
      onClick: () => handleSidebarNav("archive"),
    }));
    moreMenu.appendChild(makeNavItem({
      label: t("ui.search"),
      className: "is-sub",
      iconNodes: [
        { tag: "circle", cx: 11, cy: 11, r: 7.5 },
        { d: "m16.5 16.5 4.5 4.5" },
      ],
      onClick: () => handleSidebarNav("search"),
    }));
    moreMenu.appendChild(makeNavItem({
      label: t("nav.installApp"),
      className: "is-sub",
      iconNodes: [
        { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
        { d: "m7 10 5 5 5-5M12 15V3" },
      ],
      onClick: () => handleSidebarNav("install"),
    }));
    moreMenu.appendChild(makeNavItem({
      label: t("nav.whatsNew"),
      className: "is-sub",
      iconNodes: [
        { d: "m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" },
      ],
      onClick: () => handleSidebarNav("whats-new"),
    }));
    moreMenu.appendChild(makeNavItem({
      label: "FAQ",
      className: "is-sub",
      iconNodes: [
        { tag: "circle", cx: 12, cy: 12, r: 10 },
        { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" },
        { d: "M12 17h.01" },
      ],
      onClick: () => handleSidebarNav("faq"),
    }));
    moreGroup.append(moreToggle, moreMenu);
    nav.appendChild(moreGroup);

    scrollWrap.appendChild(nav);

    // Compact rail-only Activity button (shown when collapsed on desktop)
    const railActivityBtn = /** @type {HTMLButtonElement} */ (el("button", `agent-sb-item agent-sb-rail-activity${activityOpen ? " is-active" : ""}`));
    railActivityBtn.type = "button";
    railActivityBtn.setAttribute("data-tooltip", t("agent.activity.title"));
    railActivityBtn.setAttribute("aria-label", t("agent.activity.title"));
    railActivityBtn.appendChild(createSvgIcon([{ tag: "circle", cx: 12, cy: 12, r: 9 }, { d: "M12 7v5l3 2" }], 18, "0 0 24 24", 1.75));
    if (activeRuns.length > 0 && !isGuest && !personalizationOff) {
      railActivityBtn.appendChild(el("span", "agent-sb-rail-badge", String(activeRuns.length)));
    }
    railActivityBtn.addEventListener("click", () => {
      if (!isGuest && !personalizationOff) setActivityOpen(!activityOpen);
    });
    scrollWrap.appendChild(railActivityBtn);

    // Contextual Agent Recent Runs / Activity Section (synced with top-right Activity pill button)
    const runsSection = el("div", "agent-sb-runs");
    const runsHeader = el("div", "agent-sb-runs-header");
    const runsLabelWrap = el("div", "agent-sb-runs-label-wrap");
    runsLabelWrap.appendChild(el("span", "agent-sb-section-label", t("agent.sidebar.recentRuns")));
    if (activeRuns.length > 0 && !isGuest && !personalizationOff) {
      runsLabelWrap.appendChild(el("span", "agent-sb-live-pill", String(activeRuns.length)));
    }
    runsHeader.appendChild(runsLabelWrap);
    if (!isGuest && !personalizationOff) {
      const openActivityBtn = /** @type {HTMLButtonElement} */ (el("button", `agent-sb-view-activity-btn${activityOpen ? " is-active" : ""}`));
      openActivityBtn.type = "button";
      openActivityBtn.setAttribute("aria-label", t("agent.activity.title"));
      openActivityBtn.setAttribute("data-tooltip", t("agent.activity.title"));
      openActivityBtn.appendChild(createSvgIcon([{ tag: "circle", cx: 12, cy: 12, r: 9 }, { d: "M12 7v5l3 2" }], 14, "0 0 24 24", 1.75));
      openActivityBtn.addEventListener("click", () => {
        if (isDrawerViewport()) setSidebarDrawerOpen(false);
        setActivityOpen(!activityOpen);
      });
      runsHeader.appendChild(openActivityBtn);
    }
    runsSection.appendChild(runsHeader);

    const runsList = el("div", "agent-sb-runs-list");
    populateSidebarRunsList(runsList, { isGuest, personalizationOff });
    runsSection.appendChild(runsList);
    if (!isGuest && !personalizationOff && threads.length > 8) {
      const viewAllBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-view-all", `${t("agent.sidebar.viewAllActivity")} (${threads.length})`));
      viewAllBtn.type = "button";
      viewAllBtn.addEventListener("click", () => {
        if (isDrawerViewport()) setSidebarDrawerOpen(false);
        setActivityOpen(true);
      });
      runsSection.appendChild(viewAllBtn);
    }
    scrollWrap.appendChild(runsSection);
    aside.appendChild(scrollWrap);

    // Footer: Theme & Language quick controls + Profile button
    const footer = el("div", "agent-sb-footer");
    const utils = el("div", "agent-sb-utils");

    const isDark = document.documentElement.classList.contains("dark") || document.documentElement.getAttribute("data-theme") === "dark";
    const themeBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-icon-btn agent-sb-theme-btn"));
    themeBtn.type = "button";
    const themeLabel = t(isDark ? "agent.sidebar.lightMode" : "agent.sidebar.darkMode");
    themeBtn.setAttribute("aria-label", themeLabel);
    themeBtn.setAttribute("data-tooltip", themeLabel);
    themeBtn.appendChild(createSvgIcon(
      isDark
        ? [
          { tag: "circle", cx: 12, cy: 12, r: 4 },
          { d: "M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" },
        ]
        : [{ d: "M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z" }],
      17,
      "0 0 24 24",
      1.75
    ));
    themeBtn.addEventListener("click", () => {
      onNavigate("theme", themeBtn);
      requestAnimationFrame(() => repaint());
    });

    const langBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-icon-btn agent-sb-lang-btn"));
    langBtn.type = "button";
    langBtn.setAttribute("aria-label", t("nav.languageToggle"));
    langBtn.setAttribute("data-tooltip", t("nav.languageToggle"));
    langBtn.appendChild(el("span", "agent-sb-lang-code", String(lang || "az").toUpperCase()));
    langBtn.addEventListener("click", () => onNavigate("language", langBtn));

    utils.append(themeBtn, langBtn);

    const profileBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-profile"));
    profileBtn.type = "button";
    const displayName = user?.name || user?.email || "Helmer";
    const avatarInitial = String(displayName).trim().charAt(0).toUpperCase() || "H";
    profileBtn.setAttribute("aria-haspopup", "dialog");
    profileBtn.setAttribute("aria-label", displayName);
    profileBtn.setAttribute("data-tooltip", displayName);
    const avatar = el("span", "agent-sb-avatar", avatarInitial);
    const pText = el("div", "agent-sb-profile-text");
    pText.append(
      el("strong", "", displayName),
      el("span", "", user ? t("brand.personalAccount") : t("agent.guest.action"))
    );
    profileBtn.append(
      avatar,
      pText,
      createSvgIcon([{ d: "m9 18 6-6-6-6" }], 14, "0 0 24 24", 2)
    );
    profileBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (isDrawerViewport()) setSidebarDrawerOpen(false);
      onNavigate("account", profileBtn);
    });

    footer.append(utils, profileBtn);
    aside.appendChild(footer);
    return aside;
  }

  function render(container) {
    rootContainer = container;
    container.replaceChildren();

    const state = getState();
    const isGuest = !state?.currentUser;
    const personalizationOff = !isGuest && !isPersonalizationEnabled();
    const isMobile = isMobileViewport();
    const activeMessages = Array.isArray(activeThread?.messages) ? activeThread.messages : [];
    const isZeroState = !activeThread && !loadingThread && !connectorsOpen;
    const hasRunWorkspace = !isGuest && !personalizationOff;

    const containerClasses = ["workspace", "workspace-agent"];
    if (hasRunWorkspace && isZeroState) containerClasses.push("is-empty");
    else if (hasRunWorkspace && !connectorsOpen) containerClasses.push("has-messages");
    container.className = containerClasses.join(" ");

    const shellClasses = ["agent-shell"];
    if (sidebarCollapsed) shellClasses.push("is-sidebar-collapsed");
    if (isMobile) {
      shellClasses.push("ask-shell");
      if (hasRunWorkspace && isZeroState) shellClasses.push("is-empty");
      else if (hasRunWorkspace && !connectorsOpen) shellClasses.push("has-messages");
    }
    const shell = el("div", shellClasses.join(" "));
    const sidebarBackdrop = el("div", `agent-sb-backdrop${sidebarDrawerOpen ? " is-open" : ""}`);
    sidebarBackdrop.setAttribute("aria-hidden", String(!sidebarDrawerOpen));
    sidebarBackdrop.addEventListener("click", () => setSidebarDrawerOpen(false));
    shell.appendChild(buildAdaptiveSidebar());
    shell.appendChild(sidebarBackdrop);
    const main = el("div", "agent-main");

    if (hasRunWorkspace && isZeroState) {
      if (!ambientIntroStartedAt) {
        ambientIntroStartedAt = Date.now();
      }
      const elapsed = Math.max(0, Date.now() - ambientIntroStartedAt);
      const showIntro = elapsed < 2500 && !prefersReducedMotion();
      const ambientStage = el("div", `agent-ambient-stage${showIntro ? " is-intro" : ""}`);
      ambientStage.setAttribute("aria-hidden", "true");
      if (showIntro && elapsed > 0) {
        ambientStage.style.setProperty("--agent-ambient-offset", `${-elapsed}ms`);
      }
      const ambientGlow = el("div", "agent-ambient-glow");
      const dotMatrix = el("div", "agent-dot-matrix");
      ambientStage.append(ambientGlow, dotMatrix);
      main.appendChild(ambientStage);
    } else {
      ambientIntroStartedAt = 0;
    }

    // Top bar: left (menu toggle + active run status) | center (H logo + Agent pill) | right (Activity)
    const topbar = el("header", "agent-topbar");
    const left = el("div", "agent-topbar-left");
    const menuBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-sb-menu-btn"));
    menuBtn.type = "button";
    menuBtn.setAttribute("aria-label", t("agent.sidebar.openMenu"));
    menuBtn.setAttribute("aria-expanded", String(sidebarDrawerOpen));
    menuBtn.appendChild(createSvgIcon([
      { d: "M4 7h16" },
      { d: "M4 12h16" },
      { d: "M4 17h16" },
    ], 19, "0 0 24 24", 1.9));
    menuBtn.addEventListener("click", () => setSidebarDrawerOpen(!sidebarDrawerOpen));
    left.appendChild(menuBtn);
    if (hasRunWorkspace && activeThread) {
      if (activeThread.title) {
        left.appendChild(el("span", "agent-topbar-title", cleanDisplayTitle(activeThread.title)));
      }
      if (activeThread.status && activeThread.status !== "idle") {
        left.appendChild(buildStatusPill(activeThread.status));
      }
    }
    topbar.appendChild(left);

    const brand = el("div", "agent-topbar-brand");
    const srTitle = el("h1", "sr-only", t("agent.title"));
    const logo = /** @type {HTMLImageElement} */ (el("img", "brand-logo agent-topbar-logo"));
    logo.src = "/MarketifyAINewFavicon.png?v=4";
    logo.alt = "Helmer";
    logo.width = 44;
    logo.height = 44;
    logo.decoding = "async";
    brand.append(srTitle, logo, el("span", "agent-topbar-pill", t("nav.agent")));
    topbar.appendChild(brand);

    const actions = el("div", "agent-topbar-actions");
    if (hasRunWorkspace) {
      if (activeThread || connectorsOpen) {
        const newBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-icon-btn agent-new-chat-btn"));
        newBtn.type = "button";
        newBtn.setAttribute("aria-label", t("agent.newChat"));
        newBtn.append(
          createSvgIcon([
            { d: "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" },
            { d: "M7 5a9 9 0 0 0-4 8 9 9 0 0 0 9 9 9 9 0 0 0 8.5-5" },
          ], 17, "0 0 24 24", 1.75),
          el("span", "agent-icon-tooltip", t("agent.newChat"))
        );
        newBtn.addEventListener("click", startNewThreadAnimated);
        actions.appendChild(newBtn);
      }

      const actBtn = el("button", `agent-pill-btn agent-activity-toggle${activityOpen ? " is-active" : ""}`);
      actBtn.type = "button";
      actBtn.setAttribute("data-agent-activity-toggle", "true");
      actBtn.setAttribute("aria-expanded", String(activityOpen));
      actBtn.setAttribute("aria-label", t("agent.activity.title"));
      actBtn.title = t("agent.activity.title");
      actBtn.append(
        createSvgIcon([{ tag: "circle", cx: 12, cy: 12, r: 9 }, { d: "M12 7v5l3 2" }], 14),
        el("span", "agent-activity-btn-label", t("agent.activity.title"))
      );
      if (activeRuns.length > 0) {
        actBtn.appendChild(el("span", "agent-activity-count", String(activeRuns.length)));
      }
      actBtn.addEventListener("click", () => setActivityOpen(!activityOpen));
      actions.appendChild(actBtn);
    }
    topbar.appendChild(actions);
    main.appendChild(topbar);

    const scroll = el("div", "agent-scroll");
    scroll.addEventListener("scroll", () => {
      topbar.classList.toggle("is-scrolled", scroll.scrollTop > 4);
    }, { passive: true });

    if (isGuest) {
      const guestCard = el("div", "agent-guest-card");
      guestCard.append(
        el("h2", "", t("agent.guest.title")),
        el("p", "", t("agent.guest.description"))
      );
      const cta = el("button", "agent-pill-btn is-primary", t("agent.guest.action"));
      cta.type = "button";
      cta.addEventListener("click", openAuthModal);
      guestCard.appendChild(cta);
      scroll.appendChild(guestCard);
      main.appendChild(scroll);
      shell.appendChild(main);
      container.appendChild(shell);
      return;
    }

    if (personalizationOff) {
      stopLiveSync();
      const gate = el("div", "agent-personalization-gate");
      gate.setAttribute("role", "region");
      gate.setAttribute("aria-label", t("agent.personalizationGate.title"));
      gate.append(
        el("h2", "agent-personalization-gate-title", t("agent.personalizationGate.title")),
        el("p", "agent-personalization-gate-desc", t("agent.personalizationGate.description"))
      );
      const settingsBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-pill-btn is-primary agent-personalization-gate-btn", t("agent.personalizationGate.action")));
      settingsBtn.type = "button";
      settingsBtn.addEventListener("click", openPersonalizationSettings);
      gate.appendChild(settingsBtn);
      scroll.appendChild(gate);
      main.appendChild(scroll);
      shell.appendChild(main);
      container.appendChild(shell);
      return;
    }

    if (connectorsOpen) {
      scroll.appendChild(buildConnectorsView());
    } else if (loadingThread) {
      scroll.appendChild(el("div", "agent-activity-empty", t("agent.activity.loading")));
    } else if (isZeroState) {
      const isTyping = draft.trim().length > 0;
      const zero = el("div", `agent-zero-state${animateZeroEnter ? " is-entering" : ""}${isTyping ? " is-typing" : ""}`);
      animateZeroEnter = false;
      zero.append(
        el("h2", "agent-zero-heading", t("agent.zeroTitle")),
        el("p", "agent-zero-subtitle", t("agent.zeroSubtitle"))
      );

      const cards = buildDynamicZeroCards({
        state,
        connectors,
        t,
        lang: getLanguage(),
      });
      currentZeroCards = cards;
      const cardsWrap = el("div", "agent-zero-cards-wrap");
      cardsWrap.setAttribute("aria-hidden", String(isTyping));
      if ("inert" in cardsWrap) cardsWrap.inert = isTyping;
      const cardsInner = el("div", "agent-zero-cards-inner");
      const grid = el("div", "agent-zero-cards");
      const appsCard = {
        id: "apps",
        title: t("agent.zeroAppsCardTitle"),
        subtitle: new Intl.ListFormat(getLanguage()).format([
          t("agent.connectors.thirdParty.github.name"),
          t("agent.connectors.thirdParty.googleDrive.name"),
          t("agent.connectors.thirdParty.gmail.name"),
          t("agent.connectors.thirdParty.notion.name"),
        ]),
      };
      for (const card of [...cards, appsCard]) {
        const cardBtn = /** @type {HTMLButtonElement} */ (el("button", "agent-zero-card"));
        cardBtn.type = "button";
        cardBtn.setAttribute("data-agent-zero-card", card.id);
        const iconWrap = el("span", "agent-zero-card-icon");
        if (card.id === "apps") {
          iconWrap.classList.add("agent-zero-card-app-logos");
          iconWrap.setAttribute("aria-hidden", "true");
          iconWrap.append(
            createThirdPartyBrandSvg("github", 16),
            createThirdPartyBrandSvg("googleDrive", 16),
            createThirdPartyBrandSvg("gmail", 16),
            createThirdPartyBrandSvg("notion", 16)
          );
        } else {
          iconWrap.appendChild(zeroCardIcon(card.id));
        }
        cardBtn.append(
          iconWrap,
          el("span", "agent-zero-card-title", card.title),
          el("span", "agent-zero-card-subtitle", card.subtitle)
        );
        if ("prompt" in card) {
          cardBtn.dataset.prompt = card.prompt;
          cardBtn.addEventListener("click", () => {
            const latestCard = currentZeroCards.find((item) => item.id === card.id);
            void submitPrompt(latestCard?.prompt || cardBtn.dataset.prompt || card.prompt);
          });
        } else {
          cardBtn.addEventListener("click", () => openConnectors());
        }
        grid.appendChild(cardBtn);
      }
      cardsInner.appendChild(grid);
      cardsWrap.appendChild(cardsInner);
      zero.appendChild(cardsWrap);

      if (lastError) {
        const err = el("div", "agent-error-card");
        err.style.marginTop = "16px";
        err.style.width = "100%";
        err.appendChild(el("span", "", lastError));
        zero.appendChild(err);
      }

      if (activeRuns.length > 0) {
        const resumeBtn = el("button", "agent-pill-btn", `${t("agent.openActiveRun")} (${activeRuns.length})`);
        resumeBtn.type = "button";
        resumeBtn.setAttribute("data-agent-resume-run", "true");
        resumeBtn.style.marginTop = "20px";
        resumeBtn.addEventListener("click", () => void openThread(activeRuns[0].threadId));
        zero.appendChild(resumeBtn);
      }

      scroll.appendChild(zero);
    } else {
      const threadWrap = el("div", "agent-thread");
      activeMessages.forEach((msg, idx) => {
        if (msg.role === "user") {
          const reqEl = el("div", "agent-user-request", msg.content);
          reqEl.setAttribute("data-agent-msg-key", `user:${idx}`);
          msgSigMap.set(reqEl, stableSig({ role: "user", content: msg.content }));
          markEntrance(reqEl, `user:${activeThread?.id || "new"}:${idx}`);
          threadWrap.appendChild(reqEl);
        } else if (msg.type === "agent_run" && msg.agentRun) {
          const runEl = buildRunBlock(msg.agentRun);
          runEl.setAttribute("data-agent-msg-key", `run:${idx}`);
          threadWrap.appendChild(runEl);
        }
      });
      if (lastError) {
        const err = el("div", "agent-error-card");
        err.setAttribute("data-agent-msg-key", "thread-error");
        msgSigMap.set(err, stableSig({ error: lastError }));
        err.appendChild(el("span", "", lastError));
        threadWrap.appendChild(err);
      }
      scroll.appendChild(threadWrap);
    }

    main.appendChild(scroll);

    if (!loadingThread && !connectorsOpen) {
      const dock = el("div", `${isMobile ? "ask-composer-area " : ""}agent-composer-dock${animateDockEnter ? " is-entering" : ""}`);
      animateDockEnter = false;
      const dockInner = el("div", "agent-composer-dock-inner");
      if (isZeroState && recoveryNotice) {
        const recoveryBanner = buildRecoveryBanner();
        if (recoveryBanner) dockInner.appendChild(recoveryBanner);
      }
      dockInner.appendChild(buildComposer({ isZeroState, activeRun: isZeroState ? null : getLatestRunFromThread() }));
      const composerMeta = el("div", "ask-composer-meta");
      composerMeta.appendChild(el("p", "ask-disclaimer", t("ui.agentCanMakeMistakes")));
      dockInner.appendChild(composerMeta);
      dock.appendChild(dockInner);
      main.appendChild(dock);
    }

    shell.appendChild(main);

    const backdrop = el("div", `agent-activity-backdrop${activityOpen ? " is-open" : ""}`);
    backdrop.setAttribute("aria-hidden", String(!activityOpen));
    backdrop.addEventListener("click", () => setActivityOpen(false));
    shell.appendChild(backdrop);
    shell.appendChild(buildActivityPanel());

    container.appendChild(shell);
  }

  return {
    render,
    loadThreads,
    loadGithubStatus,
    loadGoogleDriveStatus,
    loadGmailStatus,
    loadNotionStatus,
    syncActiveRuns,
    refreshZeroCards,
    openThread,
    openConnectors,
    handleConnectorCallback,
    startNewThread,
    submitPrompt,
    clearUserState,
    getIndicatorState,
    hasActiveThread() { return Boolean(activeThreadId); },
    getSavedSessionThread() {
      try {
        const raw = sessionStorage.getItem(SESSION_THREAD_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed?.ownerId === getState()?.currentUser?.id && UUID_RE.test(parsed?.threadId || "") ? parsed.threadId : null;
      } catch {
        return null;
      }
    },
  };
}
