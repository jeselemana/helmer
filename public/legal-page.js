import "./legal-navigation.js";
import { LEGAL_DOCUMENTS } from "./legal-documents.js";
import { LEGAL_REVISION } from "./legal-revision.js";

const docType = document.body?.dataset?.legalDoc === "privacy" ? "privacy" : "terms";

function resolveInitialLang() {
  try {
    const params = new URLSearchParams(window.location.search);
    const paramLang = params.get("lang");
    if (paramLang === "en" || paramLang === "az") return paramLang;
    const stored = localStorage.getItem("helmer_language") || localStorage.getItem("marketify_language");
    if (stored === "en" || stored === "az") return stored;
  } catch {}
  return "az";
}

let currentLang = resolveInitialLang();
const disclosureId = "google-limited-use";
const root = document.getElementById("legalPageRoot");
let readingSection = null;
let updateReadingPosition = () => {};
let scrollFrame = 0;
let releaseDate = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const azerbaijaniMonths = [
  "yanvar", "fevral", "mart", "aprel", "may", "iyun",
  "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr",
];

function releaseTimeElement() {
  // Some browser ICU builds return numeric month placeholders for Azerbaijani.
  const label = currentLang === "az"
    ? `${releaseDate.getUTCDate()} ${azerbaijaniMonths[releaseDate.getUTCMonth()]} ${releaseDate.getUTCFullYear()}`
    : new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(releaseDate);
  const time = el("time", null, label);
  time.dateTime = releaseDate.toISOString().slice(0, 10);
  return time;
}

function renderMetadata(items, className) {
  const list = el("dl", className);

  for (const item of items) {
    const row = el("div", "legal-meta-item");
    const label = el("dt", "legal-meta-label", item.label);
    const value = el("dd", "legal-meta-value");

    if (item.releaseDate) {
      value.dataset.legalReleaseDate = "";
      value.append(releaseDate
        ? releaseTimeElement()
        : currentLang === "en" ? "Pending publication" : "Dərc tarixi gözlənilir");
    } else if (/^(https:\/\/|mailto:)/.test(item.href ?? "")) {
      const link = el("a", "legal-inline-link", item.value);
      link.href = item.href;
      if (item.href.startsWith("https://")) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      value.appendChild(link);
    } else {
      value.textContent = item.value;
    }

    row.append(label, value);
    list.appendChild(row);
  }

  return list;
}

function addAnchorAlias(section, id) {
  const alias = el("span", "legal-anchor-alias");
  alias.id = id;
  section.appendChild(alias);
}

function renderPreamble(preamble) {
  const section = el("section", "legal-article");
  section.id = preamble.id;
  section.tabIndex = -1;
  addAnchorAlias(section, preamble.id === "preamble" ? "preambula" : "preamble");
  section.appendChild(el("h2", "legal-article-title", preamble.title));
  for (const text of preamble.paragraphs) {
    const paragraph = el("p", "legal-paragraph");
    appendLegalText(paragraph, text);
    section.appendChild(paragraph);
  }
  return section;
}

