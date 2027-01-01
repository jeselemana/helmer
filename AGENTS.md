# Helmer Security, Architecture, and Code Integrity Rules

These directives are MANDATORY and NON-NEGOTIABLE across all coding, refactoring, feature implementation, and deployment sessions in the Helmer project. Any deviation, simplification, or shortcut is strictly forbidden.

---

### Runtime and verification map

- Follow router and worker registration from `server.js`. Ask and capability research use `src/services/ai/ask-responses.js`. Shared history and verification helpers live in `ask-service.js`. Deep Research, Build and Planner have separate execution paths.
- Check `public/script.js`, `public/artifacts.js` and the catalogs under `public/locales/` together. Exercise source details, cancellation and identity changes in the active Ask workspace. Verify dynamic selectors and translated UI on mobile and desktop.
- Use Node 24, isolated loopback Redis and the network guard in `npm test`. See [test infrastructure](TEST_INFRA.md) and the [release checklist](TEST_READY.md).

### ARCHITECTURAL INVARIANTS
- **Defense-in-Depth Preservation**: When adding features, refactoring, or optimizing, strictly preserve the existing defensive pipelines, multi-replica consistency, and tenant isolation patterns in the codebase.
- **Zero Guard Truncation**: You are strictly FORBIDDEN from omitting, simplifying, or commenting out existing validation checks, locks, abort handlers, or security guards during refactoring. Every defensive check in the original code must persist.
- **No Unauthorized Dependencies**: Do not introduce new external npm packages (especially networking, HTTP, or alternate parsing libraries) without explicit confirmation. Rely strictly on verified internal utilities.

---

### 1. Mandatory Pre-Commit & Verification Gates
- **Security Diff Review**: Before every git commit, perform a full security review. Verify that no secrets, credentials, API keys, private tokens, debug routes, or bypass flags (`DEBUG=true`, bypassed guards) exist or are staged.
- **Strict Verification Gate**: Before declaring any task, feature, refactor, or commit complete, run `npm run check` and `npm test`. All tests must pass (100%). Any failure, type error, or syntax mismatch blocks completion immediately.
- **Mandatory Post-Deploy Git Commit & Push**: Every production deployment MUST be accompanied by a clean git commit and push to the remote repository (`origin/main`) after passing the security diff review and verification gates (`npm run check` and `npm test`). Never leave deployed changes uncommitted or unpushed.
- **Error Hygiene (No Leaks)**: Never expose raw database errors, stack traces, or internal error messages in API responses. Log details internally and return sanitized, generic error payloads to clients.

---

### 2. Strict Validation & Mass Assignment Prevention
- **Strict Schema Enforcement**: Every mutation route (`POST`, `PATCH`, `PUT`) MUST validate incoming JSON payloads using Zod `.strict()`. Reject unknown fields unconditionally.
- **No Direct Object Spreading**: Never spread `...req.body` or `...changes` directly over persistent data models.
- **Protected Core Fields**: Core system fields (`id`, `ownerId`, `createdAt`, `passwordHash`, `role`, `emailVerifiedAt`, `googleSub`, `googleEmail`, `emailCustomisedAt`, `pendingEmail`, `pendingEmailExpiresAt`, `authVersion`, `privacyEpoch`, `mfa`) MUST be strictly guarded at the repository layer (`FileUserRepository.update`) against external modification unless `allowSystemFields: true` is explicitly passed by trusted internal auth workflows. Whitelist updatable fields explicitly. Changing `email` automatically resets `emailVerifiedAt` to `null` (unless `allowSystemFields && preserveEmailVerification` is passed after cryptographic verification) and increments `authVersion`.

---

