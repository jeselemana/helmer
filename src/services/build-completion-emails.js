import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { buildCompletionEmail } from "../auth/build-completion-email.js";

const ACTIVE = "active/build-email/";
const hash = value => createHash("sha256").update(value).digest("hex");
const uuid = /^[0-9a-f-]{36}$/i;
const accountId = /^(?:usr_)?[0-9a-f-]{36}$/i;
const mailbox = z.string().email().max(254);
const MAX_ATTEMPTS = 4;
const LEASE_MS = 90_000;
const MAX_AGE_MS = 23 * 60 * 60_000; // Stay within Resend's 24-hour idempotency window.

function retryable(error, smtp) {
  if (smtp) {
    // An interrupted SMTP DATA exchange may already have been accepted.
    return (error?.responseCode >= 400 && error.responseCode < 500) ||
      (!error?.responseCode && ["CONN", "EHLO", "STARTTLS", "MAIL FROM", "RCPT TO"].includes(error?.command));
  }
  const status = error?.providerStatus ?? error?.status;
  return [408, 409, 429].includes(status) || status >= 500 ||
    ["TimeoutError", "AbortError", "TypeError"].includes(error?.name) ||
    ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN"].includes(error?.code);
}

// Active indexes contain only references. The separate delivery record survives index
// cleanup and Build checkpoint rotation. DurableStore serializes claims via locks + R2 CAS.
export class BuildCompletionEmails {
  constructor({ store, users, strategies, email, appUrl, now = Date.now }) {
    this.store = store;
    this.users = users;
    this.strategies = strategies;
    this.email = email;
    this.appUrl = appUrl;
    this.now = now;
  }

  async index({ ownerId, idempotencyKey, savedId, execution }) {
    if (!accountId.test(ownerId) || (savedId !== null && !uuid.test(savedId)) ||
        !/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) return;
    const jobHash = hash(`${ownerId}:${idempotencyKey}`);
    const key = `${ACTIVE}${hash(ownerId)}/${jobHash}`;
    const event = { ownerId, jobHash, savedId, execution, createdAt: this.now() };
    await this.store.mutate(key, current => ({ value: current?.savedId ? current : event }));
  }

  async prepare({ ownerId, idempotencyKey, execution }) {
    await this.index({ ownerId, idempotencyKey, execution, savedId: null });
  }

  async enqueue(event) {
    await this.index(event);
    this.wake();
  }

  // Awaitable single-attempt delivery for Cloud Tasks workers (under --cpu-throttling).
  // Errors never propagate or affect Build status/quota; retryable failures remain indexed.
  async deliverNow(event) {
    try {
      await this.index(event);
      if (!accountId.test(event?.ownerId) || !uuid.test(event?.savedId) ||
          !/^[A-Za-z0-9_-]{16,100}$/.test(event?.idempotencyKey)) return false;
      const jobHash = hash(`${event.ownerId}:${event.idempotencyKey}`);
      const key = `${ACTIVE}${hash(event.ownerId)}/${jobHash}`;
      await this.process({
        key,
        value: {
          ownerId: event.ownerId,
          jobHash,
          savedId: event.savedId,
          execution: event.execution,
          createdAt: this.now(),
        },
      });
      return true;
    } catch {
      console.warn("Build email immediate delivery deferred");
      return false;
    }
  }

