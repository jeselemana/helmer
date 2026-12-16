import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { t, TRANSLATIONS } from "../public/i18n.js";

test("index.html: top announcement bar and modal are completely removed", async () => {
  const html = await fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8");

  // Legacy v3.0 must not exist
  assert.ok(!html.includes("Helmer v3.0 istifadənizdədir"), "Legacy v3.0 message is completely removed from index.html");
  assert.ok(!html.includes("v3.0"), "No legacy v3.0 strings remain in index.html");

  // Top announcement bar elements are removed
  assert.ok(!html.includes('id="announcementBar"'), "announcementBar element is removed from index.html");
  assert.ok(!html.includes('id="announcementPill"'), "announcementPill is removed from index.html");
  assert.ok(!html.includes('id="whatsNewModalOverlay"'), "whatsNewModalOverlay is removed from index.html");
});

test("script.js: only the current launch intro runs at initialization", async () => {
  const scriptContent = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  // Old technical support notice must be removed
  assert.ok(!scriptContent.includes("checkSupportBanner"), "checkSupportBanner is removed");
  assert.ok(!scriptContent.includes("supportNoticeToast"), "supportNoticeToast is removed");
  assert.ok(!scriptContent.includes("Texniki çətinliklə qarşılaşdığınız halda"), "Support notice text is removed");

  assert.ok(scriptContent.includes("maybeShowReleaseIntro(user, epoch, expectedUserId);"));
  assert.doesNotMatch(scriptContent, /showV35ReleaseToast|v35-release-toast|v35-toast-tags|v35-toast-badge/);
});

test("The current intro has a localized action, description and accessible labels", () => {
  assert.deepEqual(["az", "en", "tr", "es", "ru"].map(lang => t("releaseIntro.cta", {}, lang)),
    ["Explore Helmer 5", "Explore Helmer 5", "Helmer 5’i keşfet", "Explorar Helmer 5", "Узнать о Helmer 5"]);
  for (const { releaseIntro } of Object.values(TRANSLATIONS)) {
    for (const key of ["title", "subtitle", "closeAria", "bannerAlt"]) assert.ok(releaseIntro[key].trim());
  }
});

test("The current intro has visible, closing and keyboard focus states", async () => {
  const css = await fs.readFile("public/style.css", "utf8");
  assert.doesNotMatch(css, /\.support-notice-toast|\.announcement-bar|\.v35-/);
  for (const selector of [".release-intro-overlay[hidden]", ".release-intro-overlay.is-visible",
    ".release-intro-overlay.is-closing", ".release-intro-cta:focus-visible", ".release-intro-close"]) {
    assert.ok(css.includes(selector), selector);
  }
});