function appendLegalText(parent, text) {
  const references = /https:\/\/developers\.google\.com\/terms\/api-services-user-data-policy|support@helmeros\.com|helmeros\.com|\bArticle [68]\b|\b[68]-c[ıi] maddə(?:sində)?/g;
  let offset = 0;
  for (const match of text.matchAll(references)) {
    const label = match[0];
    const secondArticleReference = /^(Article |[68]-c)/.test(label);
    if (secondArticleReference && docType !== "privacy") continue;
    parent.append(document.createTextNode(text.slice(offset, match.index)));
    const link = el("a", "legal-inline-link", label);
    if (secondArticleReference) {
      const number = label.match(/[68]/)[0];
      link.href = `#${currentLang === "en" ? "article" : "madde"}-${number}`;
    } else if (label.includes("@")) {
      link.href = `mailto:${label}`;
    } else {
      link.href = label.startsWith("https://") ? label : `https://${label}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    parent.appendChild(link);
    offset = match.index + label.length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

function renderParagraphWithClausePrefix({ text, lead }) {
  const p = el("p", "legal-paragraph");
  if (!lead) {
    appendLegalText(p, text);
    return p;
  }
  const prefix = lead.match(/^\d+\.\d+\. /)?.[0] || "";
  if (prefix) p.appendChild(el("span", "legal-clause-num", prefix));
  p.appendChild(el("strong", "legal-clause-lead", lead.slice(prefix.length)));
  appendLegalText(p, text.slice(lead.length));
  return p;
}

function renderArticle(article) {
  const section = el("section", "legal-article");
  section.id = article.id;
  section.tabIndex = -1;
  addAnchorAlias(section, article.id.replace(/^(madde|article)/, currentLang === "en" ? "madde" : "article"));
  section.appendChild(el("h2", "legal-article-title", article.title));

  let container = section;
  let disclosure = null;
  for (const block of article.blocks) {
    if (docType === "privacy" && article.id.endsWith("-6") && block.lead?.startsWith("6.1.")) {
      disclosure = el("section", "legal-disclosure");
      disclosure.id = disclosureId;
      disclosure.tabIndex = -1;
      disclosure.setAttribute("aria-labelledby", "legalDisclosureTitle");
      const heading = el("h3", "legal-disclosure-title", block.lead);
      heading.id = "legalDisclosureTitle";
      disclosure.appendChild(heading);
      section.appendChild(disclosure);
      container = disclosure;
      const paragraph = el("p", "legal-paragraph");
      appendLegalText(paragraph, block.text.slice(block.lead.length));
      container.appendChild(paragraph);
    } else if (block.type === "paragraph") {
      if (block.lead?.startsWith("6.2.")) container = section;
      const paragraph = renderParagraphWithClausePrefix(block);
      if (container === disclosure && block.text.startsWith("Helmer Strategy OS's")) {
        paragraph.lang = "en";
      }
      container.appendChild(paragraph);
    } else if (block.type === "list") {
      const ul = el("ul", "legal-list");
      for (const item of block.items) {
        ul.appendChild(el("li", "legal-list-item", item));
      }
      container.appendChild(ul);
    }
  }

  return { section, disclosure };
}

function renderToc(doc, items) {
  const sidebar = el("aside", "legal-toc");
  const heading = el("p", "legal-toc-heading", doc.tocTitle);
  const toggle = el("button", "legal-toc-toggle", doc.tocTitle);
  toggle.type = "button";
  toggle.setAttribute("aria-controls", "legalTocNav");
  toggle.setAttribute("aria-expanded", "false");

  const nav = el("nav", "legal-toc-nav");
  nav.id = "legalTocNav";
  nav.setAttribute("aria-label", doc.tocTitle);
  const list = el("ul", "legal-toc-list");

  for (const { section, disclosure } of items) {
    const title = section.querySelector("h2").textContent;
    const item = el("li", "legal-toc-item");
    const link = el("a", "legal-toc-link");
    link.href = `#${section.id}`;
    const numbered = title.match(/^(?:Maddə|Article) (\d+)\. (.+)$/);
    if (numbered) {
      link.setAttribute("aria-label", title);
      link.append(el("span", "legal-toc-number", numbered[1]), el("span", null, numbered[2]));
    } else {
      link.append(el("span", null, title));
    }
    item.appendChild(link);

    if (disclosure) {
      const jump = el("a", "legal-disclosure-link", disclosure.querySelector("h3").textContent);
      jump.href = `#${disclosure.id}`;
      item.appendChild(jump);
    }
    list.appendChild(item);
  }

  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") === "false";
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      const overflow = nav.getBoundingClientRect().bottom - window.innerHeight;
      if (overflow > 0) window.scrollBy(0, overflow + 12);
      revealTocLink(nav, nav.querySelector('[aria-current="location"]'));
    }
  });
  sidebar.addEventListener("focusout", event => {
    if (!sidebar.contains(event.relatedTarget)) toggle.setAttribute("aria-expanded", "false");
  });
  sidebar.addEventListener("keydown", event => {
    if (event.key !== "Escape" || toggle.getAttribute("aria-expanded") !== "true") return;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus();
  });
  nav.addEventListener("click", event => {
    const link = event.target.closest("a");
    if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    toggle.setAttribute("aria-expanded", "false");
    document.getElementById(link.hash.slice(1))?.focus({ preventScroll: true });
  });

  nav.appendChild(list);
  sidebar.append(heading, toggle, nav);
  return { sidebar, nav };
}

