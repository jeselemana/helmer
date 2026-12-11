# Helmer — Google Cloud Infrastructure Optimization & Full Autonomous Execution Progress

> **Canonical Engineering Progress Document (Section 20)**
> Updated: 2026-12-11
> Current Phase: **Phase 6 — Released to Production (`us-central1` + `europe-west3`), Verified & Pushed to `origin/main`**

---

## 1. Current Phase & Execution Status

| Phase | Scope | Status |
|---|---|---|
| **Phase 1 — Discovery** | Repo audit, baseline verification, Cloud Run read-only audit, Complete Background Task Inventory, root-cause analysis, config matrix, minimal sufficient architecture proposal | **COMPLETED** |
| **Phase 2 — Local Implementation** | Fix Redis pub/sub crash, leader locks, non-blocking SCAN, Ask autonomous background execution + replay/reconnect, Build config reassessment + durable restoration, Deep Research/Split View/SIGTERM hardening | **COMPLETED — Local Verified (1110/1110 pass)** |
| **Phase 3 — Cloud Run Configuration** | Updated `Dockerfile`, `.dockerignore`, `.gcloudignore`, `scripts/deploy-cloudrun.sh`, `scripts/set-cloudrun-env.sh`; migrated all plaintext secrets to Secret Manager | **COMPLETED — Applied to Production** |
| **Phase 4 — Staging Verification** | Deployed private `marketify-ai-staging` (`--no-cpu-throttling`, `2 vCPU / 2Gi`) against real Upstash Redis & R2; verified live probes, Ask disconnect/replay, Ask Stop, and Build Auto (`~$0.026` total spend vs `$5.00` cap), then deleted staging | **COMPLETED — Live Cloud Run Verified** |
| **Phase 5 — Final Security Audit** | Ran `npm audit fix --omit=dev` (`0` critical), migrated all 9 secrets to Secret Manager (`helmer-runtime`), cleared all public legacy tagged revisions in both regions, unified `europe-west3` env parity & removed `GEMINI_API_KEY`/`CLERK_*`/`MICROSOFT_*` | **COMPLETED — Remediated & Retested** |
| **Phase 6 — Release Readiness** | Deployed immutable image `autonomous-1797001233` (`sha256:9cca6901...`) to `us-central1` (`marketify-ai-00069-tg7`, `min=1`) and `europe-west3` (`marketify-ai-00168-qv5`, `min=0`); verified cross-region probes, cookie parity, logs, and clean git push | **COMPLETED — PRODUCTION GO** |

---

## 2. Verified Baseline

- **Git Branch / HEAD**: `main` at `b8160e0` (*Redesign the adaptive profile menu*), plus preserved uncommitted local changes (Microsoft OIDC removal, Google pending registration gate & One Tap, Helmer 5.1 Build stability hardening with temporary `BUILD_BACKGROUND_EXECUTION_ENABLED = false`, `remotion-video/` & `remotion-video-neon/`).
- **AWS Migration Files**: **None exist** (`@aws-sdk/client-s3` is used solely for Cloudflare R2 S3-compatible storage in `src/http/r2-storage.js`).
- **Local Runtime Verified**:
  - Node.js **v24.24.0** (`/Users/jesurelemana/Library/Application Support/Codex/artifact-sessions/runtime-generations/generation-pO9ERE/runtime/bin/node`)
  - Redis **8.12.0** (`/Users/jesurelemana/.local/bin/redis-server`, isolated ephemeral test instance on `127.0.0.1:16399`; existing local dev Redis on `127.0.0.1:6380` untouched)
  - `npm run check`: **PASS** (`Syntax OK: 264 JavaScript modules.` + `check-artifacts.js` OK)
  - `HELMER_ASTRA_TEST_REDIS_PORT=16399 npm test`: **PASS — 1098/1098 passed, 0 failed, 0 skipped, 0 todo**

---

## 3. Confirmed Root Causes

1. **LIVE PRODUCTION CONTAINER CRASH (`src/services/ai/distributed-research.js:25`)**:
   - Production `europe-west3` logs showed `Error: read ECONNRESET` on `TLSSocket` inside `@redis/client` followed by `Emitted 'error' event on Class instance` and `Container called exit(1)`.
   - `initDistributedSignals()` calls `this.redis.duplicate()` without attaching `sub.on('error', ...)`. When Upstash closes an idle TLS pub/sub connection, Node throws an unhandled `'error'` event and kills the entire container, terminating every active Ask, Build, and Research run in that instance.
2. **Ask Native Background Execution Explicitly Disabled (`src/http/ask-handler.js:835`)**:
   - `transport.enableBackgroundCompletion()`, `req.detachAskExecutionGuard()`, and `req.securityContext.enableAskBackgroundCompletion()` are wrapped in `if (!nativeResponses)`. Since `server.js:1180` passes `nativeResponses: true`, any passive client disconnect (refresh, tab close, chat/mode switch, mobile suspend, network loss) immediately aborts the OpenAI stream.
   - Additionally, `ask-run-manager.js` did not persist partial streamed chunks, live event replay (`GET /api/ask/runs/:runId/stream`), or terminal `failed`/`interrupted` states (`finish()` deleted active keys unconditionally), and `public/script.js` aborted active Ask controllers on navigation/chat switches.
3. **Cloud Run CPU Throttling & PID 1 Signal Handling (`us-central1` & `europe-west3`)**:
   - Both production services run with `run.googleapis.com/cpu-throttling: "true"` (request-based billing) and `minScale: 0`. Once an HTTP response ends or drops, Cloud Run throttles/freezes container CPU outside active HTTP requests, starving detached background promises, SSE listeners, and Redis lease heartbeats.
   - `Dockerfile:41` uses `CMD ["npm", "start"]`, making `npm` PID 1 instead of `node server.js`, slowing startup and breaking clean `SIGTERM` propagation inside Cloud Run's strict **10-second** grace window before `SIGKILL`.
   - `1 vCPU / 1Gi / concurrency 80` lacks headroom for concurrent SSE streams + 256MB artifact `worker_threads` + base64 file uploads.
4. **Severe Cross-Region Drift & Public Legacy Revision Exposure (`us-central1` vs `europe-west3`)**:
   - `us-central1` is on `marketify-ai-profile-b8160e0` (HTTP `/api/health` startup/readiness probes, `ENABLE_BUILD_ADAPTIVE_ROUTING=true`, `HELMER_SPLIT_VIEW=true`, `ADMIN_USER_IDS`, `ADMIN_USERNAMES`, `ALLOWED_ORIGINS`, `TRUSTED_ORIGINS`), while `europe-west3` is stale on `marketify-ai-00170-zen` (`50569c4`), uses TCP startup probe only (no readiness probe), lacks those flags/allowlists, and still sets legacy `GEMINI_API_KEY`.
   - `us-central1` exposes **10 legacy tagged revisions** publicly (`allUsers`) running outdated code against shared production Redis/R2.
   - Many sensitive env vars (`OPENAI_API_KEY`, `R2_*`, `TURNSTILE_SECRET_KEY`, etc.) are plain env vars instead of Secret Manager; `SESSION_SECRET` and `AUTH_SECRET` currently point to the same secret value across both regions.
