import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { BuildCompletionEmails } from "../src/services/build-completion-emails.js";
import { DurableStore } from "../src/services/security/durable-store.js";
import { PasswordResetEmailService } from "../src/auth/email-service.js";
import { buildCompletionEmail } from "../src/auth/build-completion-email.js";

const appUrl = "https://helmer.example";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "build-emails-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const job = { ownerId: `usr_${randomUUID()}`, savedId: randomUUID(), idempotencyKey: randomUUID() };
  const user = { id: job.ownerId, emailVerifiedAt: "verified", email: "owner@example.org", status: "active", settings: { language: "en" } };
  const archive = { id: job.savedId, ownerId: user.id, clientSaveId: job.idempotencyKey, title: "Research & Growth",
    brief: "private brief", strategy: { summary: "private summary" }, saveOrigin: "generate", status: "saved" };
  const sent = [];
  const email = { deliver: async message => { sent.push(message); } };
  let now = Date.now();
  const worker = () => new BuildCompletionEmails({
    appUrl, email, now: () => now,
    store: new DurableStore(dir, { cloud: false, scoped: true }),
    users: { findById: async (id, opts) => {
      assert.equal(id, job.ownerId);
      assert.equal(opts.force, true);
      return user;
    } },
    strategies: { getById: async (id, ownerId, opts) => {
      assert.equal(ownerId, job.ownerId);
      assert.equal(id, job.savedId);
      assert.equal(opts.coalesce, false);
      return archive;
    } },
  });
  return { job, user, archive, email, sent, worker, advance: ms => { now += ms; } };
}

test("Durable outbox survives restart and deduplicates concurrent workers and repeated completions", async t => {
  const { worker, job, sent, user } = await fixture(t);
  await Promise.all([worker().enqueue(job), worker().enqueue(job)]);
  assert.equal(sent.length, 0);
  const active = await worker().store.entriesPage("active/build-email/");
  assert.equal(active.records.length, 1);
  assert.doesNotMatch(JSON.stringify(active.records), /owner@example|Research|private/);
  await Promise.all([worker().run(), worker().run()]);
  await worker().enqueue(job);
  await worker().run();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, user.email);
  assert.equal(sent[0].subject, "Your Build is ready — Research & Growth");
  assert.match(sent[0].html, /Research &amp; Growth/);
  assert.match(sent[0].text, /Research & Growth/);
  assert.doesNotMatch(JSON.stringify(sent), /private brief|private summary/);
  const url = new URL(sent[0].text.split("\n").find(line => line.startsWith("https://")));
  assert.equal(url.origin, appUrl);
  assert.equal(url.pathname, "/login");
  assert.equal(url.searchParams.get("returnTo"), `/workspace?buildResult=${job.savedId}`);
  assert.equal((await worker().store.entriesPage("active/build-email/")).records.length, 0);
});

for (const [scenario, change] of /** @type {const} */ ([
  ["disabled", f => { f.user.settings.buildCompletionEmails = false; }],
  ["unverified", f => { f.user.emailVerifiedAt = null; }],
  ["pending deletion", f => { f.user.status = "pending_deletion"; }],
  ["header injection", f => { f.user.email = "owner@example.org\r\nBcc: bad@example.org"; }],
  ["mismatched account", f => { f.user.id = randomUUID(); }],
  ["other tenant's archive", f => { f.archive.ownerId = randomUUID(); }],
  ["manual save", f => { f.archive.saveOrigin = "manual"; }],
  ["different job", f => { f.archive.clientSaveId = randomUUID(); }],
])) {
  test(`Notification suppressed after authoritative check — ${scenario}`, async t => {
    const f = await fixture(t);
    await f.worker().enqueue(f.job);
    change(f);
    await f.worker().run();
    assert.equal(f.sent.length, 0);
    assert.equal((await f.worker().store.entriesPage("active/build-email/")).records.length, 0);
  });
}

test("Timeout retries use persisted exponential delays, stable provider key and a hard limit", async t => {
  const { job, email, worker, sent, advance } = await fixture(t);
  email.deliver = async message => {
    sent.push(message);
    throw new DOMException("private provider error", "TimeoutError");
  };
  await worker().enqueue(job);
  await worker().run();
  for (const [index, delay] of [30000, 60000, 120000].entries()) {
    advance(delay - 1);
    await worker().run();
    assert.equal(sent.length, index + 1);
    advance(1);
    await worker().run();
    assert.equal(sent.length, index + 2);
  }
  advance(600000);
  await worker().enqueue(job);
  await worker().run();
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map(m => m.idempotencyKey)).size, 1);
});

test("Retry rechecks opt-out even if the first delivery failed", async t => {
  const { job, user, email, worker, sent, advance } = await fixture(t);
  email.deliver = async message => {
    sent.push(message);
    throw Object.assign(new Error(), { status: 503 });
  };
  await worker().enqueue(job);
  await worker().run();
  user.settings.buildCompletionEmails = false;
  advance(30000);
  await worker().run();
  assert.equal(sent.length, 1);
});