function revealTocLink(nav, link) {
  if (!link || !nav.clientHeight || nav.scrollHeight <= nav.clientHeight) return;
  const bounds = nav.getBoundingClientRect();
  const row = link.getBoundingClientRect();
  if (row.bottom > bounds.bottom) nav.scrollTop += row.bottom - bounds.bottom;
  if (row.top < bounds.top) nav.scrollTop -= bounds.top - row.top;
}

function scheduleReadingPositionUpdate() {
  if (scrollFrame) return;
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = 0;
    updateReadingPosition();
  });
}

function setupScrollSpy(items, nav) {
  const links = Array.from(nav.querySelectorAll(".legal-toc-link"));
  let activeIndex = -1;
  updateReadingPosition = () => {
    const scrollPadding = parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const readingLine = scrollPadding + 12;
    let index = 0;

    for (let i = 1; i < items.length; i += 1) {
      if (items[i].section.getBoundingClientRect().top > readingLine) break;
      index = i;
    }
    const pageBottom = document.documentElement.scrollHeight - window.innerHeight;
    if (pageBottom > 0 && window.scrollY >= pageBottom - 2) index = items.length - 1;
    if (index === activeIndex) return;

    links[activeIndex]?.removeAttribute("aria-current");
    const link = links[index];
    link.setAttribute("aria-current", "location");
    readingSection = items[index].section;
    activeIndex = index;

    revealTocLink(nav, link);
  };

  updateReadingPosition();
}

function syncHeaderControls(lang) {
  const isEn = lang === "en";
  document.documentElement.lang = lang;

  const navTerms = document.getElementById("navTerms");
  const navPrivacy = document.getElementById("navPrivacy");
  const btnAz = document.getElementById("btnAz");
  const btnEn = document.getElementById("btnEn");

  navTerms.textContent = isEn ? "Terms of Service" : "İstifadə Şərtləri";
  navPrivacy.textContent = isEn ? "Privacy Policy" : "Məxfilik Siyasəti";
  document.querySelector(".legal-header-tabs").setAttribute("aria-label", isEn ? "Legal documents" : "Hüquqi sənədlər");
  document.querySelector(".lang-switch").setAttribute("aria-label", isEn ? "Language selection" : "Dil seçimi");
  document.getElementById("legalSkipLink").textContent = isEn ? "Skip to document" : "Sənədə keç";

  // Carry explicit language selections across legal pages, including when storage is unavailable.
  const queryLang = new URLSearchParams(window.location.search).get("lang");
  navTerms.href = legalPageHref("/terms", queryLang);
  navPrivacy.href = legalPageHref("/privacy", queryLang);

  if (btnAz) {
    btnAz.classList.toggle("active", !isEn);
    btnAz.setAttribute("aria-pressed", String(!isEn));
  }
  if (btnEn) {
    btnEn.classList.toggle("active", isEn);
    btnEn.setAttribute("aria-pressed", String(isEn));
  }

  if (docType === "terms") {
    document.title = isEn
      ? "Terms of Service | Helmer Strategy OS"
      : "İstifadə Şərtləri | Helmer Strategy OS";
  } else {
    document.title = isEn
      ? "Privacy Policy | Helmer Strategy OS"
      : "Məxfilik Siyasəti | Helmer Strategy OS";
  }

  window.dispatchEvent(new CustomEvent("helmer:language-change", { detail: { lang } }));
  syncThemeLabel();
}

function syncThemeLabel() {
  const control = document.querySelector("[data-theme-toggle]");
  const dark = document.documentElement.dataset.theme === "dark";
  const label = currentLang === "en"
    ? dark ? "Switch to light mode" : "Switch to dark mode"
    : dark ? "Açıq rejimə keç" : "Qaranlıq rejimə keç";
  control.setAttribute("aria-label", label);
  control.title = label;
}