  // Recover a crash between the Archive commit and the completed checkpoint.
  // A committing job only counts as complete with the same generated Archive
  // record, matching generation-status reconciliation. Never derive a name from its brief.
  async recover(key, { createdAt, ownerId, jobHash }) {
    const age = this.now() - createdAt;
    if (age < LEASE_MS) return;
    const jobs = await this.store.read(`tenants/${hash(ownerId)}`);
    const job = jobs?.find(item => item?.ownerId === ownerId && item.operation === "generate" &&
      item.background === true && hash(`${ownerId}:${item.idempotencyKey}`) === jobHash);
    if (!job || age >= MAX_AGE_MS || ["cancelled", "interrupted", "failed"].includes(job.status)) {
      return this.store.removeIndex(key);
    }
    if (job.status === "completed") return { savedId: job.savedId, completedAt: job.completedAt };
    if (job.status !== "running" || job.stage !== "committing") return;
    const records = await this.strategies.readTenant(ownerId, { coalesce: false });
    const saved = records.find(record => record.ownerId === ownerId && record.saveOrigin === "generate" &&
      record.clientSaveId === job.idempotencyKey);
    if (!saved && age > 5 * 60_000) await this.store.removeIndex(key);
    return { savedId: saved?.id };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.wake(), 15_000);
    this.timer.unref();
    this.wake();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  wake() {
    if (!this.timer || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.timer) void this.run().catch(() => console.warn("Build email queue unavailable"));
    });
  }

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      const page = await this.store.entriesPage(ACTIVE, { cursor: this.cursor, limit: 32 });
      this.cursor = page.cursor;
      for (let i = 0; i < page.records.length; i += 4) {
        await Promise.all(page.records.slice(i, i + 4).map(record =>
          this.process(record).catch(() => console.warn("Build email processing deferred"))));
      }
      if (this.cursor) this.wake();
    } finally {
      this.running = false;
    }
  }

  async process({ key, value }) {
    const { ownerId, jobHash, createdAt } = value || {};
    if (!accountId.test(ownerId) || !/^[a-f0-9]{64}$/.test(jobHash) ||
        !Number.isFinite(createdAt) || key !== `${ACTIVE}${hash(ownerId)}/${jobHash}`) return;
    const recovered = value.savedId ? null : await this.recover(key, value);
    const savedId = value.savedId ?? recovered?.savedId;
    if (!uuid.test(savedId)) return;
    const ledger = `build-email/${hash(ownerId)}/${jobHash}`;
    // Avoid writing to R2 on every polling tick during another worker's lease or backoff.
    if ((await this.store.read(ledger))?.nextAt > this.now()) return;
    const token = randomUUID();
    const claim = await this.store.mutate(ledger, state => {
      const now = this.now();
      if (state?.done) return { value: state, result: "done" };
      if (state?.nextAt > now) return { value: state };
      const attempt = (state?.attempt || 0) + 1;
      if (attempt > MAX_ATTEMPTS || now - createdAt >= MAX_AGE_MS || state?.smtpDispatch) {
        return { value: { done: "expired" }, result: "done" };
      }
      return { value: { token, attempt, nextAt: now + LEASE_MS }, result: attempt };
    });
    if (!claim) return;
    if (claim === "done") return this.store.removeIndex(key);

    const transition = next => this.store.mutate(ledger, state => {
      if (state?.token !== token) return { value: state, result: false };
      return { value: next, result: true };
    });
    let outcome = "skipped";
    let sending = false;
    const smtp = this.email.usesSmtp === true;
    try {
      const record = await this.strategies.getById(savedId, ownerId, { coalesce: false });
      if (record?.ownerId === ownerId && record.id === savedId && record.status === "saved" &&
          record.saveOrigin === "generate" && hash(`${ownerId}:${record.clientSaveId}`) === jobHash) {
        const user = await this.users.findById(ownerId, { force: true });
        if (user?.id === ownerId && user.status === "active" && !user.scheduledDeletionAt &&
            user.emailVerifiedAt && mailbox.safeParse(user.email).success && user.settings?.buildCompletionEmails !== false) {
          const message = buildCompletionEmail({
            appUrl: this.appUrl, savedId, title: record.title, language: user.settings?.language,
            timeZone: user.settings?.timeZone ?? user.timeZone,
            execution: { ...value.execution, completedAt: value.execution?.completedAt ?? recovered?.completedAt },
          });
          if (!await transition({ token, attempt: claim, nextAt: this.now() + LEASE_MS, smtpDispatch: smtp })) return;
          sending = true;
          await this.email.deliver({ ...message, to: user.email, idempotencyKey: `build-${jobHash}` });
          outcome = "sent";
        }
      }
    } catch (error) {
      if (claim < MAX_ATTEMPTS && (!sending || retryable(error, smtp))) {
        await transition({ attempt: claim, nextAt: this.now() + 30_000 * 2 ** (claim - 1) });
        return;
      }
      console.warn("Build email delivery failed");
      outcome = "failed";
    }
    if (await transition({ done: outcome })) await this.store.removeIndex(key);
  }
}
