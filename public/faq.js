import { isLanguage, localeFor, DEFAULT_LANGUAGE } from "./languages.js";
import { FAQ_CATEGORIES, FAQ_ITEMS, FAQ_UI } from "./faq-data.js";

function resolveInitialLang() {
  try {
    const params = new URLSearchParams(window.location.search);
    const paramLang = params.get("lang");
    if (isLanguage(paramLang)) return paramLang;
    const stored = localStorage.getItem("helmer_language") || localStorage.getItem("marketify_language");
    if (isLanguage(stored)) return stored;
  } catch {}
  return DEFAULT_LANGUAGE;
}

let currentLang = resolveInitialLang();
let activeCategory = "all";
let searchQuery = "";
const openItems = new Set();

const listRoot = document.getElementById("faqListRoot");
const categoriesEl = document.getElementById("faqCategories");
const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById("faqSearchInput"));
const searchClear = document.getElementById("faqSearchClear");
const resultsStatus = document.getElementById("faqResultsStatus");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function localizedHref(path, lang) {
  if (path === "/") return "/";
  return isLanguage(lang) ? `${path}?lang=${lang}` : path;
}

function appendFaqText(parent, text, lang) {
  const references = /support@helmeros\.com|\/privacy|\/terms/g;
  let offset = 0;
  for (const match of text.matchAll(references)) {
    const token = match[0];
    parent.append(document.createTextNode(text.slice(offset, match.index)));
    const link = el("a", "faq-inline-link");
    if (token === "support@helmeros.com") {
      link.href = `mailto:${token}`;
      link.textContent = token;
    } else if (token === "/privacy") {
      link.href = localizedHref("/privacy", lang);
      link.textContent = FAQ_UI[lang].navPrivacy;
    } else if (token === "/terms") {
      link.href = localizedHref("/terms", lang);
      link.textContent = FAQ_UI[lang].navTerms;
    }
    parent.appendChild(link);
    offset = match.index + token.length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

function normalizeSearch(value) {
  return String(value || "").trim().toLocaleLowerCase(localeFor(currentLang));
}

function getFilteredItems() {
  const query = normalizeSearch(searchQuery);
  return FAQ_ITEMS.filter((item) => {
    if (activeCategory !== "all" && item.category !== activeCategory) return false;
    if (!query) return true;
    const copy = item[currentLang];
    const haystack = normalizeSearch(`${copy.question} ${copy.answer.join(" ")}`);
    return haystack.includes(query);
  });
}

function syncThemeLabel() {
  const control = /** @type {HTMLElement | null} */ (document.querySelector("[data-theme-toggle]"));
  if (!control) return;
  const dark = document.documentElement.dataset.theme === "dark";
  const ui = FAQ_UI[currentLang];
  const label = dark ? ui.themeToLight : ui.themeToDark;
  control.setAttribute("aria-label", label);
  control.title = label;
}

function syncStaticText(lang) {
  const ui = FAQ_UI[lang];
  document.documentElement.lang = lang;
  document.title = ui.pageTitle;

  for (const meta of document.querySelectorAll('meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]')) {
    meta.setAttribute("content", ui.metaDescription);
  }
  for (const meta of document.querySelectorAll('meta[property="og:title"], meta[name="twitter:title"]')) {
    meta.setAttribute("content", ui.pageTitle);
  }

  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  };

  setText("faqSkipLink", ui.skipLink);
  setText("navWorkspace", ui.navWorkspace);
  setText("navFaq", ui.navFaq);
  setText("navTerms", ui.navTerms);
  setText("navPrivacy", ui.navPrivacy);
  setText("faqTitle", ui.heroTitle);
  setText("faqSubtitle", ui.heroSubtitle);
  setText("faqFooterContactLabel", ui.footerContactLabel);
  setText("faqFooterContactLink", ui.footerContactAction);
  setText("faqFooterTerms", ui.footerTerms);
  setText("faqFooterPrivacy", ui.footerPrivacy);
  setText("faqFooterCopyright", ui.footerCopyright);

  const nav = document.getElementById("faqHeaderNav");
  if (nav) nav.setAttribute("aria-label", ui.navAriaLabel);

  const langGroup = document.getElementById("faqLangSwitch");
  if (langGroup) langGroup.setAttribute("aria-label", ui.langGroupAriaLabel);

  if (categoriesEl) categoriesEl.setAttribute("aria-label", ui.categoriesAriaLabel);

  if (searchInput) {
    searchInput.placeholder = ui.searchPlaceholder;
    searchInput.setAttribute("aria-label", ui.searchAriaLabel);
  }
  if (searchClear) {
    searchClear.setAttribute("aria-label", ui.clearSearchLabel);
  }

  const navFaq = /** @type {HTMLAnchorElement | null} */ (document.getElementById("navFaq"));
  if (navFaq) navFaq.href = localizedHref("/faq", lang);
  const navTerms = /** @type {HTMLAnchorElement | null} */ (document.getElementById("navTerms"));
  const navPrivacy = /** @type {HTMLAnchorElement | null} */ (document.getElementById("navPrivacy"));
  const footerTerms = /** @type {HTMLAnchorElement | null} */ (document.getElementById("faqFooterTerms"));
  const footerPrivacy = /** @type {HTMLAnchorElement | null} */ (document.getElementById("faqFooterPrivacy"));
  if (navTerms) navTerms.href = localizedHref("/terms", lang);
  if (navPrivacy) navPrivacy.href = localizedHref("/privacy", lang);
  if (footerTerms) footerTerms.href = localizedHref("/terms", lang);
  if (footerPrivacy) footerPrivacy.href = localizedHref("/privacy", lang);

  for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll("#faqLangSwitch .lang-btn"))) {
    const active = button.lang === lang;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }

  window.dispatchEvent(new CustomEvent("helmer:language-change", { detail: { lang, language: lang } }));
  syncThemeLabel();
}

