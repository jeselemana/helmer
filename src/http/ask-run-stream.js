import { z } from "zod";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const MAX_STREAMS = 256;
const MAX_STREAMS_PER_OWNER = 6;
const MAX_STREAM_BYTES = 1024 * 1024;
const MAX_STREAM_DURATION_MS = 5 * 60 * 1000;

const startingAfterSchema = z.preprocess(
  (v) => (v === undefined || v === "" ? 0 : Number(v)),
  z.number().int().min(0).max(1_000_000)
);

export function createAskRunStreamHandler({
  askRunManager = undefined,
  chatRepository = null,
  authStore = null,
  userRepository = null,
} = {}) {
  const ownerStreams = new Map();
  let totalStreams = 0;

  return async function handleAskRunStream(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    if (!req.ownerId || (req.user && req.user.id !== req.ownerId)) {
      return res.status(401).json({ code: "AUTH_REQUIRED", error: "Sorğu təsdiqlənmədi." });
    }
    const { runId } = req.params;
    if (!UUID_RE.test(String(runId || ""))) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "Sorğu ID-si düzgün deyil." });
    }
    const parsedAfter = startingAfterSchema.safeParse(req.query?.startingAfter);
    if (!parsedAfter.success) {
      return res.status(400).json({ code: "VALIDATION_ERROR", error: "Sorğu parametrləri düzgün deyil." });
    }

    const ownerId = req.ownerId;
    const ownerActive = ownerStreams.get(ownerId) || 0;
    if (totalStreams >= MAX_STREAMS || ownerActive >= MAX_STREAMS_PER_OWNER) {
      res.setHeader("Retry-After", "5");
      return res.status(429).json({ code: "RATE_LIMITED", error: "Aktiv bağlantı limiti dolub." });
    }

    const assertSessionAlive = async () => {
      if (!req.user) return;
      const [session, user] = await Promise.all([
        authStore && req.auth?.sessionId ? authStore.getSession(req.auth.sessionId) : req.auth?.session || null,
        userRepository ? userRepository.findById(ownerId, { force: true }) : req.user,
      ]);
      if (authStore && req.auth?.sessionId && (!session || session.userId !== ownerId || session.protocolVersion !== 2 ||
          (session.expiresAt !== undefined && session.expiresAt <= Date.now()) ||
          (user && session.authVersion !== (user.authVersion || 1)))) {
        throw Object.assign(new Error("Session revoked"), { code: "AUTH_REQUIRED", status: 401 });
      }
      if (!user || user.status !== "active" || user.scheduledDeletionAt ||
          (req.auth?.user?.authVersion !== undefined && (user.authVersion || 1) !== req.auth.user.authVersion) ||
          (req.securityContext?.privacySnapshot?.epoch !== undefined && (user.privacyEpoch || 0) !== req.securityContext.privacySnapshot.epoch)) {
        throw Object.assign(new Error("Execution revoked"), { code: "EXECUTION_REVOKED", status: 401 });
      }
    };

    try {
      await assertSessionAlive();
      const snapshot = await askRunManager?.getRun?.(ownerId, runId);
      if (!snapshot) {
        return res.status(404).json({ code: "NOT_FOUND", error: "Aktiv sorğu tapılmadı." });
      }

      ownerStreams.set(ownerId, ownerActive + 1);
      totalStreams += 1;

      let closed = false;
      let ending = false;
      let heartbeat = null;
      let deadline = null;
      let drainDeadline = null;
      let unsubscribe = null;
      let lastSequence = parsedAfter.data;

      const clearDrain = () => {
        clearTimeout(drainDeadline);
        drainDeadline = null;
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        heartbeat = null;
        clearTimeout(deadline);
        deadline = null;
        clearDrain();
        res.off("drain", clearDrain);
        const remaining = (ownerStreams.get(ownerId) || 1) - 1;
        if (remaining > 0) ownerStreams.set(ownerId, remaining);
        else ownerStreams.delete(ownerId);
        totalStreams = Math.max(0, totalStreams - 1);
        try { unsubscribe?.(); } catch {}
        unsubscribe = null;
      };

      const close = () => {
        if (closed || ending) return;
        ending = true;
        clearInterval(heartbeat);
        if (!res.writableEnded && !res.destroyed) res.end();
      };

      const writeFrame = (text) => {
        if (closed || ending || res.writableEnded || res.destroyed) return false;
        if (res.writableLength + Buffer.byteLength(text) > MAX_STREAM_BYTES) {
          cleanup();
          res.destroy();
          return false;
        }
        if (!res.write(text) && !drainDeadline) {
          drainDeadline = setTimeout(() => { cleanup(); res.destroy(); }, 15000);
          drainDeadline.unref?.();
        }
        res.flush?.();
        return true;
      };

      res.once("close", cleanup);
      res.once("finish", cleanup);
      res.on("drain", clearDrain);
      deadline = setTimeout(() => { cleanup(); res.destroy(); }, MAX_STREAM_DURATION_MS);
      deadline.unref?.();

      req.socket?.setTimeout?.(0);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.setHeader("Content-Encoding", "identity");
      res.flushHeaders?.();

      const buildChatPayload = async (chatId) => {
        if (!chatId || !chatRepository) return null;
        return chatRepository.getById(chatId, ownerId, { coalesce: false }).catch(() => null);
      };

      const terminalEventFromSnapshot = async (snap) => {
        if (snap.status === "completed") {
          const chat = await buildChatPayload(snap.chatId);
          return {
            type: "done",
            done: true,
            status: "completed",
            runId: snap.runId,
            chatId: snap.chatId,
            chatRevision: chat?.revision || snap.chatRevision,
            reply: snap.partialContent || "",
            model: snap.model,
            ...(chat ? { chat } : {}),
            sequence: snap.sequence,
          };
        }
        return {
          type: snap.status,
          status: snap.status,
          runId: snap.runId,
          chatId: snap.chatId,
          code: snap.error?.code || (snap.status === "cancelled" ? "ASK_CANCELLED" : snap.status === "interrupted" ? "ASK_INTERRUPTED" : "ASK_FAILED"),
          error: snap.error?.message || "Cavabı hazırlamaq mümkün olmadı.",
          retryable: snap.error?.retryable !== false,
          dispatchUncertain: Boolean(snap.dispatchUncertain),
          partialContent: snap.partialContent || "",
          sequence: snap.sequence,
        };
      };

      if (snapshot.sequence > lastSequence) lastSequence = snapshot.sequence;
      if (!writeFrame(`data: ${JSON.stringify({ type: "snapshot", ...snapshot })}\n\n`)) {
        cleanup();
        return;
      }

      if (TERMINAL_STATUSES.has(snapshot.status)) {
        const terminalPayload = await terminalEventFromSnapshot(snapshot);
        if (!closed) {
          writeFrame(`data: ${JSON.stringify(terminalPayload)}\n\n`);
          close();
        }
        return;
      }

      let queue = Promise.resolve();
      const enqueue = (fn) => {
        queue = queue.then(async () => {
          if (closed || ending) return;
          await assertSessionAlive();
          await fn();
        }).catch(() => {
          if (!closed && !ending) {
            writeFrame(`data: ${JSON.stringify({ type: "failed", status: "failed", code: "EXECUTION_REVOKED", error: "Sessiya dəyişdiyi üçün bağlantı dayandırıldı." })}\n\n`);
            close();
          }
        });
      };

      unsubscribe = await askRunManager.subscribeRun(ownerId, runId, (event) => {
        if (closed || ending || !event) return;
        const seq = Number.isInteger(event.sequence) ? event.sequence : null;
        if (seq !== null && seq <= lastSequence) return;
        if (seq !== null) lastSequence = seq;

        const isTerminal = event.done === true || TERMINAL_STATUSES.has(event.status) || ["done", "failed", "cancelled", "interrupted"].includes(event.type);
        enqueue(async () => {
          let payload = event;
          if ((event.type === "done" || event.done === true) && !event.chat) {
            const chat = await buildChatPayload(event.chatId || snapshot.chatId);
            if (chat) payload = { ...event, chat, chatRevision: chat.revision };
          }
          if (writeFrame(`data: ${JSON.stringify(payload)}\n\n`) && isTerminal) {
            close();
          }
        });
      });

      if (closed) {
        try { unsubscribe?.(); } catch {}
        unsubscribe = null;
        return;
      }

      // Check once right after subscribing to eliminate any race between snapshot and subscribeRun.
      const postSub = await askRunManager.getRun(ownerId, runId);
      if (closed || ending) return;
      if (!postSub) {
        close();
        return;
      }
      if (TERMINAL_STATUSES.has(postSub.status)) {
        const terminalPayload = await terminalEventFromSnapshot(postSub);
        if (!closed && !ending) {
          writeFrame(`data: ${JSON.stringify(terminalPayload)}\n\n`);
          close();
        }
        return;
      }

      let refreshing = false;
      heartbeat = setInterval(() => {
        if (closed || ending || refreshing) return;
        refreshing = true;
        enqueue(async () => {
          try {
            const latest = await askRunManager.getRun(ownerId, runId);
            if (!latest) {
              close();
              return;
            }
            if (TERMINAL_STATUSES.has(latest.status)) {
              const terminalPayload = await terminalEventFromSnapshot(latest);
              writeFrame(`data: ${JSON.stringify(terminalPayload)}\n\n`);
              close();
              return;
            }
            if (!res.writableNeedDrain) {
              writeFrame(": keepalive\n\n");
            }
          } finally {
            refreshing = false;
          }
        });
      }, 15000);
      heartbeat.unref?.();
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        const status = error?.status || (error?.code === "AUTH_REQUIRED" || error?.code === "EXECUTION_REVOKED" ? 401 : 500);
        return res.status(status).json({
          code: error?.code || "INTERNAL_ERROR",
          error: status === 401 ? "Davam etmək üçün hesabına daxil ol." : "Axın bağlantısını açmaq mümkün olmadı.",
        });
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  };
}
