import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

test("Settings: shared account navigation exposes the selected page and retains section content", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  assert.ok(script.includes('element("nav", "settings-sidebar")'), "Account settings uses a navigation landmark");
  assert.ok(script.includes('view.append(sidebar, content)'), "Navigation and content share the same layout");
  assert.ok(script.includes('renderExperienceHubPanel(content, isEn)'), "Personalization renders in the content column");
  assert.ok(script.includes('item.setAttribute("aria-current", "page")'), "The active destination is announced");
  assert.ok(script.includes('profile.setAttribute("aria-controls", content.id)'), "Profile card links to the existing account settings");
  assert.ok(script.includes('sidebar.append(profile, destinations, back)'), "Profile, destinations, and bottom back button share the navigation");

  // Guest sync banner and guest security/legal views
  assert.ok(script.includes("guest-sync-banner"), "guest-sync-banner is rendered for non-authenticated users");
  assert.ok(script.includes("guest-sync-icon"), "guest-sync-icon is rendered");
  assert.ok(script.includes("settings-legal-list"), "legal list is rendered");
  assert.ok(script.includes("settings-legal-row"), "legal rows are rendered");

  // Standardized SVG chevrons (no text plus signs)
  assert.ok(script.includes("experience-chevron"), "SVG chevrons are used for accordions");
  assert.ok(!script.includes("experience-accordion-icon\">+"), "Text plus sign accordion icon has been eliminated");
});

test("Settings: shared layout uses a desktop grid and compact mobile navigation", async () => {
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");
  const html = await fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8");

  assert.match(css, /\.settings-view\s*\{[^}]*grid-template-columns:[^}]*minmax/, "Settings has a two-column layout");
  assert.match(css, /\.settings-sidebar > \.nav-item\.settings-back\s*\{[^}]*grid-row: 1;[^}]*justify-self: start;/, "Mobile puts Back at the start");
  assert.match(css, /\.settings-sidebar \.settings-profile,\s*\.settings-sidebar \.settings-destinations\s*\{\s*display: none;\s*\}/, "Mobile hides the duplicate top profile card and desktop destinations");
  assert.match(css, /\.mobile-settings-nav:not\(\[hidden\]\)\s*\{[^}]*flex: none;[^}]*width: 100%;[^}]*display: grid;[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);[^}]*env\(safe-area-inset-bottom[^}]*border-top: 1px solid var\(--border-subtle\);[^}]*border-radius: 0;/, "The mobile bottom tab bar is edge-to-edge, 4 equal columns, safe-area aware, and has a top border");
  assert.match(css, /:where\(\[data-theme="dark"\], html\.dark\) \.mobile-settings-nav:not\(\[hidden\]\)\s*\{[^}]*background: #121316;/, "Dark mode bottom tab bar uses neutral obsidian surface");
  assert.match(css, /\.mobile-settings-destination\[aria-current="page"\]\s*\{\s*color: var\(--text-primary\);\s*\}/, "The current section uses primary text without a separate background");
  assert.doesNotMatch(css, /\.mobile-settings-indicator/, "The mobile tab bar does not render an underline indicator");
  assert.match(css, /\.workspace-settings:has\(\+ \.mobile-settings-nav:not\(\[hidden\]\)\)\s*\{[^}]*flex: 1;[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*scroll-padding-bottom: 24px/, "Settings content scrolls within the space above the bottom tab bar");
  assert.match(html, /<meta name="viewport"[^>]*viewport-fit=cover/, "iOS exposes safe-area insets to the workspace");

  // Panel without archaic top gradient bar
  assert.ok(css.includes(".settings-panel {"), ".settings-panel is defined");
  assert.ok(css.includes(".settings-panel::before {\n  display: none;\n}"), "Top accent gradient bar is disabled");

  // Guest & feature card components
  assert.ok(css.includes(".guest-sync-banner {"), ".guest-sync-banner styling is defined");
  assert.ok(css.includes(".guest-sync-icon {"), ".guest-sync-icon styling is defined");
  assert.ok(css.includes(".settings-security-row {"), ".settings-security-row styling is defined");
  assert.ok(css.includes(".settings-legal-list {"), ".settings-legal-list styling is defined");

  // Accordion smooth rotation
  assert.ok(css.includes(".experience-chevron {"), ".experience-chevron styling is defined");
  assert.ok(css.includes(".experience-accordion[open] .experience-chevron {"), "Accordion open rotation is defined");

  // Theme selector dropdown styling
  assert.ok(css.includes(".settings-theme-row"), ".settings-theme-row styling is defined");
  assert.ok(css.includes(".settings-theme-trigger"), ".settings-theme-trigger styling is defined");
  assert.ok(css.includes(".settings-theme-menu"), ".settings-theme-menu styling is defined");
});

