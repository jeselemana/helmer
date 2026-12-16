# Release verification checklist

Follow [test setup](TEST_INFRA.md) for Node 24 and isolated Redis. Record the revision, local changes, environment, test counts and failures with each run.

- Run `npm run check`, `npm run build`, `npm test` and `git diff --check`. Investigate failed, skipped or cancelled tests.
- Run `npm ls --all`, `npm ls body-parser qs` and `npm audit`. Compare findings against the baseline.
- Check request parsing, authentication, cross-tenant access, revocation, provider budgets and retries. Exercise Ask source details and stop, Deep Research, Build, Planner, Archive, background promotion, mock completion mail and exports.
- Use the [localization checklist](docs/localization.md) on mobile and desktop. Record console errors and any changes to visible text or layout.
- Keep provider calls and mail offline. Record deployment or live service checks separately if authorized.

## Historical security findings

The following notes record the original test review. Verify current status against code and regression tests.

1. **`FileUserRepository.update` Mass Assignment Leak (F2)**:
   - *Discovery*: Destructuring in `FileUserRepository.update` omitted `ownerId` and `emailVerifiedAt` from the ignored list.
   - *Escalation*: Fixed by `worker_m1_1` in `FileUserRepository.update`, and caller `auth-router.js:349` (`confirmEmailVerification`) updated to pass `{ allowSystemFields: true }`.
2. **`FileStrategyRepository.create` Concurrency Race Condition (F6, F12)**:
   - *Discovery*: Concurrent calls to `repo.create` with identical `idempotencyKey` yield at `await this.readAll()` before writing, causing competing requests to miss the in-flight lock and produce duplicate records.
   - *Escalation*: Assigned to Milestone 2 & Milestone 3 for synchronous in-memory coordinator locking (`inFlightGenerations`) and per-tenant mutation serialization.
3. **`StrategySchema` Lacking `.strict()` (F1)**:
   - *Discovery*: `StrategySchema` and its 8 sub-objects (`context`, `sections`, `priorities`, etc.) lacked `.strict()`.
   - *Escalation*: Assigned to Milestone 3 Worker.
4. **ESM Secret Loading Race Condition (F3)**:
   - *Discovery*: Top-level `resolveGuestSecret()` executed at ESM import time before `server.js` called `dotenv.config()`.
   - *Escalation*: Assigned to Milestone 1 Worker for dynamic secret evaluation.
5. **Multi-Device Account Deletion Session Invalidation (F4)**:
   - *Discovery*: `POST /api/auth/account/delete-request` only deleted the current session instead of calling `authStore.invalidateUserSessions(user.id)`.
   - *Escalation*: Assigned to Milestone 1 Worker.
6. **Streaming SSE Keepalive Heartbeat Comments (F7, F10)**:
   - *Discovery*: `/api/strategy/generate-stream` and `/api/ask` did not emit periodic `: keepalive\n\n` comments, risking proxy idle disconnects.
   - *Escalation*: Assigned to Milestone 3 & Milestone 4 Workers.
7. **File Cache Hydration Missing `ownerId` (F10)**:
   - *Discovery*: `server.js` called `geminiFileCache.resolveFile(m.file)` without passing `ownerId`.
   - *Escalation*: Assigned to Milestone 4 Worker.

---

## Localization release gate

All developers and coding agents must follow the [five-language policy](docs/localization.md). New and modified user-facing content ships together in `az`, `en`, `tr`, `es` and `ru`. Translation parity, safe interpolation, plural rules, browser checks and offline email rendering are required for completion and release.
