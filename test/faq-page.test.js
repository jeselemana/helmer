import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import { FAQ_CATEGORIES, FAQ_ITEMS, FAQ_UI } from "../public/faq-data.js";

const REQUIRED_CATEGORIES = [
  "getting-started",
  "ask",
  "build",
  "deep-research",
  "planner",
  "split-view",
  "models-reasoning",
  "background-execution",
  "usage-limits",
  "privacy-security",
  "account-support",
];

test("faq-data.js covers all 11 required categories in AZ and EN with user-facing copy", () => {
  const categoryIds = FAQ_CATEGORIES.map((c) => c.id);
  assert.equal(categoryIds[0], "all");
  for (const requiredId of REQUIRED_CATEGORIES) {
    assert.ok(categoryIds.includes(requiredId), `Missing category: ${requiredId}`);
    const count = FAQ_ITEMS.filter((item) => item.category === requiredId).length;
    assert.ok(count >= 2, `Category ${requiredId} should have at least 2 questions, found ${count}`);
  }

  for (const lang of ["az", "en"]) {
    assert.ok(FAQ_UI[lang].heroTitle);
    assert.ok(FAQ_UI[lang].searchPlaceholder);
    assert.ok(FAQ_UI[lang].emptyTitle);
  }

  const seenIds = new Set();
  const forbiddenInternalTerms = /\b(?:redis|sse|environment variable|executionId|schema validation|api endpoint)\b/i;

  for (const item of FAQ_ITEMS) {
    assert.ok(item.id && !seenIds.has(item.id), `Duplicate or missing FAQ id: ${item.id}`);
    seenIds.add(item.id);
    assert.ok(REQUIRED_CATEGORIES.includes(item.category), `Unknown category on ${item.id}: ${item.category}`);

    for (const lang of ["az", "en"]) {
      const copy = item[lang];
      assert.ok(copy?.question?.trim().length > 5, `Missing ${lang} question for ${item.id}`);
      assert.ok(Array.isArray(copy?.answer) && copy.answer.length > 0, `Missing ${lang} answer for ${item.id}`);
      const fullText = `${copy.question} ${copy.answer.join(" ")}`;
      assert.doesNotMatch(fullText, forbiddenInternalTerms, `Internal jargon found in ${item.id} (${lang})`);
    }
  }
});

test("faq.html loads theme.js synchronously before CSS and uses Helmer design tokens", async () => {
  const html = await fs.readFile(path.join(process.cwd(), "public/faq.html"), "utf8");
  const themeScript = html.match(/<script[^>]+src="\/theme\.js[^>]+>/)?.[0];
  assert.ok(themeScript, "faq.html missing theme.js");
  assert.doesNotMatch(themeScript, /\b(?:async|defer|module)\b/);
  assert.ok(html.indexOf(themeScript) < html.indexOf('rel="stylesheet"'), "theme.js must precede stylesheets");

  assert.ok(html.includes('href="/tokens.css"'));
  assert.ok(html.includes('href="/theme.css"'));
  assert.ok(html.includes('href="/faq.css"'));
  assert.ok(html.includes('<link rel="canonical" href="https://helmeros.com/faq" />'));
  assert.ok(html.includes('<meta name="robots" content="index, follow" />'));
  assert.ok(html.includes('id="btnAz"'));
  assert.ok(html.includes('id="btnEn"'));
  assert.ok(html.includes("data-theme-toggle"));
  assert.ok(html.includes('id="faqSearchInput"'));
  assert.ok(html.includes('id="faqCategories"'));
});

test("faq.js uses safe DOM construction without raw innerHTML", async () => {
  const js = await fs.readFile(path.join(process.cwd(), "public/faq.js"), "utf8");
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
  assert.doesNotMatch(js, /insertAdjacentHTML/);
});

test("server.js, auth-middleware.js, and index.html wire /faq cleanly without auth requirement", async () => {
  const serverJs = await fs.readFile(path.join(process.cwd(), "server.js"), "utf8");
  assert.match(serverJs, /app\.get\(\["\/faq",\s*"\/suallar"\]/);
  assert.match(serverJs, /public",\s*"faq\.html"/);

  const authMw = await fs.readFile(path.join(process.cwd(), "src/http/auth-middleware.js"), "utf8");
  assert.match(authMw, /"\/faq"/);

  const indexHtml = await fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.match(indexHtml, /<a[^>]+id="faqNav"[^>]+href="\/faq"/);
});

test("faq.js renders in JSDOM and supports search, category filtering, accordion, and AZ/EN switching", async () => {
  const html = await fs.readFile(path.join(process.cwd(), "public/faq.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://helmeros.com/faq?lang=en#delete-account", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevCustomEvent = globalThis.CustomEvent;

  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = window.localStorage;
  globalThis.CustomEvent = window.CustomEvent;

  try {
    await import(`../public/faq.js?test=${Date.now()}`);

    assert.equal(document.documentElement.lang, "en");
    assert.equal(document.getElementById("faqTitle").textContent, "Frequently asked questions");

    // Hash deep-link auto-opened #delete-account
    const hashItem = document.getElementById("delete-account");
    assert.ok(hashItem?.classList.contains("is-open"), "Hash-linked FAQ item should open automatically");
    assert.equal(document.getElementById("faq-trigger-delete-account")?.getAttribute("aria-expanded"), "true");

    // Accordion toggle
    const firstTrigger = document.getElementById("faq-trigger-what-is-helmer");
    assert.equal(firstTrigger.getAttribute("aria-expanded"), "false");
    firstTrigger.click();
    assert.equal(firstTrigger.getAttribute("aria-expanded"), "true");
    assert.equal(document.getElementById("faq-panel-what-is-helmer").getAttribute("aria-hidden"), "false");
    firstTrigger.click();
    assert.equal(firstTrigger.getAttribute("aria-expanded"), "false");

    // Category filter
    const plannerTab = document.querySelector('[data-category="planner"]');
    plannerTab.click();
    assert.equal(plannerTab.getAttribute("aria-selected"), "true");
    const plannerItems = document.querySelectorAll(".faq-item");
    assert.equal(plannerItems.length, FAQ_ITEMS.filter((i) => i.category === "planner").length);

    // Switch back to All and search
    document.querySelector('[data-category="all"]').click();
    const searchInput = document.getElementById("faqSearchInput");
    searchInput.value = "Split View";
    searchInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    const matchingItems = document.querySelectorAll(".faq-item");
    assert.ok(matchingItems.length >= 2 && matchingItems.length < FAQ_ITEMS.length);
    assert.equal(document.getElementById("faqResultsStatus").hidden, false);

    // No results empty state & reset
    searchInput.value = "zzzxxyyy_nomatch";
    searchInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(document.querySelectorAll(".faq-item").length, 0);
    const resetBtn = document.querySelector(".faq-empty-reset");
    assert.ok(resetBtn);
    resetBtn.click();
    assert.equal(document.querySelectorAll(".faq-item").length, FAQ_ITEMS.length);

    // Language switch to AZ
    document.getElementById("btnAz").click();
    assert.equal(document.documentElement.lang, "az");
    assert.equal(document.getElementById("faqTitle").textContent, "Tez-tez verilən suallar");
    assert.equal(window.localStorage.getItem("helmer_language"), "az");
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.CustomEvent = prevCustomEvent;
    dom.window.close();
  }
});