5. **Redis Connection Amplification & Un-Elected Multi-Replica Background Storms**:
   - `distributed-research.js:260` (up to 64) and `split-view.js:558` (up to 128) allocate a dedicated `redis.duplicate()` TCP connection per SSE viewer instead of multiplexing over a single shared subscriber hub per replica.
   - `server.js:393` (hourly maintenance), `cleanup-queue.js:9` (60s loop), `gemini-file-cache.js:46` (10m R2 `ListObjectsV2` sweep), and `distributed-research.js:19` (60s orphan sweep) run on every replica simultaneously with no distributed leader lock, while `pruneInactiveGroundedData` invokes blocking `redis.keys()`.
6. **Build Execution Configuration & Background Restoration Gaps**:
   - `build-orchestrator.js:1565` (OpenAI Responses stream) enforces only total `stageTimeoutMs`, lacking a first-event timeout and stream inactivity/idle timeout.
   - `strategy-router.js:1571` caps cross-replica lock contention polling at `60000ms` (shorter than long Sol/Astra builds), lacks durable pre-dispatch vs post-dispatch intent checkpoints across Redis/R2, aborts even `committingBuilds` on `SIGTERM`, and has `BUILD_BACKGROUND_EXECUTION_ENABLED = false`.
7. **Other Workload Gaps**:
   - `capability-router.js` workflows are not registered with `askRunManager` (not cancellable via `/api/ask/cancel`, abort on passive disconnect).
   - `email-service.js` Resend `fetch()` lacks an `AbortSignal.timeout` and nodemailer lacks explicit socket timeouts.
   - `public/script.js` `pollResearchJob` stops at 3m (`60 × 3s`) vs 10m server job lifetime.
   - `server.js:1332` runs a legacy Render 10-minute self-ping against `APP_URL`.

---

## 4. Cloud Run Production Configuration Audit Matrix (Before vs Recommended)

| Parameter | `us-central1` Current | `europe-west3` Current | Problem | Recommended Value | Technical Justification |
|---|---|---|---|---|---|
| Service Revision | `marketify-ai-profile-b8160e0` | `marketify-ai-00170-zen` (`50569c4`) | Cross-region code/behavior drift | Identical latest release tag | Single artifact hash deployed atomically to both regions |
| CPU Allocation / Billing | `cpu-throttling: "true"` (request-based) | `cpu-throttling: "true"` (request-based) | Freezes/starves CPU outside HTTP requests & during 10s shutdown | `--no-cpu-throttling` (instance-based) | Detached Ask/Build/Research & Redis heartbeats need continuous unthrottled CPU |
| Minimum Instances | `0` (unset) | `0` (unset) | Cold starts + zero idle workers for cleanup/orphan recovery | `us-central1: 1`, `europe-west3: 0` (or `1` if EU SLA requires warm) | Cuts primary cold starts and keeps leader maintenance warm without pretending process survival |
| Maximum Instances | `10` | `10` | Appropriate ceiling with current concurrency | `10` per region | Caps Redis connection / spend fan-out |
| CPU / Memory | `1 vCPU / 1Gi` | `1 vCPU / 1Gi` | Tight RAM for Node heap + 256MB worker_threads + 25MB uploads | `2 vCPU / 2Gi` | Prevents OOM Kills under concurrent SSE + PDF/DOCX/PPTX compilation |
| Concurrency | `80` | `80` | 80 concurrent requests/SSEs on 1Gi causes heap/worker queuing | `30` | Balanced for long-lived SSE + CPU-bound validation/renderers |
| Request Timeout | `3600s` | `3600s` | Matches long SSE / Deep Research streams | `3600s` | Adequate for Build (`<=7.5m`) & Deep Research (`10m`) |
| Startup CPU Boost | `true` | `true` | Good | `true` | Speeds cold boot & initial R2 sync |
| Startup Probe | HTTP `/api/health` (24×10s, t=1s) | TCP port `8080` (1×240s) | EU doesn't check HTTP readiness; US 1s timeout too tight under load | HTTP `/api/health` (`initialDelay=5s, period=10s, timeout=5s, failure=6`) | Ensures Redis + storage initialized before routing traffic |
| Readiness Probe | HTTP `/api/health` | **None** | EU routes requests before ready or when Redis down | HTTP `/ready` (`period=10s, timeout=5s, failure=3`) | Removes instance from LB when `shuttingDown` or Redis unready |
| Liveness Probe | **None** | **None** | Hung event loop / wedged process undetected | HTTP `/live` (`period=20s, timeout=5s, failure=3`) | Returns 200 unless `shuttingDown`; avoids restart storms on transient Redis blips |
| PID 1 / Start Command | `CMD ["npm", "start"]` | `CMD ["npm", "start"]` | `npm` wraps `node`, delaying boot & risking missed `SIGTERM` | `CMD ["node", "server.js"]` | Direct `SIGTERM` delivery within Cloud Run's 10s grace period |
| `REQUIRE_REDIS` | Unset (implicit via `REDIS_URL`) | Unset | Should be explicit invariant | `REQUIRE_REDIS=true` | Explicit fail-closed startup invariant |
| Feature & Admin Envs | Complete (adaptive, split, admin, origins) | **Missing 12+ envs**, has `GEMINI_API_KEY` | Admin/split/origin/routing mismatch between regions | Identical parity + remove `GEMINI_API_KEY`, `MICROSOFT_*`, `CLERK_*` | Consistent multi-region security & UX |
| Secrets Management | Mix (5 secretRef, 6+ secrets plain env) | 1 secretRef (`REDIS_URL`), all others plain env | Plaintext API/R2/session secrets in revision YAML | Migrate all secrets to Secret Manager + separate `SESSION_SECRET` / `AUTH_SECRET` | Principle of least exposure; preserves cross-region session signing via shared secret versions |
| Legacy Revision Tags | **10 public tagged URLs** (`allUsers`) | 1 tag (`release-50569c4`) | Old unhardened code reachable against prod Redis/R2 | `--clear-tags` (or remove stale tags) | Eliminates downgrade/bypass surface |
| Cloud Build Trigger | `rmgpgab-...europe-west3...` sets `_DEPLOY_REGION=us-central1` | Not auto-deployed by trigger | Explained why `europe-west3` went stale | Deploy both regions cleanly from `scripts/deploy-cloudrun.sh` or dedicated triggers | Restores parity |

> **Platform Invariant (Explicit Disclaimer)**: Neither `--min-instances 1` nor `--no-cpu-throttling` nor `3600s` request timeout guarantees process survival! Cloud Run can still evict, replace, or `SIGTERM -> 10s -> SIGKILL` any container at any time. Durability requires application-level Redis/R2 state, dispatch-intent fencing, reconnect/replay, and crash reconciliation.

---

## 5. Complete Background Task Inventory