### 3. Multi-Tenancy, Storage, Multi-Replica Consistency & IDOR Prevention
- **Tenant Sharding**: Strategies, chats, tasks, and telemetry must be partitioned into tenant shards using deterministic SHA-256 hashes (`tenantKey(ownerId)`). Never store multi-tenant records in un-sharded, flat global arrays.
- **Strict Ownership**: Every retrieval, mutation, or deletion query MUST enforce `ownerId === req.ownerId` (or `req.user.id`). Raw resource IDs must never be queried without scoped tenant verification.
- **Input Validation**: All incoming resource IDs (`chatId`, `strategyId`, `taskId`, `jobId`) must strictly pass UUID regex validation (`/^[0-9a-f-]{36}$/i`).
- **Atomic Concurrency**: All file and cloud state updates must be synchronized through `TenantLockManager` and committed using `writeJsonAtomically`.
- **Multi-Replica Authoritative Revalidation (R2 ETag Conditional Reads)**: `FileAuthStore` (`getSession`, `write`, `mutate`) and `FileUserRepository` (`readStore`, `writeStore`, `mutateUsers`) MUST pass `{ force: true }` to `readR2JsonWithMeta` (`If-None-Match` conditional ETag revalidation) on R2 reads so `logout`, `logout-all`, password resets/changes, and `authVersion` increments take effect immediately across all Cloud Run replicas without stale cache windows.
- **Cross-Account Frontend Workspace & Async State Isolation**:
  - On `helmer:logout`, `helmer:auth-required`, and `helmer:user-changed`, `clearUserScopedWorkspaceState()` MUST increment `state.identityEpoch`, abort all in-flight `AbortController` instances (`currentAbortController`, `currentAskAbortController`, `activeResearchStreams`, `cancelBuildEstimate()`), clear `sessionStorage` (`helmer_active_ask_chat`, `helmer_planner_visit_notif_shown`), clear `window.helmerSecurity.revisions`, and wipe all Build, Ask, and Planner in-memory/DOM state.
  - Every async loader, SSE stream, polling loop, and mutation in `public/script.js` (including `requestRefinement`, `saveStrategy`, `ensureStrategyAskContext`, `startAssessment`, `startGeneration`, `autoSaveBackgroundJob`, `resumeBackgroundJobs`, `submitAskMessage`, `regenerateAskMessageWithThinking`, `connectToResearchJobStream`, `pollResearchJob`, Planner & Strategy Archive mutations) MUST capture `(epoch, expectedUserId)` before `await` and verify `!isIdentityStale(epoch, expectedUserId)` before mutating `state` or rendering to the DOM.

---

### 4. AI Execution & Concurrency Control (All Generation Routes)
- **Universal Scope**: Mandatory for `/api/ask`, `/api/strategy`, and any future generation or streaming endpoints.
- **Per-Tenant Execution Limits**: With Redis admission available, authenticated foreground `POST /api/ask` requests may run in parallel across separate chats. Limit submissions to 15 per owner and 60 per IP in a rolling minute, returning 429 `RATE_LIMITED` with `Retry-After`. Keep one writer per existing chat. Authenticated Build and Deep Research enforce isolated per-lane concurrency across both foreground and background execution (`:build` and `:research` atomic Redis leases): at most **1 active Build** (`429 BUILD_ALREADY_RUNNING`) and at most **1 active Deep Research** (`429 EXECUTION_BUSY`, `limitReason: RESEARCH_ALREADY_RUNNING`) per user, while **1 Build and 1 Deep Research may run in parallel** without disturbing each other. Guests and other exclusive AI routes retain exclusive owner admission (`429 EXECUTION_BUSY`); an exclusive execution cannot overlap with active Ask work. Rejecting, failing, or cancelling one active task must never disturb or release the lease/reservation of another active task. Keep the execution guard, background-job check, and atomic Redis leases across replicas.
- **Background Execution Quota (Build & Deep Research)**: Enforce a shared rolling 60-minute limit of **8 background tasks** across Build and Deep Research via atomic Redis reservations (`backgroundExecutionLimiter`, fail-closed `503 EXECUTION_UNAVAILABLE` when Redis is unavailable). This 8/hour limit applies **strictly to background execution** (`POST /api/strategy/background`, `POST /api/ask/research/jobs/:jobId/background`, and passive disconnect/unattached promotion); Ask mode is unaffected. When the 8/hour background quota is exhausted, Build brief preparation (`/estimate`, `/assess`), foreground Build, and foreground Deep Research remain available and consume 0 background quota, while background promotion is rejected (`429 BACKGROUND_TASK_LIMIT_REACHED` with `nextAvailableAt` and `Retry-After`) without stopping the active foreground task. Quota is reserved only upon entering background execution: completed promoted tasks and user-initiated Stops on promoted tasks commit 1 slot, whereas failed, timed-out, interrupted, rejected, retried, idempotent-replay, or foreground-only tasks never consume background quota. Passive disconnects or unattached research requests cannot bypass the 8/hour limit (they promote if quota allows, or abort/cancel without quota charge if blocked). Keep `GET /api/background-limits/status` authenticated and fail-closed on Redis outage. **Locked Product Policy (Owner Approval Required):** Sharing a single background execution quota across Build and Deep Research, the maximum cap of **8 background tasks**, and the **60-minute rolling window** are intentional product decisions. Do NOT split Build and Deep Research background quotas, do NOT increase or decrease the 8-task cap, and do NOT change the 60-minute rolling window in future changes without explicit approval from the project owner. Only technical bypasses of this quota may be remediated.
- **Platform-Wide Capacity & Heartbeats**: Enforce global concurrent execution limits and Redis provider slots via atomic Lua scripts and heartbeat lease renewals.
- **Idempotency & Fingerprinting**: All mutating generation endpoints require an `Idempotency-Key` header (`^[A-Za-z0-9_-]{16,100}$`). In Build mode, always compute canonical payload fingerprints (`computePayloadFingerprint`) and reject parameter mismatches with 409 `IDEMPOTENCY_CONFLICT`.
- **Budget Tracking**: Every AI model call must be reserved through `AiPolicy.reserveProvider()` to enforce daily per-user (`AI_USER_DAILY_USD`) and platform (`AI_PLATFORM_DAILY_USD`) micro-dollar spend ceilings.
- **Cancellation**: SSE streaming and generation promises must always wire up `AbortController` to client disconnection events (`req.on("close")`) to immediately release model slots and leases.
- **Privacy Mode (Model Improvement)**: When `user.settings.modelImprovement === false`, interaction logging and telemetry MUST completely redact prompts and outputs (`[Zəruri əməliyyat qeydi - Məzmun ötürülmür]`), set `onlyNecessaryData: true`, and purge training candidates.

