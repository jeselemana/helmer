export const SPLIT_ASK_MODEL = "gpt-6-luna";

const endpoint = "/api/split-view";
const terminal = new Set(["completed", "assessment_incomplete", "failed", "cancelled"]);
const busy = new Set(["assessing", "generating", "refining", "provider_started", "search_started", "validating_output", "retrying"]);
export const isSplitBuildActive = stage => busy.has(stage);
const unavailable = new Set([401, 403, 404]);

export function splitStatusQuestion(text) {
  const question = String(text).trim().toLocaleLowerCase().replace(/[?!.]+$/u, "");
  if (/^(?:nə vaxta hazır olar|nə vaxt hazır olacaq|when will (?:it|the build) be (?:ready|done)|what is the eta)$/u.test(question)) return "eta";
  if (/^(?:hazırda hansı statusdadır|hazırda nə üzərində işlənilir|hazırda build hansı mərhələdədir|what is (?:the current status|build working on)|what stage is build at)$/u.test(question)) return "status";
  return null;
}

export function createSplitWorkspace({ request = (...args) => fetch(...args), readEvents, identity, changed }) {
  let workspaceId = crypto.randomUUID();
  let sequence = 0;
  let link = null, linkReady = null, statusController = null, followController = null, reconnectTimer = null;
  let refreshKey;
  const state = {
    open: false, snapshot: null, connection: "linking", following: false,
    notices: [], heartbeat: false, question: null, ratio: 50,
  };
  const url = (kind, candidate) => `${endpoint}/${kind}/${candidate.workspaceId}/${candidate.linkId}`;
  const paint = () => changed(state);

  function stopFollow(notify = true) {
    state.following = false;
    state.heartbeat = false;
    followController?.abort();
    followController = null;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (notify) paint();
  }

  function detach(revoke = true) {
    const previous = link;
    link = null;
    linkReady = null;
    refreshKey = undefined;
    stopFollow(false);
    statusController?.abort();
    statusController = null;
    state.connection = "linking";
    state.snapshot = null;
    state.notices = [];
    state.question = null;
    if (previous && revoke) {
      void request(`${url("link", previous)}/${previous.sequence}`, { method: "DELETE", keepalive: true }).catch(() => {});
    }
  }

  function valid(candidate, capturedIdentity) {
    return state.open && link === candidate && identity() === capturedIdentity;
  }

  function applySnapshot(snapshot, following = false, idle = false) {
    if (snapshot?.buildId !== link?.buildId || !Number.isInteger(snapshot.version)) return;
    const previous = state.snapshot;
    if (previous && snapshot.version < previous.version) return;
    state.connection = "linked";
    state.snapshot = snapshot;
    if (following) {
      const seen = new Set(state.notices.map(event => event.version));
      const events = snapshot.events.filter(event => !seen.has(event.version) && (!previous || event.version > previous.version));
      if (!state.notices.length && !events.length && snapshot.events.length) events.push(snapshot.events.at(-1));
      if (events.length) {
        state.notices = [...state.notices, ...events].slice(-8);
        state.heartbeat = false;
      } else state.heartbeat = idle && busy.has(snapshot.status);
      if (terminal.has(snapshot.status)) stopFollow(false);
    }
    paint();
  }

  async function refresh(candidate = link, capturedIdentity = identity()) {
    if (!candidate || state.following) return;
    statusController?.abort();
    const controller = new AbortController();
    statusController = controller;
    try {
      const response = await request(url("status", candidate), { signal: controller.signal });
      if (!response.ok) {
        if (valid(candidate, capturedIdentity) && !controller.signal.aborted) {
          state.connection = unavailable.has(response.status) ? "revoked" : "unavailable";
          paint();
        }
        return;
      }
      const data = await response.json();
      if (valid(candidate, capturedIdentity) && !controller.signal.aborted) applySnapshot(data.snapshot);
    } catch {
      if (valid(candidate, capturedIdentity) && !controller.signal.aborted) {
        state.connection = "unavailable";
        paint();
      }
    }
  }

  function sync(pair, buildState) {
    if (!state.open) return;
    if (link?.buildId === pair.buildId && link.savedId === pair.savedId && link.chatId === pair.chatId) {
      if (refreshKey !== buildState) {
        refreshKey = buildState;
        if (state.connection === "linked") void refresh();
      }
      return;
    }
    const keepFollowing = state.following && link?.buildId === pair.buildId && (
      (link.chatId === pair.chatId && !link.savedId && Boolean(pair.savedId)) ||
      (!link.chatId && Boolean(pair.chatId) && link.savedId === pair.savedId)
    );
    const previousNotices = state.notices;
    const previousSnapshot = state.snapshot;
    detach();
    if (keepFollowing) {
      state.following = true;
      state.notices = previousNotices;
      state.snapshot = previousSnapshot;
    }
    refreshKey = buildState;
    const candidate = { ...pair, workspaceId, linkId: crypto.randomUUID(), sequence: ++sequence };
    const capturedIdentity = identity();
    link = candidate;
    paint();
    linkReady = (async () => {
      try {
        const response = await request(`${endpoint}/link`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(candidate),
          signal: AbortSignal.timeout(12_000),
        });
        if (!valid(candidate, capturedIdentity)) return false;
        if (!response.ok) {
          state.connection = unavailable.has(response.status) ? "revoked" : "unavailable";
          stopFollow(false);
          paint();
          return false;
        }
        state.connection = state.following ? "connecting" : "linked";
        paint();
        if (state.following) void stream(candidate, capturedIdentity);
        else void refresh(candidate, capturedIdentity);
        return true;
      } catch {
        if (valid(candidate, capturedIdentity)) {
          state.connection = "unavailable";
          stopFollow(false);
          paint();
        }
        return false;
      }
    })();
  }

  async function stream(candidate, capturedIdentity, previousDelay = 500) {
    if (!valid(candidate, capturedIdentity) || !state.following) return;
    const controller = new AbortController();
    followController = controller;
    let delay = previousDelay;
    let revoked = false;
    let plannedReconnect = false;
    try {
      const response = await request(url("events", candidate), { signal: controller.signal });
      if (!valid(candidate, capturedIdentity) || controller.signal.aborted) return;
      revoked = unavailable.has(response.status);
      if (response.ok && response.body) {
        await readEvents(response.body.getReader(), event => {
          if (!valid(candidate, capturedIdentity) || controller.signal.aborted) return;
          if (event.reason === "revoked") revoked = true;
          if (event.reason === "reconnect") plannedReconnect = true;
          if (event.snapshot) {
            applySnapshot(event.snapshot, true, event.heartbeat === true);
            delay = 500;
          }
        }, { maxFrameChars: 16384, idleTimeoutMs: 60000 });
      } else if (response.status === 429) delay = 10_000;
    } catch { /* A reconnect needs a fresh server snapshot. */ }
    if (!valid(candidate, capturedIdentity) || controller.signal.aborted) return;
    state.heartbeat = false;
    if (plannedReconnect && !revoked && state.following) {
      state.connection = "connecting";
      reconnectTimer = setTimeout(() => void stream(candidate, capturedIdentity, 500), 250);
      paint();
      return;
    }
    state.connection = revoked ? "revoked" : "disconnected";
    if (revoked) stopFollow(false);
    else reconnectTimer = setTimeout(() => void stream(candidate, capturedIdentity, Math.min(delay * 2, 10_000)), delay);
    paint();
  }

  return {
    state, sync, stopFollow,
    open() { state.open = true; },
    close() { state.open = false; detach(); },
    reset() { this.close(); workspaceId = crypto.randomUUID(); sequence = 0; state.ratio = 50; },
    buildHeaders(id) {
      return {
        "X-Helmer-Workspace-Id": workspaceId,
        "X-Helmer-Build-Id": id,
        ...(state.open ? {} : { "X-Helmer-Split-Linked": "false" }),
      };
    },
    get linkedChatId() { return link?.chatId; },
    async reference(chatId) {
      const candidate = link;
      const capturedIdentity = identity();
      if (!candidate || candidate.chatId !== chatId || !await linkReady || !valid(candidate, capturedIdentity)
          || state.connection === "revoked") return;
      return { workspaceId: candidate.workspaceId, linkId: candidate.linkId };
    },
    follow() {
      if (!link || state.following || state.connection !== "linked" || terminal.has(state.snapshot?.status)) return;
      state.following = true;
      state.notices = [];
      state.heartbeat = false;
      state.connection = "connecting";
      statusController?.abort();
      paint();
      void stream(link, identity());
    },
    askStatus(question) {
      state.question = question;
      paint();
      if (!state.following) void refresh();
    },
    retry(pair, buildState) {
      detach();
      sync(pair, buildState);
    },
    pauseBackground() {
      if (!state.open) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      statusController?.abort();
      statusController = null;
      if (state.following && followController) {
        state.heartbeat = false;
        followController.abort();
        followController = null;
      }
    },
    resumeForeground() {
      if (!state.open || !link) return;
      if (state.following) {
        if (!followController) void stream(link, identity());
      } else {
        void refresh(link, identity());
      }
    },
  };
}