function syncCategorySelection() {
  if (!categoriesEl) return;
  for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (categoriesEl.querySelectorAll(".faq-category-btn"))) {
    const selected = btn.dataset.category === activeCategory;
    btn.setAttribute("aria-selected", String(selected));
  }
}

function renderCategories() {
  if (!categoriesEl) return;
  const fragment = document.createDocumentFragment();
  for (const cat of FAQ_CATEGORIES) {
    const btn = el("button", "faq-category-btn", cat.label[currentLang]);
    btn.type = "button";
    btn.role = "tab";
    btn.dataset.category = cat.id;
    const selected = cat.id === activeCategory;
    btn.setAttribute("aria-selected", String(selected));
    btn.addEventListener("click", () => {
      if (activeCategory === cat.id) return;
      activeCategory = cat.id;
      syncCategorySelection();
      renderList();
      btn.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
    });
    fragment.appendChild(btn);
  }
  categoriesEl.replaceChildren(fragment);
}

function toggleItem(itemId, articleEl, triggerEl, panelEl) {
  const willOpen = !openItems.has(itemId);
  if (willOpen) openItems.add(itemId);
  else openItems.delete(itemId);

  articleEl.classList.toggle("is-open", willOpen);
  triggerEl.setAttribute("aria-expanded", String(willOpen));
  panelEl.setAttribute("aria-hidden", String(!willOpen));
  panelEl.inert = !willOpen;
}

function renderFaqItem(item) {
  const copy = item[currentLang];
  const isOpen = openItems.has(item.id);
  const article = el("article", isOpen ? "faq-item is-open" : "faq-item");
  article.id = item.id;

  const heading = el("h3", "faq-item-heading");
  const trigger = el("button", "faq-trigger");
  trigger.type = "button";
  trigger.id = `faq-trigger-${item.id}`;
  trigger.setAttribute("aria-expanded", String(isOpen));
  trigger.setAttribute("aria-controls", `faq-panel-${item.id}`);

  const textSpan = el("span", "faq-trigger-text", copy.question);
  const iconSpan = el("span", "faq-trigger-icon");
  iconSpan.setAttribute("aria-hidden", "true");
  trigger.append(textSpan, iconSpan);
  heading.appendChild(trigger);

  const panel = el("div", "faq-panel");
  panel.id = `faq-panel-${item.id}`;
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-labelledby", trigger.id);
  panel.setAttribute("aria-hidden", String(!isOpen));
  panel.inert = !isOpen;

  const panelInner = el("div", "faq-panel-inner");
  const answer = el("div", "faq-answer");
  for (const para of copy.answer) {
    const p = el("p");
    appendFaqText(p, para, currentLang);
    answer.appendChild(p);
  }
  panelInner.appendChild(answer);
  panel.appendChild(panelInner);

  trigger.addEventListener("click", () => toggleItem(item.id, article, trigger, panel));

  article.append(heading, panel);
  return article;
}

