import { t, getLanguage, setLanguage } from "./i18n.js";
import { LEGAL_REVISION } from "./legal-revision.js";

const authRoot = document.querySelector("#authRoot");
const appShell = document.querySelector("#appShell");

let runtimeGoogleClientId = "";
let runtimeTurnstileSiteKey = "";
let authConfigPromise = null;

async function loadAuthConfig() {
  if (!authConfigPromise) {
    authConfigPromise = (async () => {
      try {
        const data = await request("/api/auth/config");
        if (data?.googleClientId) {
          runtimeGoogleClientId = data.googleClientId;
        }
        if (typeof data?.turnstileSiteKey === "string") {
          runtimeTurnstileSiteKey = data.turnstileSiteKey.trim();
        }
        return data;
      } catch {
        return null;
      }
    })();
  }
  return authConfigPromise;
}

const AUTH_PATHS = new Set([
  "/login",
  "/signin",
  "/signup",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/complete-registration",
]);

let pendingReturnPath = "/workspace";
let pendingRegistrationInfo = null;
let currentAuthenticatedUser = null;
let hasPendingRegistrationSession = false;

let rerenderAuthStage = null;
let googleButtonObserver = null;
let googleNonceTimer = null;
let googleOneTapEpoch = 0;
let googleOneTapActive = false;
let googleOneTapRetryTimer = null;
let googleOneTapExpiryTimer = null;

function authLegalLink(text, path, className) {
  const link = document.createElement("a");
  link.href = path;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = className;
  link.textContent = text;
  return link;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

function safeInternalPath(value) {
  if (
    typeof value !== "string" ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.startsWith("/\\")
  ) return "/";
  try {
    const url = new URL(value, location.origin);
    if (
      url.origin !== location.origin ||
      !url.pathname.startsWith("/") ||
      url.pathname.startsWith("//")
    ) return "/";
    const normPath = url.pathname.toLowerCase().replace(/\/+$/, "") || "/";
    if (AUTH_PATHS.has(normPath) || normPath === "/api" || normPath.startsWith("/api/")) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && data.code === "AUTH_REQUIRED" && path !== "/api/auth/me") {
      window.dispatchEvent(new CustomEvent("helmer:auth-required"));
    }
    if (response.status === 403 && data.code === "PENDING_REGISTRATION_REQUIRED" && path !== "/api/auth/me" && location.pathname !== "/complete-registration") {
      window.dispatchEvent(new CustomEvent("helmer:pending-registration-required", { detail: { redirectTo: data.redirectTo || "/complete-registration" } }));
    }
    const error = new Error(data.error || t("common.genericError"));
    error.status = response.status;
    error.code = data.code;
    error.field = data.field;
    error.details = data.details;
    error.email = data.email;
    error.redirectTo = data.redirectTo;
    error.resendAfterSeconds = data.resendAfterSeconds || data.retryAfter;
    throw error;
  }
  return data;
}

function route(path, replace = false) {
  try {
    const targetPath = new URL(path, location.origin).pathname;
    if (targetPath !== "/") {
      cancelGoogleOneTap();
    }
  } catch {
    cancelGoogleOneTap();
  }
  window.history[replace ? "replaceState" : "pushState"]({}, "", path);
}

function withAuthBootstrap(operation) {
  // Same-origin tabs share the HttpOnly guest cookie.
  return globalThis.navigator?.locks?.request("helmer-auth-bootstrap", operation) ?? operation();
}

function shell(title, subtitle, { pure = false, step, switcher, onLanguageChange = null } = {}) {
  cancelGoogleOneTap();
  googleButtonObserver?.disconnect();
  clearTimeout(googleNonceTimer);
  rerenderAuthStage = onLanguageChange;
  authRoot.replaceChildren();
  const layout = document.createElement("div");
  layout.className = pure ? "auth-layout auth-pure" : "auth-layout";

  if (!pure) {
    const glow = document.createElement("div");
    glow.className = "auth-ambient-glow";
    glow.setAttribute("aria-hidden", "true");
    layout.appendChild(glow);
  }

  // Top header bar with brand logo & live theme/language controls
  const topBar = document.createElement("header");
  topBar.className = "auth-top-bar";

  const brand = document.createElement("a");
  brand.className = "auth-brand";
  brand.href = "/login";
  brand.setAttribute("aria-label", "Helmer");

  const brandInfo = document.createElement("div");
  brandInfo.className = "auth-brand-info";
  const brandLogo = document.createElement("img");
  brandLogo.src = "/MarketifyAINewFavicon.png?v=4";
  brandLogo.alt = "Helmer";
  brandLogo.className = "auth-brand-logo";
  brandLogo.width = 24;
  brandLogo.height = 24;
  const brandTitle = document.createElement("strong");
  brandTitle.textContent = "Helmer";
  brandInfo.append(brandLogo, brandTitle);
  brand.appendChild(brandInfo);

  const utils = document.createElement("div");
  utils.className = "auth-top-utils";

  // Theme toggle button (managed automatically by public/theme.js)
  const isDark = document.documentElement.dataset.theme === "dark";
  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = "auth-util-btn auth-theme-toggle";
  themeBtn.setAttribute("data-theme-toggle", "");
  themeBtn.setAttribute("aria-label", isDark ? t("nav.themeToggleLight") : t("nav.themeToggleDark"));
  themeBtn.setAttribute("title", isDark ? t("nav.themeToggleLight") : t("nav.themeToggleDark"));
  themeBtn.innerHTML = `
    <svg class="theme-icon-moon nav-svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z"/></svg>
    <svg class="theme-icon-sun nav-svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>
  `;

  // Language toggle button
  const currentLang = getLanguage();
  const langBtn = document.createElement("button");
  langBtn.type = "button";
  langBtn.className = "auth-util-btn auth-lang-btn";
  langBtn.setAttribute("aria-label", t("nav.languageToggleAria"));
  langBtn.setAttribute("title", t("nav.languageToggle"));
  const langBadge = document.createElement("span");
  langBadge.className = "auth-lang-badge";
  langBadge.textContent = currentLang === "az" ? "EN" : "AZ";
  langBtn.appendChild(langBadge);
  langBtn.addEventListener("click", () => {
    const next = getLanguage() === "az" ? "en" : "az";
    setLanguage(next, true);
  });

  utils.append(themeBtn, langBtn);
  topBar.append(brand, utils);
  layout.appendChild(topBar);

  const panel = document.createElement("section");
  panel.className = "auth-panel";

  const container = document.createElement("div");
  container.className = pure ? "auth-container" : "auth-container auth-card";

  if (step) container.appendChild(authProgress(step));

  const header = document.createElement("div");
  header.className = "auth-header";

  const h1 = document.createElement("h1");
  h1.textContent = title;
  header.appendChild(h1);

  if (subtitle) {
    const p = document.createElement("p");
    p.textContent = subtitle;
    header.appendChild(p);
  }
  if (switcher) header.appendChild(switcher);
  container.appendChild(header);

  const content = document.createElement("div");
  content.className = "auth-content";
  container.appendChild(content);

  panel.appendChild(container);
  layout.appendChild(panel);

  // Footer with copyright & legal links
  const footer = document.createElement("footer");
  footer.className = "auth-footer";
  const copyright = document.createElement("span");
  copyright.className = "auth-copyright";
  copyright.textContent = "© Innova Group Azerbaijan";

  const footerLinks = document.createElement("div");
  footerLinks.className = "auth-footer-links";

  const termsLink = authLegalLink(t("nav.terms"), "/terms", "auth-footer-link");
  const privacyLink = authLegalLink(t("nav.privacy"), "/privacy", "auth-footer-link");

  footerLinks.append(termsLink, document.createTextNode(" · "), privacyLink);
  footer.append(copyright, footerLinks);
  layout.appendChild(footer);

  authRoot.appendChild(layout);
  return content;
}

function authProgress(step) {
  const progress = document.createElement("div");
  progress.className = "auth-progress";
  const segments = document.createElement("div");
  segments.className = "auth-progress-segments";
  segments.setAttribute("aria-hidden", "true");
  for (let index = 1; index <= 3; index += 1) {
    const segment = document.createElement("span");
    if (index < step) segment.className = "is-complete";
    if (index === step) segment.className = "is-current";
    segments.appendChild(segment);
  }
  const caption = document.createElement("p");
  caption.textContent = t("auth.progress", { step });
  progress.append(segments, caption);
  return progress;
}

