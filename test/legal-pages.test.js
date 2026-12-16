import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { LEGAL_DOCUMENTS, LEGAL_CONTROLS } from "../public/legal-documents.js";
import { LANGUAGES, localeFor } from "../public/languages.js";

test("legal controls, clause numbers, lists and disclosure text cover all five languages", () => {
  assert.deepEqual(LANGUAGES, ["az", "en", "tr", "es", "ru"]);
  // Paragraph breaks may differ between translations. Clause and list structure must agree.
  const structure = article => article.blocks.flatMap(block => {
    if (block.type === "list") return [block.items.length];
    return block.lead?.match(/^\d+\.\d+\./) ?? [];
  });
  for (const lang of LANGUAGES) {
    assert.deepEqual(Object.keys(LEGAL_CONTROLS[lang]).sort(), Object.keys(LEGAL_CONTROLS.az).sort());
    for (const value of Object.values(LEGAL_CONTROLS[lang])) assert.ok(value.trim());
    for (const [type, translations] of Object.entries(LEGAL_DOCUMENTS)) {
      const doc = translations[lang];
      const original = translations.az;
      assert.deepEqual(Object.keys(doc).sort(), Object.keys(original).sort());
      assert.deepEqual(Object.keys(doc.footer).sort(), Object.keys(original.footer).sort());
      assert.equal(doc.footer.companionHref, original.footer.companionHref);
      assert.deepEqual(doc.metadata.map(m => m.href), original.metadata.map(m => m.href));
      assert.equal(doc.articles.length, original.articles.length);
      for (const [i, article] of doc.articles.entries()) {
        assert.equal(article.id, `${lang === "az" ? "madde" : "article"}-${i + 1}`);
        assert.deepEqual(structure(article), structure(original.articles[i]), `${type} ${lang} ${article.id}`);
        for (const block of article.blocks) {
          if (block.lead) assert.ok(block.text.startsWith(block.lead));
          for (const value of block.items ?? [block.text]) assert.ok(value.trim());
        }
      }
    }
    const disclosure = LEGAL_DOCUMENTS.privacy[lang].articles[5].blocks;
    assert.ok(disclosure.some(block => block.text?.includes("Limited Use requirements")));
    assert.ok(disclosure.some(block => block.text === "https://developers.google.com/terms/api-services-user-data-policy"));
  }
});