function legalPageHref(path, lang) {
  return lang === "en" || lang === "az" ? `${path}?lang=${lang}` : path;
}

function renderDocument(lang) {
  const doc = LEGAL_DOCUMENTS[docType][lang];
  if (!root) return;

  const hero = el("header", "legal-hero");
  hero.append(
    el("h1", "legal-hero-title", doc.title),
    el("p", "legal-hero-subtitle", doc.subtitle),
    renderMetadata(doc.metadata.filter(item => item.releaseDate), "legal-dates")
  );

  const items = [{ section: renderPreamble(doc.preamble || doc.callout) }, ...doc.articles.map(renderArticle)];
  const { sidebar, nav } = renderToc(doc, items);
  const layout = el("div", "legal-layout");
  const mainCol = el("article", "legal-reading-column");
  mainCol.append(...items.map(({ section }) => section));

  const docFooter = el("footer", "legal-doc-footer");
  const precedenceBox = el("div", "legal-precedence-box");
  precedenceBox.textContent = doc.footer.precedence;

  const footerMeta = el("div", "legal-doc-footer-meta");
  const copyrightEl = el("p", "legal-doc-copyright", doc.footer.copyright);
  const companionWrap = el("p", "legal-doc-companion");
  companionWrap.append(document.createTextNode(`${doc.footer.companionLabel} `));
  const companionLink = el("a", "legal-inline-link", doc.footer.companionText);
  companionLink.href = legalPageHref(doc.footer.companionHref, new URLSearchParams(window.location.search).get("lang"));
  companionWrap.appendChild(companionLink);

  footerMeta.append(copyrightEl, companionWrap);
  if (doc.footer.websiteLabel) {
    const website = el("p", "legal-doc-companion");
    appendLegalText(website, `${doc.footer.websiteLabel} helmeros.com`);
    footerMeta.appendChild(website);
  }
  const details = el("section", "legal-doc-details");
  const detailsHeading = el("h2", "legal-details-heading", doc.metadataTitle);
  details.append(detailsHeading, renderMetadata(doc.metadata.filter(item => !item.releaseDate), "legal-details-list"));
  docFooter.append(precedenceBox, details, footerMeta);
  mainCol.appendChild(docFooter);

  layout.append(sidebar, mainCol);
  root.replaceChildren(hero, layout);

  syncHeaderControls(lang);
  setupScrollSpy(items, nav);
}

function setLang(lang) {
  if (lang === currentLang) return;

  updateReadingPosition();
  const inDocument = root.querySelector(".legal-layout").getBoundingClientRect().top <= 0;
  const hashTarget = document.getElementById(window.location.hash.slice(1));
  const currentSection = hashTarget?.closest(".legal-article") === readingSection
    ? hashTarget : readingSection;
  const previousTop = currentSection?.getBoundingClientRect().top;

  currentLang = lang;
  try {
    localStorage.setItem("helmer_language", lang);
  } catch {}
  const url = new URL(window.location.href);
  url.searchParams.set("lang", lang);
  window.history.replaceState(window.history.state, "", url);
  renderDocument(lang);

  if (inDocument && currentSection && previousTop !== undefined) {
    const translatedSection = document.getElementById(currentSection.id);
    if (translatedSection) {
      const delta = translatedSection.getBoundingClientRect().top - previousTop;
      if (delta) window.scrollBy(0, delta);
    }
  }
  scheduleReadingPositionUpdate();
}