function field({ label, name, type = "text", autocomplete, placeholder = "", hint = "" }) {
  const wrapper = document.createElement("label");
  wrapper.className = "auth-field";

  const labelSpan = document.createElement("span");
  labelSpan.className = "auth-field-label";
  labelSpan.textContent = label;

  const wrapSpan = document.createElement("span");
  wrapSpan.className = "auth-input-wrap";

  const input = document.createElement("input");
  input.name = name;
  input.type = type;
  input.autocomplete = autocomplete || "off";
  input.placeholder = placeholder;
  input.required = true;
  input.setAttribute("aria-label", label);
  wrapSpan.appendChild(input);

  if (type === "password") {
    const toggle = document.createElement("button");
    toggle.className = "password-toggle";
    toggle.type = "button";
    toggle.setAttribute("aria-label", t("auth.showPassword"));
    toggle.innerHTML = `<svg class="icon-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;

    toggle.addEventListener("click", () => {
      const visible = input.type === "text";
      input.type = visible ? "password" : "text";
      toggle.setAttribute("aria-label", t(visible ? "auth.showPassword" : "auth.hidePassword"));
      toggle.innerHTML = visible
        ? `<svg class="icon-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`
        : `<svg class="icon-eye-off" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;
    });
    wrapSpan.appendChild(toggle);
  }

  const hintEl = document.createElement("small");
  hintEl.className = "auth-field-hint";
  hintEl.textContent = hint;

  if (hint) {
    hintEl.id = `auth-${name}-hint`;
    input.setAttribute("aria-describedby", hintEl.id);
  }

  wrapper.append(labelSpan, wrapSpan, hintEl);
  return wrapper;
}

function setFormError(form, message, fieldName = "") {
  form.querySelectorAll(".auth-field").forEach((item) => item.classList.remove("has-error"));
  const box = form.querySelector(".auth-error");
  if (box) {
    box.textContent = message || "";
    box.hidden = !message;
  }
  if (fieldName) form.elements[fieldName]?.closest(".auth-field")?.classList.add("has-error");
}

function submitState(button, pending, label) {
  button.disabled = pending;
  button.replaceChildren();
  if (pending) {
    const spinner = document.createElement("span");
    spinner.className = "auth-spinner";
    spinner.setAttribute("aria-hidden", "true");
    button.append(spinner, document.createTextNode(` ${t("common.loading") || "Loading…"}`));
  } else {
    button.textContent = label;
  }
}

function formBase(actionLabel) {
  const form = document.createElement("form");
  form.className = "auth-form";
  const err = document.createElement("div");
  err.className = "auth-error";
  err.setAttribute("role", "alert");
  err.hidden = true;
  form.appendChild(err);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "auth-submit";
  submit.textContent = actionLabel;
  return { form, submit };
}

function authDivider(text) {
  const divider = document.createElement("div");
  divider.className = "auth-divider";
  const span = document.createElement("span");
  span.textContent = text;
  divider.appendChild(span);
  return divider;
}

function linkButton(label, path) {
  const link = document.createElement("a");
  link.href = path;
  link.textContent = label;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    route(path);
    renderRoute();
  });
  return link;
}

let authenticatedCallback = null;

function isHomeOneTapEligible() {
  return Boolean(
    location.pathname === "/" &&
    !currentAuthenticatedUser &&
    !hasPendingRegistrationSession &&
    authRoot?.hidden &&
    runtimeGoogleClientId
  );
}

export function cancelGoogleOneTap() {
  googleOneTapEpoch += 1;
  clearTimeout(googleOneTapRetryTimer);
  clearTimeout(googleOneTapExpiryTimer);
  googleOneTapRetryTimer = null;
  googleOneTapExpiryTimer = null;
  if (googleOneTapActive) {
    googleOneTapActive = false;
    try { window.google?.accounts?.id?.cancel?.(); } catch {}
  }
}

async function handleGoogleOneTapCredential(response, nonce, epoch) {
  if (epoch !== googleOneTapEpoch || !response?.credential) return;
  googleOneTapActive = false;
  clearTimeout(googleOneTapExpiryTimer);
  googleOneTapExpiryTimer = null;
  try {
    const data = await request("/api/auth/google", {
      method: "POST",
      body: JSON.stringify({
        credential: response.credential,
        nonce,
        returnTo: "/workspace",
      }),
    });
    if (epoch !== googleOneTapEpoch) return;
    if (data.pendingRegistration) {
      hasPendingRegistrationSession = true;
      pendingRegistrationInfo = {
        email: data.email || "",
        fullName: data.fullName || "",
        provider: data.provider || "google",
        legalRevision: data.legalRevision || LEGAL_REVISION,
        returnTo: data.returnTo || "/workspace",
      };
      pendingReturnPath = safeInternalPath(data.returnTo || "/workspace");
      route(data.redirectTo || "/complete-registration");
      return renderRoute();
    }
    if (data.verificationRequired) {
      route(`/verify-email?${new URLSearchParams({ provider: "google", email: data.email, returnTo: "/workspace" })}`);
      return renderRoute();
    }
    if (data.restoredFromPendingDeletion) {
      window.dispatchEvent(new CustomEvent("helmer:account-restored"));
    }
    pendingReturnPath = "/workspace";
    await finishSignIn(data.user, "login");
  } catch (error) {
    if (epoch !== googleOneTapEpoch) return;
    if (error?.code === "GOOGLE_ACCOUNT_LINK_REQUIRED") {
      const params = new URLSearchParams({
        error: error.code,
        returnTo: "/workspace",
      });
      route(`/login?${params}`);
      return renderRoute();
    }
    if (error?.code && error.code !== "INVALID_GOOGLE_NONCE") {
      const params = new URLSearchParams({
        error: error.code,
        returnTo: "/workspace",
      });
      route(`/login?${params}`);
      return renderRoute();
    }
  }
}

async function promptHomeGoogleOneTap(epoch) {
  if (epoch !== googleOneTapEpoch || !isHomeOneTapEligible()) return;
  try {
    const { nonce } = await withAuthBootstrap(async () => {
      await loadAuthConfig();
      if (epoch !== googleOneTapEpoch || !isHomeOneTapEligible()) return { nonce: null };
      return request("/api/auth/google/nonce", { method: "POST", body: JSON.stringify({}) });
    });
    if (!nonce || epoch !== googleOneTapEpoch || !isHomeOneTapEligible() || !window.google?.accounts?.id) return;

    window.google.accounts.id.initialize({
      client_id: runtimeGoogleClientId,
      nonce,
      callback: (response) => handleGoogleOneTapCredential(response, nonce, epoch),
      auto_select: false,
      cancel_on_tap_outside: true,
      use_fedcm_for_prompt: true,
      ux_mode: "popup",
    });

    if (epoch !== googleOneTapEpoch || !isHomeOneTapEligible()) return;
    googleOneTapActive = true;
    googleOneTapExpiryTimer = setTimeout(() => {
      if (epoch === googleOneTapEpoch && googleOneTapActive) {
        cancelGoogleOneTap();
      }
    }, 4.5 * 60 * 1000);

    window.google.accounts.id.prompt((notification) => {
      if (epoch !== googleOneTapEpoch) return;
      if (
        notification?.isNotDisplayed?.() ||
        notification?.isSkippedMoment?.() ||
        notification?.isDismissedMoment?.()
      ) {
        googleOneTapActive = false;
        clearTimeout(googleOneTapExpiryTimer);
        googleOneTapExpiryTimer = null;
      }
    });
  } catch {
    googleOneTapActive = false;
    clearTimeout(googleOneTapExpiryTimer);
    googleOneTapExpiryTimer = null;
  }
}

function maybeStartHomeGoogleOneTap() {
  if (!isHomeOneTapEligible()) return;
  const epoch = ++googleOneTapEpoch;
  clearTimeout(googleOneTapRetryTimer);
  clearTimeout(googleOneTapExpiryTimer);
  googleOneTapRetryTimer = null;
  googleOneTapExpiryTimer = null;

  const waitForGsi = (attempt = 0) => {
    if (epoch !== googleOneTapEpoch || !isHomeOneTapEligible()) return;
    if (!window.google?.accounts?.id) {
      if (attempt >= 50) return;
      googleOneTapRetryTimer = setTimeout(() => waitForGsi(attempt + 1), 150);
      return;
    }
    void promptHomeGoogleOneTap(epoch);
  };

  waitForGsi(0);
}

async function enterGuestWorkspace() {
  currentAuthenticatedUser = null;
  authRoot.hidden = true;
  appShell.hidden = false;
  document.body.classList.remove("auth-loading", "auth-active");
  route(pendingReturnPath, true);
  await authenticatedCallback?.(null);
  if (isHomeOneTapEligible()) {
    maybeStartHomeGoogleOneTap();
  } else {
    cancelGoogleOneTap();
  }
}

function guestAccessButton(label = null) {
  const currentLabel = label || t("auth.guest");
  const wrap = document.createElement("div");
  wrap.className = "auth-guest-wrap";
  const guest = document.createElement("button");
  guest.type = "button";
  guest.className = "auth-guest-link";

  const textSpan = document.createElement("span");
  textSpan.textContent = currentLabel;
  guest.appendChild(textSpan);

  guest.insertAdjacentHTML(
    "beforeend",
    `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7"/></svg>`
  );

  guest.addEventListener("click", enterGuestWorkspace);
  wrap.appendChild(guest);
  return wrap;
}

async function completeAuthentication(user) {
  currentAuthenticatedUser = user || null;
  hasPendingRegistrationSession = false;
  cancelGoogleOneTap();
  window.dispatchEvent(new CustomEvent("helmer:user-changed", { detail: { user } }));
  if (user?.settings?.language) {
    setLanguage(user.settings.language, true);
  }
  if (!user.onboardingCompleted) return renderOnboarding(user);
  authRoot.hidden = true;
  appShell.hidden = false;
  document.body.classList.remove("auth-loading", "auth-active");
  if (pendingReturnPath && (pendingReturnPath === "/admin" || pendingReturnPath.startsWith("/admin/") || pendingReturnPath.startsWith("/admin?"))) {
    window.location.href = pendingReturnPath;
    return;
  }
  route(pendingReturnPath, true);
  await authenticatedCallback?.(user);
}