---

### 5. Artifact Generation & Tool Execution (Word, Excel, PPTX, PDF)
- **Worker Thread Sandbox**: Document compilation (`renderWord`, `renderExcel`, `renderPowerPoint`, `renderPDF`) must NEVER run on the main Node.js event loop. It must strictly run inside isolated `worker_threads` with strict resource limits (max 256MB memory, <=30s timeout).
- **Zero Arbitrary Code / Zero Shell**: Never introduce `child_process`, `eval()`, `exec`, or dynamic script execution. Artifacts are pure typed data structures built from validated Zod specifications (`spec`).
- **Buffer Pre-Flight Inspection**: Rendered file buffers must pass `validateRenderedFile()` before returning to clients or saving to R2:
  - Block XML External Entities (`<!DOCTYPE`, `<!ENTITY`).
  - Block VBA macros, active scripts, and embedded binary packages.
  - Enforce that external relationship targets strictly use `https://`.
- **Deterministic Storage Keys**: Cloud storage keys must strictly validate against `artifactKey` regex (`/^artifacts\/[a-f0-9]{64}\/[a-f0-9-]{36}\/.../`). Never pass unvalidated file paths to S3/R2 commands.

---

### 6. Research Boundaries, Grounding & Source Details (Zero SSRF)
- **No Arbitrary Fetch / Scraping**: The server must NEVER perform direct HTTP requests (`fetch`, `axios`) to arbitrary user-supplied URLs.
- **Grounding Exclusivity**: New Ask and OpenAI Build generations must conduct real-time web research only with the OpenAI Responses API hosted `web_search` tool. Authenticated `gemini-4-neon` Build generation on Vertex AI is permitted to use native Google Search only when `ENABLE_BUILD_SEARCH_GROUNDING` and the request `webSearch` flag permit it, and NEVER during brief assessment (`/assess`). Standalone Ask `gemini-helium` generation on Vertex AI is permitted to use native Google Search grounding under the same Ask web-search controls, grounding data isolation, and 2-year retention rules. The server grants access per request. Existing Deep Research jobs may finish under the previous deployment revision, and historical Google Search records remain readable.
- **Source Filtering & Sanitization**:
  - Filter all search results against `LOW_QUALITY_DOMAINS` and prioritize `HIGH_SIGNAL_DOMAINS`.
  - All web source URLs must be strictly sanitized (`https?://` only) to protect against malicious URL schemes (`javascript:`, `data:`).
  - Source titles and domains must be safely rendered without raw `innerHTML`. Follow the Ask source display rule in Section 8.