| # | Workload | Entry Points & Source Files | Sync vs Durable Justification | Browser / HTTP / Process Dependency (Current -> Target) | Key Timeout / Retry / Cancel / Recovery / Cloud Run Needs |
|---|---|---|---|---|---|
| 1 | **Ask Response Generation & Streaming** | `POST /api/ask`, `GET /api/ask/chats/:id`, `GET /api/ask/runs/:runId/stream`, `POST /api/ask/cancel`; `src/http/ask-handler.js`, `ask-transport.js`, `ask-execution-guard.js`, `src/services/ai/ask-run-manager.js`, `ask-responses.js`, `public/script.js` | **Durable Autonomous** (responses take 2s–165s; tab switch/reload/mobile sleep common) | Current: Aborts on disconnect (`!nativeResponses`). Target: Browser/SSE-independent; survives disconnect, reconnects via `/runs/:id/stream` + partial replay | 165s total, 60s first-event, 30s idle; 1 pre-first-event retry; Explicit Stop pub/sub cancel; `SIGTERM` marks `interrupted`; needs `--no-cpu-throttling` |
| 2 | **Ask Web Search (Responses Native)** | Same as #1 + `ask-grounding.js`, `grounded-chat-retention.js` | **Durable Autonomous** (embedded inside Ask run) | Streams `searching` status + sanitized citations in source details only; 2-yr grounded retention; no training leakage | 18s search config / idle re-arm; non-grounded sources stripped; same Ask recovery |
| 3 | **Ask Capability / Plugin Workflows** | `POST /api/ask` -> `createCapabilityRouter`, `CapabilityWorkflow` (`src/http/capability-router.js`, `src/services/plugins/workflow.js`) | **Durable Autonomous** (multi-step + artifact rendering) | Current: Not in `askRunManager`, no background detach. Target: Registered in `askRunManager`, autonomous finish + rollback on Stop/failure | `createAskConfig()` limits; Stop cancels workflow & rolls back R2 artifacts |
| 4 | **Build Assessment & Clarification** | `POST /api/strategy/assess` (`src/http/strategy-router.js`, `build-orchestrator.js`) | **Synchronous HTTP** (target `<60s`, interactive Q&A step before generation; frontend retries/re-submits cleanly) | HTTP-bound; aborts provider call on disconnect | `60s` timeout, 2 attempts, Zod `.strict()`, no DB side-effects |
| 5 | **Build Estimate** | `POST /api/strategy/estimate` (`strategy-router.js`) | **Synchronous HTTP** (fast deterministic/router preflight `<5s`) | HTTP-bound | `30s` timeout, read-only estimate |
| 6 | **Build Brief Generation & Background Execution** | `POST /api/strategy/generate`, `/generate-stream`, `GET /generation-status`, `GET /jobs/active`, `POST /cancel` (`strategy-router.js`, `execution-lock.js`, `build-orchestrator.js`, `public/script.js`) | **Durable Autonomous** (30s–450s high/xhigh reasoning + web_search) | Current: `BUILD_BACKGROUND_EXECUTION_ENABLED = false`. Target: Restored durable execution across Redis + R2 job state (`build-jobs-v1`), dispatch intent, Split View/tab sync | Calibrated first-event (60–180s) & idle (90s) timeouts; 1 pre-work retry; `dispatchUncertain` blocks blind double-paid retry; 4.5s `SIGTERM` commit grace; `--no-cpu-throttling` |
| 7 | **Build Web Search** | Embedded in `build-orchestrator.js` OpenAI `web_search` tool | **Durable Autonomous** (part of Build) | Sets `search_started` stage, enforces provenance/grounding isolation & 2-yr retention | Tool calls <= 2; strict URL sanitization; blocked from non-grounded reuse/refinement |
| 8 | **Build Refinement** | `POST /api/strategy/refine`, `POST /api/strategy/:id/refine` (`strategy-router.js`, `execution-lock.js`) | **Durable Result Coalescing (Foreground/HTTP-initiated with cross-tab/version lock)** | Protected by `activeRefinements` + `acquireIdempotencyLock`, grounded strategies blocked (`422`); respects `SIGTERM` shutdown | `finalTimeoutMs`, idempotency conflict check, OCC appendVersion |
| 9 | **Deep Research** | `POST /api/ask/research`, `GET /jobs/:jobId`, `GET /jobs/:jobId/stream`, `POST /jobs/:jobId/cancel` (`research-router.js`, `distributed-research.js`, `research-service.js`, `research-job-store.js`) | **Durable Autonomous** (multi-minute agentic loop + checkpoints + R2 job store) | Fully detached worker with Redis fence + R2 checkpoints + orphan recovery; fix pub/sub crash & multiplex SSE hub + extend UI poll to 11m | 10m deadline, 15s Redis lease, bounded 4.5s SIGTERM drain; `dispatchUncertain` protection; `--no-cpu-throttling` |
| 10 | **Split View Parallel Execution & SSE** | `/api/split-view/*` (`split-view-router.js`, `split-view.js`, `guardSplitAsk`, `public/split-view.js`) | **Hybrid: Sync REST + Persistent Redis State + Multiplexed SSE** | Coordinates parallel Build + linked Ask; shared `pubsubHub` eliminates 128 extra Redis sockets; `shutdown()` cleans up | 120s SSE reconnect cycle, 25s heartbeat, monotonic CAS sequence, session-bound |
| 11 | **Planner CRUD & Luna AI** | `/api/planner/*` (`planner-router.js`, `file-planner-repository.js`, `strategy-service.js`) | **Synchronous HTTP** (fast CRUD & `<10s` Luna summary/priority) | Atomic R2 OCC + Redis mirror; Luna calls correctly stay synchronous with abort-on-close & grounded check | 120/60s CRUD limit, `AiPolicy` 180s max, atomic commit |
| 12 | **Artifact Compilation & Versioning** | `src/services/artifacts/render.js`, `render-worker.js`, `renderers.js`, `artifact-repository.js`, `capability-router.js`, `POST /api/strategy/export/pdf` | **Worker-Thread Isolated Sync/Embedded** (`<=30s` PDF/DOCX/XLSX/PPTX compilation inside `worker_threads`; embedded in durable Ask/Research or streamed for export) | Isolated 192MB+32MB heap worker; `validateRenderedFile` blocks XXE/macros/non-https; 2Gi container prevents OOM | 30s hard timeout, 25MB max output, 1.5MB spec cap, queue cap 4 |
| 13 | **File Upload Extraction & File Cache** | `POST /api/ask`, `upload-context.js`, `upload-worker.js`, `gemini-file-cache.js` | **Worker-Thread Sync + Cross-Replica Persisted Cache (7d TTL)** | `upload-worker.js` (128MB heap, 30s) extracts DOCX/XLSX; `GeminiFileCache` persists to R2 `ask-files-v1` | 20MB file limit, XXE guard, debounced/leader-locked persisted expiry sweep |
| 14 | **Archive, Chat & Auth Store Persistence** | `FileStrategyRepository`, `FileChatRepository`, `FilePlannerRepository`, `FileUserRepository`, `FileAuthStore`/`RedisAuthStore`, `LegacyAccountData` | **Synchronous Transactional + Conditional ETag OCC** | Tenant SHA-256 sharding + `TenantLockManager` + R2 OCC (`force: true` on auth/user/durable stores); Redis `SCAN` replaces `KEYS` | 30s R2 timeout, OCC retries, 2-yr grounded retention |
| 15 | **Auth Memory AI, Email & Legal Reports** | `auth-router.js` (`analyze-memory-import`, `memory-summary`), `email-service.js`, `POST /api/legal-report` | **Synchronous HTTP + Bounded Async Delivery** (fast `<10s` operations; Resend HTTP + SMTP get 10–15s hard timeouts & shutdown drain) | Bounded 250ms–1000ms auth email wait with tracked `inFlight` drained on `SIGTERM`; Resend `AbortSignal.timeout(10000)` | 10s HTTP / 15s SMTP timeouts, Turnstile 5s timeout |
| 16 | **Scheduled Maintenance, Cleanup, Telemetry, Learning & Shutdown** | `server.js` (hourly purge/prune, 5m admin refresh, rate cleanup), `cleanup-queue.js` (60s), `guest-retention.js`, `learning-loop-service.js`, `telemetry-service.js` | **Durable Leader-Locked Periodic / Non-Blocking** | Distributed Redis leader locks prevent N-replica R2 scan/delete storms; Render `keepAlive` disabled on Cloud Run; bounded 10s `SIGTERM` drain | Leader TTLs (45s–10m), telemetry privacy redaction (`modelImprovement === false`), `8.5s` shutdown budget |

