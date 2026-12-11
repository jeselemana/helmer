# Helmer

Helmer is an AI strategy workspace built on the project's existing Express and vanilla JavaScript stack. It turns a business brief into a structured strategy, selectively asks for clarification, supports versioned refinements, saves work to an owner-scoped MVP repository, and exports strategy content locally.

## Run locally

1. Copy `.env.example` to `.env` and add API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`).
2. Install dependencies with `npm install`.
3. Start with `npm start`.
4. Open `http://localhost:8080` in the browser.

For local development, use `npm run dev` and open `http://localhost:5050`. The launcher binds to loopback, uses the existing local `data/` records, and requires a dedicated loopback Redis instance (`HELMER_LOCAL_REDIS_URL`, default `redis://127.0.0.1:6380`). In the ignored `.env.local` file, set `HELMER_LOCAL_SESSION_SECRET` and `HELMER_LOCAL_AUTH_SECRET` to independently generated random secrets. Keep this file readable only by your user.

Google Identity Services needs `http://localhost:5050` in the OAuth client's authorized JavaScript origins. For Google authorization code flow, configure the client secret and register `http://localhost:5050/api/auth/google/callback`. Local OAuth client credentials can be set in `.env.local`. Email verification and recovery use an explicitly configured local delivery service via `HELMER_LOCAL_RESEND_API_KEY` or `HELMER_LOCAL_SMTP_HOST` and its local credentials. To use a localhost-authorized Turnstile widget for signup and guest generation, set both `HELMER_LOCAL_TURNSTILE_SITE_KEY` and `HELMER_LOCAL_TURNSTILE_SECRET_KEY`.

Authorized live model testing uses `npm run dev -- --allow-paid-api-tests`. Set `ALLOW_PAID_API_TESTS=true`, a dedicated `PAID_API_TEST_OPENAI_API_KEY`, and the approved `PAID_API_MAX_CALLS`, `PAID_API_MAX_TOKENS`, and `PAID_API_MAX_USD_MICROS` in `.env.local`. Hosted search reserves its worst-case input before dispatch. Use the approved limits for that run. Standard test commands use fixtures.

## Configuration

- `OPENAI_API_KEY` — server-side key for Ask (`gpt-6.1-terra`) and Build (`gpt-6.2-sol`). Ask supports none/low/medium/high and Build supports medium/high/xhigh. Both use the Responses API.
- Web Search authorizes the hosted OpenAI tool in Ask. Build search availability is controlled by `ENABLE_BUILD_SEARCH_GROUNDING`. Deep Research currently rejects new jobs. See the [migration and rollback notes](docs/openai-migration.md).
- Google Cloud / Gemini configuration is still used by existing structured artifact generation and retained for rollback.
- `MAX_CLARIFICATION_ROUNDS` — defaults to `2`.
- `PORT` — defaults to `8080`.
- `APP_URL` — the canonical public origin, for example `https://helmerworkspace.com`.
- `TRUSTED_ORIGINS` — optional comma-separated additional browser origins.
- `REDIS_URL` — required in production; used as the primary session, password-reset-token, rate-limit, and repository cache store.
- `SESSION_SECRET`, `AUTH_SECRET` — required in production. Missing Redis or secrets prevents startup; unavailable Redis blocks AI admission, quota reads and provider reservations.
- Guests can use standard Ask and Build models. GPT-6.2 Sol and GPT-6.2 Astra require authentication. Guest Build Auto uses GPT-6.1 Terra for routes that would use Sol.
- Guest Thinking (including automatic Medium/High routing), uploads, saved strategy access and Planner APIs require registration.
- `RESEND_API_KEY`, `EMAIL_FROM` — Resend HTTP API ilə e-poçt təsdiq kodu və şifrə bərpası göndərişi. `EMAIL_FROM` Resend-də təsdiqlənmiş domenə aid olmalıdır. SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`) alternativ olaraq dəstəklənir.
- `HELMER_LEGAL_V2_PUBLISHED_ON` — overrides the publication date of legal revision `helmer-terms-privacy-v2` in Azerbaijan (`YYYY-MM-DD`). The default is `2026-12-05`. If explicitly configured, use the same value in both production regions. Both legal pages show a pending publication date for an invalid override.
- `ADMIN_USERNAMES` — comma-separated usernames allowed to access the admin dashboard (`/admin`).

## Data and ownership

Helmer uses first-party username/email + password authentication. Passwords are hashed with Argon2id. An opaque, cryptographically random session token is stored only in the `helmer_session` HttpOnly, SameSite cookie; only its SHA-256 digest is used as the server-side session key. Product APIs require an authenticated user and saved strategies are scoped to that immutable user ID.

The MVP user repository is an atomically written, versioned `data/users.json` store. `src/repositories/auth-store-migrations.js` upgrades the persisted schema without rewriting strategy records. Existing guest-owned strategies are claimed by the new user on the first successful signup/login from that browser. For multi-instance production deploys, attach a persistent disk for `data/users.json` and `data/strategies.json`, and configure Redis for sessions. A later SQL migration can replace the repository implementation without changing the auth/API contract.

Password reset tokens are random, stored only as hashes, expire after 20 minutes, and are consumed once. Changing or resetting a password invalidates other/all active sessions respectively. State-changing browser requests are origin-checked, CORS is allowlisted, and security headers are applied globally.

## Authentication API

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `GET /api/auth/username-availability`
- `PATCH /api/auth/account`
- `POST /api/auth/change-password`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`
- `POST /api/auth/onboarding`

Google GIS uses a single-use nonce bound to the browser's guest owner or Helmer session. Google authorization-code callbacks also require state, nonce and S256 PKCE. Google accounts with an email hosted outside Google must verify that mailbox with a Helmer code before Helmer creates a new account. An email already registered in Helmer requires signing in to that account before connecting Google.

## Export status

- HTML document export: implemented locally.
- CSV spreadsheet export: implemented locally with normalized priority, action-plan, KPI, and risk rows.
- Google Docs, Google Sheets, and connected Excel: visibly marked as coming soon; no connection is faked.

## Ask capabilities (V4)

Ask and Strategy Copilot support `@Word`, `@Excel`, `@PowerPoint`, `@PDF` and `@Web`. A registry-driven selector routes requests to grounded research or validated structured specifications and deterministic native files. Cards provide authenticated downloads, structural previews, edits and immutable version history. Saved Build strategies can supply source context.

See [Ask artifacts architecture and deployment](docs/ask-artifacts-v4.md) for provider/storage configuration, API contracts, limits, permissions, extension points and verification.

## Verification

- `npm run check` — JavaScript syntax checks.
- `npm test` — auth/domain regression tests plus capability routing, real file integrity, versioning, ownership, recovery, orchestration and UI tests.
- `npm run build` — static-app syntax validation; run `npm test` separately.