async function refreshGoogleIdentityNonce(target, options) {
  if (!target.isConnected || !runtimeGoogleClientId || !window.google?.accounts?.id) return;
  clearTimeout(googleNonceTimer);
  try {
    const { nonce } = await request("/api/auth/google/nonce", { method: "POST", body: JSON.stringify({}) });
    if (!target.isConnected) return;
    window.google.accounts.id.initialize({
      client_id: runtimeGoogleClientId,
      nonce,
      callback: response => handleGoogleCredential(response, nonce, target, options),
      auto_select: false,
      ux_mode: "popup",
    });
    renderGoogleIdentityButton(target);
    observeGoogleButtonWidth(target);
    // Refresh an idle button before the five-minute server nonce expires.
    function renew() {
      if (!target.isConnected) return;
      if (Date.now() - Number(target.dataset.googleClickedAt || 0) < 5 * 60 * 1000) {
        googleNonceTimer = setTimeout(renew, 30 * 1000);
        return;
      }
      void refreshGoogleIdentityNonce(target, options);
    }
    googleNonceTimer = setTimeout(renew, 4 * 60 * 1000);
  } catch {
    if (target.isConnected) googleNonceTimer = setTimeout(() => refreshGoogleIdentityNonce(target, options), 30 * 1000);
  }
}

async function handleGoogleCredential(response, nonce, target, options) {
  if (!target.isConnected) return;
  clearTimeout(googleNonceTimer);
  try {
    const data = await request("/api/auth/google", {
      method: "POST",
      body: JSON.stringify({
        credential: response.credential,
        nonce,
        intent: options.intent,
        returnTo: pendingReturnPath,
      }),
    });
    if (!target.isConnected) return;
    if (data.pendingRegistration) {
      hasPendingRegistrationSession = true;
      pendingRegistrationInfo = {
        email: data.email || "",
        fullName: data.fullName || "",
        provider: data.provider || "google",
        legalRevision: data.legalRevision || LEGAL_REVISION,
        returnTo: data.returnTo || pendingReturnPath,
      };
      if (data.returnTo) {
        pendingReturnPath = safeInternalPath(data.returnTo);
      }
      route(data.redirectTo || "/complete-registration");
      return renderRoute();
    }
    if (data.verificationRequired) {
      route(`/verify-email?${new URLSearchParams({ provider: "google", email: data.email, returnTo: pendingReturnPath })}`);
      return renderRoute();
    }

    if (data.restoredFromPendingDeletion) {
      window.dispatchEvent(new CustomEvent("helmer:account-restored"));
    }
    await finishSignIn(data.user, options.intent);
  } catch (error) {
    if (!target.isConnected) return;
    const form = target.closest(".auth-form");
    if (form) showOAuthError(form, error.code, error.message);
    await refreshGoogleIdentityNonce(target, options);
  }
}

function renderGoogleIdentityButton(target) {
  const width = target.clientWidth;
  if (!width) return;
  const isDark = document.documentElement.dataset.theme === "dark";
  target.replaceChildren();
  window.google.accounts.id.renderButton(target, {
    click_listener: () => { target.dataset.googleClickedAt = String(Date.now()); },
    type: "standard",
    theme: isDark ? "outline_dark" : "outline",
    size: "large",
    text: "continue_with",
    shape: "rectangular",
    logo_alignment: "left",
    width: Math.min(width, 400),
    locale: getLanguage(),
  });
}

function observeGoogleButtonWidth(target) {
  if (typeof ResizeObserver === "undefined") return;
  googleButtonObserver?.disconnect();
  let previousWidth = target.clientWidth;
  googleButtonObserver = new ResizeObserver(() => {
    const width = target.clientWidth;
    if (!target.isConnected || !width || width === previousWidth) return;
    previousWidth = width;
    try { renderGoogleIdentityButton(target); } catch {}
  });
  googleButtonObserver.observe(target);
}

window.addEventListener("helmer:theme-change", () => {
  const target = document.querySelector(".google-auth-button");
  if (target?.hasChildNodes() && window.google?.accounts?.id) {
    try { renderGoogleIdentityButton(target); } catch {}
  }
});

function resolveOAuthErrorMessage(errorCode, fallback) {
  if (!errorCode) return fallback || "";
  const isEn = getLanguage() === "en";
  const messages = {
    REGISTRATION_CONSENT_REQUIRED: isEn ? "To create an account, confirm that you are at least 18 and accept the Terms of Service." : "Hesab yaratmaq üçün 18 yaşınızı təsdiqləyin və İstifadəçi Razılaşmasını qəbul edin.",
    PENDING_REGISTRATION_REQUIRED: isEn ? "Confirm your age and legal terms to finish creating your account." : "Qeydiyyatı tamamlamaq üçün yaş və hüquqi razılıq təsdiqi tələb olunur.",
    PENDING_REGISTRATION_EXPIRED: isEn ? "Your confirmation session has expired. Try again with Google." : "Təsdiq sessiyasının vaxtı bitib. Google ilə yenidən cəhd edin.",
    GOOGLE_AUTH_NOT_CONFIGURED: isEn ? "Google Sign-In is not configured on the server." : "Google girişi serverdə konfiqurasiya edilməyib.",
    GOOGLE_OAUTH_CANCELLED: isEn ? "Google sign-in was cancelled." : "Google girişi ləğv edildi.",
    INVALID_GOOGLE_STATE: isEn ? "Google security state expired. Please try again." : "Google təhlükəsizlik təsdiqi (state) vaxtı bitib. Yenidən yoxla.",
    INVALID_GOOGLE_PKCE: isEn ? "Google PKCE verification failed. Please try again." : "Google PKCE doğrulaması uğursuz oldu. Yenidən yoxla.",
    INVALID_GOOGLE_CODE: isEn ? "Google authorization code expired. Please try again." : "Google avtorizasiya kodu etibarsızdır və ya vaxtı bitib.",
    INVALID_GOOGLE_TOKEN: isEn ? "Google ID token is invalid or expired." : "Google giriş məlumatı etibarsızdır və ya vaxtı bitib.",
    INVALID_GOOGLE_NONCE: isEn ? "Your Google sign-in request expired or your session changed. Use the Google button to try again." : "Google giriş sorğusunun vaxtı bitib və ya sessiya dəyişib. Google düyməsindən yenidən istifadə edin.",
    GOOGLE_ACCOUNT_MISMATCH: isEn ? "This email is linked to another Google account." : "Bu e-poçt başqa Google hesabına bağlıdır.",
    GOOGLE_ACCOUNT_LINK_REQUIRED: isEn ? "An account with this email already exists. Sign in to that account to connect Google." : "Bu e-poçtla Helmer hesabı mövcuddur. Google-u əlaqələndirmək üçün həmin hesaba daxil olun.",
    GOOGLE_REGISTRATION_REQUIRED: isEn ? "There is no Helmer account connected to this Google identity. Sign up to create one." : "Bu Google hesabına bağlı Helmer hesabı tapılmadı. Yeni hesab üçün qeydiyyatdan keçin.",
    GOOGLE_CONTACT_VERIFICATION_REQUIRED: isEn ? "Verify this email with Helmer first. You can create an account with your email and a password." : "Əvvəlcə e-poçtunuzu Helmer-də təsdiqləyin. E-poçt və şifrə ilə hesab yarada bilərsiniz.",
    INVALID_GOOGLE_AUDIENCE: isEn ? "Google token audience mismatch." : "Google token auditoriyası etibarsızdır.",
    INVALID_GOOGLE_ISSUER: isEn ? "Google token issuer mismatch." : "Google token mənbəyi etibarsızdır.",
    ACCOUNT_EXPIRED_DELETED: isEn ? "This account was permanently deleted after the 14-day grace period." : "Hesabınız 14 günlük gözləmə müddəti bitdiyinə görə tamamilə silinib.",
  };
  return messages[errorCode] || fallback || (isEn ? "Sign-in could not be completed." : "Giriş tamamlana bilmədi.");
}

function showOAuthError(form, code, fallback) {
  setFormError(form, resolveOAuthErrorMessage(code, fallback));
  form.querySelector(".auth-oauth-recovery")?.remove();
  const isEn = getLanguage() === "en";
  const provider = code === "GOOGLE_ACCOUNT_LINK_REQUIRED" ? "google" : null;
  const showSignup = code === "GOOGLE_REGISTRATION_REQUIRED";
  if (!provider && !showSignup) return;
  const actions = document.createElement("p");
  actions.className = "auth-switch auth-oauth-recovery";
  const params = new URLSearchParams({ returnTo: pendingReturnPath });
  if (showSignup) actions.append(linkButton(t("auth.login.signupLink"), `/signup?${params}`));
  if (provider) {
    params.set("linkProvider", provider);
    if (showSignup) actions.append(" · ");
    actions.append(linkButton(isEn ? "Connect to my existing account" : "Mövcud hesabımı əlaqələndir", `/login?${params}`));
  }
  form.querySelector(".auth-error")?.after(actions);
}

function googleSignInButton(options) {
  const wrapper = document.createElement("div");
  wrapper.className = "google-auth-wrapper";

  const target = document.createElement("div");
  target.className = "google-auth-button";

  wrapper.appendChild(target);

  const renderGoogleButton = async () => {
    if (!wrapper.isConnected) return;
    await loadAuthConfig();
    if (!wrapper.isConnected || !runtimeGoogleClientId) return;
    if (!window.google?.accounts?.id) {
      setTimeout(renderGoogleButton, 100);
      return;
    }

    await refreshGoogleIdentityNonce(target, options);
  };

  requestAnimationFrame(renderGoogleButton);

  return wrapper;
}