---

## 6. Build Configuration Reassessment Matrix (Section 7)

| Setting | Current Value | Observed Behavior / Problem | Recommended Value | Verification Method |
|---|---|---|---|---|
| Intake / Validation | Zod `.strict()` + `MAX_JSON_*` depth/keys | Sound mass-assignment defense; rejects unknown flags cleanly | Keep Zod `.strict()` unchanged | Regression (`helmer51-build-stability.test.js`) |
| Assessment | `gemini-4-hydrogen` / OpenAI (`60s`, 2 attempts) | Interactive fast step (`<10s` typical) | Keep `assessmentTimeoutMs: 60000` | HTTP build + E2E suite |
| Clarification / Brief | Interactive rounds + `assumptions` + `normalizeBriefPayload` | Sound; preserves user answers and provenance | Keep unchanged | Existing Build tests |
| Adaptive Routing | `ENABLE_BUILD_ADAPTIVE_ROUTING=true` in US, **unset** in EU | `build-decision-router.js` (`35s` scout, deterministic fallback) enabled only in US | Set `ENABLE_BUILD_ADAPTIVE_ROUTING=true` in both regions | Env parity + routing tests |
| Model Selection & Effort | Auto (`gpt-6.2-sol`/`terra`), Manual (`sol`/`astra`/`faster`/`neon`), efforts `medium`/`high`/`xhigh`, Guest -> `gpt-6.1-terra` max `medium` | Must never lower quality or bypass guest restrictions | Preserve 100% | `build-routing.test.js`, `guest-build-limit.test.js` |
| Web Search & Tool Calls | Hosted `web_search`, `max_tool_calls: 2`, URL sanitization | High signal, zero SSRF | Keep `max_tool_calls: 2` & `LOW/HIGH` domain filtering | `build-grounding-fallback-architecture.test.js` |
| Output Schema & Limits | `32768` (`sol`/`astra`), `16384` (`terra`), `maxOutputChars: 256000`, `maxInputChars: 512000` | Preserves rich multi-section output quality | Preserve `32768` / `256000` | `responses-config.js` assertions |
| Provider / Stage Timeouts | Total `finalTimeoutMs`: NONE/LOW `180s`, MEDIUM `240s`, HIGH `360s`, XHIGH `420s`; OpenAI Responses lacks first-event & idle timeouts | Stalled OpenAI SSE connection hangs for full 4–7m stage timeout | Add `responsesFirstEventTimeoutMs` (`60s/90s/120s/150s/180s`) & `responsesIdleTimeoutMs` (`90s`, re-armed on events/reasoning) | Timeout fault-injection test |
| Client & SSE Keepalive | `clientTimeoutMs: 450000`, SSE `: keepalive` every `15s` | Good keepalive; matches XHIGH `420s` + margin | Keep `15s` keepalive, `clientTimeoutMs: 450000` | Streaming tests |
| Retry Policy | Up to 1 retry ONLY before chunks/work/terminal observed (`retryAfterMs <= 2500`) | Safe; prevents duplicate paid outputs; needs pre-dispatch intent persistence for crashes | Persist `dispatchState: "dispatched"` BEFORE `responses.create`; never blind retry if `dispatched` | Dispatch-intent & fault tests |
| Cross-Replica Lock Wait | `maxWaitMs = 60000` (poll 200ms) | Rejects reconnecting tab with `429` after 60s on long Astra builds | Wait up to `Math.min(buildConfig.clientTimeoutMs, 300000)` polling every 500ms; exit immediately on client close | Multi-replica wait test |
| Rate Limit & Astra Admission | Rolling limits, atomic Lua `astra-build-admission`, `AiPolicy.reserveProvider` | Strong budget & quota controls | Keep 100% intact | `astra-build-admission.test.js` |
| Cancellation & Commit Fence | `buildCancelKey` NX vs `commit:<token>`, 1.5s poll + pubsub | Sound commit race guard; `router.shutdown()` aborts committing builds | Protect `committingBuilds` up to 4.5s during `SIGTERM`; shared `pubsubHub` for instant cancel | Cancel-vs-commit & shutdown tests |
| Background Execution | `BUILD_BACKGROUND_EXECUTION_ENABLED = false` | Disabled during 5.1 hardening; Redis-only `buildJobs` with stage `"generating"` | Restore `true` ONLY with Redis + R2 `build-jobs-v1` checkpoints, real stages, `dispatchUncertain` safety, and recovery UI | Full autonomous Build test suite |

---

## 7. Google Cloud Execution Options & Provider Background Processing Evaluation

### GCP Compute Options Comparison (Minimal Sufficient Selection)
- **Cloud Run Services (`--no-cpu-throttling`, Instance-Based)** — **SELECTED**: Keeps full HTTP/SSE/long-running background execution in existing `marketify-ai` services (`us-central1` + `europe-west3`), lowest latency (no queue hop overhead on interactive Ask TTFT), uses existing Upstash Redis + Cloudflare R2, zero new GCP services or IAM attack surface. Note: always Tier 1 CPU/RAM billing (`~$0.000018/vCPU-s`, `~$0.000002/GiB-s`, `$0/req`), subject to 10s `SIGTERM` grace on scale-down/deploy.
- **Cloud Run Worker Pools (GA)**: Ideal for pull-based queue workers with no HTTP endpoint, but does not serve SSEs directly and adds another deployed unit + Redis polling bridge; unnecessary while Ask/Build already run efficiently on instance-based Cloud Run services.
- **Cloud Run Jobs**: Batch execution up to 168h, **not** suited for low-latency Ask/Build/Split View SSE streams (cold container start latency `2–10s` violates Ask TTFT).
- **Cloud Tasks / Pub/Sub**: Would add GCP infrastructure cost/config, IAM complexity, and cross-service hop latency without solving R2/Redis state durability by itself. Revisit only if Staging shows instance memory/scaling limits cannot handle async workloads cleanly.

### OpenAI `background: true` vs `store: false` Policy Analysis
- OpenAI's Responses API supports `background: true` with cursor replay (`starting_after`), **but** asynchronous background mode requires OpenAI server-side response storage (~10 minutes even under ZDR) and is incompatible with strict `store: false`.
- Helmer's security policy (`src/services/security/provider-policy.js` & `test/helmer5-security-remediation.test.js`) strictly enforces `store: false` (`PROVIDER_STORE_FORBIDDEN`).
- **Decision**: Retain `store: false` everywhere. Implement browser-independent background execution and partial/delta replay inside Helmer's own Redis + R2 durable plane, paired with pre-dispatch intent markers (`pre_dispatch` -> `dispatched` -> `settled`) so crashes never trigger blind duplicate paid calls.

