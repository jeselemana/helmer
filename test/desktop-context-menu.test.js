import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const script = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
const styles = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const build = script.slice(script.indexOf("const drawBuildMenu ="), script.indexOf("form.append(contextMenu, label, textarea, composerActions);"));
const ask = script.slice(script.indexOf("const drawContextMenu ="), script.indexOf('const form = element("form", "ask-composer");', script.indexOf("const drawContextMenu =")));
const desktopStyles = styles.slice(styles.indexOf("/* Desktop Ask and Build composer menus */"));

test("desktop composers group existing quick actions and preserve mode-specific navigation", () => {
  assert.match(ask, /appendComposerQuickActions\(contextPopover, fileOption, archiveOption, splitOption\)/);
  assert.match(ask, /addSubmenuOption\([^\n]+"tasks"[\s\S]+addSubmenuOption\(promptTitle, "prompts"\)/);
  assert.doesNotMatch(ask, /addSubmenuOption\([^\n]+"archive"/);
  assert.match(ask, /archiveOption = createComposerMenuOption\(t\("ui\.composerArchive"\), "archive",[\s\S]+?contextPane = "archive"/);
  assert.match(ask, /openGuestRestrictionModal\(GUEST_RESTRICTION_NOTICES\.file\)[\s\S]+fileInput\.click\(\)/);
  assert.match(build, /appendComposerQuickActions\(contextPopover, splitOption\)/);
  assert.match(build, /createComposerMenuRow\(t\("ui\.presetPrompts"\)/);
  assert.doesNotMatch(build, /archiveOption|fileOption|"tasks"|"archive"/);
  assert.match(script, /if \(!isLocked\) option\.append\(createComposerMenuIcon\("chevron", true\)\)/);
});

test("both desktop menus share Escape and outside pointer dismissal with submenu focus restoration", () => {
  assert.match(ask, /bindComposerQuickMenu\(contextMenu, contextTrigger, contextPopover/);
  assert.match(build, /bindComposerQuickMenu\(contextMenu, contextTrigger, contextPopover/);
  const binding = script.slice(script.indexOf("function bindComposerQuickMenu"), script.indexOf("function focusComposerMenuItem"));
  assert.match(binding, /"pointerdown"[\s\S]+if \(!menu\.contains\(event\.target\)\) close\(\)/);
  assert.match(binding, /"keydown"[\s\S]+event\.key !== "Escape"[\s\S]+trigger\.focus\(\{ preventScroll: true \}\)/);
  for (const menu of [ask, build]) {
    assert.match(menu, /focusComposerMenuItem\(contextPopover, "\.ask-context-menu-back"\)/);
    assert.match(menu, /focusComposerMenuItem\(contextPopover, ['`][^\n]*data-context-pane/);
  }
});

test("desktop menu styles use shared tokens and respect reduced motion", () => {
  assert.match(desktopStyles, /@media \(min-width: 768px\) \{/);
  assert.match(desktopStyles, /\.composer-menu-actions \{[^}]*grid-auto-columns: minmax\(0, 1fr\)/);
  assert.match(desktopStyles, /background: var\(--bg-elevated\)/);
  assert.match(desktopStyles, /background: var\(--bg-soft\)/);
  assert.match(desktopStyles, /:focus-visible/);
  assert.match(desktopStyles, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]+transition: none/);
});

test("mobile still opens the existing bottom sheet and suppresses the desktop popover", () => {
  assert.match(styles, /\.ask-context-menu > \.ask-context-popover,\s*\.ask-model-selector-menu > \.ask-model-selector-popover \{\s*display: none !important;/);
  assert.equal((script.match(/if \(window\.innerWidth <= 767\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*openMobileContextSheet\(/g) || []).length, 2);
});
