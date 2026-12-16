import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { t, TRANSLATIONS } from "../public/i18n.js";

test("Archive localizes the empty state and its Build action in every language", () => {
  for (const lang of ["az", "en", "tr", "es", "ru"]) {
    const { archive, ui } = TRANSLATIONS[lang];
    for (const text of [archive.workspaceTitle, archive.workspaceSubtitle, archive.buildSomethingNew,
      ui.noStrategiesYet, ui.getStartedByBuildingYourFirstGotomarketStrategy]) {
      assert.ok(text.trim(), lang);
    }
  }
});

test("Archive shows the real job list or an empty state, without a promotion", async () => {
  const script = await fs.readFile("public/script.js", "utf8");
  assert.doesNotMatch(script, /archive-bg-cta|renderArchiveBackgroundCta/);
  assert.ok(script.includes('if (!state.savedStrategies.length && !activeBgJobs.length)'));
  assert.ok(script.includes('button("", "archive-new-btn", resetStrategy)'));
  assert.ok(script.includes('element("h2", "archive-empty-title", t("ui.noStrategiesYet"))'));
  assert.ok(script.includes('element("h1", "archive-title", t("archive.workspaceTitle"))'));
});

test("Archive keeps the new strategy action and selected filter visible in both themes", async () => {
  const css = await fs.readFile("public/style.css", "utf8");
  for (const selector of [".archive-empty-state", ".archive-new-btn", ".archive-new-btn:hover", ".archive-tabs",
    '.archive-tab[aria-pressed="true"]', '[data-theme="dark"] .archive-new-btn']) {
    assert.ok(css.includes(selector), selector);
  }
  assert.doesNotMatch(css, /\.archive-bg-cta/);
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

test("Archive heading uses the editorial copy in Azerbaijani and English", () => {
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