test("Resend mock recovers an ambiguous timeout with one provider delivery", async t => {
  const { job, worker, advance } = await fixture(t);
  const accepted = new Set();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    const key = options.headers["Idempotency-Key"];
    assert.match(key, /^build-[a-f0-9]{64}$/);
    accepted.add(key);
    if (++calls === 1) throw new DOMException("timeout", "TimeoutError");
    return new Response("{}");
  });
  const queue = worker();
  queue.email = new PasswordResetEmailService({ env: { NODE_ENV: "test", RESEND_API_KEY: "fixture" } });
  await queue.enqueue(job);
  await queue.run();
  advance(30000);
  await queue.run();
  assert.equal(calls, 2);
  assert.equal(accepted.size, 1);
});

test("SMTP retries explicit temporary rejection and suppresses ambiguous DATA replay", async t => {
  const { job, worker, email, advance, sent } = await fixture(t);
  email.usesSmtp = true;
  email.deliver = async message => {
    sent.push(message);
    throw Object.assign(new Error(), sent.length === 1 ? { responseCode: 451 } : { command: "DATA", code: "ETIMEDOUT" });
  };
  await worker().enqueue(job);
  await worker().run();
  advance(30000);
  await worker().run();
  advance(60000);
  await worker().run();
  assert.equal(sent.length, 2);
});

test("AZ and EN mail render only safe names and trusted result links", () => {
  const params = { appUrl, savedId: randomUUID(), language: "az", title: "Bakı bazarı" };
  const az = buildCompletionEmail(params);
  assert.match(az.text, /Bakı bazarı/);
  assert.match(az.html, /Build nəticəsinə bax/);
  assert.match(az.html, /lang="az"/);
  assert.match(az.text, /Bildirişləri idarə edin/);
  const en = buildCompletionEmail({ ...params, language: "en" });
  for (const value of [en.html, en.text]) {
    assert.match(value, /Successfully completed/);
    assert.match(value, /Helmer has completed your background task\. Your result is saved and ready to access\./);
    assert.match(value, /Manage notifications/);
    assert.match(value, /This is an automated notification for your completed background Build\./);
    assert.ok(value.includes(encodeURIComponent("/settings?tab=experience&section=notifications")));
    assert.ok(value.includes(`© ${new Date().getUTCFullYear()} Helmer`));
  }
  assert.match(en.html, /prefers-color-scheme:dark/);
  assert.match(en.html, /max-width:600px/);
  assert.match(en.html, /border-radius:999px/);
  assert.doesNotMatch(en.html, /box-shadow|gradient\(|<script/i);
  for (const title of ["<img onerror=alert(1)>", "a\r\nBcc: bad@example.org", "https://example.org", "password: ab12345"]) {
    const result = buildCompletionEmail({ ...params, title, language: "en" });
    assert.ok(!result.text.includes(title));
    assert.ok(!result.html.includes(title));
    assert.equal(result.subject, "Your Build is ready — Background Build");
  }
  assert.throws(() => buildCompletionEmail({ ...params, appUrl: "javascript:alert(1)" }));
  assert.throws(() => buildCompletionEmail({ ...params, savedId: "../admin" }));
});

test("Summary uses actual timestamps, preferred timezone and picker labels, never Auto internals", async t => {
  const f = await fixture(t);
  f.user.settings.timeZone = "Asia/Baku";
  const execution = { mode: "astra", effort: "medium", startedAt: Date.parse("2026-12-12T20:37:22Z"), completedAt: Date.parse("2026-12-12T20:42:00Z") };
  await f.worker().enqueue({ ...f.job, execution });
  f.advance(200000);
  await f.worker().run();
  const [manual] = f.sent;
  assert.match(manual.html, /Completed in 4m 38s\. Your result is ready to view\./);
  assert.match(manual.text, /GPT-6\.3 Astra/);
  assert.match(manual.text, /Reasoning effort — Medium/);
  assert.match(manual.text, /00:37:22/);
  assert.match(manual.text, /00:42:00/);
  assert.match(manual.text, /Dec 13, 2026 · GMT\+4/);
  const params = { language: "en", savedId: f.job.savedId, appUrl, title: "A & B", timeZone: "bad-zone" };
  const auto = buildCompletionEmail({ ...params, execution: { ...execution, mode: "auto", generatorModel: "private-provider" } });
  assert.match(auto.text, /Model — Auto/);
  assert.match(auto.text, /Reasoning effort — Auto/);
  assert.match(auto.text, /20:42:00/);
  assert.match(auto.text, /UTC/);
  assert.doesNotMatch(JSON.stringify(auto), /private-provider|Astra|Medium/);
  const az = buildCompletionEmail({ ...params, language: "az", execution });
  assert.match(az.text, /4 dəq 38 san/);
  assert.match(az.text, /Düşünmə səviyyəsi — Orta/);
});

test("Missing or private values do not leak, long names wrap and CTA is a pill", () => {
  const params = { language: "en", savedId: randomUUID(), appUrl, title: "X".repeat(140) };
  const mail = buildCompletionEmail({ ...params, execution: { mode: "internal", effort: "invalid", startedAt: 0 } });
  assert.match(mail.text, /Execution time — Unavailable/);
  assert.doesNotMatch(mail.text, /internal|invalid|1970/);
  assert.ok(mail.html.includes(params.title));
  assert.match(mail.html, /overflow-wrap:anywhere/);
  assert.match(mail.html, /height:50px;line-height:50px;text-decoration:none;padding:0 28px/);
  assert.match(mail.html, /arcsize="100%"/);
  assert.match(mail.html, /View Build result/);
});