- **Grounding Data Isolation & 2-Year Retention**:
  - Responses grounded with Google Search must NEVER be forwarded to learning loops, telemetry, cross-chat personalization, or Build/Strategy/Artifact generation (`isRestricted = true`). Telemetry and learning loop entries for grounded queries must redact interaction content (`onlyNecessaryData: true`). In Ask mode, synthesized assistant reply text may remain in the active conversation's chat context (without raw grounding metadata/sources) for multi-turn continuity.
  - The same content redaction and isolation apply to OpenAI-grounded responses. Within the same Ask conversation, verified OpenAI citation data and minimal tool provenance may accompany synthesized text. Never forward historical Google grounding metadata to OpenAI.
  - **Split View Exception (Same-Owner Linked Context)**: Strictly within an authenticated user's active Split View workspace, synthesized Google-grounded Build content (including `gemini-4-neon` outputs) may be passed as untrusted reference context to that same user's linked OpenAI Ask session, provided raw grounding metadata, `searchEntryPoint`, and relay links remain stripped, `isRestricted = true` and `onlyNecessaryData = true` are enforced on the linked Ask turn (preventing learning loop and telemetry content storage), 2-year retention (`MAX_GROUNDED_CHAT_RETENTION_MS`) is preserved, and cross-account isolation is intact. This exception MUST NOT be extended to standalone Ask, other execution paths, learning loops, telemetry, cross-chat personalization, or downstream Build/Artifact generation.
  - Grounded assistant turns stored in user chat history have a strict maximum retention of 2 years (`MAX_GROUNDED_CHAT_RETENTION_MS`). Stored records older than 2 years must be pruned during store sanitization and tenant maintenance.

---

### 7. Authentication, Google OIDC/PKCE, Admin RBAC & MFA
- **Password Security**: Use Argon2id (OWASP: 19MB RAM, t=2, p=1). Always use `DUMMY_PASSWORD_HASH` on non-existent accounts to eliminate timing side-channels.
- **Token Storage Hygiene**: Plaintext session tokens, reset tokens, and verification codes must NEVER be stored. Always hash them with SHA-256 (`hashOpaqueToken`) before saving or querying.
- **Cookie Security**: Auth and guest cookies must use `HttpOnly`, `SameSite=Lax`, and `Secure` (mandatory in production).
- **Google OAuth 2.0 / OIDC & Account Linking**:
  - Support both Google Identity Services (GIS) ID token verification (`POST /api/auth/google` with single-use `nonce` bound to session/guest owner) and OAuth 2.0 Authorization Code Flow with PKCE (`S256`, `GET/POST /api/auth/google/authorize` and `/api/auth/google/callback` with `HttpOnly` state-binding cookie and open-redirect sanitization via `sanitizeReturnTo`).
  - Verify ID tokens strictly for `iss` (`accounts.google.com` / `https://accounts.google.com`), `aud` (`GOOGLE_CLIENT_ID`), `exp`, `email_verified === true`, and cryptographic `nonce`.
  - Identify Google users primarily by immutable `googleSub` (`findByGoogleSub`) and enforce `googleSub` uniqueness at the repository layer (`create` and `update`).
  - Prohibit unauthenticated email-based automatic account merging (`409 GOOGLE_ACCOUNT_LINK_REQUIRED`); linking a Google identity to an existing account requires an authenticated session of the verified email owner.
  - Track `googleEmail` alongside `emailCustomisedAt` so in-app verified email changes (`PATCH /api/auth/profile` + `POST /api/auth/email-verification/confirm`) are preserved across subsequent Google logins, while Google-side email changes update uncustomised profiles.
- **Session Versioning (`authVersion`)**: Every session stores the user's `authVersion` at creation/rotation. Any password change, email change, or `logout-all` increments `user.authVersion` and revokes sessions; `attachAuthContext` rejects any session whose `session.authVersion !== user.authVersion`.
- **Admin Access & MFA**:
  - Admin API routes (`/admin/api/...`) strictly require both `requireAuth` and `requireAdmin`.
  - TOTP secrets must be encrypted at rest with AES-256-GCM using `userId` as Additional Authenticated Data (AAD).
  - Verify OTP codes with replay attack protection (`afterTimeStep`).
  - Enforce maximum 5-minute MFA session validity for sensitive/export routes, 15-minute for read routes.

---