function renderList() {
  if (!listRoot) return;
  const ui = FAQ_UI[currentLang];
  const items = getFilteredItems();
  const hasQuery = searchQuery.trim().length > 0;

  if (searchClear) {
    searchClear.hidden = !hasQuery;
  }

  if (resultsStatus) {
    if (hasQuery) {
      resultsStatus.hidden = false;
      resultsStatus.textContent = items.length === 1
        ? ui.resultsCountOne
        : ui.resultsCountMany.replace("{count}", new Intl.NumberFormat(localeFor(currentLang)).format(items.length));
    } else {
      resultsStatus.hidden = true;
      resultsStatus.textContent = "";
    }
  }

  if (items.length === 0) {
    const empty = el("div", "faq-empty");
    empty.append(
      el("p", "faq-empty-title", ui.emptyTitle),
      el("p", "faq-empty-desc", ui.emptyDescription)
    );
    const resetBtn = el("button", "faq-empty-reset", ui.emptyReset);
    resetBtn.type = "button";
    resetBtn.addEventListener("click", () => {
      searchQuery = "";
      activeCategory = "all";
      if (searchInput) searchInput.value = "";
      renderCategories();
      renderList();
      searchInput?.focus();
    });
    empty.appendChild(resetBtn);
    listRoot.replaceChildren(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  if (activeCategory === "all") {
    const grouped = new Map();
    for (const item of items) {
      if (!grouped.has(item.category)) grouped.set(item.category, []);
      grouped.get(item.category).push(item);
    }
    for (const cat of FAQ_CATEGORIES) {
      if (cat.id === "all") continue;
      const groupItems = grouped.get(cat.id);
      if (!groupItems?.length) continue;
      const section = el("section", "faq-group");
      section.setAttribute("aria-labelledby", `faq-group-${cat.id}`);
      const heading = el("h2", "faq-group-heading", cat.label[currentLang]);
      heading.id = `faq-group-${cat.id}`;
      const list = el("div", "faq-list");
      for (const item of groupItems) {
        list.appendChild(renderFaqItem(item));
      }
      section.append(heading, list);
      fragment.appendChild(section);
    }
  } else {
    const section = el("section", "faq-group");
    const list = el("div", "faq-list");
    for (const item of items) {
      list.appendChild(renderFaqItem(item));
    }
    section.appendChild(list);
    fragment.appendChild(section);
  }

  listRoot.replaceChildren(fragment);
}

function setLang(lang, persist = true) {
  if (!isLanguage(lang)) return;
  if (persist) {
    try {
      localStorage.setItem("helmer_language", lang);
    } catch {}
  }
  currentLang = lang;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("lang", lang);
    window.history.replaceState(window.history.state, "", url);
  } catch {}
  syncStaticText(lang);
  renderCategories();
  renderList();
}

function openFromHash() {
  const hashId = window.location.hash.slice(1);
  if (!hashId) return;
  const target = FAQ_ITEMS.find((item) => item.id === hashId);
  if (!target) return;
  openItems.add(target.id);
  if (activeCategory !== "all" && activeCategory !== target.category) {
    activeCategory = "all";
    renderCategories();
  }
  renderList();
  document.getElementById(target.id)?.scrollIntoView?.({ block: "start" });
}

for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll("#faqLangSwitch .lang-btn"))) {
  button.addEventListener("click", () => setLang(button.lang));
}

searchInput?.addEventListener("input", (event) => {
  searchQuery = /** @type {HTMLInputElement} */ (event.target).value;
  renderList();
});

searchInput?.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && searchQuery) {
    event.preventDefault();
    searchQuery = "";
    searchInput.value = "";
    renderList();
  }
});

searchClear?.addEventListener("click", () => {
  searchQuery = "";
  if (searchInput) {
    searchInput.value = "";
    searchInput.focus();
  }
  renderList();
});

window.addEventListener("hashchange", openFromHash);
window.addEventListener("helmer:theme-change", syncThemeLabel);
window.addEventListener("storage", (event) => {
  if (event.key === "helmer_language" && isLanguage(event.newValue)) {
    setLang(event.newValue, false);
  } else {
    syncThemeLabel();
  }
});

syncStaticText(currentLang);
renderCategories();
renderList();
openFromHash();
document.addEventListener("DOMContentLoaded", syncThemeLabel, { once: true });
