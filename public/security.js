(function () {
  const revisions = new Map();
  let turnstileToken = null;

  const DEFAULT_GOOGLE_CLIENT_ID =
    "471975374819-mgn2g8auc7q9eko71air922aoo7h963p.apps.googleusercontent.com";

  async function reauthenticate({ microsoft = false } = {}) {
    return new Promise((resolve, reject) => {
      const modal = document.createElement("div");
      modal.className = "modal-backdrop active";
      modal.style.zIndex = "99999";
      modal.innerHTML = `
        <div class="modal-card" style="max-width:400px;margin:15vh auto;background:var(--bg-surface, #fff);padding:24px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,0.2);">
          <h3 style="margin-top:0;">Təsdiq tələb olunur</h3>
          <p style="font-size:14px;color:var(--text-secondary,#666);">Davam etmək üçün cari şifrənizi daxil edin və ya Google ilə təsdiqləyin:</p>
          <input type="password" id="helmer-reauth-pw" class="form-input" style="width:100%;margin:12px 0 12px;padding:8px 12px;box-sizing:border-box;" placeholder="Cari şifrə" autofocus />
          <div id="helmer-reauth-google" style="margin:0 0 16px;display:flex;justify-content:center;"></div>
          <button type="button" id="helmer-reauth-microsoft" class="secondary-button" hidden>Microsoft ilə təsdiqlə</button>
          <p id="helmer-reauth-status" role="status"></p>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="helmer-reauth-cancel" class="secondary-button">İmtina</button>
            <button type="button" id="helmer-reauth-submit" class="primary-button">Təsdiq et</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      const input = modal.querySelector("#helmer-reauth-pw");
      const googleSlot = modal.querySelector("#helmer-reauth-google");
      const submitBtn = modal.querySelector("#helmer-reauth-submit");
      const cancelBtn = modal.querySelector("#helmer-reauth-cancel");
      const microsoftBtn = modal.querySelector("#helmer-reauth-microsoft");
      const status = modal.querySelector("#helmer-reauth-status");
      let popup;
      let poll;
      let stopped = false;

      function cleanup() {
        stopped = true;
        window.clearTimeout(poll);
        popup?.close();
        window.removeEventListener("helmer:logout", cancel);
        window.removeEventListener("helmer:user-changed", cancel);
        window.removeEventListener("helmer:auth-required", cancel);
        modal.remove();
      }

      function cancel() {
        cleanup();
        reject(new Error("Reauthentication cancelled by user"));
      }

      window.addEventListener("helmer:logout", cancel);
      window.addEventListener("helmer:user-changed", cancel);
      window.addEventListener("helmer:auth-required", cancel);
      microsoftBtn.hidden = !microsoft;
      microsoftBtn.onclick = () => {
        const challenge = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
          .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
        popup = window.open(`/api/auth/microsoft/authorize?${new URLSearchParams({ reauth: challenge })}`, "_blank", "popup,width=520,height=680");
        if (!popup) {
          status.textContent = "Microsoft təsdiqi üçün açılan pəncərələrə icazə verin.";
          return;
        }
        microsoftBtn.disabled = true;
        status.textContent = "Microsoft pəncərəsində hesabınızı təsdiqləyin.";
        const deadline = Date.now() + 240000;
        async function checkProof() {
          try {
            const response = await fetch("/api/auth/microsoft/reauth/complete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ challenge }),
            });
            if (stopped) return;
            if (response.status === 200) {
              const { reauthToken } = await response.json();
              if (stopped) return;
              if (reauthToken) {
                cleanup();
                resolve({ reauthToken });
                return;
              }
            }
            if (response.status === 401 || response.status === 429) return cancel();
          } catch {}
          if (stopped) return;
          if (Date.now() < deadline) poll = window.setTimeout(checkProof, 3000);
          else {
            status.textContent = "Təsdiq vaxtı bitdi. Yenidən cəhd edin.";
            microsoftBtn.disabled = false;
          }
        }
        poll = window.setTimeout(checkProof, 3000);
      };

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

  const originalFetch = window.fetch;
  window.fetch = async function (input, init = {}) {
    const url = typeof input === "string" ? input : input?.url || "";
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
    return originalFetch.call(this, input, init);
  };
})();