### 8. Ask Mode Web Search Grounding & Source Details (Frontend XSS & Sanitization)
- **Grounding Source Details**: In standalone Ask conversations, show the web source list only in the response's source details. Never append a standalone Sources section under an Ask answer, whether streamed or loaded from chat history.
- **Strict URL Sanitization**: All web source URLs must be strictly sanitized (`https?://` only) to protect against malicious URL schemes (`javascript:`, `data:`).
- **Safe Rendering**: Web source titles and domains must be safely rendered without raw `innerHTML`.
- **Zero Raw HTML Injection**: Never render dynamic user data, database records, or AI outputs via raw `innerHTML`.
- **Safe DOM Construction**: Always sanitize with `escapeHtml(...)` or build nodes safely using `element(...)` / `textContent`.
- **URL Scheme Filtering**: Reject or sanitize unsafe URL schemes (`javascript:`, `data:`, `vbscript:`) on dynamic links and media embeds.

---

### 9. Sessions, Rate Limiting & Production Secrets
- **Guest Sessions**: Guest sessions must be HMAC-signed (`signGuestId`). Any unsigned or forged guest cookie must be rejected and re-issued.
- **Production Secrets Zero-Fallback**: When `NODE_ENV === "production"`, missing `SESSION_SECRET`, `AUTH_SECRET` (or `REDIS_URL` when `REQUIRE_REDIS === "true"`) must immediately throw a fatal error on startup (`validateSecurityConfig`). Never silently fall back to default development keys.
- **IP Rate Limiting**: Identify rate limits strictly via trusted reverse-proxy IP headers (`req.ip || req.socket.remoteAddress`), never through spoofable raw client headers alone. Enforce strict limits on auth, password resets, and AI generation endpoints.

---

### 10. UI Card & Teaser Permanent Dismissal (Zero Clutter Policy)
- **Permanent Dismissal with X / Close**: When a user clicks 'X' (close), 'Dismiss', 'Keç', or 'Bir daha göstərmə' on any informational card, starter guide, feature tip, or announcement toast, the dismissal MUST be stored permanently in persistent client storage (`localStorage`).
- **Zero Temporary Memory / No Session Clutter**: Never use `sessionStorage` or transient in-memory flags for dismissible UI cards or promotional teasers that cause them to reappear upon reload, opening a new tab, or starting a new session.
- **Cross-Mode Cleanliness**: Dismissing starter or guide cards must permanently dismiss all related starter guide cards across all modes (Ask and Build) so the interface remains clean and the user is never repeatedly interrupted.
- **Interaction & Action Dismissal**: When the user acts on an informational card (e.g., clicking 'Try it' / 'Yoxla' or navigating to the featured destination), the card must be marked permanently dismissed so future visits to that page remain decluttered.

---

### 11. Guest Access & Model Authentication
- **Guest Identification**: A request without an authenticated `req.user` is a guest request.
- **Standard Models**: Guests can use standard Ask and Build models without a fixed daily message or brief count. Keep owner/IP rate limits, Turnstile, provider budgets, execution limits, and guest storage and retention protections.
- **Premium Models**: Direct GPT-6.2 Sol and GPT-6.3 Astra selections require authentication. Enforce this in the model picker and on the server before execution. Keep Astra feature flags, admission, rolling limits, and fallback rules.
- **Auto Routing**: Enforce model eligibility on the final route, including default and fallback routes. Guest Ask defaults to GPT-6.1 Terra. Guest Build uses GPT-6.1 Terra when the OpenAI route would otherwise use Sol or Astra. Auto routing must never admit Astra independently of its explicit admission flow.
- **Guest UI**: Omit fixed daily quota counters, exhaustion prompts, and quota-based signup notices.

---

### 12. Guest Functional Restriction Rules (Qeydiyyatsız İstifadəçi üçün Giriş və Funksional Məhdudiyyət Qaydaları)
When `!req.user` (anonymous guest session), the user is strictly treated as Unregistered (Guest). When any of the following 4 features are requested or attempted, execution MUST be blocked immediately with zero exceptions, returning strictly and exclusively the designated registration requirement notice:
1. **Ask "Thinking" (Düşünmə / Dərin Təhlil)**:
   - Notice: `"Ask rejimində 'Thinking' funksiyasından istifadə etmək üçün qeydiyyatdan keçməlisiniz. Hesab yaradaraq dərin strateji təhlilləri aktivləşdirin."`
2. **File Upload & Analysis ("Attach file")**:
   - Notice: `"Fayl yükləmək və sənədlərinizi analiz etmək üçün qeydiyyatdan keçməlisiniz."`
3. **Saved Strategies ("My Strategies" & "Discuss a saved strategy")**:
   - Notice: `"Saxlanılmış strategiyalarınıza daxil olmaq və onlar üzərində işləmək üçün qeydiyyatdan keçməlisiniz."`
