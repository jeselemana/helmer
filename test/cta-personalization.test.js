import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { TRANSLATIONS } from "../public/i18n.js";

test("i18n: heroGreeting defines time-aware and rotating greetings in AZ and EN", () => {
  for (const key of ["morning", "morningAnon", "afternoon", "afternoonAnon", "evening", "eveningAnon", "hello", "helloAnon", "welcome", "welcomeAnon"]) {
    assert.ok(TRANSLATIONS.az.ask.heroGreeting[key], `AZ heroGreeting.${key} defined`);
    assert.ok(TRANSLATIONS.en.ask.heroGreeting[key], `EN heroGreeting.${key} defined`);
  }
});

test("script.js: two-tier hero renders dynamic greeting header and subtext CTA via safe element()", async () => {
  const scriptContent = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  assert.ok(scriptContent.includes("function getUserFirstName()"), "getUserFirstName function is declared in script.js");
  assert.ok(scriptContent.includes("function getHeroGreeting()"), "getHeroGreeting function is declared in script.js");
  assert.ok(scriptContent.includes("BUILD_CTA_LIST_AZ"), "BUILD_CTA_LIST_AZ is declared");
  assert.ok(scriptContent.includes("BUILD_CTA_LIST_EN"), "BUILD_CTA_LIST_EN is declared");
  assert.ok(scriptContent.includes("ASK_CTA_LIST_AZ"), "ASK_CTA_LIST_AZ is declared");
  assert.ok(scriptContent.includes("ASK_CTA_LIST_EN"), "ASK_CTA_LIST_EN is declared");

  // Frontend XSS compliance - passed to element() which sets textContent uniformly
  assert.ok(scriptContent.includes('const title = element("h1", "ask-title", inSplit ? t("split.askEmptyTitle") : getHeroGreeting());'), "Hero greeting rendered uniformly via element() safe textContent");
  assert.ok(scriptContent.includes('const subtitle = element("p", "ask-hero-subtitle", inSplit ? t("split.buildEmptyBody") : getBuildCta());'), "Build subtext CTA rendered safely");
  assert.ok(scriptContent.includes('const subtitle = element("p", "ask-hero-subtitle", inSplit ? t("split.askEmptyBody") : getAskCta());'), "Ask subtext CTA rendered safely");
});

test("style.css: hero greeting header and subtext CTA use refined two-tier hierarchy", async () => {
  const cssContent = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(cssContent.includes(".ask-title {"), ".ask-title class is defined in style.css");
  assert.ok(cssContent.includes("font-weight: 600;"), ".ask-title uses clean authoritative weight");
  assert.ok(cssContent.includes(".ask-hero-subtitle {"), ".ask-hero-subtitle class is defined in style.css");
  assert.ok(cssContent.includes("color: #64748B;"), ".ask-hero-subtitle uses muted slate");
  assert.ok(!cssContent.includes(".ask-title-name {"), "no separate class or special bold distinction for name");
});

test("hero mode switcher: Ask / Build pill switcher is wired to setMode and styled with rounded pills", async () => {
  const [scriptContent, cssContent] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8"),
  ]);

  assert.ok(scriptContent.includes("export function createHeroModeSwitcher("));
  assert.ok(scriptContent.includes('setMode(id, { persistDefault: true })'));
  assert.ok(scriptContent.includes('createHeroModeSwitcher("ask")'));
  assert.ok(scriptContent.includes('createHeroModeSwitcher("build")'));

  assert.ok(cssContent.includes(".hero-mode-switcher {"));
  assert.ok(cssContent.includes("rgba(241, 245, 249, 0.85)"));
  assert.ok(cssContent.includes("backdrop-filter: blur(8px)"));
  assert.ok(cssContent.includes(".hero-mode-pill {"));
  assert.ok(cssContent.includes(".hero-mode-pill.is-active {"));
  assert.ok(cssContent.includes('[data-theme="dark"] .hero-mode-switcher'));
});
