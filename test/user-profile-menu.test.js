import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { TRANSLATIONS, t } from "../public/i18n.js";

const [html, script, css] = await Promise.all(
  ["index.html", "script.js", "style.css"].map((file) =>
    fs.readFile(new URL(`../public/${file}`, import.meta.url), "utf8")),
);

const user = {
  id: "account-1",
  fullName: "Test User",
  username: "testuser",
  emailVerified: true,
  status: "active",
};

function profileMenu(tester, { mobile = false, language = "en", currentUser = user, authRequest = /** @type {(url: string, options: {signal: AbortSignal}) => Promise<unknown>} */ (async () => {
  throw new Error("NOT_FOUND");
}) } = {}) {
  const dom = new JSDOM(html, { url: "https://helmer.test/workspace", runScripts: "outside-only" });
  const { window } = dom;
  const { document } = window;
  window.matchMedia = (query) => ({ matches: query.includes("reduced-motion") || mobile });
  const state = { currentUser, identityEpoch: 0 };
  const calls = [];
  const overlay = document.querySelector("#mobileProfileSheetOverlay");
  const popover = document.querySelector("#profilePopoverMenu");
  const context = dom.getInternalVMContext();
  Object.assign(context, {
    state,
    authRequest,
    mobileProfileSheetOverlay: overlay,
    profilePopoverMenu: popover,
    t: (key, params) => t(key, params, language),
    getLanguage: () => language,
    isIdentityStale: (epoch, id) => epoch !== state.identityEpoch || id !== state.currentUser?.id,
    openSettings: (page = "account") => calls.push(page),
    logout: () => calls.push("logout"),
    closeSidebar: () => calls.push("closeSidebar"),
    closeMobileBottomSheet() {},
    closeMobileModelSheet() {},
    closePlannerNotificationSheet() {},
  });
  const section = (start, end) => script.slice(script.indexOf(start), script.indexOf(end, script.indexOf(start)));
  vm.runInContext([
    section("function element(", "function setStatus("),
    section("const SETTINGS_ICONS =", "const SETTINGS_DESTINATIONS ="),
    section("function attachSwipeDownToClose(", "function closeMobileBottomSheet("),
    section("let activeProfileMenu =", "function escapeHtml("),
    section('mobileProfileSheetOverlay?.addEventListener("click"', 'mobileNotifSheetOverlay?.addEventListener("click"'),
  ].join("\n"), context);
  tester.after(() => window.close());
  const trigger = document.querySelector(mobile ? "#accountButton" : "#railAccountButton");
  const surface = mobile ? overlay : popover;
  const open = () => context.openUserProfileMenu(trigger);
  return { open, surface, trigger, document, window, state, calls };
}

