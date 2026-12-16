# Helmer Test Infrastructure & Engineering Guide

## 1. Overview & Test Architecture

Helmer uses Node 24, native ES modules and the Node test runner. Use `npm ci` for a clean install. Run a dedicated loopback Redis instance and set `HELMER_ASTRA_TEST_REDIS_PORT` to its port. Never point tests at production or a shared data store.

### Core Testing### Core Testing Principles
1. **Behavioral Integrity**: Tests verify real domain behaviors, interface contracts, and security boundaries rather than facade assertions or mock internals.
2. **Deterministic Isolation**: Every test creates independent, ephemeral storage in temporary directories (`os.tmpdir()`) and guarantees complete lifecycle cleanup (`t.after` or `fs.rm`).
3. **Defense in Depth**: Tests validate the entire defense stack: Zod `.strict()` schema parsing, repository mass-assignment guards, tenant isolation filters (`ownerId === req.ownerId`), cryptographic HMAC cookies, and concurrency locks.
4. **Sandboxing Resilience**: In-memory handler execution (`router.handle`) is prioritized for speed and sandbox safety, while socket integration tests document explicit loopback network requirements.

---

## 2. Test Runner & Commands

### Complete Test Suite
```bash
npm test
```
The test command loads `scripts/block-external-test-network.js` and discovers `test/*.test.js`. Keep this guard enabled for focused runs.

### Syntax### Syntax & Static Check Gate
```bash
npm run check
# or
npm run build
```
The build runs the same recursive syntax and artifact checks as `npm run check`. Express serves the public files directly. There is no separate JavaScript bundling step.

### Running### Running Specific Tiers
```bash
# Tier 1: Core Feature Coverage
node --import ./scripts/block-external-test-network.js --test test/e2e-tier1-feature-coverage.test.js

# Tier 2: Boundary & Corner Cases
node --import ./scripts/block-external-test-network.js --test test/e2e-tier2-boundary-corner-cases.test.js

# Tier 3: Cross-Feature Combinations & Concurrency
node --import ./scripts/block-external-test-network.js --test test/e2e-tier3-cross-feature-combinations.test.js

# Tier 4: Real-World E2E Scenarios
node --import ./scripts/block-external-test-network.js --test test/e2e-tier4-real-world-scenarios.test.js
```

### Running Targeted Subsystem Tests
```bash
# Auth & Sessions
node --import ./scripts/block-external-test-network.js --test test/auth.test.js test/account-deletion.test.js

# Strategy & Build Engine
node --import ./scripts/block-external-test-network.js --test test/build-routing.test.js test/strategy-repository.test.js test/strategy-domain.test.js

# Ask, Chat & Background Research
node --import ./scripts/block-external-test-network.js --test test/ask-routing.test.js test/ask-deep-research.test.js test/capabilities.test.js
```

---

## 3. Four-Tier Test Inventory

| Tier | Purpose | Coverage Areas | Key Suites |
|---|---|---|---|
| **Tier 1: Feature Coverage** | Verify primary functionality and security guarantees of each subsystem | - Zod `.strict()` schema rejection on mutation endpoints<br>- FileUserRepository mass assignment guards<br>- HMAC guest session signing & tampering rejection<br>- 14-day deletion lifecycle & session invalidation<br>- IP rate limiting across sensitive endpoints<br>- Strategy concurrency locking & idempotency<br>- Streaming SSE keepalive & abort handling<br>- Citation URL sanitization (`https?://`)<br>- Sharded multi-tenant storage & isolation<br>- UUID parameter validation | `test/e2e-tier1-feature-coverage.test.js`, `test/auth.test.js`, `test/strategy-repository.test.js`, `test/account-deletion.test.js` |
| **Tier 2: Boundary & Corner Cases** | Stress edge conditions, malformed payloads, and injection vectors | - Malformed/injected UUIDs (SQLi, path traversal, oversized)<br>- Tampered HMAC cookies (bit flips, invalid separators)<br>- Concurrent double-click requests with identical idempotencyKey<br>- Invalid citation URLs (`javascript:`, `file:`, `data:`, loopback) | `test/e2e-tier2-boundary-corner-cases.test.js` |
| **Tier 3: Cross-Feature Combinations** | Verify multi-system interactions, concurrent mutations, and lifecycle flows | - Concurrent multi-tenant repository writes (no data loss)<br>- Guest claim-to-user workflows (`claimOwner` data migration)<br>- Stream disconnects and abort propagation | `test/e2e-tier3-cross-feature-combinations.test.js` |
| **Tier 4: Real-World Scenarios** | End-to-end user journeys mirroring complete production interactions | - Full guest-to-registered user lifecycle (build -> ask -> signup -> claim -> settings -> deletion)<br>- Multi-tenant concurrent isolation stress | `test/e2e-tier4-real-world-scenarios.test.js` |

---

## 4. Test Environment & Sandboxing Guidelines

### Local Filesystem vs Network Sockets
- **Repository & Domain Unit Tests**: Run entirely within temporary folders created via `fs.mkdtemp`. These execute identically inside and outside sandboxes.
- **In-Memory Express Route Tests**: Test Express routers directly using `router.handle(req, res)` with mocked request/response objects. They do not bind TCP ports and require no loopback network privileges.
- **Full HTTP Integration Tests**: Test files that launch real HTTP servers via `app.listen(0, "127.0.0.1")` and execute client `fetch()` (such as `test/capabilities.test.js`) require OS socket loopback permission. Use an environment that permits loopback connections while keeping external test traffic blocked.

## Test expectations

Use [AGENTS.md](AGENTS.md) and the active route, UI and data contracts to identify expected behavior. Cover authentication, ownership, cancellation, privacy, validation and source filtering. Reproduce failures with the same Node version and isolated fixtures.

## Localization release gate

All developers and coding agents must follow the [five-language policy](docs/localization.md). New and modified user-facing content ships together in `az`, `en`, `tr`, `es` and `ru`. Translation parity, safe interpolation, plural rules, browser checks and offline email rendering are required for completion and release.
