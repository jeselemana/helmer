# Helmer

Helmer is an AI strategy workspace built on the project's existing Express and vanilla JavaScript stack. It turns a business brief into a structured strategy, selectively asks for clarification, supports versioned refinements, saves work to an owner-scoped MVP repository, and exports strategy content locally.

## Run locally

1. Copy `.env.example` to `.env` and add API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`).
2. Install the locked dependencies with Node 24 and `npm ci`.
3. Start with `npm start`.
4. Open `http://localhost:8080` in the browser.

For local development, use `npm run dev` and open `http://localhost:5050`. The launcher binds to loopback, uses the existing local `data/` records, and requires a dedicated loopback Redis instance (`HELMER_LOCAL_REDIS_URL`, default `redis://127.0.0.1:6380`). In the ignored `.env.local` file, set `HELMER_LOCAL_SESSION_SECRET` and `HELMER_LOCAL_AUTH_SECRET` to independently generated random secrets. Keep this file readable only by your user.

Google Identity Services needs `http://localhost:5050` in the OAuth client's authorized JavaScript origins. For Google authorization code flow, configure the client secret and register `http://localhost:5050/api/auth/google/callback`. Local OAuth client credentials can be set in `.env.local`. Email verification and recovery use an explicitly configured local delivery service via `HELMER_LOCAL_RESEND_API_KEY` or `HELMER_LOCAL_SMTP_HOST` and its local credentials. To use a localhost-authorized Turnstile widget for signup and guest generation, set both `HELMER_LOCAL_TURNSTILE_SITE_KEY` and `HELMER_LOCAL_TURNSTILE_SECRET_KEY`.

Authorized live model testing uses `npm run dev -- --allow-paid-api-tests`. Set `ALLOW_PAID_API_TESTS=true`, a dedicated `PAID_API_TEST_OPENAI_API_KEY`, and the approved `PAID_API_MAX_CALLS`, `PAID_API_MAX_TOKENS`, and `PAID_API_MAX_USD_MICROS` in `.env.local`. Hosted search reserves its worst-case input before dispatch. Use the approved limits for that run. Standard test commands use fixtures.

## Configuration

- `OPENAI_API_KEY` enables the Responses API. See [Ask](docs/ask-runtime.md) and [Build](docs/build-runtime.md) for the request paths. Deep Research accepts new jobs when the OpenAI client is available.
- Web Search uses the hosted tool. Build search availability is controlled by `ENABLE_BUILD_SEARCH_GROUNDING`. See the [migration notes](docs/openai-migration.md).
- Gemini 4 Neon uses Vertex AI. Ask document creation and editing, memory import and memory summaries use GPT-6.1 Terra through OpenAI Responses.
- `MAX_CLARIFICATION_ROUNDS` — defaults to `2`.
- `PORT` — defaults to `8080`.
- `APP_URL` — the canonical public origin, for example `https://helmerworkspace.com`.
- `TRUSTED_ORIGINS` — optional comma-separated additional browser origins.
- `REDIS_URL` — required in production; used as the primary session, password-reset-token, rate-limit, and repository cache store.
- `SESSION_SECRET`, `AUTH_SECRET` — required in production. Missing Redis or secrets prevents startup; unavailable Redis blocks AI admission, quota reads and provider reservations.
- Guests can use standard Ask and Build models. GPT-6.2 Sol and GPT-6.3 Astra require authentication. Guest Build Auto uses GPT-6.1 Terra for routes that would use Sol.
- Guest Thinking (including automatic Medium/High routing), uploads, saved strategy access and Planner APIs require registration.
- `RESEND_API_KEY`, `EMAIL_FROM` — Resend HTTP API ilə e-poçt təsdiq kodu və şifrə bərpası göndərişi. `EMAIL_FROM` Resend-də təsdiqlənmiş domenə aid olmalıdır. SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`) alternativ olaraq dəstəklənir.
- `HELMER_LEGAL_V2_PUBLISHED_ON` — overrides the publication date of legal revision `helmer-terms-privacy-v2` in Azerbaijan (`YYYY-MM-DD`). The default is `2026-12-05`. If explicitly configured, use the same value in both production regions. Both legal pages show a pending publication date for an invalid override.
- `ADMIN_USERNAMES` — comma-separated usernames allowed to access the admin dashboard (`/admin`).

## Data and ownership

Helmer uses first-party username/email + password authentication. Passwords are hashed with Argon2id. An opaque, cryptographically random session token is stored only in the `helmer_session` HttpOnly, SameSite cookie; only its SHA-256 digest is used as the server-side session key. Standard Ask and Build allow guests. Saved strategies and Planner require an authenticated owner.

Account migrations live in `src/repositories/auth-store-migrations.js`. Tenant repositories use owner-scoped shards and atomic writes. The storage backend and Redis serve different purposes. Consult the repository implementation before migrating any data.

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

The Build export menu provides PDF, HTML, Excel (.xls) and CSV through `public/exporters.js`.

## Ask and Deep Research

Use Web Search in Ask and open the dedicated Deep Research page for research jobs. The Archive action in Ask opens the existing Brief Archive.

## Verification

- `npm run check` — JavaScript syntax checks.
- `npm test` — auth/domain regression tests plus request routing, file integrity, ownership, recovery, orchestration and UI tests.
- `npm run build` — static-app syntax validation; run `npm test` separately.

## Five-language release policy

Helmer supports Azərbaycan dili (`az`), English (`en`), Türkçe (`tr`), neutral international Español (`es`) and Русский (`ru`). Every developer and AI coding agent must deliver every new or changed feature, component, message, notification, error, email, document, accessibility label, legal text and other user-visible copy in all five languages in the same change. Keep official product names unchanged. Hardcoded user-facing strings and reliance on fallback to hide missing translations are prohibited.

Use the existing catalogs, matching keys and interpolation variables, locale-appropriate plural rules, and locale-aware date, time and number formatting. Keep the interface language independent of the requested AI response language. Five-language verification is mandatory for the Definition of Done and release readiness. Follow the [localization checklist](docs/localization.md) and block release on gaps.