test("legal-documents.js contains complete AZ and EN Terms (12 articles) and Privacy (10 articles)", () => {
  for (const lang of ["az", "en"]) {
    const terms = LEGAL_DOCUMENTS.terms[lang];
    assert.ok(terms.title);
    assert.ok(terms.subtitle);
    assert.equal(terms.articles.length, 12);
    assert.ok(terms.callout.title);
    assert.ok(terms.callout.paragraphs.length > 0);
    assert.match(terms.footer.copyright, /2026 Innova Group Azerbaijan \/ Helmer Strategy OS/);
    assert.equal(terms.footer.companionHref, "/privacy");

    const privacy = LEGAL_DOCUMENTS.privacy[lang];
    assert.ok(privacy.title);
    assert.ok(privacy.subtitle);
    assert.equal(privacy.articles.length, 10);
    assert.equal(privacy.callout, undefined);
    assert.equal(privacy.preamble.paragraphs.length, 5);
    assert.match(privacy.footer.copyright, /2026 Innova Group Azerbaijan \/ Helmer Strategy OS/);
    assert.equal(privacy.footer.companionHref, "/terms");
    const article6 = privacy.articles[5];
    assert.match(article6.title, lang === "az"
      ? /Maddə 6\. Üçüncü tərəf xidmətləri, məlumatların istifadəsi və giriş icazələrinin idarə edilməsi/
      : /Article 6\. Third-party services, use of data and management of access permissions/);
    const articleText = article => article.blocks.flatMap(block => block.items ?? [block.text]).join("\n");
    assert.match(articleText(article6), /Helmer Strategy OS's use and transfer.*Limited Use requirements/);
    assert.match(articleText(article6), /https:\/\/developers\.google\.com\/terms\/api-services-user-data-policy/);
    assert.match(articleText(article6), /Google Drive/);
    assert.match(articleText(article6), /OneDrive/);
    assert.match(articleText(terms.articles[1]), /support@helmeros\.com/);
    assert.match(articleText(privacy.articles[7]), /support@helmeros\.com/);
  }
});

test("AZ and EN article numbering, clause numbering and list entries agree", () => {
  for (const { az, en } of Object.values(LEGAL_DOCUMENTS)) {
    for (const [index, article] of az.articles.entries()) {
      const translated = en.articles[index];
      assert.equal(article.id, `madde-${index + 1}`);
      assert.equal(translated.id, `article-${index + 1}`);
      const clauses = value => value.blocks.flatMap(block => block.lead?.match(/^\d+\.\d+\./) ?? []);
      const listLengths = value => value.blocks.filter(block => block.type === "list").map(block => block.items.length);
      assert.deepEqual(clauses(article), clauses(translated));
      assert.deepEqual(listLengths(article), listLengths(translated));
    }
  }
});

test("terms.html and privacy.html load theme.js synchronously before CSS and include SEO & navigation controls", async () => {
  for (const [file, expectedCanonical] of [
    ["terms.html", "https://helmeros.com/terms"],
    ["privacy.html", "https://helmeros.com/privacy"],
  ]) {
    const html = await fs.readFile(path.join(process.cwd(), "public", file), "utf8");
    const themeScript = html.match(/<script[^>]+src="\/theme\.js[^>]+>/)?.[0];
    assert.ok(themeScript, `${file} missing theme.js`);
    assert.doesNotMatch(themeScript, /\b(?:async|defer|module)\b/);
    assert.ok(html.indexOf(themeScript) < html.indexOf('rel="stylesheet"'), `${file} theme.js must precede stylesheets`);

    assert.ok(html.includes('href="/tokens.css"'));
    assert.ok(html.includes('href="/legal.css"'));
    assert.ok(html.includes(`<link rel="canonical" href="${expectedCanonical}" />`));
    assert.ok(html.includes('<meta name="robots" content="index, follow" />'));
    assert.ok(html.includes('href="/terms"'));
    assert.ok(html.includes('href="/privacy"'));
    assert.ok(html.includes('id="btnAz"'));
    assert.ok(html.includes('id="btnEn"'));
    assert.doesNotMatch(html, /legalPrintBtn|Çap et \/ PDF/);
    assert.ok(html.includes("data-theme-toggle"));
  }
});

test("index.html, auth.js, and script.js use dedicated /terms and /privacy routes instead of legal modals", async () => {
  const indexHtml = await fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.match(indexHtml, /<a[^>]+id="sidebarTermsBtn"[^>]+href="\/terms"/);
  assert.match(indexHtml, /<a[^>]+id="sidebarPrivacyBtn"[^>]+href="\/privacy"/);

  const scriptJs = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  assert.doesNotMatch(scriptJs, /\bopenLegalModal\b/);
  assert.doesNotMatch(scriptJs, /helmer:open-legal/);

  const authJs = await fs.readFile(path.join(process.cwd(), "public/auth.js"), "utf8");
  assert.doesNotMatch(authJs, /\bopenLegalDoc\b/);
  assert.doesNotMatch(authJs, /helmer:open-legal/);
});

test("legal-page.js renders complete, safe documents and switches all five languages", async () => {
  for (const type of ["terms", "privacy"]) {
    const html = await fs.readFile(path.join(process.cwd(), `public/${type}.html`), "utf8");
    await verifyLegalPage(type, html);
  }
});

async function verifyLegalPage(type, html) {
  const dom = new JSDOM(html, { url: `https://helmeros.com/${type}?lang=en`, pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;

  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = window.localStorage;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.fetch = async url => url === "/api/legal/release"
    ? Response.json({ revision: LEGAL_REVISION, publishedOn: "2026-12-01" })
    : new Response(null, { status: 404 });

  try {
    await import(`../public/legal-page.js?test=${type}`);
    await new Promise(resolve => setImmediate(resolve));
    const isTerms = type === "terms";
    const titles = isTerms ? ["Terms of Service", "İstifadə Şərtləri"] : ["Privacy Policy", "Məxfilik Siyasəti"];

    assert.equal(document.documentElement.lang, "en");
    assert.ok(document.title.includes(titles[0]));
    assert.equal(document.querySelectorAll(".legal-article").length, isTerms ? 13 : 11);
    assert.equal(document.querySelectorAll(".legal-toc .legal-toc-link").length, isTerms ? 13 : 11);
    assert.ok(document.querySelector(".legal-dates time[datetime='2026-12-01']"));
    assert.ok(document.querySelector(".legal-doc-footer"));
    verifyLegalText(document, type, "en");
    for (const link of document.querySelectorAll('.legal-toc-nav a, .legal-paragraph a[href^="#"]')) {
      assert.ok(document.getElementById(link.hash.slice(1)), link.hash);
    }
    if (!isTerms) {
      const disclosure = document.querySelector('#article-6 a[href^="https://developers.google.com/"]');
      assert.ok(disclosure);
      assert.equal(disclosure.rel, "noopener noreferrer");
      assert.ok(document.querySelector('#article-8 a[href="mailto:support@helmeros.com"]'));
      assert.ok(document.querySelector('.legal-toc-nav a[href="#google-limited-use"]'));
      assert.equal(document.getElementById("google-limited-use").closest(".legal-article").id, "article-6");
      assert.match(document.getElementById("google-limited-use").textContent, /Limited Use requirements/);
    }
    assert.ok(document.getElementById("preamble"));
    assert.ok(document.getElementById("preambula"));
    assert.equal(document.querySelectorAll('.legal-toc-link[aria-current="location"]').length, 1);
    const toggle = document.querySelector(".legal-toc-toggle");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    document.querySelector('.legal-toc-link[href="#article-6"]').click();
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement.id, "article-6");
    window.history.replaceState(null, "", "?lang=en#article-6");
    document.getElementById("btnAz").click();
    assert.equal(window.location.search, "?lang=az");
    assert.equal(window.location.hash, "#article-6");
    assert.equal(document.getElementById(isTerms ? "navPrivacy" : "navTerms").search, "?lang=az");
    assert.equal(document.documentElement.lang, "az");
    if (isTerms) assert.equal(document.querySelector("h1").textContent, "İstifadə Şərtləri");
    verifyLegalText(document, type, "az");
    assert.ok(document.title.includes(titles[1]));
    assert.equal(document.querySelector(".legal-dates time[datetime='2026-12-01']").textContent, "1 dekabr 2026");
    assert.ok(document.getElementById("article-6"));
    assert.ok(document.getElementById("madde-6"));

    for (const lang of ["tr", "es", "ru"]) {
      document.querySelector(`.lang-switch button[lang="${lang}"]`).click();
      assert.equal(document.documentElement.lang, lang);
      assert.equal(window.localStorage.getItem("helmer_language"), lang);
      assert.equal(window.location.search, `?lang=${lang}`);
      assert.equal(window.location.hash, "#article-6");
      assert.equal(document.querySelector('.lang-switch [aria-pressed="true"]').lang, lang);
      assert.equal(document.querySelector(".legal-doc-companion a").search, `?lang=${lang}`);
      assert.equal(document.querySelector(".legal-dates time").textContent,
        new Intl.DateTimeFormat(localeFor(lang), { dateStyle: "long", timeZone: "UTC" }).format(new Date("2026-12-01")));
      verifyLegalText(document, type, lang);
      for (const link of document.querySelectorAll("#legalPageRoot a")) {
        assert.ok(["https:", "mailto:"].includes(link.protocol));
        if (link.hash) assert.ok(document.getElementById(link.hash.slice(1)));
        if (link.target === "_blank") assert.equal(link.rel, "noopener noreferrer");
      }
    }
    const localized = LEGAL_DOCUMENTS[type].tr;
    const originalSubtitle = localized.subtitle;
    try {
      localized.subtitle = '<img src=x onerror="alert(1)">';
      window.dispatchEvent(new window.StorageEvent("storage", { key: "helmer_language", newValue: "tr" }));
      const subtitle = document.querySelector(".legal-hero-subtitle");
      assert.equal(subtitle.textContent, localized.subtitle);
      assert.equal(subtitle.childElementCount, 0);
      window.dispatchEvent(new window.StorageEvent("storage", { key: "helmer_language", newValue: "__proto__" }));
      assert.equal(document.documentElement.lang, "tr");
    } finally {
      localized.subtitle = originalSubtitle;
    }

    assert.equal(document.getElementById("supportChatBubble"), null);
    assert.equal(document.getElementById("supportChatWidget"), null);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
    delete globalThis.CustomEvent;
    delete globalThis.fetch;
    window.close();
  }
}

function verifyLegalText(document, type, language) {
  const source = LEGAL_DOCUMENTS[type][language];
  const preamble = source.preamble || source.callout;
  const normalize = parts => parts.join(" ").replace(/\s+/g, " ").trim();
  for (const section of [preamble, ...source.articles]) {
    const expected = section.paragraphs ?? section.blocks.flatMap(block => block.items ?? [block.text]);
    const actual = Array.from(document.getElementById(section.id).querySelectorAll("h2, h3, p, li"), node => node.textContent);
    assert.equal(normalize(actual), normalize([section.title, ...expected]), section.id);
  }
}

test("server.js exposes public /terms and /privacy routes", async () => {
  const serverJs = await fs.readFile(path.join(process.cwd(), "server.js"), "utf8");
  assert.ok(serverJs.includes('app.get(["/privacy", "/privacy-policy"]'));
  assert.ok(serverJs.includes('app.get(["/terms", "/terms-of-service"]'));
});
