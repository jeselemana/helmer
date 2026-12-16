export const SPLIT_ASK_MODEL = "gpt-6-luna";

const endpoint = "/api/split-view";
const terminal = new Set(["completed", "assessment_incomplete", "failed", "cancelled"]);
const busy = new Set(["assessing", "generating", "refining", "provider_started", "search_started", "validating_output", "retrying"]);
export const isSplitBuildActive = stage => busy.has(stage);
const unavailable = new Set([401, 403, 404]);

export function splitStatusQuestion(text) {
  const question = String(text).trim().toLowerCase().replace(/^¿/u, "").replace(/[?!.]+$/u, "");
  if (/^(?:ne zaman hazır olacak|build ne zaman hazır olacak|cuándo estará listo(?: build)?|когда (?:будет готово|будет готов build)|nə vaxta hazır olar|nə vaxt hazır olacaq|when will (?:it|the build) be (?:ready|done)|what is the eta)$/u.test(question)) return "eta";
  if (/^(?:build hangi aşamada|durumu ne|en qué etapa está build|cuál es el estado actual|на каком этапе build|какой сейчас статус|hazırda hansı statusdadır|hazırda nə üzərində işlənilir|hazırda build hansı mərhələdədir|what is (?:the current status|build working on)|what stage is build at)$/u.test(question)) return "status";
  return null;
}

const isUuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export const SPLIT_CHECKPOINT_KEY = "helmer_split_workspace";

export function readSplitCheckpoint(storage, ownerId) {
  try {
    const entry = JSON.parse(storage.getItem(SPLIT_CHECKPOINT_KEY));
    if (ownerId && entry?.ownerId === ownerId && isUuid(entry.workspaceId) && isUuid(entry.linkId) &&
        isUuid(entry.buildId) && (entry.chatId === null || isUuid(entry.chatId)) &&
        (entry.savedId === null || isUuid(entry.savedId)) &&
        Number.isInteger(entry.sequence) && entry.sequence > 0 && entry.sequence <= 1_000_000) return entry;
  } catch { /* Browser storage may be unavailable. */ }
  return null;
}