4. **Planner Tasks ("Planner Tasks")**:
   - Notice: `"'Planner Tasks' bölməsindən istifadə etmək və tapşırıqlarınızı idarə etmək üçün qeydiyyatdan keçməlisiniz."`
- **Zero Additional Fluff**: In all 4 cases, never provide additional explanations, workarounds, or alternative advice. Return exclusively the exact specified notice and direct the user to sign up.

---

### 13. API Cost Control Policy

1. Standard development, debugging, unit, integration, regression, browser and end-to-end tests MUST use zero real paid API calls.
2. Use mocks, fixtures, stubs or previously recorded provider responses for standard tests.
3. Real test calls to OpenAI, Google Vertex AI or any other paid provider require the project owner's explicit prior approval for that run.
4. Before requesting approval, state the purpose and necessity, model and reasoning effort, maximum calls and token usage, estimated cost and stop conditions.
5. Never exceed the approved call, token or cost budgets. Count parallel calls, fallbacks and retries against the same limits.
6. Never start benchmarks, routing or holdout evaluations, load tests or bulk model comparisons automatically.
7. Never automatically retry a failed paid test without additional approval.
8. Approval of a previous test does not authorize future tests.
9. Never use production API keys in development or benchmarks. Use explicitly designated test credentials.
10. Available API credit is not permission to spend it.
11. When real provider validation is necessary, explain why and wait for approval. Report mocked and live validation accurately.
12. The default workflow is mock-first, cost-aware and based on explicit approval. The standard verification gates in Section 1 use offline fixtures.

---

### 14. Background Build Completion Emails

- Only a server-promoted, successfully archived Build may trigger a completion email. Preserve the user's archive preference. Exclude foreground, unsaved, manual, failed, interrupted and cancelled work, Deep Research and guest requests.
- Store `buildCompletionEmails` in the authenticated account's strict settings schema, defaulting to enabled. Before every send, revalidate the active owner, verified account email, current preference, language and matching generated Archive record using authoritative reads. Preserve all execution revocation checks.
- Use the tenant-scoped Build durable store for recovery and persistent deduplication. Keep provider calls outside generation, use a stable per-owner/job provider key and bounded exponential retries, and suppress ambiguous SMTP replays. Mail failures must never affect Build status or quota.
- Render only a safe task name and localized copy in HTML and plain text. Never include briefs, generated content, attachments or access credentials. Use the configured application origin and the authenticated, owner-scoped Archive route. Never accept recipients from clients or log email content or addresses.
- Use mock transports and isolated storage for tests. Never send real test emails to users.
- Build Execution Summary uses only server-observed execution and successful Archive completion timestamps, never enqueue, retry or delivery time. Render the localized picker labels, mask automatic model and reasoning choices as Auto, and never expose provider IDs, prompts, usage or costs. Use a known account timezone or explicit UTC and mark missing values unavailable. Preserve the full-width 50px pill CTA, plain text alternative and authenticated result link.

### 15. Protected Cloud Run Configuration, Deployment Conditions & Cost Guardrails (OWNER APPROVAL REQUIRED)

This section is a protected, mandatory condition. It exists because instance-based billing and an always-on instance caused a large, avoidable bill in December 2026.

#### 15.1 Stop-and-confirm rule

- **Never change the configuration below without the project owner's explicit prior approval.** This covers live Google Cloud resources, deployment scripts, Dockerfile, environment variables and application code that depends on them.
- **Stop before acting and ask for clarification** whenever a task would violate this section, or could create new or higher infrastructure or provider cost, even if the effect is only possible or uncertain. Do not infer approval from the wording of a task, from autonomous or autopilot mode, from a general "deploy" or "fix" request, or from an earlier approval.
- The request for approval must state the exact change, why it is needed, the expected monthly cost effect with assumptions, the reliability trade-off and the rollback. Wait for an explicit answer. Approval covers only the change described.
- If the live configuration differs from this section, report the drift and ask. Do not silently correct or preserve it.
- Read-only inspection needs no approval.

#### 15.2 Required Cloud Run configuration

Service `marketify-ai`, regions `us-central1` and `europe-west3`:

