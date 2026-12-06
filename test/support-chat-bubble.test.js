import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

test("Support: floating support chat bubble is removed from script.js and replaced with a Legal & Privacy Contact support link", async () => {
  const js = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  assert.ok(!js.includes("buildSupportChatBubble"), "buildSupportChatBubble helper is removed");
  assert.ok(!js.includes("getSupportGreeting"), "getSupportGreeting helper is removed");
  assert.ok(!js.includes("support-chat-widget"), "support-chat-widget is removed from script.js");
  assert.ok(!js.includes("support-chat-bubble"), "support-chat-bubble is removed from script.js");
  assert.ok(!js.includes("support-chat-popover"), "support-chat-popover is removed from script.js");
  assert.ok(!js.includes("support-chat-status-dot"), "support-chat-status-dot is removed from script.js");

  // Legal & Privacy Contact support link
  assert.ok(js.includes("settings-legal-support-link"), "Legal & Privacy renders Contact support link");
  assert.ok(js.includes('supportLink.href = "mailto:support@helmeros.com"'), "Contact support link targets support@helmeros.com");
  assert.ok(js.includes('t("settings.legal.contactSupport")'), "Contact support link uses localized i18n key");
  assert.ok(js.includes("openLegalReportModal"), "Existing legal reporting modal is preserved");
});

test("Support: i18n.js defines localized Contact support labels in AZ and EN", async () => {
  const { TRANSLATIONS } = await import("../public/i18n.js");

  assert.equal(TRANSLATIONS.az.settings.legal.contactSupport, "Dəstək ilə əlaqə");
  assert.equal(TRANSLATIONS.en.settings.legal.contactSupport, "Contact support");
});

test("Support: style.css removes floating support bubble styles and styles the editorial Legal Contact support link", async () => {
  const css = await fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8");

  assert.ok(!css.includes(".support-chat-widget"), ".support-chat-widget is removed from style.css");
  assert.ok(!css.includes(".support-chat-bubble"), ".support-chat-bubble is removed from style.css");
  assert.ok(!css.includes(".support-chat-popover"), ".support-chat-popover is removed from style.css");
  assert.ok(!css.includes(".support-chat-status-dot"), ".support-chat-status-dot is removed from style.css");

  assert.ok(css.includes(".settings-legal-support {"), ".settings-legal-support container is styled");
  assert.ok(css.includes(".settings-legal-support-link {"), ".settings-legal-support-link is styled");
});

test("Support: legal pages (terms.html, privacy.html, legal.css, legal-page.js) remove floating support widget", async () => {
  const termsHtml = await fs.readFile(path.join(process.cwd(), "public/terms.html"), "utf8");
  const privacyHtml = await fs.readFile(path.join(process.cwd(), "public/privacy.html"), "utf8");
  const legalCss = await fs.readFile(path.join(process.cwd(), "public/legal.css"), "utf8");
  const legalPageJs = await fs.readFile(path.join(process.cwd(), "public/legal-page.js"), "utf8");

  assert.ok(!termsHtml.includes("support-chat-widget"), "terms.html removes support-chat-widget");
  assert.ok(!privacyHtml.includes("support-chat-widget"), "privacy.html removes support-chat-widget");
  assert.ok(!legalCss.includes(".support-chat-widget"), "legal.css removes support-chat-widget styles");
  assert.ok(!legalPageJs.includes("initSupportChat"), "legal-page.js removes initSupportChat");
});