function registrationConsentControl({ required = false } = {}) {
  const ageConsentRow = document.createElement("label");
  ageConsentRow.className = "auth-age-consent";
  const ageCheckbox = document.createElement("input");
  ageCheckbox.type = "checkbox";
  ageCheckbox.name = "ageConfirmed";
  ageCheckbox.required = required;
  const ageText = document.createElement("span");
  ageText.append(
    t("auth.consent.intro"),
    authLegalLink(t("auth.consent.terms"), "/terms", "auth-legal-link"),
    t("auth.consent.between"),
    authLegalLink(t("auth.consent.privacy"), "/privacy", "auth-legal-link"),
    t("auth.consent.end"),
  );
  ageConsentRow.append(ageCheckbox, ageText);
  return { ageConsentRow, ageCheckbox };
}

function authSwitcher(prompt, label, path) {
  const switcher = document.createElement("p");
  switcher.className = "auth-switch";
  switcher.append(`${prompt} `, linkButton(label, path));
  return switcher;
}

function socialAuthOptions(options) {
  const group = document.createElement("div");
  group.className = "auth-social";
  group.append(googleSignInButton(options));
  return group;
}

function credentialField(options) {
  const fieldLabel = field({ ...options, placeholder: options.label });
  fieldLabel.classList.add("auth-credential-field");
  return fieldLabel;
}

function requestedLinkProvider() {
  return new URLSearchParams(location.search).get("linkProvider") === "google" ? "google" : null;
}

async function finishSignIn(user, intent) {
  const provider = requestedLinkProvider();
  if (intent !== "link" && user.emailVerified && provider === "google" && !user.hasGoogleAuth) {
    renderProviderLink(provider);
    return;
  }
  await completeAuthentication(user);
}

function renderProviderLink(provider) {
  const isEn = getLanguage() === "en";
  const name = "Google";
  const content = shell(isEn ? `Connect ${name}` : `${name} hesabını əlaqələndir`,
    isEn ? `Choose the ${name} account you want to connect to your signed-in Helmer account.` : `Daxil olduğunuz Helmer hesabına bağlamaq istədiyiniz ${name} hesabını seçin.`,
    { pure: true, onLanguageChange: () => renderProviderLink(provider) });
  const { form } = formBase(t("auth.login.submitBtn"));
  const skip = document.createElement("a");
  skip.href = pendingReturnPath;
  skip.textContent = isEn ? "Continue to workspace" : "İş sahəsinə davam et";
  form.append(googleSignInButton({ intent: "link" }), skip);
  content.append(form);
  const error = new URLSearchParams(location.search).get("error");
  if (error) showOAuthError(form, error);
}

function renderLogin() {
  const title = t("auth.login.heading");
  document.title = `${title} — Helmer Workspace`;

  const content = shell(title, null, {
    pure: true,
    switcher: authSwitcher(t("auth.login.noAccountPrompt"), t("auth.login.signupLink"), "/signup"),
  });

  const { form, submit } = formBase(t("auth.login.submitBtn"));
  const linkProvider = requestedLinkProvider();

  const helpers = document.createElement("div");
  helpers.className = "auth-form-helpers";
  helpers.appendChild(linkButton(t("auth.login.forgotPasswordLink"), "/forgot-password"));

  if (linkProvider !== "google") {
    form.append(socialAuthOptions({ intent: "login" }), authDivider(t("auth.or")));
  }
  form.append(
    credentialField({
      label: t("auth.login.identifierLabel"),
      name: "identifier",
      autocomplete: "username",
    }),
    credentialField({
      label: t("auth.login.passwordLabel"),
      name: "password",
      type: "password",
      autocomplete: "current-password",
    }),
    helpers,
    submit,
    guestAccessButton(),
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    setFormError(form, "");
    submitState(submit, true, t("auth.login.submitBtn"));

    try {
      const data = await request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          identifier: form.identifier.value,
          password: form.password.value,
        }),
      });

      if (data.restoredFromPendingDeletion) {
        window.dispatchEvent(new CustomEvent("helmer:account-restored"));
      }
      history.replaceState({}, "", `/login?${new URLSearchParams({ returnTo: pendingReturnPath, ...(linkProvider ? { linkProvider } : {}) })}`);
      await finishSignIn(data.user, "login");
    } catch (error) {
      if (error.code === "EMAIL_VERIFICATION_REQUIRED" && error.email) {
        route(`/verify-email?${new URLSearchParams({ email: error.email, cooldown: error.resendAfterSeconds || 0, returnTo: pendingReturnPath, ...(linkProvider ? { linkProvider } : {}) })}`);
        renderRoute();
        return;
      }
      setFormError(form, error.message);
      submitState(submit, false, t("auth.login.submitBtn"));
    }
  });

  content.appendChild(form);
  const oauthError = new URLSearchParams(location.search).get("error");
  if (oauthError) {
    showOAuthError(form, oauthError);
  } else if (linkProvider) {
    const isEn = getLanguage() === "en";
    setFormError(form, isEn ? "Sign in to your existing Helmer account first." : "Əvvəlcə mövcud Helmer hesabınıza daxil olun.");
  }
}

function renderSignup() {
  document.title = `${t("auth.signup.title")} — Helmer Workspace`;
  const isEn = getLanguage() === "en";
  const content = shell(t("auth.signup.title"), null, {
    pure: true,
    step: 1,
    switcher: authSwitcher(t("auth.signup.hasAccountPrompt"), t("auth.signup.loginLink"), "/login"),
  });
  const { form, submit } = formBase(t("auth.signup.submitBtn"));
  const fullName = credentialField({ label: t("auth.signup.fullNameLabel"), name: "fullName", autocomplete: "name" });
  const username = credentialField({ label: t("auth.signup.usernameLabel"), name: "username", autocomplete: "username" });
  username.classList.add("auth-username-field");
  const usernamePrefix = document.createElement("span");
  usernamePrefix.className = "auth-username-prefix";
  usernamePrefix.textContent = "@";
  usernamePrefix.setAttribute("aria-hidden", "true");
  username.querySelector(".auth-input-wrap").prepend(usernamePrefix);
  const email = credentialField({ label: t("auth.signup.emailLabel"), name: "email", type: "email", autocomplete: "email" });
  const password = credentialField({
    label: t("auth.signup.passwordLabel"),
    name: "password",
    type: "password",
    autocomplete: "new-password",
    hint: t("auth.signup.passwordRequirements"),
  });

  const { ageConsentRow, ageCheckbox } = registrationConsentControl({ required: true });

  const turnstileWrap = document.createElement("div");
  turnstileWrap.className = "auth-turnstile-wrap";

  form.append(
    socialAuthOptions({ intent: "signup" }),
    authDivider(t("auth.or")),
    fullName,
    username,
    email,
    password,
    ageConsentRow,
    turnstileWrap,
    submit,
    guestAccessButton(),
  );

  let signupTurnstileToken = "";
  let turnstileWidgetId = null;
  let turnstileMounting = false;

  const resetTurnstileWidget = () => {
    signupTurnstileToken = "";
    if (turnstileWidgetId !== null && window.turnstile?.reset) {
      try { window.turnstile.reset(turnstileWidgetId); } catch {}
    }
  };

  const mountTurnstileWidget = async () => {
    if (turnstileMounting || turnstileWidgetId !== null || !turnstileWrap.isConnected) return;
    turnstileMounting = true;
    try {
      if (!runtimeTurnstileSiteKey) {
        await loadAuthConfig();
      }
      if (!runtimeTurnstileSiteKey || !turnstileWrap.isConnected) return;
      if (!window.turnstile?.render) {
        setTimeout(() => {
          mountTurnstileWidget();
        }, 120);
        return;
      }
      turnstileWidgetId = window.turnstile.render(turnstileWrap, {
        sitekey: runtimeTurnstileSiteKey,
        action: "signup",
        theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
        appearance: "interaction-only",
        callback: (token) => {
          signupTurnstileToken = token || "";
        },
        "expired-callback": () => {
          signupTurnstileToken = "";
        },
        "error-callback": () => {
          signupTurnstileToken = "";
        },
      });
    } finally {
      turnstileMounting = false;
    }
  };

  requestAnimationFrame(() => {
    mountTurnstileWidget();
  });

  const availability = username.querySelector("small");
  availability.id = "auth-username-hint";
  availability.setAttribute("aria-live", "polite");
  const usernameInput = username.querySelector("input");
  usernameInput.setAttribute("aria-describedby", availability.id);
  let timer;
  let isUsernameAvailable = null;
  usernameInput.addEventListener("input", () => {
    clearTimeout(timer);
    const clean = usernameInput.value.trim().replace(/^@+/, "");
    if (!clean) {
      availability.className = "auth-field-hint";
      availability.textContent = "";
      isUsernameAvailable = null;
      return;
    }
    availability.className = "auth-field-hint";
    availability.textContent = isEn ? "Checking…" : "Yoxlanılır…";
    timer = setTimeout(async () => {
      try {
        const data = await request(`/api/auth/username-availability?username=${encodeURIComponent(clean)}`);
        if (!data.valid) {
          availability.textContent = data.error || (isEn ? "3–30 chars · letters, numbers, dot, underscore" : "3–30 simvol · hərf, rəqəm, nöqtə və alt xətt");
          availability.className = "auth-field-hint is-invalid";
          isUsernameAvailable = false;
        } else if (data.available) {
          availability.textContent = isEn ? `@${clean.toLowerCase()} is available` : `@${clean.toLowerCase()} istifadəyə uyğundur`;
          availability.className = "auth-field-hint is-valid";
          isUsernameAvailable = true;
        } else {
          availability.textContent = isEn ? "This username is already taken" : "Bu istifadəçi adı artıq götürülüb";
          availability.className = "auth-field-hint is-invalid";
          isUsernameAvailable = false;
        }
      } catch {
        availability.textContent = "";
      }
    }, 250);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!ageCheckbox.checked) {
      setFormError(
        form,
        isEn
          ? "You must confirm that you are at least 18 years old and accept the Terms of Service."
          : "Qeydiyyat üçün ən azı 18 yaşınızın olduğunu və İstifadə Şərtlərini təsdiqləməlisiniz.",
      );
      return;
    }
    if (isUsernameAvailable === false) {
      setFormError(form, isEn ? "This username is already taken. Please choose another." : "Bu istifadəçi adı artıq götürülüb. Başqa ad seç.", "username");
      return;
    }
    setFormError(form, "");
    submitState(submit, true, t("auth.signup.submitBtn"));

    try {
      if (!runtimeTurnstileSiteKey) {
        await loadAuthConfig();
      }
      let turnstileToken = signupTurnstileToken || (turnstileWidgetId !== null ? window.turnstile?.getResponse?.(turnstileWidgetId) : "") || "";
      if (runtimeTurnstileSiteKey && !turnstileToken) {
        for (let attempt = 0; attempt < 20 && !turnstileToken; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          turnstileToken = signupTurnstileToken || (turnstileWidgetId !== null ? window.turnstile?.getResponse?.(turnstileWidgetId) : "") || "";
        }
      }
      if (runtimeTurnstileSiteKey && !turnstileToken) {
        throw new Error(
          isEn
            ? "Security verification did not complete. Please wait a moment and try again."
            : "Təhlükəsizlik yoxlaması (Turnstile) tamamlanmadı. Bir neçə saniyə gözləyib yenidən cəhd edin."
        );
      }

      const bodyPayload = {
        fullName: String(form.fullName.value || ""),
        username: String(form.username.value || "").trim().replace(/^@+/, ""),
        email: String(form.email.value || ""),
        password: String(form.password.value || ""),
        language: getLanguage(),
        ageConfirmed: ageCheckbox.checked,
        legalRevision: LEGAL_REVISION,
        ...(turnstileToken ? { turnstileToken } : {}),
      };
      const data = await request("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify(bodyPayload),
      });
      if (data.verificationRequired && data.email) {
        const delivery = data.deliveryPending ? "&delivery=pending" : "";
        const cooldown = `&cooldown=${encodeURIComponent(data.resendAfterSeconds || 0)}`;
        route(`/verify-email?email=${encodeURIComponent(data.email)}${delivery}${cooldown}`);
        renderRoute();
        return;
      }
      throw new Error(isEn ? "Could not initiate verification process." : "Təsdiq prosesini başlatmaq mümkün olmadı.");
    } catch (error) {
      resetTurnstileWidget();
      setFormError(form, error.message, error.field);
      submitState(submit, false, t("auth.signup.submitBtn"));
    }
  });
  content.appendChild(form);
  const oauthError = new URLSearchParams(location.search).get("error");
  if (oauthError) showOAuthError(form, oauthError);
}