| Setting | Required value |
|---|---|
| Billing | Request-based (`--cpu-throttling`). Never `--no-cpu-throttling`. |
| Minimum instances | `0` at both service and revision level. No manual scaling. |
| Maximum instances | `10` per revision; service-level limit `20` |
| Resources | `2` vCPU, `2Gi` memory, startup CPU boost, no GPU or sidecars |
| Concurrency / timeout | `30` / `3600s` |
| Traffic | 100% to the latest ready revision, no tagged revisions |
| Probes | Startup `/api/health`, readiness `/ready`, liveness `/live` |
| Background execution | `CLOUD_TASKS_ENABLED=true`; queue and `INTERNAL_TASK_BASE_URL` in the service's own region |
| Task queue `helmer-background-tasks` | `RUNNING`, `maxAttempts` at least `4`, backoff 30–180s |
| AI budget | `AI_PLATFORM_DAILY_USD=20`, `AI_USER_DAILY_USD=5` |

Do not roll back to a revision with different billing or minimum-instance settings; `us-central1` revisions `00082`–`00087` keep one instance always running.

#### 15.3 Deployment conditions

- Deploy only with the owner's approval for that deployment, using `scripts/deploy-cloudrun.sh` from an up-to-date `origin/main`, after the gates in Section 1.
- Never bypass, weaken or remove the script's Cloud Tasks and queue preflight checks. Do not deploy through another path, such as a Cloud Build trigger or a manual `gcloud` command, that skips them.
- Do not override the script's capacity, billing or budget defaults through environment variables without approval.
- After deployment, verify both regions against the table above, check `/live` and `/ready`, and report any difference.

#### 15.4 Demand-driven execution

- Background work must start only from user activity and run inside a request, normally a Cloud Tasks request. Do not add work that depends on CPU outside requests, such as timers or detached promises, as its only execution path.
- Do not add always-on workers, Cloud Scheduler jobs, uptime or keep-alive pings, or polling that wakes idle instances without approval.

#### 15.5 Changes that always require confirmation

Includes, but is not limited to: new or larger Google Cloud services and resources (load balancers, VPC connectors, Cloud Run Jobs, databases, regions); changes to scaling, CPU, memory, timeouts, queue rates or retries; new or more frequent scheduled, polling or retry behaviour; higher AI budgets, quotas or model tiers; more verbose or longer-retained logging; and changes to artifact or storage retention.

#### 15.6 Protected commits (never revert without owner approval)

These commits keep production demand-driven, affordable and safe for user tasks:

| Commit | What it protects | Effect of reverting |
|---|---|---|
| `5f20c28` | Agent, Research and Build background work runs in Cloud Tasks | Work depends on CPU outside requests and is lost under request-based billing |
| `aaf5553` | Lease handoff from the API request to Research and Build workers | Workers find the lease busy and tasks stall or fail |
| `efe142a` | Signed-in Ask background work runs in Cloud Tasks | Replies can be lost after the user leaves |
| `af77733` | Merge that brought the Cloud Tasks workers into `main` | Removes the whole worker architecture |
| `10ffd09` | No repeated legacy migrations or full R2 bucket scans on cold start | Slower, costlier cold starts with scale-to-zero |
| `df330ae` | Request-based billing as the deploy default | Redeploys restore instance-based billing and idle charges |
| `2bb32e9` | Refinement durability, dropped-job recovery, Research record safety, demand-driven maintenance, deploy preflight and AI budget | Task loss, stuck jobs, unguarded deploys and higher spend ceilings |

- Do not `git revert`, reset, drop, squash away or force-push over these commits, and do not undo their protected behaviour by hand, including while resolving merge conflicts.
- A request to roll back, restore an earlier version or bisect into production that would remove any of them must stop for confirmation under 15.1.
- Forward changes to the same code must preserve the protected behaviour and its tests.

## Five-language release policy

Helmer supports Azərbaycan dili (`az`), English (`en`), Türkçe (`tr`), neutral international Español (`es`) and Русский (`ru`). Every developer and AI coding agent must deliver every new or changed feature, component, message, notification, error, email, document, accessibility label, legal text and other user-visible copy in all five languages in the same change. Keep official product names unchanged. Hardcoded user-facing strings and reliance on fallback to hide missing translations are prohibited.

Use the existing catalogs, matching keys and interpolation variables, locale-appropriate plural rules, and locale-aware date, time and number formatting. Keep the interface language independent of the requested AI response language. Five-language verification is mandatory for the Definition of Done and release readiness. Follow the [localization checklist](docs/localization.md) and block release on gaps.