test("profile menu renders localized account details, three equal-column actions, and a direct Support link", async (tester) => {
  for (const language of Object.keys(TRANSLATIONS)) {
    const { open, surface } = profileMenu(tester, { language });
    open();
    assert.equal(surface.getAttribute("aria-label"), t("profileMenu.ariaLabel", {}, language));
    assert.equal(surface.querySelector(".profile-menu-name").textContent, user.fullName);
    assert.equal(surface.querySelector(".profile-menu-account").textContent,
      `@testuser · ${t("settings.navigation.personalAccount", {}, language)}`);
    assert.equal(surface.querySelector(".profile-menu-avatar").textContent, "TU");
    assert.deepEqual([...surface.querySelectorAll(".profile-menu-card")].map((node) => node.textContent),
      ["personalize", "security", "support"].map((key) => TRANSLATIONS[language].profileMenu[key]));
    assert.equal(surface.querySelector('a[href^="mailto:"]').getAttribute("href"), "mailto:support@helmeros.com");
    assert.deepEqual([...surface.querySelectorAll(".profile-menu-row")].map((node) => node.textContent),
      [TRANSLATIONS[language].profileMenu.legalPrivacy]);
    assert.equal(surface.querySelector(".profile-menu-sign-out").textContent, TRANSLATIONS[language].profileMenu.signOut);
  }
  assert.match(css, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

test("profile menu reuses the account initials and prefers a loaded HTTPS avatar", (tester) => {
  const { open, surface, window, state } = profileMenu(tester, {
    currentUser: { ...user, username: undefined, avatarUrl: "https://images.example.test/avatar.png" },
  });
  open();
  assert.equal(surface.querySelector(".profile-menu-account").textContent, "Personal account");
  const photo = surface.querySelector("img");
  assert.equal(photo.referrerPolicy, "no-referrer");
  assert.equal(photo.hidden, true);
  photo.dispatchEvent(new window.Event("load"));
  assert.equal(photo.hidden, false);
  state.currentUser = { ...user, avatarUrl: "javascript:alert(1)" };
  open();
  open();
  assert.equal(surface.querySelector("img"), null);
  assert.equal(surface.querySelector(".profile-menu-avatar").textContent, "TU");
});

test("Admin link uses the existing server eligibility check and ignores a stale account response", async (tester) => {
  const checks = [];
  const { open, surface, state, window } = profileMenu(tester, {
    authRequest: (url, { signal }) => new Promise((resolve) => checks.push({ url, signal, resolve })),
  });
  open();
  assert.equal(surface.querySelector('[href="/admin"]'), null);
  assert.equal(checks[0].url, "/api/auth/admin-mfa/status");
  checks[0].resolve({ enrolled: false, verified: false });
  await setImmediate();
  assert.equal(surface.querySelector(".profile-menu-row").getAttribute("href"), "/admin");
  open();
  assert.equal(checks[0].signal.aborted, true);

  open();
  state.identityEpoch++;
  state.currentUser = { ...user, id: "account-2" };
  checks[1].resolve({});
  await setImmediate();
  assert.equal(surface.querySelector('[href="/admin"]'), null);
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
});

test("both profile surfaces call existing Settings and logout handlers and close before navigation", (tester) => {
  for (const mobile of [false, true]) {
    const { open, surface, calls, trigger } = profileMenu(tester, { mobile });
    for (const [selector, expected] of [
      [".profile-menu-header", "account"],
      [".profile-menu-card:nth-child(1)", "experience"],
      [".profile-menu-card:nth-child(2)", "security"],
      [".profile-menu-row", "legal"],
      [".profile-menu-sign-out", "logout"],
    ]) {
      open();
      assert.equal(trigger.getAttribute("aria-expanded"), "true");
      surface.querySelector(selector).click();
      assert.equal(surface.hidden, true);
      assert.equal(trigger.getAttribute("aria-expanded"), "false");
      assert.equal(calls[expected === "logout" ? calls.length - 2 : calls.length - 1], expected);
    }
  }
});

test("profile surface handles Escape, outside clicks, focus cycling and mobile scroll lock cleanup", (tester) => {
  for (const mobile of [false, true]) {
    const { open, surface, document, window, trigger } = profileMenu(tester, { mobile });
    document.body.style.overflow = "auto";
    open();
    assert.equal(document.activeElement.className, "profile-menu-header");
    assert.equal(document.documentElement.classList.contains("profile-sheet-open"), mobile);
    if (mobile) {
      assert.equal(surface.querySelector('[role="dialog"]').getAttribute("aria-modal"), "true");
      const first = surface.querySelector(".mobile-sheet-drag-area");
      const last = surface.querySelector(".profile-menu-sign-out");
      last.focus();
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", cancelable: true }));
      assert.equal(document.activeElement, first);
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true }));
      assert.equal(document.activeElement, last);
    }
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(surface.hidden, true);
    assert.equal(document.activeElement, trigger);
    assert.equal(document.documentElement.classList.contains("profile-sheet-open"), false);
    assert.equal(document.body.style.overflow, "auto");
    open();
    (mobile ? surface : document.body).click();
    assert.equal(surface.hidden, true);
  }
});

test("profile menu keeps the existing profile triggers and independent keyboard shortcuts", () => {
  assert.ok(script.includes("openUserProfileMenu(accountButton)"));
  assert.ok(script.includes("openUserProfileMenu(railAccountButton)"));
  assert.match(script, /keyboardShortcutsButton\?\.addEventListener[\s\S]+?openShortcutModal\(\)/);
  assert.ok(!css.includes(".settings-tabs {"));
});

test("Settings: back control is in account navigation and restores the previous workspace view", () => {

  assert.ok(script.includes('back.id = "settingsBackBtn"'), "Back retains its existing ID");
  assert.ok(script.includes('sidebar.append(profile, destinations, back)'), "Back belongs to the settings navigation");
  assert.ok(script.includes('state.view = state.previousView || "home";'), "Back restores the previous view or home");
  for (const language of ["az", "en"]) {
    assert.ok(TRANSLATIONS[language].settings.navigation.back, "Back to workspace is localized");
  }
});

test("Profile icon tooltip and aria-label are localized in English and Azerbaijani", () => {

  // Translation dictionaries have accountSettings and openAccountSettings
  assert.equal(TRANSLATIONS.az.nav.accountSettings, "Hesab tənzimləmələri");
  assert.equal(TRANSLATIONS.en.nav.accountSettings, "Account Settings");
  assert.equal(TRANSLATIONS.az.nav.openAccountSettings, "Hesab tənzimləmələrini aç");
  assert.equal(TRANSLATIONS.en.nav.openAccountSettings, "Open account settings");

  // script.js syncNav sets data-tooltip and aria-label dynamically for railAccountButton
  assert.ok(script.includes('railAccountButton.setAttribute("data-tooltip", t("nav.accountSettings")'), "railAccountButton data-tooltip is synced with i18n");
  assert.ok(script.includes('railAccountButton.setAttribute("aria-label", t("nav.openAccountSettings")'), "railAccountButton aria-label is synced with i18n");
});