function renderEmailVerification() {
  document.title = `${t("auth.verifyEmail.title")} — Helmer Workspace`;
  const isEn = getLanguage() === "en";
  const params = new URLSearchParams(location.search);
  const googleEnrollment = params.get("provider") === "google";
  const enrollmentPath = "/api/auth/google/enrollment";
  const email = params.get("email") || "";
  const deliveryPending = params.get("delivery") === "pending";
  const requestedCooldown = Number(params.get("cooldown"));
  const subtitle = t("auth.verifyEmail.subtitle", { email: email || (isEn ? "your email" : "e-poçtunuza") });
  const content = shell(t("auth.verifyEmail.title"), subtitle);
  const { form, submit } = formBase(t("auth.verifyEmail.submitBtn"));
  const emailField = field({ label: t("auth.signup.emailLabel"), name: "email", type: "email", autocomplete: "email", placeholder: isEn ? "name@company.com" : "ad@sirket.az" });
  emailField.querySelector("input").value = email;
  emailField.querySelector("input").readOnly = googleEnrollment;
  const codeField = field({ label: t("auth.verifyEmail.codeLabel"), name: "code", autocomplete: "one-time-code", placeholder: "123456", hint: isEn ? "Code is valid for 10 minutes." : "Kod 10 dəqiqə ərzində etibarlıdır." });
  const codeInput = codeField.querySelector("input");
  codeInput.inputMode = "numeric";
  codeInput.maxLength = 6;
  codeInput.pattern = "[0-9]{6}";
  form.append(emailField, codeField, submit);

  const resend = document.createElement("button");
  resend.type = "button";
  resend.className = "auth-resend-button";
  const resendHint = document.createElement("span");
  let codeRequested = false;
  resendHint.className = "auth-resend-hint";
  const startResendCooldown = (seconds = 60) => {
    const endsAt = Date.now() + Math.max(0, seconds) * 1000;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      const minutes = Math.floor(remaining / 60);
      const secondsPart = remaining % 60;
      resend.disabled = remaining > 0;
      const resendText = googleEnrollment && !codeRequested
        ? (isEn ? "Send code" : "Kodu göndər")
        : t("auth.verifyEmail.resendBtn");
      resend.textContent = remaining > 0 ? `${resendText} · ${minutes}:${String(secondsPart).padStart(2, "0")}` : resendText;
      resendHint.textContent = remaining > 0 ? (isEn ? "Please wait before requesting a new code" : "Yeni kod üçün qısa gözləmə") :
        (isEn ? "Didn't receive the code? Resend." : "Kod gəlməyibsə, yenidən göndər.");
      if (remaining > 0) window.setTimeout(update, 1000);
    };
    update();
  };
  startResendCooldown(Number.isFinite(requestedCooldown) ? Math.min(60, Math.max(0, requestedCooldown)) : 0);
  resend.addEventListener("click", async () => {
    setFormError(form, "");
    if (googleEnrollment && !form.email.reportValidity()) return;
    resend.disabled = true;
    try {
      const data = await request(googleEnrollment ? `${enrollmentPath}/email` : "/api/auth/email-verification/resend", {
        method: "POST",
        body: JSON.stringify({ email: form.email.value }),
      });
      codeRequested = true;
      if (googleEnrollment && form.isConnected) codeInput.focus();
      resendHint.textContent = data.message || t("auth.verifyEmail.resendSuccess");
      startResendCooldown(60);
    } catch (error) {
      if (error.code === "EMAIL_VERIFICATION_COOLDOWN") {
        startResendCooldown(error.resendAfterSeconds || 60);
      } else {
        setFormError(form, error.message, "email");
        resend.disabled = false;
      }
    }
  });
  const resendWrap = document.createElement("div");
  resendWrap.className = "auth-resend";
  resendWrap.append(resend, resendHint);
  const switcher = document.createElement("div");
  switcher.className = "auth-switch";
  switcher.append(resendWrap, linkButton(isEn ? "Back to sign in" : "Daxil olmağa qayıt",
    `/login?${new URLSearchParams({ returnTo: pendingReturnPath })}`));
  form.append(switcher);
  if (deliveryPending) {
    setFormError(form, isEn ? "Account created, but verification email could not be sent. Please click Resend Code." : "Hesab yaradıldı, amma kod göndərilmədi. Aşağıdakı düymə ilə yenidən göndər.");
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError(form, "");
    if (!/^\d{6}$/.test(form.code.value.trim())) return setFormError(form, isEn ? "Enter the 6-digit verification code." : "6 rəqəmli təsdiq kodunu daxil et.", "code");
    submitState(submit, true, t("auth.verifyEmail.submitting"));
    try {
      const data = await request(googleEnrollment ? `${enrollmentPath}/confirm` : "/api/auth/email-verification/confirm", {
        method: "POST",
        body: JSON.stringify({ email: form.email.value, code: form.code.value.trim() }),
      });
      await finishSignIn(data.user, "signup");
    } catch (error) {
      setFormError(form, error.message, error.code === "INVALID_EMAIL_VERIFICATION_CODE" ? "code" : "email");
      submitState(submit, false, t("auth.verifyEmail.submitBtn"));
    }
  });
  content.appendChild(form);
  setTimeout(() => (email ? codeInput : form.email).focus(), 0);
}

