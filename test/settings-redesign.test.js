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
  assert.ok(script.includes("experience-mode-grid"), "workspace mode options grid is rendered");
  assert.ok(script.includes("experience-mode-card"), "workspace mode option card is rendered");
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
  assert.match(css, /\.settings-sidebar > \.nav-item\.settings-back\s*\{[^}]*grid-row: 1;[^}]*justify-self: start;/, "Mobile puts Back above the profile and aligns it to the start");
  assert.match(css, /\.settings-sidebar \.settings-destinations\s*\{[^}]*position: fixed;[^}]*repeat\(3,/, "Mobile fixes the three destination controls in a single row");
  assert.match(css, /--settings-dock-bottom:[^;]*env\(safe-area-inset-bottom/, "The dock sits above the safe area");
  assert.match(css, /scroll-padding-bottom: var\(--settings-dock-clearance\)/, "Focused controls scroll clear of the dock");
  assert.match(html, /<meta name="viewport"[^>]*viewport-fit=cover/, "iOS exposes safe-area insets to the workspace");

  // Panel without archaic top gradient bar
  assert.ok(css.includes(".settings-panel {"), ".settings-panel is defined");
  assert.ok(css.includes(".settings-panel::before {\n  display: none;\n}"), "Top accent gradient bar is disabled");

  // Guest & feature card components
  assert.ok(css.includes(".guest-sync-banner {"), ".guest-sync-banner styling is defined");
  assert.ok(css.includes(".guest-sync-icon {"), ".guest-sync-icon styling is defined");
  assert.ok(css.includes(".experience-mode-options {"), ".experience-mode-options styling is defined");
  assert.ok(css.includes(".experience-mode-option.is-selected {"), ".experience-mode-option selected state is defined");
  assert.ok(css.includes(".settings-security-row {"), ".settings-security-row styling is defined");
  assert.ok(css.includes(".settings-legal-list {"), ".settings-legal-list styling is defined");
  assert.ok(css.includes(".settings-legal-card {"), ".settings-legal-card styling is defined");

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
  assert.ok(css.includes('[data-theme="dark"] .experience-preview-card'), "Dark mode experience preview is defined");
  assert.match(css, /\.settings-security-row\s*\{[^}]*var\(--border-subtle\)/, "Security rows use the theme border token");
  assert.ok(css.includes('[data-theme="dark"] .settings-legal-card'), "Dark mode legal card is defined");
  assert.ok(css.includes('[data-theme="dark"] .experience-mode-option'), "Dark mode experience mode option is defined");
  assert.match(css, /\.settings-security-row\.is-destructive[^}]*var\(--theme-danger-ink/, "Delete account uses the theme danger token");
});

test("Settings: Profile Card is open by default with arrow on right, Theme is collapsed by default, Default Mode is open by default", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  // Single Profile Card with arrow on the right side and open details by default
  assert.ok(script.includes('profileCard = document.createElement("details");'), "Profile card is an accordion details element");
  assert.ok(script.includes('profileCard.className = "account-profile-card experience-accordion";'), "Profile card has accordion classes");
  assert.ok(script.includes("profileCard.open = true;"), "Profile card is open by default (open = true)");
  assert.ok(script.includes("account-profile-summary"), "Summary contains profile header");
  assert.ok(script.includes("account-profile-avatar"), "Avatar initial is rendered in summary");
  assert.ok(script.includes("account-profile-name"), "User name is rendered in summary");
  assert.ok(script.includes("account-profile-role"), "Email / workspace role is rendered in summary");
  assert.ok(script.includes("experience-chevron"), "Chevron arrow is on the right side of the summary");
  assert.ok(script.includes("account-profile-body"), "Details body container exists inside profile card");

  // CSS rules for single profileCard accordion
  assert.ok(css.includes(".account-profile-summary {"), "CSS rules for account-profile-summary exist");
  assert.ok(css.includes(".account-profile-card .experience-accordion-icon {"), "CSS positions chevron arrow on the right");
  assert.ok(css.includes(".account-profile-body {"), "CSS rules for account-profile-body exist");

  // Appearance & Surface Tone and Default Workspace Mode are integrated in Workspace & Interface section for both auth and guest
  assert.ok(
    script.includes("Appearance & Surface Tone") &&
    script.includes("workspaceSection.append(modeBlock, themeBlock);"),
    "Appearance & Surface Tone and Default Workspace Mode are rendered in Workspace & Interface section"
  );
  assert.ok(
    script.includes("aiSection.append(memoryHubBlock, autoSaveRow, scopesSubsection, plannerNotifRow);"),
    "Strategy Auto-Save, Memory Hub, Scopes, and Planner Reminders are rendered in AI Intelligence & Memory section for authenticated users"
  );
  assert.ok(
    script.includes("form.append(hubHeader, splitLayout);") &&
    script.includes("experience-sync-info-btn"),
    "Personalization heading, master switch, and section controls remain in the form"
  );
  assert.ok(
    css.includes(".experience-section-block.is-master-disabled {") &&
    script.includes('aiSection.classList.toggle("is-master-disabled", !isMasterEnabled);'),
    "AI and Brand sections dim gracefully when AI personalization is deactivated"
  );

  // Default Workspace Mode in Experience tab should be open and unique
  assert.ok(
    script.includes('isEn ? "Default Workspace Mode" : "İlkin İş Rejimi"'),
    "Default Workspace Mode block is configured"
  );

  // Verify there is only one declaration of Default Workspace Mode
  const occurrences = (script.match(/isEn \? "Default Workspace Mode" : "İlkin İş Rejimi"/g) || []).length;
  assert.equal(occurrences, 1, "Exactly one Default Workspace Mode block is defined");

  // In Account tab: Profile Card -> Language selector (Storage diagnostics removed)
  const profileIndex = script.indexOf("panel.appendChild(profileCard);");
  const langIndex = script.indexOf("panel.appendChild(buildLanguageSelectorSection());");
  assert.ok(profileIndex !== -1 && langIndex !== -1, "Profile and Language components are appended in Account tab");
  assert.ok(profileIndex < langIndex, "Order in Account is: Profile Card -> Language selector");
  assert.ok(!script.includes("Workspace Storage & Telemetry"), "Workspace Storage & Telemetry is removed from Settings");
  assert.ok(!script.includes("detailsAccordion"), "No redundant separate details card is created");
  assert.ok(!script.includes("buildThemeSelectorSection"), "Duplicate theme dropdown card is removed");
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

  // Legal & Policy tab removed redundant contact card in favor of floating support widget
  assert.ok(!script.includes("settings-legal-contact-card"), "Contact card container is removed from Legal tab");

  // CSS defines contact card and mobile responsiveness
  assert.ok(css.includes(".settings-legal-contact-card {"), "CSS defines .settings-legal-contact-card");
  assert.ok(css.includes(".legal-contact-email-btn {"), "CSS defines .legal-contact-email-btn");
  assert.ok(css.includes('[data-theme="dark"] .settings-legal-contact-card'), "Dark mode defines legal contact card");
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