function initSupportChat() {
  const widget = document.getElementById("supportChatWidget");
  const bubble = document.getElementById("supportChatBubble");
  const popover = document.getElementById("supportChatPopover");
  const closeBtn = document.getElementById("supportPopoverClose");
  const copyBtn = document.getElementById("supportCopyEmailBtn");
  const popoverTitle = document.getElementById("supportPopoverTitle");
  const popoverSubtitle = document.getElementById("supportPopoverSubtitle");
  const emailLabel = document.getElementById("supportEmailLabel");
  if (!widget || !bubble || !popover) return;

  let currentUserName = "";

  const updateSupportChat = () => {
    const isEn = currentLang === "en";
    if (popoverTitle) popoverTitle.textContent = isEn ? "Help & Support" : "Kömək və Dəstək";
    if (popoverSubtitle) popoverSubtitle.textContent = isEn ? "Write to us with your questions or feedback." : "Suallarınız və ya təklifləriniz üçün bizə yazın.";
    if (emailLabel) emailLabel.textContent = isEn ? "Send an email" : "E-poçt vasitəsilə yazın";
    if (copyBtn && copyBtn.dataset.copied !== "true") {
      copyBtn.textContent = isEn ? "Copy email address" : "Ünvanı kopyala";
    }
    const label = isEn ? "Help & Support" : "Kömək və Dəstək";
    bubble.textContent = label;
    popover.setAttribute("aria-label", label);
    closeBtn?.setAttribute("aria-label", isEn ? "Close" : "Bağla");
    if (currentUserName && popoverSubtitle) {
      popoverSubtitle.textContent = isEn
        ? `Hi ${currentUserName}, write to us with your questions or feedback.`
        : `Salam ${currentUserName}, suallarınız və ya təklifləriniz üçün bizə yazın.`;
    }
  };

  const openPopover = () => {
    popover.hidden = false;
    bubble.setAttribute("aria-expanded", "true");
    closeBtn?.focus();
  };

  const closePopover = () => {
    const focusWasInPopover = popover.contains(document.activeElement);
    popover.hidden = true;
    bubble.setAttribute("aria-expanded", "false");
    if (focusWasInPopover) bubble.focus();
  };

  bubble.addEventListener("click", (e) => {
    e.stopPropagation();
    if (popover.hidden) openPopover();
    else closePopover();
  });

  closeBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    closePopover();
  });

  copyBtn?.addEventListener("click", () => {
    const isEn = currentLang === "en";
    navigator.clipboard?.writeText("support@helmeros.com").catch(() => {});
    copyBtn.dataset.copied = "true";
    copyBtn.textContent = isEn ? "Copied!" : "Kopyalandı!";
    setTimeout(() => {
      copyBtn.dataset.copied = "false";
      copyBtn.textContent = currentLang === "en" ? "Copy email address" : "Ünvanı kopyala";
    }, 2000);
  });

  document.addEventListener("click", (e) => {
    if (!popover.hidden && !widget.contains(e.target)) closePopover();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !popover.hidden) closePopover();
  });

  window.addEventListener("helmer:language-change", updateSupportChat);
  updateSupportChat();

  fetch("/api/auth/me")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.user) {
        if (data.user.fullName) {
          currentUserName = data.user.fullName.trim().split(/\s+/)[0];
        } else if (data.user.username) {
          const u = data.user.username.trim();
          currentUserName = u.charAt(0).toUpperCase() + u.slice(1);
        }
        updateSupportChat();
      }
    })
    .catch(() => {});
}

document.getElementById("btnAz")?.addEventListener("click", () => setLang("az"));
document.getElementById("btnEn")?.addEventListener("click", () => setLang("en"));

renderDocument(currentLang);
initSupportChat();
document.addEventListener("DOMContentLoaded", syncThemeLabel, { once: true });
window.addEventListener("helmer:theme-change", syncThemeLabel);
window.addEventListener("storage", syncThemeLabel);
window.addEventListener("scroll", scheduleReadingPositionUpdate, { passive: true });
window.addEventListener("resize", scheduleReadingPositionUpdate);
if (root && typeof ResizeObserver !== "undefined") {
  new ResizeObserver(scheduleReadingPositionUpdate).observe(root);
}

const initialAnchor = document.getElementById(window.location.hash.slice(1));
initialAnchor?.scrollIntoView?.();

fetch("/api/legal/release")
  .then(response => response.ok ? response.json() : null)
  .then(metadata => {
    if (metadata?.revision !== LEGAL_REVISION || !metadata.publishedOn) return;
    const date = new Date(`${metadata.publishedOn}T00:00:00Z`);
    if (!Number.isFinite(date.valueOf())) return;
    releaseDate = date;
    const dateFields = document.querySelectorAll("[data-legal-release-date]");
    for (const field of dateFields) {
      field.replaceChildren(releaseTimeElement());
    }
  })
  .catch(() => {});
