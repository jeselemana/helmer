import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { TRANSLATIONS, LANGUAGES, t, formatDate, formatTime, formatNumber, nextLanguage, localeFor } from "../public/i18n.js";
import { UserSettingsSchema } from "../src/auth/validation.js";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";

function signature(value, path = "") {
  if (typeof value === "string") {
    assert.ok(value.trim(), "Empty translation " + path);
    return [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join("|");
  }
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item, index) => signature(item, path + "." + index));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, signature(item, path + "." + key)]));
}

test("all five raw catalogs match recursively, including array positions and placeholders", () => {
  assert.deepEqual(LANGUAGES, ["az", "en", "tr", "es", "ru"]);
  assert.deepEqual(Object.keys(TRANSLATIONS).sort(), [...LANGUAGES].sort());
  const expected = signature(TRANSLATIONS.az, "az");
  for (const code of LANGUAGES) {
    assert.deepEqual(signature(TRANSLATIONS[code], code), expected, code);
    assert.equal(nextLanguage(code), LANGUAGES[(LANGUAGES.indexOf(code) + 1) % 5]);
    for (const language of LANGUAGES) assert.ok(TRANSLATIONS[code].settings.languageSelector[language]);
  }
});

test("literal lookup keys exist without fallback", async () => {
  for (const file of ["script", "auth", "file-utils"]) {
    const source = await readFile(new URL("../public/" + file + ".js", import.meta.url), "utf8");
    for (const [, key] of source.matchAll(/\b(?:t|translate\?\.)\(["']([\w.]+)["']/g)) {
      for (const lang of LANGUAGES) {
        assert.equal(typeof key.split(".").reduce((node, part) => node?.[part], TRANSLATIONS[lang]), "string", lang + "." + key);
      }
    }
  }
});

test("locale formatters, inert interpolation, storage, invalid input and document synchronization", async () => {
  const dom = new JSDOM("<main/>", { url: "http://localhost" });
  const globals = ["window", "document", "localStorage", "CustomEvent"];
  const original = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    for (const key of globals) Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
    const { getLanguage, setLanguage } = await import("../public/i18n.js");
    let eventLanguage;
    window.addEventListener("helmer:language-change", event => { eventLanguage = /** @type {CustomEvent<{language: string}>} */ (event).detail.language; });
    const date = new Date(2026, 11, 13, 17, 45);
    for (const lang of LANGUAGES) {
      setLanguage(lang);
      assert.equal(getLanguage(), lang);
      assert.equal(eventLanguage, lang);
      assert.equal(document.documentElement.lang, lang);
      assert.equal(localStorage.getItem("helmer_language"), lang);
      const locale = localeFor(lang);
      assert.equal(formatDate(date), new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(date));
      assert.equal(formatTime(date), new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date));
      assert.equal(formatNumber(123456.78), new Intl.NumberFormat(locale).format(123456.78));
      const name = '<img src=x onerror="alert(1)"> {name} $&';
      const el = document.querySelector("main");
      el.textContent = t("profileMenu.openAccount", { name });
      assert.ok(el.textContent.includes(name));
      assert.equal(el.childElementCount, 0);
    }
    assert.equal(setLanguage("__proto__"), "az");
    assert.equal(t("constructor.name"), "constructor.name");
  } finally {
    globals.forEach((key, i) => original[i] ? Object.defineProperty(globalThis, key, original[i]) : delete globalThis[key]);
    dom.window.close();
  }
});

test("strict account preferences survive creation, updates and fresh repository reads", async context => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-language-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "users.json");
  const repo = new FileUserRepository(path);
  const user = await repo.create({ fullName: "Test User", username: "locale_test", email: "locale@example.test", language: "es", passwordHash: "fixture" });
  assert.equal(user.settings.language, "es");
  for (const language of LANGUAGES) {
    const settings = UserSettingsSchema.parse({ language });
    await repo.update(user.id, { settings }, { allowSystemFields: true });
    assert.equal((await new FileUserRepository(path).findById(user.id, { force: true })).settings.language, language);
  }
  assert.equal(UserSettingsSchema.safeParse({ language: "fr" }).success, false);
  assert.equal(UserSettingsSchema.safeParse({ language: "es", role: "admin" }).success, false);
});