function renderForgot() {
  document.title = `${t("auth.forgotPassword.title")} — Helmer Workspace`;
  const isEn = getLanguage() === "en";
  const content = shell(t("auth.forgotPassword.title"), t("auth.forgotPassword.subtitle"));
  const { form, submit } = formBase(t("auth.forgotPassword.submitBtn"));
  form.append(field({ label: t("auth.forgotPassword.emailLabel"), name: "email", type: "email", autocomplete: "email", placeholder: isEn ? "name@company.com" : "ad@sirket.az" }), submit);
  const back = document.createElement("p");
  back.className = "auth-switch";
  back.append(linkButton(isEn ? "← Back to sign in" : "← Daxil olmağa qayıt", "/login"));
  form.append(back);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submitState(submit, true, t("auth.forgotPassword.submitting"));
    try {
      const data = await request("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email: form.email.value }) });
      form.replaceChildren();
      const done = document.createElement("div");
      done.className = "auth-success";
      const checkIcon = document.createElement("span");
      checkIcon.textContent = "✓";
      const heading = document.createElement("h3");
      heading.textContent = isEn ? "Check your email" : "E-poçtunu yoxla";
      const notice = document.createElement("p");
      notice.textContent = data.message || t("auth.forgotPassword.sentNotice");
      done.append(checkIcon, heading, notice, linkButton(isEn ? "Back to sign in" : "Daxil olmağa qayıt", "/login"));
      form.appendChild(done);
    } catch (error) {
      setFormError(form, error.message);
      submitState(submit, false, t("auth.forgotPassword.submitBtn"));
    }
  });
  content.appendChild(form);
}

function renderReset() {
  document.title = `${t("auth.resetPassword.title")} — Helmer Workspace`;
  const isEn = getLanguage() === "en";
  const content = shell(t("auth.resetPassword.title"), t("auth.resetPassword.subtitle"));
  const token = new URLSearchParams(location.search).get("token") || "";
  const { form, submit } = formBase(t("auth.resetPassword.submitBtn"));
  form.append(
    field({ label: t("auth.resetPassword.newPasswordLabel"), name: "password", type: "password", autocomplete: "new-password", placeholder: isEn ? "At least 10 characters" : "Ən azı 10 simvol", hint: isEn ? "At least 10 characters with letters and numbers" : "Ən azı 10 simvol, bir hərf və bir rəqəm" }),
    field({ label: t("auth.resetPassword.confirmPasswordLabel"), name: "confirmPassword", type: "password", autocomplete: "new-password", placeholder: isEn ? "Re-enter new password" : "Yeni şifrəni təkrar yaz" }),
    submit,
  );
  const newLink = document.createElement("p");
  newLink.className = "auth-switch";
  newLink.append(linkButton(isEn ? "Request new reset link" : "Yeni bərpa keçidi istə", "/forgot-password"));
  form.appendChild(newLink);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError(form, "");
    if (form.password.value !== form.confirmPassword.value) {
      return setFormError(form, isEn ? "Passwords do not match." : "Yeni şifrələr eyni deyil.", "confirmPassword");
    }
    submitState(submit, true, t("auth.resetPassword.submitting"));
    try {
      await request("/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password: form.password.value }) });
      form.replaceChildren();
      const done = document.createElement("div");
      done.className = "auth-success";
      const checkIcon = document.createElement("span");
      checkIcon.textContent = "✓";
      const heading = document.createElement("h3");
      heading.textContent = isEn ? "Password Updated" : "Şifrə yeniləndi";
      const notice = document.createElement("p");
      notice.textContent = t("auth.resetPassword.successNotice");
      done.append(checkIcon, heading, notice, linkButton(t("auth.login.title"), "/login"));
      form.appendChild(done);
    } catch (error) {
      setFormError(form, error.message);
      submitState(submit, false, t("auth.resetPassword.submitBtn"));
    }
  });
  content.appendChild(form);
}

