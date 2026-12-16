import express from "express";
import { z } from "zod";
import { requireAuth } from "./auth-middleware.js";
import { splitLinkSchema, splitReferenceSchema } from "../services/ai/split-view.js";

export const SPLIT_HEARTBEAT_MS = 25_000;
const STREAM_LIFETIME_MS = 120_000;
const closeSchema = splitReferenceSchema.extend({
  sequence: z.string().regex(/^[1-9][0-9]{0,6}$/).transform(Number).pipe(z.number().max(1_000_000)),
}).strict();

function respondError(res, error) {
  const status = [401, 403, 404, 429].includes(error?.status) ? error.status : 503;
  const code = status === 401 || status === 403 ? "SPLIT_REVOKED"
    : status === 404 ? "SPLIT_NOT_FOUND" : status === 429 ? "RATE_LIMITED" : "SPLIT_UNAVAILABLE";
  return res.status(status).json({ code, error: "Kontekst əlaqəsi əlçatan deyil." });
}

export function guardSplitAsk(splitView) {
  return async (req, res, next) => {
    if (req.body?.splitView === undefined) return next();
    const ref = splitReferenceSchema.safeParse(req.body.splitView);
    const chat = splitLinkSchema.shape.chatId.safeParse(req.body.chatId ?? null);
    if (!ref.success || !chat.success || req.body.mode === "research") {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "Kontekst parametrləri düzgün deyil." });
    }
    return requireAuth(req, res, async () => {
      try {
        const chatId = chat.data;
        if (typeof splitView.authorizeAsk === "function") {
          await splitView.authorizeAsk(req, ref.data, chatId);
        } else {
          await splitView.forAsk(req, ref.data, chatId);
        }
        req.splitViewAuthorized = true;
        req.assertSplitViewActive = () => (
          typeof splitView.authorizeAsk === "function"
            ? splitView.authorizeAsk(req, ref.data, chatId, { skipAuthCheck: true })
            : splitView.snapshot(req, ref.data)
        );
        req.readSplitBuildContext = (query = "", options = {}) => splitView.forAsk(req, ref.data, chatId, {
          query, allowGroundedResult: options.allowGroundedResult === true,
        });
        return next();
      } catch (error) { return respondError(res, error); }
    });
  };
}

export function createSplitViewRouter(splitView, { rateLimit = undefined, heartbeatMs = SPLIT_HEARTBEAT_MS } = {}) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store, no-transform");
    next();
  });
  router.get("/config", (_req, res) => res.json({ enabled: splitView.enabled }));
  if (!splitView.enabled) return router;

  router.use(requireAuth);
  if (rateLimit) router.use(rateLimit);
  router.post("/link", async (req, res) => {
    const parsed = splitLinkSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ code: "VALIDATION_ERROR" });
    try {
      await splitView.link(req, parsed.data);
      return res.status(204).end();
    } catch (error) { return respondError(res, error); }
  });
  router.delete("/link/:workspaceId/:linkId/:sequence", async (req, res) => {
    if (req.body !== undefined && (typeof req.body !== "object" || req.body === null || Array.isArray(req.body) || Object.keys(req.body).length > 0)) {
      return res.status(400).json({ code: "VALIDATION_ERROR" });
    }
    const parsed = closeSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ code: "VALIDATION_ERROR" });
    try {
      await splitView.unlink(req, parsed.data);
      return res.status(204).end();
    } catch (error) { return respondError(res, error); }
  });

  router.get("/status/:workspaceId/:linkId", async (req, res) => {
    const parsed = splitReferenceSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ code: "VALIDATION_ERROR" });
    try {
      const { status } = await splitView.snapshot(req, parsed.data);
      return res.json({ snapshot: status });
    } catch (error) { return respondError(res, error); }
  });

  router.get("/restore/:workspaceId/:linkId", async (req, res) => {
    const parsed = splitReferenceSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ code: "VALIDATION_ERROR" });
    try {
      return res.json(await splitView.restore(req, parsed.data));
    } catch (error) { return respondError(res, error); }
  });

  router.get("/events/:workspaceId/:linkId", async (req, res) => {
    const parsed = splitReferenceSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ code: "VALIDATION_ERROR" });
    const ref = parsed.data;
    let stopped = false, inFlight = false, pending = false, ready = false;
    let release, unsubscribe, heartbeat, expiry, lastSnapshot;
    const send = (payload) => {
      if (stopped || res.destroyed || res.writableEnded) return false;
      if (res.write(`data: ${JSON.stringify(payload)}\n\n`)) return true;
      res.destroy();
      return false;
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(heartbeat);
      clearTimeout(expiry);
      unsubscribe?.();
      release?.();
    };
    const finish = (reason) => {
      if (ready) send({ done: true, reason });
      stop();
      if (!res.writableEnded && !res.destroyed) res.end();
    };
    const armHeartbeat = () => {
      clearTimeout(heartbeat);
      heartbeat = setTimeout(() => void wake(true), heartbeatMs);
    };
    const wake = async (idle = false) => {
      if (stopped) return;
      if (!ready || inFlight) {
        pending = true;
        if (idle) armHeartbeat();
        return;
      }
      inFlight = true;
      try {
        do {
          pending = false;
          const { status } = await splitView.snapshot(req, ref);
          const changed = !lastSnapshot || status.version !== lastSnapshot.version || status.status !== lastSnapshot.status ||
            status.context !== lastSnapshot.context || status.savedRevision !== lastSnapshot.savedRevision;
          if (changed || idle) {
            const events = status.events.filter(event => !lastSnapshot || event.version > lastSnapshot.version);
            if (!send({ snapshot: { ...status, events }, heartbeat: !changed })) return;
            lastSnapshot = status;
            armHeartbeat();
          }
          idle = false;
        } while (pending && !stopped);
      } catch (error) {
        finish([401, 403, 404].includes(error?.status) ? "revoked" : "unavailable");
      } finally {
        inFlight = false;
      }
    };
    res.once("close", stop);
    try {
      const { link } = await splitView.snapshot(req, ref);
      release = await splitView.acquireMonitor(req, STREAM_LIFETIME_MS + 10_000);
      if (stopped) return release?.();
      if (!release) {
        res.setHeader("Retry-After", "10");
        throw Object.assign(new Error("Monitor limit"), { status: 429 });
      }
      unsubscribe = await splitView.subscribe(req, link, () => void wake(), () => {
        if (ready) finish("unavailable");
      });
      if (stopped) return unsubscribe();
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("X-Accel-Buffering", "no");
      ready = true;
      expiry = setTimeout(() => finish("reconnect"), STREAM_LIFETIME_MS);
      await wake();
    } catch (error) {
      if (stopped) return;
      stop();
      return respondError(res, error);
    }
  });
  return router;
}
