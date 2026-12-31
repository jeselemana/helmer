import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { LANGUAGES, TRANSLATIONS } from "../public/i18n.js";

test("home holiday notice copy exists in all five languages with exact AZ text", () => {
  const expectedAzTitle = "Bayramın mübarək!";
  const expectedAzBody =
    "Ask rejimindən manual seçimlə GPT-6.3 Astra və GPT-6.2 Sol seçmək imkanı 8 yanvar 2027-ci il tarixinə qədər uzadılıb. 8 yanvardan etibarən bu modelləri özün təyin edə bilməyəcəksən.";

  assert.equal(TRANSLATIONS.az.ui.homeHolidayNoticeTitle, expectedAzTitle);
  assert.equal(TRANSLATIONS.az.ui.homeHolidayNoticeBody, expectedAzBody);

  for (const lang of LANGUAGES) {
    const ui = TRANSLATIONS[lang].ui;
    for (const key of [
      "homeHolidayNoticeTitle",
      "homeHolidayNoticeBody",
      "homeHolidayNoticeAria",
      "homeHolidayNoticeCloseAria",
    ]) {
      assert.equal(typeof ui[key], "string", `${lang}.ui.${key} should be a string`);
      assert.ok(ui[key].trim().length > 0, `${lang}.ui.${key} must not be empty`);
    }
    assert.ok(ui.homeHolidayNoticeBody.includes("GPT-6.3 Astra"), `${lang} preserves GPT-6.3 Astra`);
    assert.ok(ui.homeHolidayNoticeBody.includes("GPT-6.2 Sol"), `${lang} preserves GPT-6.2 Sol`);
    assert.ok(ui.homeHolidayNoticeBody.includes("Ask"), `${lang} preserves Ask`);
    assert.ok(ui.homeHolidayNoticeBody.includes("2027"), `${lang} preserves 2027`);
  }
});

test("home holiday notice uses safe DOM construction, home-only gating, and permanent localStorage dismissal", async () => {
  const [script, style, html] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8"),
  ]);

  assert.ok(script.includes('const HOME_HOLIDAY_NOTICE_STORAGE_KEY = "helmer_home_holiday_notice_jan2027_dismissed"'));
  assert.ok(script.includes("localStorage.getItem(HOME_HOLIDAY_NOTICE_STORAGE_KEY)"));
  assert.ok(script.includes('localStorage.setItem(HOME_HOLIDAY_NOTICE_STORAGE_KEY, "1")'));
  assert.ok(script.includes("syncHomeHolidayNotice(isHome);"));
  assert.ok(script.includes("event.key === HOME_HOLIDAY_NOTICE_STORAGE_KEY"));
  assert.ok(script.includes('!splitWorkspace.state.open'));
  assert.ok(script.includes("(!authRoot || authRoot.hidden)"));

  const helperStart = script.indexOf("const HOME_HOLIDAY_NOTICE_STORAGE_KEY");
  const helperEnd = script.indexOf("function isHomePage()", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helperBlock = script.slice(helperStart, helperEnd);
  assert.ok(!helperBlock.includes("innerHTML"), "holiday notice must not use innerHTML");
  assert.ok(!helperBlock.includes("sessionStorage"), "holiday notice dismissal must not use sessionStorage");

  assert.ok(style.includes(".home-holiday-notice {"));
  assert.ok(style.includes("right: 24px;"));
  assert.ok(style.includes("bottom: 24px;"));
  assert.ok(style.includes('[data-theme="dark"] .home-holiday-notice'));
  assert.ok(style.includes(".home-holiday-notice.is-dismissing"));
  assert.ok(style.includes(".home-holiday-notice-close:focus-visible"));
  assert.ok(style.includes("@media (max-width: 767px)"));
  assert.ok(style.includes("@media (prefers-reduced-motion: no-preference)"));

  assert.ok(html.includes('/style.css?v=9.36'));
  assert.ok(html.includes('/script.js?v=9.36'));
});
