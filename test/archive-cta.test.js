import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { t, TRANSLATIONS } from "../public/i18n.js";

test("i18n: archive background CTA banner has 100% key parity and correct translations in AZ and EN", () => {
  const azArchive = TRANSLATIONS.az.archive;
  const enArchive = TRANSLATIONS.en.archive;

  const expectedCtaKeys = ["bgCtaTitle", "bgCtaDesc", "bgCtaAction", "bgCtaDismiss", "bgCtaTag"];

  for (const key of expectedCtaKeys) {
    assert.ok(key in azArchive, `AZ archive translations must have ${key}`);
    assert.ok(key in enArchive, `EN archive translations must have ${key}`);
    assert.ok(typeof azArchive[key] === "string" && azArchive[key].trim().length > 0);
    assert.ok(typeof enArchive[key] === "string" && enArchive[key].trim().length > 0);
  }

  // Azerbaijani copy check
  assert.equal(t("archive.bgCtaTag", {}, "az"), "Vaxta qənaət");
  assert.equal(t("archive.bgCtaTitle", {}, "az"), "Vaxtın yoxdur? Generasiya səhifəsində işi Helmer-ə tapşır!");
  assert.ok(t("archive.bgCtaDesc", {}, "az").includes("İşi arxa planda davam etdir"));
  assert.ok(t("archive.bgCtaDesc", {}, "az").includes("Arxivinə"));

  // English copy check
  assert.equal(t("archive.bgCtaTag", {}, "en"), "Time-saver");
  assert.equal(t("archive.bgCtaTitle", {}, "en"), "Short on time? Let Helmer handle it on the generation page!");
  assert.ok(t("archive.bgCtaDesc", {}, "en").includes("Continue in background"));
  assert.ok(t("archive.bgCtaDesc", {}, "en").includes("Archive"));
});

test("script.js: renderArchiveBackgroundCta complies with XSS Rule 4 and banner is removed from archive view", async () => {
  const scriptContent = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  assert.ok(scriptContent.includes("function renderArchiveBackgroundCta()"), "renderArchiveBackgroundCta function is defined");
  assert.ok(scriptContent.includes("archive-bg-cta"), "archive-bg-cta CSS class is used");
  assert.ok(scriptContent.includes("archive-bg-cta-tag"), "archive-bg-cta-tag kicker badge is rendered");
  assert.ok(!scriptContent.includes("view.appendChild(bgCta);"), "bgCta banner is removed from archive view");

  // Rule 4: Frontend XSS Protection - Ensure text is safely rendered
  assert.ok(
    scriptContent.includes('element("strong", "archive-bg-cta-title", t("archive.bgCtaTitle"))'),
    "Title is safely rendered via element() helper"
  );
  assert.ok(
    scriptContent.includes('element("p", "archive-bg-cta-desc", t("archive.bgCtaDesc"))'),
    "Description is safely rendered via element() helper"
  );
});

test("style.css: archive-bg-cta classes, attractive styling, and dark mode overrides are defined", async () => {
  const styleContent = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(styleContent.includes(".archive-bg-cta {"), ".archive-bg-cta class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta-tag {"), ".archive-bg-cta-tag class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta-title {"), ".archive-bg-cta-title class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta-desc {"), ".archive-bg-cta-desc class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta-btn {"), ".archive-bg-cta-btn class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta-dismiss {"), ".archive-bg-cta-dismiss class is defined");
  assert.ok(styleContent.includes(".archive-bg-cta.is-dismissed {"), ".archive-bg-cta.is-dismissed class is defined");
  assert.ok(styleContent.includes(':root[data-theme="dark"] .archive-bg-cta'), "dark theme archive cta is defined");
});

test("Archive toolbar can focus the bottom search, which shares the result renderer with filters and sorting", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const render = script.slice(script.indexOf("function renderStrategyList()"), script.indexOf("async function openSavedStrategy"));
  assert.match(render, /search\.type = "search"/);
  assert.match(render, /search\.setAttribute\("aria-label",/);
  assert.match(render, /"archive-search-btn", \(\) => search\.focus\(\)/);
  assert.match(render, /view\.append\(list, searchWrap\)/);
  assert.match(render, /search\.addEventListener\("input", updateRows\)/);
  assert.match(render, /selectFilter\(key\);\s*updateRows\(\)/);
  assert.match(render, /currentSort = key;[\s\S]*?updateRows\(\)/);
});

test("Archive heading uses the editorial copy in both supported languages", () => {
  assert.equal(t("archive.workspaceTitle", {}, "en"), "Your archive.");
  assert.equal(t("archive.workspaceSubtitle", {}, "en"), "Everything you've built, in one place.");
  assert.equal(t("archive.workspaceTitle", {}, "az"), "Arxiviniz.");
  assert.equal(t("archive.workspaceSubtitle", {}, "az"), "Yaratdığınız hər şey bir yerdə.");
});

test("i18n and script.js: buildSomethingNew button is localized in the empty state", async () => {
  assert.equal(t("archive.buildSomethingNew", {}, "en"), "Build something new");
  assert.equal(t("archive.buildSomethingNew", {}, "az"), "Yeni bir şey qur");

  const scriptContent = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  assert.ok(
    scriptContent.includes('t("archive.buildSomethingNew")'),
    "script.js uses t('archive.buildSomethingNew') for new button label"
  );
});

test("script.js and style.css: archive-planner-switch is rendered at top of archive and styled similar to Build & Ask switch", async () => {
  const scriptContent = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const styleContent = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(scriptContent.includes("archive-planner-switch"), "archive-planner-switch class exists in script.js");
  assert.ok(scriptContent.includes("archive-planner-option"), "archive-planner-option class exists in script.js");
  assert.ok(scriptContent.includes("renderArchivePlannerSwitch"), "renderArchivePlannerSwitch function exists");
  assert.ok(styleContent.includes(".archive-planner-switch {"), ".archive-planner-switch class exists in style.css");
  assert.ok(styleContent.includes(".archive-planner-option {"), ".archive-planner-option class exists in style.css");
  assert.ok(styleContent.includes(".archive-planner-option.is-active"), "active option styling exists");
  assert.ok(styleContent.includes('[data-theme="dark"] .archive-planner-switch'), "dark mode switch styling exists");
});