---

## 8. Measurable SLO Targets (Baseline vs Target)

| Metric | Target |
|---|---|
| Ask TTFT Overhead from Durable Registration | `<= +20ms` p95 |
| Ask Reconnect Snapshot + Partial Replay Latency | `<= 500ms` p95 |
| Cross-Replica Explicit Stop Propagation | `<= 500ms` p95 |
| Build Job Durable Registration Latency | `<= 150ms` p95 |
| `SIGTERM` Graceful Drain Inside Cloud Run 10s Window | `<= 6000ms` (hard exit `8500ms` before `10000ms` `SIGKILL`) |
| Duplicate Paid Provider Calls on Disconnect/Crash/Retry | `0` |
| Duplicate Strategy Archives / Orphaned Chat Saves | `0` |

---

## 9. Phase 3 Cloud Run Configuration Diff, Cost Analysis & Rollback Plan (Approval-Gated)

### A. Local Deployment Configuration Diff (`Dockerfile`, Ignore Files, Deploy & Env Scripts)

- [Dockerfile](file:///Users/jesurelemana/Desktop/Helmer/Dockerfile#L40-L41): Changed `CMD ["npm", "start"]` -> `CMD ["node", "server.js"]` so Node.js runs directly as PID 1 and receives Cloud Run's `SIGTERM` inside its 10s shutdown window.
- [.dockerignore](file:///Users/jesurelemana/Desktop/Helmer/.dockerignore#L32-L33) & [.gcloudignore](file:///Users/jesurelemana/Desktop/Helmer/.gcloudignore#L39-L40): Excluded `remotion-video-neon/` alongside `remotion-video/`, `docs/`, `test/`, and `.env*` so build uploads stay lean and clean without deleting local directories.
- [scripts/deploy-cloudrun.sh](file:///Users/jesurelemana/Desktop/Helmer/scripts/deploy-cloudrun.sh#L51-L88):
  - Switched from request-based CPU throttling (`1 vCPU / 1Gi / concurrency 80 / min 0`) to `--no-cpu-throttling` (instance-based billing) with `--cpu 2 --memory 2Gi --concurrency 30 --cpu-boost`.
  - Set regional capacity defaults: `US_MIN_INSTANCES=${US_MIN_INSTANCES:-1}`, `EU_MIN_INSTANCES=${EU_MIN_INSTANCES:-0}`, `MAX_INSTANCES=${MAX_INSTANCES:-10}`.
  - Added Cloud Run HTTP health probes: `--startup-probe="httpGet.path=/api/health,httpGet.port=8080,initialDelaySeconds=5,periodSeconds=10,timeoutSeconds=5,failureThreshold=6"`, `--readiness-probe="httpGet.path=/ready,httpGet.port=8080,periodSeconds=10,timeoutSeconds=5,failureThreshold=3"`, and `--liveness-probe="httpGet.path=/live,httpGet.port=8080,periodSeconds=20,timeoutSeconds=5,failureThreshold=3"`.
  - Standardized Vertex & env parity across `us-central1` and `europe-west3`: `NODE_ENV=production`, `REQUIRE_REDIS=true`, `ENABLE_BUILD_ADAPTIVE_ROUTING=true`, `HELMER_SPLIT_VIEW=true`, `GEMINI_USE_VERTEX=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION=global`, `BUILD_VERTEX_LOCATION=global`, `GOOGLE_CLOUD_REGION`.
- [scripts/set-cloudrun-env.sh](file:///Users/jesurelemana/Desktop/Helmer/scripts/set-cloudrun-env.sh#L14-L47): Parameterized `SERVICE_NAME`, set `LOCATION="global"`, added `BUILD_VERTEX_LOCATION=global`, `REQUIRE_REDIS=true`, `ENABLE_BUILD_ADAPTIVE_ROUTING=true`, `HELMER_SPLIT_VIEW=true`, and updated Secret Manager `--set-secrets` bindings (`helmer-session-secret:1`, `helmer-auth-secret:1`, `REDIS_URL:3`, `helmer-openai-api-key:latest`, `helmer-r2-access-key-id:latest`, `helmer-r2-secret-access-key:latest`, `helmer-turnstile-secret-key:latest`, `helmer-resend-api-key:1`, `helmer-gemini-decision-api-key:latest`) without `GEMINI_API_KEY`.

### B. Executed Live GCP Remediation & Production Rollout Verification

- **Artifact Image Built**: `us-central1-docker.pkg.dev/gen-lang-client-0045930484/cloud-run-source-deploy/marketify-ai:autonomous-1797001233` (`sha256:9cca6901f69cea3d2983a53c0fb1a21ff218233f235997e4bced51cc7c235ee3`, Cloud Build `SUCCESS`).
- **Secret Manager Migration Completed**: Created `helmer-openai-api-key`, `helmer-r2-access-key-id`, `helmer-r2-secret-access-key`, `helmer-turnstile-secret-key`, and `helmer-gemini-decision-api-key`; bound all 9 active secrets via `secretKeyRef` on both `us-central1` and `europe-west3` (zero plaintext secrets remaining; dead `GEMINI_API_KEY`, `CLERK_*`, `MICROSOFT_*`, `DEEP_RESEARCH_ENABLED` removed).
- **Live Revisions Deployed**:
  - `us-central1`: **`marketify-ai-00069-tg7`** (`100%` traffic, `minScale: 1`, `cpuThrottling: false`, `2 vCPU / 2Gi`, `concurrency: 30`, **0 legacy tags**).
  - `europe-west3`: **`marketify-ai-00168-qv5`** (`100%` traffic, `minScale: 0`, `cpuThrottling: false`, `2 vCPU / 2Gi`, `concurrency: 30`, **0 legacy tags**, full env/secret parity with `us-central1`).
- **Live Probes & Cross-Region Verification**:
  - `/live`, `/ready`, `/api/health` returned `200 OK` (`r2Configured: true`, `redisReady: true`) on `us-central1`, `europe-west3`, and `https://helmeros.com`.
  - Cross-region `helmer_guest` signed cookie issued by `us-central1` accepted directly by `europe-west3` (`/api/ask/chats` -> `200`, `/api/ask/runs/active` -> `200`) with zero re-issuance.
  - Cloud Run logs confirmed `STARTUP HTTP probe succeeded`, `READINESS HTTP probe succeeded`, `LIVENESS HTTP probe succeeded`, and `0` `ERROR` log entries since rollout.

### C. Monthly Infrastructure & Usage Cost Analysis (Cloud Run + Dependencies)

> Cloud Run instance-based Tier 1 pricing reference: `~$0.000018 / vCPU-second` and `~$0.000002 / GiB-second` (`$0` request charge; excludes GCP always-free monthly grant of `180k vCPU-s` / `360k GiB-s`).
> Fixed 1 always-on instance (`us-central1: min=1`, `2 vCPU / 2Gi`, 2,592,000 s/30d): CPU `2 × 2,592,000 × $0.000018 = $93.31` + RAM `2 × 2,592,000 × $0.000002 = $10.37` = **`$103.68/mo`**. Enabling warm EU (`EU_MIN_INSTANCES=1`) adds another **`+$103.68/mo`**.

| Cost Component | Current (Request-Based `1 vCPU / 1Gi`, `min=0`) | Recommended — **Low Usage** (`us min=1`, `eu min=0`, `2 vCPU / 2Gi`) | Recommended — **Medium Usage** | Recommended — **High Usage** |
|---|---|---|---|---|
| **Cloud Run Compute (`us-central1` + `europe-west3`)** | `$0–$20/mo` (burst active HTTP time only; starves background runs & cold-starts) | **`~$104–$120/mo`** (1 warm US instance `$103.68` + light EU burst; set `EU_MIN_INSTANCES=1` -> `~$215/mo` for zero EU cold starts) | **`~$140–$220/mo`** (`1` US base + active EU & occasional scale-out) | **`~$320–$650/mo`** (multi-instance concurrent peaks within `max=10/region`) |
| **Upstash Redis** | Existing tier (`$0–$20/mo`) | **Existing tier (`$0–$20/mo`)** (hub multiplexing & `SCAN` reduce command/socket overhead) | `$10–$40/mo` | `$40–$120/mo` |
| **Cloudflare R2** | Existing `$0.015/GB-mo` + Class A/B ops (`~$0–$5/mo`) | **`~$0–$5/mo`** (leader lock throttles redundant `ListObjectsV2` scans) | `~$5–$15/mo` | `~$15–$50/mo` |
| **Cloud Logging & Monitoring** | Existing (`~$0–$5/mo`, first 50 GiB free) | **`~$0–$5/mo`** (`K_SERVICE` disables self-ping log noise) | `~$5–$15/mo` | `~$15–$45/mo` |
| **Provider APIs (OpenAI / Vertex AI)** | Variable by usage (`AI_USER_DAILY_USD=5`, `AI_PLATFORM_DAILY_USD=100` caps) | **Unchanged** (no forced double-retries; `0` blind crash retries) | Variable by usage | Variable within platform caps |

### D. Instant Rollback Plan

```bash
# Instant zero-downtime traffic rollback to pre-release revisions:
gcloud run services update-traffic marketify-ai --region us-central1 --project gen-lang-client-0045930484 --to-revisions=marketify-ai-profile-b8160e0=100
gcloud run services update-traffic marketify-ai --region europe-west3 --project gen-lang-client-0045930484 --to-revisions=marketify-ai-00170-zen=100

# If billing/resource allocation revert is also needed:
for REGION in us-central1 europe-west3; do
  gcloud run services update marketify-ai --region "$REGION" --project gen-lang-client-0045930484 \
    --cpu-throttling --min-instances 0 --cpu 1 --memory 1Gi --concurrency 80
done
```

---

## 10. Modified & Added Files (Phase 2 & Phase 3)

*(Pre-existing uncommitted changes in the workspace—Google One Tap, Google pending registration gate, Microsoft OIDC removal, `remotion-video/`, `remotion-video-neon/`, and Helmer 5.1 baseline commits—were preserved untouched outside the items explicitly updated below.)*

| File | Change Summary & Justification |
|---|---|
| [src/services/security/redis-pubsub-hub.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/security/redis-pubsub-hub.js) | **New**: Shared single-subscriber Redis Pub/Sub multiplex hub per replica with mandatory `error` listener before `connect()`, preventing idle TLS `ECONNRESET` crashes and SSE connection multiplication. |
| [src/services/security/leader-lock.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/security/leader-lock.js) | **New**: Distributed Redis lease-based leader lock (`runWithLeaderLock`) and non-blocking cursor `scanRedisKeys` replacing blocking `redis.keys()`. |
| [src/http/ask-run-stream.js](file:///Users/jesurelemana/Desktop/Helmer/src/http/ask-run-stream.js) | **New**: `GET /api/ask/runs/:runId/stream` SSE handler with UUID, owner, `privacyEpoch`, and `authVersion` checks, snapshot + cursor replay, live pub/sub stream, and 15s keepalive. |
| [src/services/ai/ask-run-manager.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/ask-run-manager.js) | Added durable partial response buffering (`partialContent`), serialized `flushChain` + conditional `safeRedisDelIfEqual`, `chatTerminalKey` (`failed`/`interrupted`/`cancelled`), pub/sub event & cancel channels, `subscribeRun`, and bounded `shutdown({ drainMs })`. |
| [src/http/ask-handler.js](file:///Users/jesurelemana/Desktop/Helmer/src/http/ask-handler.js) | Enabled browser-independent background completion for native OpenAI Responses (`nativeResponses: true`), wired `markDispatched`/`updateStatus`/`appendChunk`/`complete`/`fail`/`markCancelled`/`markInterrupted`, and guarded non-streaming `onChunk` so legacy non-streaming Gemini callers continue using `generateContent()`. |
| [src/http/ask-transport.js](file:///Users/jesurelemana/Desktop/Helmer/src/http/ask-transport.js) | Exported `PUBLIC_ERROR_MESSAGES` and enabled graceful slow/closed consumer detachment when background completion is active without aborting the server run. |
| [src/http/capability-router.js](file:///Users/jesurelemana/Desktop/Helmer/src/http/capability-router.js) | Registered capability/plugin Ask workflows in `askRunManager` with passive-disconnect survival, Stop/cancel propagation, and `SERVER_SHUTDOWN` interruption handling. |
| [src/services/ai/build-config.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/build-config.js) | Added explicit OpenAI Responses `responsesFirstEventTimeoutMs` (`60s`–`180s`) and `responsesIdleTimeoutMs: 90000`. |
| [src/services/ai/build-orchestrator.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/build-orchestrator.js) & [src/services/ai/strategy-service.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/strategy-service.js) | Propagated `onDispatchIntent`/`onProgress`, enforced first-event & idle timeouts (re-armed on reasoning/tool activity). |
| [src/http/strategy-router.js](file:///Users/jesurelemana/Desktop/Helmer/src/http/strategy-router.js) | Restored durable Build background execution with tenant-sharded `buildJobStore` persistence, `dispatchState`/`dispatchUncertain`/`executionFence`, shared `pubsubHub` cancel notifications, 300s cross-replica lock wait, and 4.5s `committingBuilds` shutdown grace. |
| [src/services/ai/distributed-research.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/distributed-research.js) & [src/services/ai/split-view.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/split-view.js) | Fixed `sub.on('error', ...)` before `connect()`, adopted shared `pubsubHub`, added leader lock on orphan sweeps, and bounded shutdown drains. |
| [src/repositories/file-strategy-repository.js](file:///Users/jesurelemana/Desktop/Helmer/src/repositories/file-strategy-repository.js) & [src/repositories/file-chat-repository.js](file:///Users/jesurelemana/Desktop/Helmer/src/repositories/file-chat-repository.js) | Replaced `redis.keys()` with non-blocking `scanRedisKeys`. |
| [src/services/security/cleanup-queue.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/security/cleanup-queue.js) & [src/services/ai/gemini-file-cache.js](file:///Users/jesurelemana/Desktop/Helmer/src/services/ai/gemini-file-cache.js) | Added distributed leader locks on scheduled cleanup/sweeps, throttled persisted cache cleanup, and added clean `stop()` / bounded shutdown drain. |
| [src/auth/email-service.js](file:///Users/jesurelemana/Desktop/Helmer/src/auth/email-service.js) | Added `AbortSignal.timeout(10000)` on Resend HTTP requests, SMTP socket timeouts, and shutdown `drain()`. |
| [server.js](file:///Users/jesurelemana/Desktop/Helmer/server.js) | Wired Redis `pingInterval`/keepAlive, `pubsubHub`, `buildJobStore`, `/live` liveness probe, `/ready` readiness alias, `/api/ask/runs/:runId/stream`, `latestRun` in `/api/ask/chats/:id`, leader-locked hourly maintenance, disabled Render self-ping on `K_SERVICE`, 8.5s `SIGTERM` drain, and `BUILD_BACKGROUND_EXECUTION_ENABLED = true`. |
| [public/script.js](file:///Users/jesurelemana/Desktop/Helmer/public/script.js) | Separated passive navigation (`detachActiveAskUiObserver`) from explicit Stop (`/api/ask/cancel`), added `connectToActiveAskRunStream` + reconnect partial hydration + `resumeActiveAskRuns` (guarded for partial VM contexts), restored `BUILD_BACKGROUND_EXECUTION_ENABLED = true`, synced real Build stage polling, and extended `pollResearchJob` deadline to 220 attempts (~11m). |
| [Dockerfile](file:///Users/jesurelemana/Desktop/Helmer/Dockerfile), [.dockerignore](file:///Users/jesurelemana/Desktop/Helmer/.dockerignore), [.gcloudignore](file:///Users/jesurelemana/Desktop/Helmer/.gcloudignore), [scripts/deploy-cloudrun.sh](file:///Users/jesurelemana/Desktop/Helmer/scripts/deploy-cloudrun.sh), [scripts/set-cloudrun-env.sh](file:///Users/jesurelemana/Desktop/Helmer/scripts/set-cloudrun-env.sh) | Phase 3 Cloud Run PID 1, instance-based CPU allocation, sizing, probes, cross-region env parity, and Secret Manager templates. |
| [test/autonomous-ask-execution.test.js](file:///Users/jesurelemana/Desktop/Helmer/test/autonomous-ask-execution.test.js), [test/autonomous-build-execution.test.js](file:///Users/jesurelemana/Desktop/Helmer/test/autonomous-build-execution.test.js), [test/execution-fault-injection-security.test.js](file:///Users/jesurelemana/Desktop/Helmer/test/execution-fault-injection-security.test.js), [test/helmer51-build-stability.test.js](file:///Users/jesurelemana/Desktop/Helmer/test/helmer51-build-stability.test.js) | Added comprehensive autonomous Ask, Build, and Fault-Injection/Security regression suites; updated the two Build background feature-flag assertions to expect restored `true` behavior. |

---

## 11. Local Verification, Fault-Injection & Security Audit Results

### Mandatory Local Verification Gates (Latest Run After All Code Edits)
- **Runtime**: Node.js **v24.24.0**, isolated local Redis **8.12.0** (`127.0.0.1:16399`), external network blocked via `--import ./scripts/block-external-test-network.js`, **0 paid provider API calls**.
- `npm run check`: **PASS** — `Syntax OK: 270 JavaScript modules.` and `node scripts/check-artifacts.js` OK.
- `HELMER_ASTRA_TEST_REDIS_PORT=16399 npm test`: **PASS — `1110 / 1110` passed, `0` failed, `0` skipped, `0` cancelled, `0` todo** (`duration_ms 15922.502917`).
- Also verified without Redis (`redis: null` fallback) on [test/autonomous-build-execution.test.js](file:///Users/jesurelemana/Desktop/Helmer/test/autonomous-build-execution.test.js): **3/3 passed (583ms)** confirming exclusive owner lock returns `429 EXECUTION_BUSY` in no-Redis mode rather than relaxing concurrency guards.

### Fault-Injection & Lifecycle Scenarios Verified Locally
1. **Redis Pub/Sub `ECONNRESET` resilience**: `DistributedResearchService` + `RedisPubSubHub` catch transient socket resets without crashing Node PID 1 and automatically re-subscribe cleanly (`test/execution-fault-injection-security.test.js`).
2. **Real PID 1 `SIGTERM` lifecycle**: Child `server.js` process flips `/live` & `/api/health` to `503`, marks active Ask run `interrupted`, drains within Cloud Run's 10s limit, and exits `0` (`test/execution-fault-injection-security.test.js`).
3. **Ask autonomous lifecycle & replay**: Passive disconnect finishes in background; cross-replica `/api/ask/runs/:runId/stream` replays partial chunks + terminal chat; `authVersion`/session revocation aborts stream cleanly; `openSavedChat` restores `partialContent` and terminal error states; passive chat switch does NOT call `/api/ask/cancel` while explicit Stop does (`test/autonomous-ask-execution.test.js`).
4. **Build autonomous restoration & crash safety**: Passive disconnect preserves Build execution with real stages (`provider_started`) and `dispatchState: "dispatched"`; re-submitting after shutdown with `dispatchUncertain: true` returns `BUILD_INTERRUPTED` with **0 duplicate paid provider calls**; `committingBuilds` completes archive save inside shutdown grace window (`test/autonomous-build-execution.test.js`).
5. **OpenAI Responses timeouts & Split View concurrency**: First-event / idle timeouts abort stalled streams (`AI_TIMEOUT`) while reasoning keeps active streams alive; Split View runs linked Ask + Build concurrently with Redis (`200`), while isolating tenants (`Owner B` sees `unknown` / 0 strategies).
6. **Provider HTTP error matrix & R2 storage failure**: Verified `401/403`, `429`, `502/503/504`, invalid output, incomplete SSE, budget exhaustion, email `AbortSignal.timeout(10000)`, and clean R2 save failure with 0 duplicate archives (`test/execution-fault-injection-security.test.js`).
7. **Leader locks & `SCAN`**: Verified multi-replica leader mutex skips duplicate ticks and key cleanup uses `SCAN` (`test/execution-fault-injection-security.test.js`).

### Security Audit Findings (Local Static + Dependency + Live GCP Applied)

| Finding | Severity | Affected Component | Root Cause & Impact | Status / Remediation |
|---|---|---|---|---|
| **10 public legacy tagged Cloud Run revisions** | **High** | `us-central1` & `europe-west3` (`marketify-ai`) | Old unhardened revisions were publicly routable via tagged URLs against shared prod Redis/R2 | **REMEDIATED**: `--clear-tags` executed on both regions; `status.traffic` has `100%` on latest revision only with `0` tags |
| **Cross-region config drift + `GEMINI_API_KEY` + plaintext secrets** | **High** | `europe-west3` & both regions | EU lacked probes/parity envs and retained `GEMINI_API_KEY`; 5 secrets were plaintext env vars | **REMEDIATED**: All 9 active secrets migrated to Secret Manager (`secretKeyRef`); dead `GEMINI_API_KEY`/`CLERK_*`/`MICROSOFT_*` removed; full dual-region parity verified |
| **`npm audit --omit=dev`** | **0 Critical, 2 High, 5 Moderate** *(down from 11)* | `exceljs` transitive chain (`glob`, `archiver-utils`, `archiver`, `zip-stream`, `rimraf`, `unzipper`) | `npm audit fix --omit=dev` eliminated `cross-spawn` (critical), `ws` (high), `minimatch` (high), `protobufjs` (moderate). Remaining 7 advisories are inside `exceljs` (`--force` would downgrade `exceljs` to `1.7.0`, breaking exports) | **MITIGATED & MONITORED**: `exceljs` runs exclusively in isolated worker threads on in-memory buffers (`workbook.xlsx.load(buffer)` / `writeBuffer()`) with strict preflight validation and zero `unzipper.Extract` disk writes |
| **App & Background Execution Security** | **Verified Locally & Live** | Auth/RBAC, UUIDs, Zod `.strict()`, R2 OCC, Redis locks, privacy redaction | Cross-tenant isolation, `privacyEpoch`/`authVersion` stream revocation, `store: false` enforcement, budget reservation, SSRF URL sanitization, and cross-region cookie consistency verified | **PASS** |

---

## 12. Real Provider Staging Verification & Background Task Matrix

### Live Cloud Run Staging Verification Results (`marketify-ai-staging`, `$5.00` Budget Guard)
- **Temporary Service**: `marketify-ai-staging-00001-bpm` (`us-central1`, `--no-cpu-throttling`, `2 vCPU / 2Gi`, real Upstash Redis + Cloudflare R2) — **deleted cleanly after tests** (`$0` ongoing staging cost).
- **Live Cloud Run Results (`~$0.026` total real spend of `$5.00` approved budget)**:
  1. `/live`, `/ready`, `/api/health`: **PASS** (`200 OK`, `redisReady: true`, `r2Configured: true`).
  2. **Ask Disconnect + Reconnect Replay + R2 Persist (`gpt-6.1-terra`)**: **PASS** (`5677ms`, aborted HTTP socket mid-stream, server finished in background, replayed `1423` bytes on `/api/ask/runs/:runId/stream`, persisted `HELMER_STAGING_ASK_OK` to R2).
  3. **Ask Explicit Stop**: **PASS** (`POST /api/ask/cancel` -> `cancelled: true`, zero chat persisted).
  4. **Build Auto (`gpt-6.1-terra`, `effort: medium`)**: **PASS** (`47,423ms`, `routingCalls: 1`, `retryCount: 0`, `estimatedUsdMicros: 23388` = `$0.0234`).
  5. Guest `POST /api/strategy/export/pdf` correctly returned `401` (requires authenticated account per policy).
- **Local Isolated Authenticated Paid Test Key Note**: Attempted local throwaway authenticated E2E using `.env.local`'s `PAID_API_TEST_OPENAI_API_KEY`; first OpenAI call failed immediately with `AI_AUTH_ERROR` (`$0.00` spent; invalid/revoked local test key). Per `AGENTS.md` §13 Rule 9, the production `OPENAI_API_KEY` was NOT substituted locally and no retries were attempted. All authenticated Ask/Build/Astra/Split View/PDF execution paths are verified 100% locally in `test/*.test.js` (`1110/1110` pass) against Redis `8.12.0` + full fault-injection, while guest Ask/Build live provider calls passed on real Cloud Run.

| # | Workload | Discovered | Configured | Implemented | Security Verified | Recovery Verified | Cancellation Verified | Live Staging / Regressions | Current Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ask Response Generation & Streaming | YES | YES | YES | YES | YES | YES | Live Cloud Run Pass | **GO** |
| 2 | Ask Web Search (Responses Native) | YES | YES | YES | YES | YES | YES | Local + E2E Regression Pass | **GO** |
| 3 | Ask Capability / Plugin Workflows | YES | YES | YES | YES | YES | YES | Regression Pass | **GO** |
| 4 | Build Assessment & Clarification (Sync) | YES | YES | YES | YES | N/A (Sync) | YES (HTTP Close) | Regression Pass | **GO** |
| 5 | Build Estimate (Sync) | YES | YES | YES | YES | N/A (Sync) | YES | Regression Pass | **GO** |
| 6 | Build Generation & Background Execution | YES | YES | YES | YES | YES | YES | Live Cloud Run Build Pass | **GO** |
| 7 | Build Web Search | YES | YES | YES | YES | YES | YES | Regression Pass | **GO** |
| 8 | Build Refinement | YES | YES | YES | YES | YES | YES | Regression Pass | **GO** |
| 9 | Deep Research | YES | YES | YES | YES | YES | YES | Regression + Fault-Inj Pass | **GO** |
| 10 | Split View Parallel Execution & SSE | YES | YES | YES | YES | YES | YES | Regression + Redis Pass | **GO** |
| 11 | Planner CRUD & Luna AI (Sync) | YES | YES | YES | YES | N/A (Sync) | YES (HTTP Close) | Regression Pass | **GO** |
| 12 | Artifact Compilation & Versioning (Worker) | YES | YES | YES | YES | N/A (Worker <=30s) | YES | Regression Pass | **GO** |
| 13 | File Upload Extraction & File Cache | YES | YES | YES | YES | YES (7d R2 Cache) | YES | Regression Pass | **GO** |
| 14 | Archive, Chat & Auth Persistence (R2/Redis) | YES | YES | YES | YES | YES (OCC/Etag) | N/A | Live Cloud Run + Cross-Region Pass | **GO** |
| 15 | Auth Memory AI, Email & Legal Reports | YES | YES | YES | YES | YES (Bounded Drain) | YES | Regression Pass | **GO** |
| 16 | Scheduled Maintenance, Cleanup & Shutdown | YES | YES | YES | YES | YES (Leader Lock + SIGTERM) | N/A | Live Cloud Run Probes + SIGTERM Pass | **GO** |

---

## 13. Final GO / NO-GO Readiness Verdicts

| Gate | Verdict | Basis |
|---|---|---|
| **Local** | **GO** | `npm run check` (`270` modules) + `HELMER_ASTRA_TEST_REDIS_PORT=16399 npm test` (`1110/1110` pass, `0` failed, `0` skipped, `0` todo) on Node `v24.24.0` + Redis `8.12.0` + PID 1 `SIGTERM` & fault-injection suites. |
| **Cloud Run Configuration** | **GO** | Applied `--no-cpu-throttling --cpu 2 --memory 2Gi --concurrency 30 --cpu-boost`, HTTP `/api/health`, `/ready`, `/live` probes, `us-central1 min=1`, `europe-west3 min=0`, Secret Manager bindings, and dual-region parity. |
| **Staging** | **GO** | Private `marketify-ai-staging` verified live Cloud Run health, Ask disconnect+replay (`5.68s`), Ask cancel, Build Auto (`47.4s`), and clean teardown (`~$0.026` total spend of `$5.00` cap). |
| **Security** | **GO** | `npm audit fix --omit=dev` removed critical `cross-spawn` + high `ws`/`minimatch`; all 9 secrets in Secret Manager; `0` legacy tagged revisions; `0` dead `GEMINI_API_KEY`/`CLERK_*`/`MICROSOFT_*` vars; remaining `exceljs` advisories isolated to in-memory buffers. |
| **Production** | **GO** | `marketify-ai-00069-tg7` (`us-central1`) & `marketify-ai-00168-qv5` (`europe-west3`) serving `100%` traffic on identical digest `sha256:9cca6901...`; all probes `200`, cross-region cookie verified, `0` errors in Cloud Run logs. *(Note: update `.env.local` `PAID_API_TEST_OPENAI_API_KEY` before running future local live-test-key checks.)* |
