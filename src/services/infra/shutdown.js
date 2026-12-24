export function coordinateServerShutdown({
  server,
  drains = [],
  postDrainCloseDelayMs = 100,
  closeAllBackstopMs = 5_500,
  hardExitBackstopMs = 8_500,
  finishExit,
} = {}) {
  let closedAll = false;
  let closeDelayTimer = null;
  let closeBackstopTimer = null;
  let exitBackstopTimer = null;

  const clearTimers = () => {
    if (closeDelayTimer) {
      clearTimeout(closeDelayTimer);
      closeDelayTimer = null;
    }
    if (closeBackstopTimer) {
      clearTimeout(closeBackstopTimer);
      closeBackstopTimer = null;
    }
    if (exitBackstopTimer) {
      clearTimeout(exitBackstopTimer);
      exitBackstopTimer = null;
    }
  };

  const closeAllOnce = () => {
    if (closedAll) return;
    closedAll = true;
    if (closeDelayTimer) {
      clearTimeout(closeDelayTimer);
      closeDelayTimer = null;
    }
    if (closeBackstopTimer) {
      clearTimeout(closeBackstopTimer);
      closeBackstopTimer = null;
    }
    server?.closeAllConnections?.();
  };

  server?.close?.(() => {
    clearTimers();
    void finishExit?.();
  });
  server?.closeIdleConnections?.();

  // Wait for ALL active drains (Ask, Strategy, Research, Agent, Internal Tasks) before closing active sockets.
  void Promise.allSettled(drains).finally(() => {
    if (closedAll) return;
    closeDelayTimer = setTimeout(closeAllOnce, postDrainCloseDelayMs);
    closeDelayTimer.unref?.();
  });

  // Backstop before Cloud Run's 10s SIGKILL window.
  closeBackstopTimer = setTimeout(closeAllOnce, closeAllBackstopMs);
  closeBackstopTimer.unref?.();
  exitBackstopTimer = setTimeout(() => {
    clearTimers();
    void finishExit?.();
  }, hardExitBackstopMs);
  exitBackstopTimer.unref?.();

  return { clearTimers };
}