test("Settings: Dark mode parity is fully implemented with high-contrast obsidian surfaces", async () => {
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(css.includes('[data-theme="dark"] .settings-panel'), "Dark mode settings panel styling is defined");
  const navigation = await fs.readFile(path.join(process.cwd(), "public/navigation.css"), "utf8");
  assert.match(navigation, /\.settings-sidebar\s*\{[^}]*--nav-active:/, "Settings shares the workspace navigation palette");
  assert.match(css, /\.settings-sidebar \.nav-item\.is-active\s*\{[^}]*var\(--settings-nav-active\)/, "Active destination uses soft neutral background token");
  assert.match(css, /\.settings-sidebar \.nav-item\.is-active::before\s*\{\s*content:\s*none;\s*\}/, "Active destination removes the vertical blue indicator");
  assert.ok(css.includes('[data-theme="dark"] .guest-sync-banner'), "Dark mode guest banner styling is defined");
  assert.match(css, /\.settings-security-row\s*\{[^}]*var\(--border-subtle\)/, "Security rows use the theme border token");
  assert.match(css, /\.settings-security-row\.is-destructive[^}]*var\(--theme-danger-ink/, "Delete account uses the theme danger token");
});

test("Settings: Account displays the profile before editing and retains an independent language selector", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");
  const { TRANSLATIONS } = await import("../public/i18n.js");
  const account = script.slice(script.indexOf("function buildAccountPanel("), script.indexOf("function renderSettings()"));

  assert.match(account, /workspace-avatar account-profile-avatar/);
  assert.match(account, /account-profile-username/);
  assert.match(account, /account-email-row/);
  assert.match(account, /aria-expanded", "false"/);
  assert.match(account, /editor\.inert = true/);
  assert.match(account, /panel\.append\(editor, status, information, pending, preferences\)/);
  assert.doesNotMatch(account, /experience-accordion|account-badge|Synced/);
  assert.match(css, /\.account-profile-editor\.is-open\s*\{[^}]*grid-template-rows: 1fr/);

  assert.equal(TRANSLATIONS.en.settings.account.title, "Your account.");
  assert.match(account, /element\("h1", "account-page-title"/);
  assert.match(css, /\.account-page-title\s*\{[^}]*font-size: clamp\(44px,[^;]*48px\)/);
  for (const lang of ["az", "en"]) {
    assert.equal(TRANSLATIONS[lang].settings.account.membershipMonths.length, 12);
    for (const key of ["description", "information", "emailAddress", "memberSince", "preferences", "notAvailable", "editProfile", "cancel", "saveBtn", "verificationCode", "resendCode"]) {
      assert.ok(TRANSLATIONS[lang].settings.account[key], `${lang} has localized ${key} copy`);
    }
  }
});

test("Settings: Personalization keeps its three tab panels and account preferences connected", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");
  const { TRANSLATIONS } = await import("../public/i18n.js");
  const page = script.slice(script.indexOf("function renderExperienceHubPanel("), script.indexOf("const SETTINGS_ICONS"));

  assert.match(page, /\["intelligence", "identity", "workspace"\]/);
  assert.match(page, /tab\.setAttribute\("aria-controls", panel\.id\)/);
  assert.match(page, /panel\.inert = !selected/);
  assert.doesNotMatch(page, /scrollIntoView|IntersectionObserver|settings-panel/);
  assert.match(page, /aiContent\.append\(memory, context\)/);
  assert.match(page, /brandContent\.append\(profileBlock, toneBlock\)/);
  assert.match(page, /workspacePreferences\.append\(autoSaveRow, plannerNotifRow\)/);
  assert.equal(page.match(/const autoSaveRow = createSettingRow/g)?.length, 1);
  assert.match(page, /setDefaultWorkspaceMode\(mode, \{ keepSettingsOpen: true \}\)/);
  assert.match(page, /choice\.dataset\.themeChoice = theme/);
  assert.match(page, /state\.currentUser\?\.settings\?\.modelImprovement === true/);
  assert.match(page, /content\.inert = !isMasterEnabled/);
  assert.match(css, /\.personalization-tabpanel:not\(\.is-active\)\s*\{[^}]*visibility: hidden/);
  assert.match(css, /\.hero-mode-switcher:not\(\.personalization-segmented\),\s*\.ask-quick-actions-tray/);
  assert.match(css, /\.personalization-preview\.is-light/);
  assert.match(css, /\.personalization-preview\.is-dark/);
  assert.equal(TRANSLATIONS.en.settings.experience.editorial.title, "Your Helmer.");
  assert.deepEqual(
    Object.keys(TRANSLATIONS.az.settings.experience.editorial),
    Object.keys(TRANSLATIONS.en.settings.experience.editorial),
  );
});

