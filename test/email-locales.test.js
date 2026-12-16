import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { LANGUAGES, localeFor } from "../public/languages.js";
import { TRANSLATIONS } from "../public/i18n.js";
import { accountEmailCopy, legalEmailCopy, PasswordResetEmailService } from "../src/auth/email-service.js";
import { buildCompletionEmail, buildEmailCopy } from "../src/auth/build-completion-email.js";

test("email catalogs have complete keys in every interface language", () => {
  for (const catalog of [accountEmailCopy, legalEmailCopy, buildEmailCopy]) {
    assert.deepEqual(Object.keys(catalog).sort(), [...LANGUAGES].sort());
    for (const language of LANGUAGES) {
      const copy = catalog[language];
      assert.deepEqual(Object.keys(copy).sort(), Object.keys(catalog.az).sort(), language);
      for (const [key, value] of Object.entries(copy)) {
        assert.equal(typeof value, typeof catalog.az[key]);
        if (key === "preview") {
          assert.ok(value("1:23").includes("1:23"));
          assert.ok(value().trim());
        } else {
          if (key === "units") assert.equal(value.length, 3);
          for (const item of [value].flat()) {
            assert.ok(item.trim(), `${language}.${key}`);
            assert.doesNotMatch(item, /[<>]/);
          }
        }
      }
    }
  }
});

function mockMail() {
  const sent = [];
  const service = new PasswordResetEmailService({ env: { NODE_ENV: "test", LEGAL_REPORT_EMAIL: "legal@example.test" } });
  Object.assign(service, { transport: { sendMail: async message => { sent.push(message); } } });
  return { sent, service };
}

for (const language of LANGUAGES) {
  test(`email ${language}: verification, reset, report and Build HTML and plain text`, async () => {
    const { sent, service } = mockMail();
    const fullName = 'A & B <em>"X"</em>';
    const account = { language, email: "owner@example.test", fullName };
    await service.sendEmailVerificationCode({ ...account, code: "013579" });
    await service.sendPasswordResetEmail({ ...account, resetUrl: "https://example.test/reset?x=1&y=2" });
    await service.sendLegalReportEmail({
      language, issueType: "Test\r\nTopic", description: fullName, messageContent: fullName,
      userName: fullName, userEmail: account.email,
    });
    const [verify, reset, legal] = sent;
    assert.equal(sent.length, 3);
    const c = accountEmailCopy[language];
    for (const [kind, mail, lifetime] of [["verify", verify, "10"], ["reset", reset, "20"]]) {
      assert.equal(mail.to, account.email);
      assert.equal(mail.subject, c[kind + "Subject"]);
      assert.ok(mail.html.includes(c[kind + "Heading"]));
      assert.ok(mail.text.includes(c[kind + "Text"]));
      for (const part of [mail.html, mail.text]) {
        assert.ok(part.includes(c[kind + "Footer"]));
        assert.ok(part.includes(lifetime));
      }
    }
    assert.match(verify.html, />013579</);
    assert.match(verify.text, /013579/);
    assert.match(reset.html, /x=1&amp;y=2/);
    assert.match(reset.text, /x=1&y=2/);
    assert.equal(legal.to, "legal@example.test");
    assert.equal(legal.replyTo, account.email);
    assert.doesNotMatch(legal.subject, /[\r\n]/);
    for (const part of [legal.html, legal.text, legal.subject]) assert.ok(part.includes(legalEmailCopy[language].title));
    for (const mail of sent) {
      assert.ok(mail.text.includes(fullName));
      assert.ok(mail.html.includes("A &amp; B &lt;em&gt;&quot;X&quot;&lt;/em&gt;"));
    }

    const startedAt = Date.UTC(2026, 9, 20, 10);
    const execution = { mode: "astra", effort: "high", startedAt, completedAt: startedAt + 3723000 };
    const args = { language, appUrl: "https://example.test", title: "A & B", savedId: randomUUID(), execution };
    const build = buildCompletionEmail(args);
    const b = buildEmailCopy[language];
    const date = new Intl.DateTimeFormat(localeFor(language), {
      timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
    }).format(execution.completedAt);
    for (const part of [build.html, build.text]) {
      for (const expected of [b.heading, b.action, b.details, b.saved, b.effort, TRANSLATIONS[language].buildEfforts.high,
        "GPT-6.3 Astra", date, "UTC", "11:02:03", b.units.map((unit, i) => (i + 1) + unit).join(" ")]) {
        assert.ok(part.includes(expected), expected);
      }
    }
    assert.match(build.html, /A &amp; B/);
    assert.match(build.html, /height:50px;line-height:50px/);
    const masked = buildCompletionEmail({ ...args, title: fullName, execution: { mode: "auto", effort: "high" } });
    for (const part of [masked.html, masked.text]) {
      assert.ok(part.includes(b.unknown));
      assert.ok(part.includes(b.fallback));
      assert.ok(!part.includes(TRANSLATIONS[language].buildEfforts.high));
      assert.ok(part.split("Auto").length >= 3);
    }
    for (const mail of [...sent, build, masked]) {
      assert.ok(mail.html.includes(`<html lang="${language}"`));
      assert.doesNotMatch(mail.html, /<em>|undefined|\{\w+\}/);
      assert.doesNotMatch(mail.text, /undefined|\{\w+\}/);
    }
  });
}

test("reset email rejects unsafe links before transport", async () => {
  const { service, sent } = mockMail();
  await assert.rejects(service.sendPasswordResetEmail({ email: "fixture@example.org", fullName: "Fixture", resetUrl: "javascript:void(0)" }), /Invalid password reset destination/);
  assert.equal(sent.length, 0);
});
