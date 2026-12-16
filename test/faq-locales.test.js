import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { FAQ_ITEMS, FAQ_CATEGORIES, FAQ_UI } from "../public/faq-data.js";
import { LANGUAGES } from "../public/languages.js";

function tokens(text) {
  return (text.match(/\{\w+\}|\/terms|\/privacy|support@helmeros\.com/g) || []).sort();
}

test("FAQ translations preserve labels, answer paragraphs, parameters and links", () => {
  assert.deepEqual(Object.keys(FAQ_UI).sort(), [...LANGUAGES].sort());
  for (const lang of LANGUAGES) {
    const ui = FAQ_UI[lang];
    assert.deepEqual(Object.keys(ui).sort(), Object.keys(FAQ_UI.az).sort());
    for (const [key, text] of Object.entries(ui)) {
      assert.ok(text.trim(), lang + "." + key);
      assert.deepEqual(tokens(text), tokens(FAQ_UI.az[key]));
    }
    for (const { id, label } of FAQ_CATEGORIES) assert.ok(label[lang]?.trim(), lang + "." + id);
    for (const item of FAQ_ITEMS) {
      const label = lang + "." + item.id;
      const copy = item[lang];
      assert.ok(copy?.question?.trim(), label);
      assert.deepEqual(Object.keys(copy).sort(), Object.keys(item.az).sort(), label);
      assert.equal(copy.answer.length, item.az.answer.length, label);
      for (const [index, paragraph] of copy.answer.entries()) {
        assert.ok(paragraph.trim(), label);
        assert.deepEqual(tokens(paragraph), tokens(item.az.answer[index]), label);
      }
      if (item.id === "languages-and-themes") {
        for (const code of LANGUAGES) assert.ok(copy.answer[0].includes("(" + code.toUpperCase() + ")"), label);
      }
    }
  }
});

test("FAQ honors stored language, switch controls, cross-tab updates and localized links", async t => {
  const html = await readFile(new URL("../public/faq.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: "https://helmeros.com/faq?lang=invalid#data-retention" });
  const { window } = dom;
  const { document, localStorage, CustomEvent } = window;
  t.after(() => window.close());
  for (const [name, value] of Object.entries({ window, document, localStorage, CustomEvent })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    });
  }
  for (const lang of LANGUAGES) {
    assert.ok(document.querySelector('noscript [lang="' + lang + '"]')?.textContent.includes("support@helmeros.com"));
  }
  localStorage.setItem("helmer_language", "ru");
  await import("../public/faq.js?locales");
  assert.equal(document.documentElement.lang, "ru");
  for (const lang of LANGUAGES) {
    document.querySelector('#faqLangSwitch [lang="' + lang + '"]').click();
    assert.equal(document.documentElement.lang, lang);
    assert.equal(document.title, FAQ_UI[lang].pageTitle);
    assert.equal(localStorage.getItem("helmer_language"), lang);
    assert.equal(window.location.hash, "#data-retention");
    assert.equal(document.querySelector("#data-retention.is-open a").getAttribute("href"), "/privacy?lang=" + lang);
    assert.equal(document.querySelectorAll(".faq-item").length, FAQ_ITEMS.length);
    assert.equal(document.querySelector("#faqLangSwitch [aria-pressed=true]").lang, lang);
    assert.equal(document.querySelector("#faqSearchInput").placeholder, FAQ_UI[lang].searchPlaceholder);
  }
  const change = newValue => window.dispatchEvent(new window.StorageEvent("storage", { key: "helmer_language", newValue }));
  change("tr");
  change("__proto__");
  assert.equal(document.documentElement.lang, "tr");
  assert.equal(window.location.search, "?lang=tr");
  const search = document.getElementById("faqSearchInput");
  search.value = "HANGİ DİLLERİ";
  search.dispatchEvent(new window.Event("input"));
  assert.ok(document.getElementById("languages-and-themes"));
  assert.equal(document.getElementById("faqResultsStatus").textContent, FAQ_UI.tr.resultsCountOne);
  search.value = "<script>alert(1)</script>";
  search.dispatchEvent(new window.Event("input"));
  assert.equal(document.querySelector("#faqListRoot script"), null);
  assert.equal(document.querySelector(".faq-empty-title").textContent, FAQ_UI.tr.emptyTitle);
});