function renderOnboarding(user, choices = {}) {
  const isEn = getLanguage() === "en";
  document.title = `${isEn ? "Personalization" : "Fərdiləşdirmə"} — Helmer Workspace`;
  appShell.hidden = true;
  authRoot.hidden = false;
  document.body.classList.remove("auth-loading");
  document.body.classList.add("auth-active");

  const firstName = (user?.fullName || "").trim().split(/\s+/)[0] || (isEn ? "Leader" : "Lider");
  const welcomeTitle = isEn ? `Welcome, ${firstName}` : `Salam, ${firstName}`;
  const subtitle = t("auth.onboarding.subtitle") || (isEn ? "Briefly tailor Helmer to your workflow." : "Helmer-i iş axınınıza uyğunlaşdırmaq üçün qısa məlumat verin.");

  const content = shell(
    welcomeTitle,
    subtitle,
    {
      pure: true,
      step: 2,
      onLanguageChange: () => {
        if (submit.disabled) return;
        renderOnboarding(user, {
          role: Array.from(form.elements.role).findIndex(input => input.checked),
          goal: Array.from(form.elements.goal).findIndex(input => input.checked),
          personalization: personalizationCheckbox.checked,
        });
      },
    }
  );

  const form = document.createElement("form");
  form.className = "auth-form onboarding-form";

  const errorBox = document.createElement("div");
  errorBox.className = "auth-error";
  errorBox.setAttribute("role", "alert");
  errorBox.hidden = true;
  form.appendChild(errorBox);

  // Group 1: Role / Industry selection
  const roleGroup = document.createElement("div");
  roleGroup.className = "onboarding-group";

  const roleLabel = document.createElement("div");
  roleLabel.className = "onboarding-label";
  roleLabel.textContent = t("auth.onboarding.roleLabel") || (isEn ? "1. Your role or field:" : "1. Rol və ya fəaliyyət sahəniz:");
  roleGroup.appendChild(roleLabel);

  const roleGrid = document.createElement("div");
  roleGrid.className = "onboarding-grid onboarding-grid-roles";

  const roleOptions = [
    {
      key: "marketing",
      title: t("auth.onboarding.roles.marketing.title") || (isEn ? "Marketing" : "Marketinq"),
      desc: t("auth.onboarding.roles.marketing.desc") || (isEn ? "Digital marketing, brand & growth" : "Rəqəmsal marketinq, brend və böyümə"),
    },
    {
      key: "startup",
      title: t("auth.onboarding.roles.startup.title") || (isEn ? "Startup / Founder" : "Startap / Təsisçi"),
      desc: t("auth.onboarding.roles.startup.desc") || (isEn ? "Product development & go-to-market" : "Məhsul inkişafı və bazar açılışı"),
    },
    {
      key: "business",
      title: t("auth.onboarding.roles.business.title") || (isEn ? "Business Management" : "Biznes İdarəetmə"),
      desc: t("auth.onboarding.roles.business.desc") || (isEn ? "Leadership, operations & strategy" : "Rəhbərlik, əməliyyatlar və strategiya"),
    },
    {
      key: "ecommerce",
      title: t("auth.onboarding.roles.ecommerce.title") || (isEn ? "E-Commerce" : "E-ticarət"),
      desc: t("auth.onboarding.roles.ecommerce.desc") || (isEn ? "Online store, retail & direct sales" : "Onlayn mağaza, satış və pərakəndə"),
    },
    {
      key: "freelance",
      title: t("auth.onboarding.roles.freelance.title") || (isEn ? "Freelance" : "Freelance"),
      desc: t("auth.onboarding.roles.freelance.desc") || (isEn ? "Independent consultant or agency" : "Müstəqil mütəxəssis və ya agentlik"),
    },
    {
      key: "other",
      title: t("auth.onboarding.roles.other.title") || (isEn ? "Other" : "Digər"),
      desc: t("auth.onboarding.roles.other.desc") || (isEn ? "Other custom domain or project" : "Fərqli fəaliyyət sahəsi və ya layihə"),
    },
  ];

  roleOptions.forEach((opt, idx) => {
    const label = document.createElement("label");
    label.className = "onboarding-card";

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "role";
    input.value = opt.title;
    input.checked = idx === (choices.role ?? 0);

    const cardInner = document.createElement("span");
    cardInner.className = "onboarding-card-inner";

    const cardHeader = document.createElement("span");
    cardHeader.className = "onboarding-card-header";

    const titleEl = document.createElement("strong");
    titleEl.textContent = opt.title;

    const checkIndicator = document.createElement("span");
    checkIndicator.className = "onboarding-card-check";
    checkIndicator.setAttribute("aria-hidden", "true");

    cardHeader.append(titleEl, checkIndicator);

    const descEl = document.createElement("small");
    descEl.textContent = opt.desc;

    cardInner.append(cardHeader, descEl);
    label.append(input, cardInner);
    roleGrid.appendChild(label);
  });

  roleGroup.appendChild(roleGrid);
  form.appendChild(roleGroup);

  // Group 2: Primary Goal / Use Case selection
  const goalGroup = document.createElement("div");
  goalGroup.className = "onboarding-group";

  const goalLabel = document.createElement("div");
  goalLabel.className = "onboarding-label";
  goalLabel.textContent = t("auth.onboarding.goalLabel") || (isEn ? "2. Primary purpose / goal:" : "2. Əsas istifadə məqsədiniz:");
  goalGroup.appendChild(goalLabel);

  const goalGrid = document.createElement("div");
  goalGrid.className = "onboarding-grid onboarding-grid-goals";

  const goalOptions = [
    {
      key: "strategy",
      title: t("auth.onboarding.goals.strategy.title") || (isEn ? "Build Strategy" : "Strategiya qurmaq"),
      desc: t("auth.onboarding.goals.strategy.desc") || (isEn ? "Market analysis, positioning & roadmap" : "Bazar analizi, mövqelənmə və yol xəritəsi"),
    },
    {
      key: "content",
      title: t("auth.onboarding.goals.content.title") || (isEn ? "Create Content" : "Məzmun yaratmaq"),
      desc: t("auth.onboarding.goals.content.desc") || (isEn ? "Campaign concepts & creative messaging" : "Kampaniya konsepsiyaları və kreativ mesajlar"),
    },
    {
      key: "execution",
      title: t("auth.onboarding.goals.execution.title") || (isEn ? "Execution & Analytics" : "İcra və analiz"),
      desc: t("auth.onboarding.goals.execution.desc") || (isEn ? "Task execution, KPIs & performance tracking" : "Tapşırıqların icrası, KPI və nəticələrin analizi"),
    },
  ];

  goalOptions.forEach((opt, idx) => {
    const label = document.createElement("label");
    label.className = "onboarding-card";

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "goal";
    input.value = opt.title;
    input.dataset.focus = opt.key;
    input.checked = idx === (choices.goal ?? 0);

    const cardInner = document.createElement("span");
    cardInner.className = "onboarding-card-inner";

    const cardHeader = document.createElement("span");
    cardHeader.className = "onboarding-card-header";

    const titleEl = document.createElement("strong");
    titleEl.textContent = opt.title;

    const checkIndicator = document.createElement("span");
    checkIndicator.className = "onboarding-card-check";
    checkIndicator.setAttribute("aria-hidden", "true");

    cardHeader.append(titleEl, checkIndicator);

    const descEl = document.createElement("small");
    descEl.textContent = opt.desc;

    cardInner.append(cardHeader, descEl);
    label.append(input, cardInner);
    goalGrid.appendChild(label);
  });

  goalGroup.appendChild(goalGrid);
  form.appendChild(goalGroup);

  const personalizationChoice = document.createElement("label");
  personalizationChoice.className = "auth-age-consent";
  const personalizationCheckbox = document.createElement("input");
  personalizationCheckbox.type = "checkbox";
  personalizationCheckbox.checked = choices.personalization ?? false;
  personalizationChoice.append(
    personalizationCheckbox,
    isEn ? " Enable personalization using my role and goal." : " Roluma və məqsədimə uyğun fərdiləşdirməni aktivləşdir.",
  );
  form.appendChild(personalizationChoice);

  // Action Buttons: Continue & Skip
  const actions = document.createElement("div");
  actions.className = "onboarding-actions";

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "auth-submit";
  submit.textContent = t("auth.onboarding.continueBtn") || (isEn ? "Continue to Workspace" : "Davam et");

  const skipBtn = document.createElement("button");
  skipBtn.type = "button";
  skipBtn.className = "auth-skip-btn";
  skipBtn.textContent = t("auth.onboarding.skipBtn") || (isEn ? "Skip for now" : "Keç");

  actions.append(submit, skipBtn);
  form.appendChild(actions);

  skipBtn.addEventListener("click", async () => {
    skipBtn.disabled = true;
    submit.disabled = true;
    submitState(submit, true, isEn ? "Loading…" : "Keçid edilir…");
    try {
      const data = await request("/api/auth/onboarding", {
        method: "POST",
        body: JSON.stringify({ skipped: true }),
      });
      renderWorkspaceOverview(data.user);
    } catch (error) {
      setFormError(form, error.message);
      submitState(submit, false, t("auth.onboarding.continueBtn") || (isEn ? "Continue to Workspace" : "Davam et"));
      skipBtn.disabled = false;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError(form, "");
    submitState(submit, true, t("auth.onboarding.submitting") || (isEn ? "Saving…" : "Yadda saxlanılır…"));
    skipBtn.disabled = true;

    try {
      const selectedRole = form.role.value;
      const selectedGoalInput = form.querySelector('input[name="goal"]:checked');
      const selectedGoal = selectedGoalInput ? selectedGoalInput.value : "";
      const selectedFocus = selectedGoalInput?.dataset?.focus || "business";

      const data = await request("/api/auth/onboarding", {
        method: "POST",
        body: JSON.stringify({
          role: selectedRole,
          goal: selectedGoal,
          focus: selectedFocus,
          enablePersonalIntelligence: personalizationCheckbox.checked,
        }),
      });
      renderWorkspaceOverview(data.user);
    } catch (error) {
      setFormError(form, error.message);
      submitState(submit, false, t("auth.onboarding.continueBtn") || (isEn ? "Continue to Workspace" : "Davam et"));
      skipBtn.disabled = false;
    }
  });

  content.appendChild(form);
}

function renderWorkspaceOverview(user) {
  const isEn = getLanguage() === "en";
  document.title = `${t("auth.overview.title") || (isEn ? "Welcome to Helmer Workspace" : "Helmer Workspace-ə xoş gəldiniz")} — Helmer Workspace`;
  appShell.hidden = true;
  authRoot.hidden = false;
  document.body.classList.remove("auth-loading");
  document.body.classList.add("auth-active");

  const content = shell(
    t("auth.overview.title") || (isEn ? "Welcome to Helmer Workspace" : "Helmer Workspace-ə xoş gəldiniz"),
    t("auth.overview.subtitle") || (isEn ? "Strategic management, AI execution, and unified workflows in one place." : "Strateji idarəetmə, süni intellektlə icra və güclü iş axını bir məkanda."),
    {
      pure: true,
      step: 3,
      onLanguageChange: () => renderWorkspaceOverview(user),
    }
  );

  const container = document.createElement("div");
  container.className = "onboarding-overview-container";

  const grid = document.createElement("div");
  grid.className = "onboarding-overview-grid";

  const cardsData = [
    {
      key: "strategy",
      svg: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>`,
      title: t("auth.overview.cards.strategy.title") || (isEn ? "Strategic Management" : "Strateji İdarəetmə"),
      desc: t("auth.overview.cards.strategy.desc") || (isEn ? "Clear business objectives, market research, competitive insights, and step-by-step growth roadmaps." : "Dəqiq biznes hədəfləri, bazar analizi, rəqib araşdırması və addım-addım böyümə yol xəritələri."),
    },
    {
      key: "execution",
      svg: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>`,
      title: t("auth.overview.cards.execution.title") || (isEn ? "AI-Powered Execution" : "Süni İntellektlə İcra"),
      desc: t("auth.overview.cards.execution.desc") || (isEn ? "AI-powered deep copilot for rapid campaign concepts, creative copy, and execution." : "Dərin süni intellekt kopiloti, avtomatlaşdırılmış kampaniyalar və sürətli kreativ məzmun."),
    },
    {
      key: "workflow",
      svg: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>`,
      title: t("auth.overview.cards.workflow.title") || (isEn ? "Unified Workflows" : "Vahid İş Axını"),
      desc: t("auth.overview.cards.workflow.desc") || (isEn ? "Built-in task planner, instant PDF/DOCX exports, and real-time performance tracking." : "Tapşırıq planlayıcısı, PDF/DOCX sənəd ixracı və real-vaxt performans nəticələri."),
    },
  ];

  cardsData.forEach((item) => {
    const card = document.createElement("div");
    card.className = "onboarding-overview-card";

    const iconBox = document.createElement("div");
    iconBox.className = "onboarding-overview-icon";
    iconBox.setAttribute("aria-hidden", "true");
    iconBox.insertAdjacentHTML("beforeend", item.svg);

    const titleEl = document.createElement("strong");
    titleEl.className = "onboarding-overview-title";
    titleEl.textContent = item.title;

    const descEl = document.createElement("p");
    descEl.className = "onboarding-overview-desc";
    descEl.textContent = item.desc;

    card.append(iconBox, titleEl, descEl);
    grid.appendChild(card);
  });

  const actions = document.createElement("div");
  actions.className = "onboarding-overview-actions";

  const enterBtn = document.createElement("button");
  enterBtn.type = "button";
  enterBtn.className = "auth-submit onboarding-enter-btn";
  enterBtn.textContent = t("auth.overview.enterBtn") || (isEn ? "Enter Workspace" : "Workspace-ə daxil ol");

  enterBtn.addEventListener("click", async () => {
    enterBtn.disabled = true;
    submitState(enterBtn, true, isEn ? "Entering…" : "Daxil olunur…");
    authRoot.hidden = true;
    appShell.hidden = false;
    document.body.classList.remove("auth-loading", "auth-active");
    route(pendingReturnPath, true);
    await authenticatedCallback?.(user);
  });

  actions.appendChild(enterBtn);
  container.append(grid, actions);
  content.appendChild(container);
}

function renderPendingRegistrationExpired() {
  const title = t("auth.pendingRegistration.expiredTitle");
  document.title = `${title} — Helmer Workspace`;
  const content = shell(title, null, {
    pure: true,
    step: 1,
    onLanguageChange: () => renderPendingRegistrationExpired(),
  });
  const form = document.createElement("div");
  form.className = "auth-form";

  const status = document.createElement("p");
  status.className = "auth-pending-status";
  status.textContent = t("auth.pendingRegistration.expiredNotice");

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "auth-submit";
  retryBtn.textContent = t("auth.pendingRegistration.retryBtn");
  retryBtn.addEventListener("click", () => {
    route("/signup", true);
    renderRoute();
  });

  form.append(status, retryBtn);
  content.appendChild(form);
}

function renderPendingRegistration(cachedInfo = null) {
  const title = t("auth.pendingRegistration.title");
  document.title = `${title} — Helmer Workspace`;

  if (!cachedInfo) {
    const content = shell(title, t("auth.pendingRegistration.subtitle"), {
      pure: true,
      step: 1,
      onLanguageChange: () => renderPendingRegistration(pendingRegistrationInfo),
    });
    const status = document.createElement("p");
    status.className = "auth-pending-status";
    status.textContent = t("auth.pendingRegistration.loading");
    content.appendChild(status);

    request("/api/auth/pending-registration")
      .then((data) => {
        if (location.pathname !== "/complete-registration") return;
        if (!data?.pending) {
          pendingRegistrationInfo = null;
          return renderPendingRegistrationExpired();
        }
        pendingRegistrationInfo = data;
        if (data.returnTo) {
          pendingReturnPath = safeInternalPath(data.returnTo);
        }
        renderPendingRegistration(data);
      })
      .catch(() => {
        if (location.pathname !== "/complete-registration") return;
        pendingRegistrationInfo = null;
        renderPendingRegistrationExpired();
      });
    return;
  }

  const content = shell(title, t("auth.pendingRegistration.subtitle"), {
    pure: true,
    step: 1,
    onLanguageChange: () => renderPendingRegistration(pendingRegistrationInfo || cachedInfo),
  });

  const { form, submit } = formBase(t("auth.pendingRegistration.confirmBtn"));
  form.classList.add("auth-pending-form");

  const accountCard = document.createElement("div");
  accountCard.className = "auth-pending-account";

  const displayName = String(cachedInfo.fullName || "").trim() || t("auth.pendingRegistration.accountLabel");
  const displayEmail = String(cachedInfo.email || "").trim();
  const initialSource = displayName || displayEmail || "G";
  const avatar = document.createElement("span");
  avatar.className = "auth-pending-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = initialSource.charAt(0).toUpperCase();

  const identity = document.createElement("div");
  identity.className = "auth-pending-identity";
  const nameEl = document.createElement("strong");
  nameEl.textContent = displayName;
  identity.appendChild(nameEl);
  if (displayEmail) {
    const emailEl = document.createElement("small");
    emailEl.textContent = displayEmail;
    identity.appendChild(emailEl);
  }
  accountCard.append(avatar, identity);

  const consentCard = document.createElement("div");
  consentCard.className = "auth-pending-consent";

  const consentTitle = document.createElement("strong");
  consentTitle.className = "auth-pending-consent-title";
  consentTitle.textContent = t("auth.pendingRegistration.statementTitle");

  const consentText = document.createElement("p");
  consentText.className = "auth-pending-consent-text";
  consentText.append(
    t("auth.consent.intro"),
    authLegalLink(t("auth.consent.terms"), "/terms", "auth-legal-link"),
    t("auth.consent.between"),
    authLegalLink(t("auth.consent.privacy"), "/privacy", "auth-legal-link"),
    t("auth.consent.end"),
  );
  consentCard.append(consentTitle, consentText);

  const actions = document.createElement("div");
  actions.className = "auth-pending-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "auth-skip-btn auth-pending-cancel";
  cancelBtn.textContent = t("auth.pendingRegistration.cancelBtn");

  actions.append(submit, cancelBtn);
  form.append(accountCard, consentCard, actions);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError(form, "");
    cancelBtn.disabled = true;
    submitState(submit, true, t("auth.pendingRegistration.confirming"));
    try {
      const data = await request("/api/auth/pending-registration/confirm", {
        method: "POST",
        body: JSON.stringify({
          ageConfirmed: true,
          legalRevision: LEGAL_REVISION,
        }),
      });
      hasPendingRegistrationSession = false;
      pendingRegistrationInfo = null;
      if (data.returnTo) {
        pendingReturnPath = safeInternalPath(data.returnTo);
      }
      if (data.verificationRequired && data.email) {
        route(`/verify-email?${new URLSearchParams({ provider: "google", email: data.email, returnTo: pendingReturnPath })}`);
        return renderRoute();
      }
      await finishSignIn(data.user, "signup");
    } catch (error) {
      if (error.code === "PENDING_REGISTRATION_EXPIRED") {
        hasPendingRegistrationSession = false;
        pendingRegistrationInfo = null;
        return renderPendingRegistrationExpired();
      }
      showOAuthError(form, error.code, error.message);
      submitState(submit, false, t("auth.pendingRegistration.confirmBtn"));
      cancelBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", async () => {
    cancelBtn.disabled = true;
    submit.disabled = true;
    cancelBtn.textContent = t("auth.pendingRegistration.cancelling");
    try {
      await request("/api/auth/pending-registration/cancel", {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch {}
    hasPendingRegistrationSession = false;
    pendingRegistrationInfo = null;
    route("/signup", true);
    renderRoute();
  });

  content.appendChild(form);
}

function renderRoute() {
  const path = location.pathname;
  if (!AUTH_PATHS.has(path)) {
    if (path !== "/") {
      cancelGoogleOneTap();
    }
    if (appShell.hidden) {
      appShell.hidden = false;
      authRoot.hidden = true;
      document.body.classList.remove("auth-loading");
      document.body.classList.remove("auth-active");
    }
    return;
  }
  cancelGoogleOneTap();
  appShell.hidden = true;
  authRoot.hidden = false;
  document.body.classList.remove("auth-loading");
  document.body.classList.add("auth-active");
  if (path === "/complete-registration") {
    return renderPendingRegistration(pendingRegistrationInfo);
  }
  if (path === "/signup" || path === "/register") {
    if (path === "/register") route(`/signup${location.search}`, true);
    return renderSignup();
  }
  if (path === "/forgot-password") return renderForgot();
  if (path === "/reset-password") return renderReset();
  if (path === "/verify-email") return renderEmailVerification();
  if (path !== "/login") route(`/login${location.search}`, true);
  return renderLogin();
}

export async function initializeAuthentication(onAuthenticated) {
  authenticatedCallback = onAuthenticated;
  let pendingRegistrationActive = false;
  const data = await withAuthBootstrap(async () => {
    await loadAuthConfig();
    return request("/api/auth/me").catch((error) => {
      if (error?.code === "PENDING_REGISTRATION_REQUIRED") {
        pendingRegistrationActive = true;
      }
      return null;
    });
  });
  currentAuthenticatedUser = data?.user || null;
  hasPendingRegistrationSession = pendingRegistrationActive;
  const requestedReturn = new URLSearchParams(location.search).get("returnTo");
  pendingReturnPath = requestedReturn
    ? safeInternalPath(requestedReturn === "/" ? "/workspace" : requestedReturn)
    : AUTH_PATHS.has(location.pathname)
      ? "/workspace"
      : safeInternalPath(`${location.pathname}${location.search}${location.hash}`);
  window.addEventListener("popstate", () => {
    if (location.pathname !== "/") {
      cancelGoogleOneTap();
    }
    renderRoute();
  });
  window.addEventListener("pagehide", cancelGoogleOneTap);
  window.addEventListener("helmer:user-changed", (event) => {
    currentAuthenticatedUser = event?.detail?.user || null;
    if (currentAuthenticatedUser) {
      cancelGoogleOneTap();
    }
  });
  window.addEventListener("helmer:auth-required", () => {
    currentAuthenticatedUser = null;
    pendingRegistrationInfo = null;
    cancelGoogleOneTap();
    pendingReturnPath = safeInternalPath(`${location.pathname}${location.search}${location.hash}`);
    route(`/login?returnTo=${encodeURIComponent(pendingReturnPath)}`, true);
    renderRoute();
  });
  window.addEventListener("helmer:pending-registration-required", () => {
    hasPendingRegistrationSession = true;
    pendingRegistrationInfo = null;
    cancelGoogleOneTap();
    route("/complete-registration", true);
    renderRoute();
  });
  window.addEventListener("helmer:language-change", () => {
    if (!authRoot.hidden && rerenderAuthStage) {
      rerenderAuthStage();
    } else if (AUTH_PATHS.has(location.pathname)) {
      renderRoute();
    }
  });
  if (location.pathname === "/verify-email" && new URLSearchParams(location.search).get("provider") === "google") {
    cancelGoogleOneTap();
    return renderRoute();
  }
  if (pendingRegistrationActive && !AUTH_PATHS.has(location.pathname)) {
    cancelGoogleOneTap();
    route("/complete-registration", true);
    return renderRoute();
  }
  if (AUTH_PATHS.has(location.pathname)) {
    cancelGoogleOneTap();
    try {
      if (data?.user) {
        const provider = requestedLinkProvider();
        if (provider) return finishSignIn(data.user, "login");
        if (pendingReturnPath && (pendingReturnPath === "/admin" || pendingReturnPath.startsWith("/admin/") || pendingReturnPath.startsWith("/admin?"))) {
          window.location.href = pendingReturnPath;
          return;
        }
        await completeAuthentication(data.user);
        return;
      }
    } catch {}
    renderRoute();
    return;
  }
  if (!data?.user) return enterGuestWorkspace();
  try {
    await completeAuthentication(data.user);
  } catch {
    await enterGuestWorkspace();
  }
}

export async function logout() {
  cancelGoogleOneTap();
  currentAuthenticatedUser = null;
  hasPendingRegistrationSession = false;
  pendingRegistrationInfo = null;
  try { localStorage.removeItem("helmer_bg_jobs"); } catch {}
  try {
    sessionStorage.removeItem("helmer_active_ask_chat");
    sessionStorage.removeItem("helmer_planner_visit_notif_shown");
  } catch {}
  try { window.google?.accounts?.id?.disableAutoSelect?.(); } catch {}
  window.dispatchEvent(new CustomEvent("helmer:logout"));
  await withAuthBootstrap(async () => {
    await request("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    await request("/api/auth/me").catch(() => {});
  });
  route("/login", true);
  renderRoute();
}

export { request as authRequest };