test("Settings: Security uses localized protection details and a password dialog", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");
  const { TRANSLATIONS } = await import("../public/i18n.js");

  assert.ok(script.includes('element("details", "settings-security-details")'), "Protection details can be expanded");
  for (const lang of ["az", "en"]) {
    const { protectionTitle, connectionTitle, sessionSafetyTitle, dataControlTitle } = TRANSLATIONS[lang].settings.security;
    assert.ok(protectionTitle && connectionTitle && sessionSafetyTitle && dataControlTitle, "Protection copy is localized");
  }

  assert.ok(script.includes('element("dialog", "legal-modal-card settings-password-dialog")'), "Password form uses a native dialog");
  assert.ok(script.includes("passwordDialog.showModal()"), "Change password opens the dialog");
});

test("Settings: Legal & privacy presents linked documents and a separate reporting action", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");
  const { TRANSLATIONS } = await import("../public/i18n.js");
  const page = script.slice(script.indexOf('content.classList.add("settings-content-legal")'), script.indexOf("function formatArchiveDate"));

  assert.match(page, /element\("h1", "settings-legal-title"/);
  assert.match(page, /\["terms", "\/terms", "document"\], \["privacy", "\/privacy", "shield"\]/);
  assert.match(page, /element\("a", "settings-legal-row"\)/);
  assert.match(page, /openLegalReportModal\(\{ settingsTrigger: reportButton \}\)/);
  assert.doesNotMatch(page, /settings-panel|settings-legal-contact-card/);
  assert.match(css, /\.settings-legal-list li\s*\{[^}]*border-bottom: 1px solid var\(--border-subtle\)/);
  assert.match(css, /\.settings-legal-report-button\s*\{[^}]*background: var\(--text-primary\)/);
  assert.equal(TRANSLATIONS.en.settings.legal.title, "Legal & privacy.");
  for (const lang of ["az", "en"]) {
    const { documents, reporting, reportAction, report } = TRANSLATIONS[lang].settings.legal;
    assert.ok(documents && reporting && reportAction);
    assert.equal(report.categories.length, 5);
  }
});

test("Buttons: primary buttons use deep navy blue in light mode and white in dark mode", async () => {
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  // Light mode primary button styles
  assert.match(css, /\.primary-button\s*\{[^}]*background:\s*#0b1f3a;/, "Light mode .primary-button has navy blue background #0b1f3a");
  assert.match(css, /\.primary-button:not\(:disabled\):hover\s*\{[^}]*background:\s*#132d52;/, ".primary-button hover has lighter navy blue #132d52");
  assert.match(css, /\.workspace-centered \.composer-submit\s*\{[^}]*background:\s*#0b1f3a;/, ".composer-submit has navy blue background");
  assert.match(css, /\.refine-submit\s*\{[^}]*background:\s*#0b1f3a;/, ".refine-submit has navy blue background");
  assert.match(css, /\.archive-new-btn\s*\{[^}]*background:\s*#0b1f3a;/, ".archive-new-btn has navy blue background");
  assert.match(css, /\.auth-submit\s*\{[^}]*background:\s*#0b1f3a;/, ".auth-submit has navy blue background");
  assert.match(css, /\.planner-submit-btn\s*\{[^}]*background:\s*#0b1f3a;/, ".planner-submit-btn has navy blue background");

  // Dark mode preservation
  assert.ok(css.includes('[data-theme="dark"] .primary-button'), "Dark mode .primary-button rule exists");
  assert.ok(css.includes("background: #ffffff;"), "Dark mode has white buttons");
  assert.ok(css.includes("color: #0b0f17;"), "Dark mode has dark text");
});