export function createSplitWorkspace({ request = (input, init = undefined) => fetch(input, init), readEvents, identity, changed }) {
  let workspaceId = crypto.randomUUID();
  let sequence = 0;
  let link = null, linkReady = null, statusController = null, followController = null, reconnectTimer = null;
  let refreshKey, refreshTimer, refreshPending;
  let paused = false, acknowledged = false;
  const state = {
    open: false, snapshot: null, connection: "linking", following: false,
    notices: [], heartbeat: false, ratio: 50,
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
    if (notify) {
      paint();
      void refresh();
    }
  }

  function detach(revoke = true) {
    const previous = link;
    link = null;
    linkReady = null;
    acknowledged = false;
    refreshKey = undefined;
    stopFollow(false);
    statusController?.abort();
    statusController = null;
    refreshPending = null;
    clearTimeout(refreshTimer);
    state.connection = "linking";
    state.snapshot = null;
    state.notices = [];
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
    if (previous && snapshot.version < previous.version && !(snapshot.version === 0 && snapshot.executionId === null)) return;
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
      if (terminal.has(snapshot.status)) {
        stopFollow(false);
        scheduleRefresh();
      }
    }
    paint();
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (!state.open || !link || !linkReady || paused || state.following || state.connection === "revoked") return;
    refreshTimer = setTimeout(() => void refresh(), busy.has(state.snapshot?.status) || state.snapshot?.context === "pending" ? 6000 : 25000);
    refreshTimer.unref?.();
  }

  function refresh(candidate = link, capturedIdentity = identity(), whileFollowing = false) {
    if (!candidate || !valid(candidate, capturedIdentity) || paused || (state.following && !whileFollowing)) return;
    if (refreshPending) return refreshPending;
    const controller = new AbortController();
    const previousSnapshot = state.snapshot;
    statusController = controller;
    refreshPending = (async () => {
      try {
        const response = await request(url("status", candidate), {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!valid(candidate, capturedIdentity) || controller.signal.aborted) return;
        if (!response.ok) {
          state.connection = unavailable.has(response.status) ? "revoked" : "unavailable";
          state.snapshot = null;
          paint();
          return;
        }
        const data = await response.json();
        if (valid(candidate, capturedIdentity) && !controller.signal.aborted &&
            (state.snapshot === previousSnapshot || data.snapshot?.version > state.snapshot?.version)) applySnapshot(data.snapshot);
      } catch {
        if (valid(candidate, capturedIdentity) && !controller.signal.aborted) {
          state.connection = "unavailable";
          state.snapshot = null;
          paint();
        }
      } finally {
        if (statusController === controller) {
          statusController = null;
          refreshPending = null;
          scheduleRefresh();
        }
      }
    })();
    return refreshPending;
  }

  function sync(pair, buildState) {
    if (!state.open) return;
    if (link?.buildId === pair.buildId && link.savedId === pair.savedId && link.chatId === pair.chatId) {
      if (refreshKey !== buildState) {
        refreshKey = buildState;
        if (state.connection === "linked" || state.connection === "unavailable") void refresh();
      }
      return;
    }
    const saveBinding = link?.buildId === pair.buildId && link.chatId === pair.chatId &&
      !link.savedId && Boolean(pair.savedId);
    const existingLinkId = saveBinding ? link.linkId : null;
    const keepFollowing = state.following && link?.buildId === pair.buildId && (
      saveBinding || (!link.chatId && Boolean(pair.chatId) && link.savedId === pair.savedId)
    );
    const previousNotices = state.notices;
    const previousSnapshot = state.snapshot;
    detach(!saveBinding);
    if (keepFollowing) {
      state.following = true;
      state.notices = previousNotices;
      state.snapshot = previousSnapshot;
    }
    refreshKey = buildState;
    const candidate = { ...pair, workspaceId, linkId: existingLinkId || crypto.randomUUID(), sequence: ++sequence };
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
        acknowledged = true;
        paint();
        if (state.following && !paused) void stream(candidate, capturedIdentity);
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
    if (!valid(candidate, capturedIdentity) || !state.following || paused) return;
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
    open() { state.open = true; paused = false; },
    close() { state.open = false; detach(); },
    reset() { this.close(); workspaceId = crypto.randomUUID(); sequence = 0; state.ratio = 50; },
    checkpoint() { return state.open && link && acknowledged ? { ...link, savedId: state.snapshot?.savedId || link.savedId } : null; },
    async loadCheckpoint(checkpoint, signal) {
      const response = await request(url("restore", checkpoint), { signal });
      if (!response.ok) return null;
      return response.json();
    },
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
    matchesReference(ref) { return Boolean(state.open && ref && link?.linkId === ref.linkId && link.workspaceId === ref.workspaceId); },
    async verifiedStatus() {
      const candidate = link;
      const capturedIdentity = identity();
      if (!candidate || !await linkReady || !valid(candidate, capturedIdentity)) return null;
      await refresh(candidate, capturedIdentity, true);
      return valid(candidate, capturedIdentity) && state.connection === "linked" ? state.snapshot : null;
    },
    follow() {
      if (!link || state.following || state.connection !== "linked" || terminal.has(state.snapshot?.status)) return;
      state.following = true;
      state.notices = [];
      state.heartbeat = false;
      state.connection = "connecting";
      clearTimeout(refreshTimer);
      statusController?.abort();
      paint();
      void stream(link, identity());
    },
    retry(pair, buildState) {
      detach();
      sync(pair, buildState);
    },
    pauseBackground() {
      if (!state.open) return;
      paused = true;
      clearTimeout(reconnectTimer);
      clearTimeout(refreshTimer);
      reconnectTimer = null;
      statusController?.abort();
      statusController = null;
      refreshPending = null;
      if (state.following && followController) {
        state.heartbeat = false;
        followController.abort();
        followController = null;
      }
    },
    resumeForeground() {
      paused = false;
      if (!state.open || !link) return;
      if (state.following) {
        if (!followController) void stream(link, identity());
      } else {
        void refresh(link, identity());
      }
    },
  };
}
