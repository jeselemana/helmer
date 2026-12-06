function isSettingsLegal(url) {
  const settingsRoute = url.pathname === "/settings" || url.pathname === "/profile";
  const view = url.searchParams.get("view");
  return (settingsRoute || view === "settings" || view === "profile") && url.searchParams.get("tab") === "legal";
}

function isLegalDocument(url) {
  return url.pathname === "/terms" || url.pathname === "/privacy";
}

function limitLegalTransition(transition, activation) {
  if (!transition) return;
  // A skipped or unsupported transition can reject while the navigation still succeeds.
  transition.ready.catch(() => {});
  const from = activation?.from?.url;
  const to = activation?.entry?.url;
  if (from && to) {
    const previous = new URL(from);
    const next = new URL(to);
    if ((isSettingsLegal(previous) && isLegalDocument(next)) ||
        (isLegalDocument(previous) && isSettingsLegal(next))) {
      const activeDocument = new URL(window.location.href);
      if (!isSettingsLegal(activeDocument) || document.querySelector(".settings-content-legal")) return;
    }
  }
  transition.skipTransition();
}

window.addEventListener("pageswap", (event) => {
  limitLegalTransition(event.viewTransition, event.activation);
});
window.addEventListener("pagereveal", (event) => {
  limitLegalTransition(event.viewTransition, window.navigation?.activation);
});
