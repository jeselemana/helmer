(function () {
  // The deferred guard installs before the application modules initialize.
  // Resolve the shared translator only when a dialog or notice is needed.
  const message = key => window.helmerI18n?.t(`securityUi.${key}`, {}, document.documentElement.lang) ?? key;
  const revisions = new Map();
  let turnstileToken = null;
  let identityEpoch = 0;
  ["helmer:logout", "helmer:user-changed", "helmer:auth-required"].forEach(event => {
    window.addEventListener(event, () => { identityEpoch++; turnstileToken = null; });
  });

  const DEFAULT_GOOGLE_CLIENT_ID =
    "471975374819-mgn2g8auc7q9eko71air922aoo7h963p.apps.googleusercontent.com";

  async function reauthenticate() {
    return new Promise((resolve, reject) => {
      const modal = document.createElement("div");
      modal.className = "modal-backdrop active";
      modal.style.zIndex = "99999";
      modal.innerHTML = `
        <div class="modal-card" style="max-width:400px;margin:15vh auto;background:var(--bg-surface, #fff);padding:24px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,0.2);">
          <h3 style="margin-top:0;"></h3>
          <p style="font-size:14px;color:var(--text-secondary,#666);"></p>
          <input type="password" id="helmer-reauth-pw" class="form-input" style="width:100%;margin:12px 0 12px;padding:8px 12px;box-sizing:border-box;" autofocus />
          <div id="helmer-reauth-google" style="margin:0 0 16px;display:flex;justify-content:center;"></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="helmer-reauth-cancel" class="secondary-button"></button>
            <button type="button" id="helmer-reauth-submit" class="primary-button"></button>
          </div>
        </div>
      `;
      const input = /** @type {HTMLInputElement | null} */ (modal.querySelector("#helmer-reauth-pw"));
      const googleSlot = /** @type {HTMLElement | null} */ (modal.querySelector("#helmer-reauth-google"));
      const submitBtn = /** @type {HTMLElement | null} */ (modal.querySelector("#helmer-reauth-submit"));
      const cancelBtn = /** @type {HTMLElement | null} */ (modal.querySelector("#helmer-reauth-cancel"));

      function localize() {
        modal.querySelector("h3").textContent = message("title");
        modal.querySelector("p").textContent = message("instructions");
        input.placeholder = message("password");
        input.setAttribute("aria-label", input.placeholder);
        submitBtn.textContent = message("confirm");
        cancelBtn.textContent = message("cancel");
      }
      localize();
      window.addEventListener("helmer:language-change", localize);
      document.body.appendChild(modal);

      function cleanup() {
        window.removeEventListener("helmer:language-change", localize);
        window.removeEventListener("helmer:logout", cancel);
        window.removeEventListener("helmer:user-changed", cancel);
        window.removeEventListener("helmer:auth-required", cancel);
        modal.remove();
      }

      function cancel() {
        cleanup();
        reject(new Error(message("reauthCancelled")));
      }

      window.addEventListener("helmer:logout", cancel);
      window.addEventListener("helmer:user-changed", cancel);
      window.addEventListener("helmer:auth-required", cancel);

      if (window.google?.accounts?.id && googleSlot) {
        (async () => {
          try {
            const cfgRes = await fetch("/api/auth/config");
            const cfg = await cfgRes.json().catch(() => ({}));
            const clientId = cfg?.googleClientId || DEFAULT_GOOGLE_CLIENT_ID;
            const nonceRes = await fetch("/api/auth/google/nonce", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            const { nonce } = await nonceRes.json();
            if (!nonce || !modal.isConnected) return;
            window.google.accounts.id.initialize({
              client_id: clientId,
              nonce,
              ux_mode: "popup",
              callback: async (response) => {
                try {
                  const reauthRes = await fetch("/api/auth/reauth", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ credential: response.credential, nonce }),
                  });
                  const data = await reauthRes.json().catch(() => ({}));
                  if (reauthRes.ok && data.reauthToken) {
                    cleanup();
                    resolve({ reauthToken: data.reauthToken });
                  }
                } catch {}
              },
            });
            window.google.accounts.id.renderButton(googleSlot, {
              type: "standard",
              theme: document.documentElement.dataset.theme === "dark" ? "outline_dark" : "outline",
              size: "large",
              text: "continue_with",
              locale: window.helmerI18n?.getLanguage(),
              shape: "rectangular",
              width: 320,
            });
          } catch {}
        })();
      }

      submitBtn.onclick = () => {
        const pw = input.value;
        if (!pw) return;
        cleanup();
        resolve({ currentPassword: pw });
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter") submitBtn.click();
        if (e.key === "Escape") cancelBtn.click();
      };
      cancelBtn.onclick = cancel;
    });
  }

  function randomIdempotencyKey() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  window.helmerSecurity = {
    revisions,
    rememberChat(chat) {
      if (chat?.id) revisions.set(chat.id, chat.revision || 1);
    },
    getRevision(chatId) {
      return revisions.get(chatId) || 1;
    },
    reauthenticate,
    idempotencyKey: randomIdempotencyKey,
    setTurnstileToken(token) {
      turnstileToken = token;
    },
    getTurnstileToken() {
      return turnstileToken;
    },
  };

  // Each guest execution needs a fresh, single-use Turnstile proof.
  async function verifyGuestRequest(signal, epoch) {
    const configResponse = await originalFetch.call(window, "/api/auth/config", { signal });
    if (!configResponse.ok) throw new Error(message("unavailable"));
    const config = await configResponse.json();
    if (epoch !== identityEpoch || signal?.aborted) throw new DOMException(message("cancelled"), "AbortError");
    if (!config.turnstileSiteKey) throw new Error(message("unconfigured"));
    return new Promise((resolve, reject) => {
      const overlay = document.createElement("div");
      overlay.className = "modal-backdrop active";
      overlay.style.zIndex = "99999";
      const card = document.createElement("div");
      card.className = "modal-card";
      const label = document.createElement("p");
      const slot = document.createElement("div");
      const cancel = document.createElement("button");
      cancel.type = "button";
      const localize = () => {
        label.textContent = message("verification");
        cancel.textContent = message("cancel");
      };
      localize();
      window.addEventListener("helmer:language-change", localize);
      card.append(label, slot, cancel);
      overlay.append(card);
      let widget;
      let retry;
      let finished = false;
      const events = ["helmer:logout", "helmer:user-changed", "helmer:auth-required"];
      const cleanup = () => {
        window.removeEventListener("helmer:language-change", localize);
        clearTimeout(deadline);
        clearTimeout(retry);
        signal?.removeEventListener("abort", abort);
        events.forEach(event => window.removeEventListener(event, abort));
        if (widget !== undefined) window.turnstile?.remove(widget);
        overlay.remove();
      };
      const finish = (error, token) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (error) reject(error); else resolve(token);
      };
      const abort = () => finish(new DOMException(message("cancelled"), "AbortError"));
      const deadline = setTimeout(() => finish(new Error(message("expired"))), 120000);
      cancel.onclick = abort;
      signal?.addEventListener("abort", abort, { once: true });
      events.forEach(event => window.addEventListener(event, abort));
      if (signal?.aborted) return abort();
      document.body.append(overlay);
      const mount = () => {
        if (finished) return;
        if (!window.turnstile?.render) {
          retry = setTimeout(mount, 100);
          return;
        }
        try {
          const language = window.helmerI18n?.getLanguage();
          widget = window.turnstile.render(slot, {
            sitekey: config.turnstileSiteKey,
            action: "guest-ai",
            language: language && language !== "az" ? language : "auto",
            callback: token => finish(null, token),
            "error-callback": () => finish(new Error(message("failed"))),
            "expired-callback": () => finish(new Error(message("expired"))),
          });
        } catch { finish(new Error(message("unavailable"))); }
      };
      mount();
    });
  }

  const originalFetch = window.fetch;
  window.fetch = async function (input, init = {}) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
    const isMutation = ["POST", "PATCH", "PUT"].includes((init.method || "GET").toUpperCase());
    if (isMutation && url.includes("/api/")) {
      const headers = new Headers(init.headers || {});
      if (!headers.has("Idempotency-Key")) {
        headers.set("Idempotency-Key", randomIdempotencyKey());
      }
      if (turnstileToken && !headers.has("X-Helmer-Turnstile-Token")) {
        headers.set("X-Helmer-Turnstile-Token", turnstileToken);
      }
      init.headers = headers;
    }
    const epoch = identityEpoch;
    const response = await originalFetch.call(this, input, init);
    if (isMutation && /\/api\/(?:ask|strategy)(?:\/|$)/.test(url) && response.status === 403) {
      const failure = await response.clone().json().catch(() => ({}));
      if (failure.code === "BOT_VERIFICATION_REQUIRED" || failure.code === "BOT_VERIFICATION_FAILED") {
        const token = await verifyGuestRequest(init.signal, epoch);
        if (epoch !== identityEpoch || init.signal?.aborted) throw new DOMException(message("cancelled"), "AbortError");
        const headers = new Headers(init.headers);
        headers.set("X-Helmer-Turnstile-Token", token);
        return originalFetch.call(this, input, { ...init, headers });
      }
    }
    return response;
  };
})();
