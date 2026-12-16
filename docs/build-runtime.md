# Build runtime

`src/http/strategy-router.js` handles estimates, assessment, generation,
refinement and background jobs. Check `src/services/ai/build-orchestrator.js`
for provider dispatch and `responses-config.js` for model identifiers and
output limits. The [migration notes](openai-migration.md) describe Responses
routing, hosted search and Deep Research. Check eligibility on the resolved
model, including guest fallback. Explicit Astra admission is covered below.

Build and Deep Research use separate authenticated execution lanes. Background
promotion shares a rolling quota across both lanes. Successful background
Builds can trigger completion mail after archival and preference checks.

## Routing and search

Auto uses GPT-6.2 Sol at medium effort by default. When enabled, the
GPT-6 Luna decision router selects a Terra or Sol profile. Manual Sol
accepts medium, high and xhigh. Guest eligibility is checked after routing.
Astra requires explicit admission. Gemini 4 Neon has a separate Vertex
branch that uses global ADC and low, medium or high effort.

OpenAI generation uses hosted `web_search` when permitted. A required
search without completed execution fails. Optional searches without usable
sources cannot supply verified links. Historical Google citations remain
readable, subject to isolation and retention. Never forward their raw
metadata to OpenAI. Estimates do not start a generation.

## Consent and execution security

`personal-context.js` reads brand/profile/tone only after both
`personalIntelligence === true` and `strategyPersonalization === true`.
Personalization is deterministic and uses the authenticated settings already
loaded by the auth layer. It does not query history, call an LLM or use a model to
select profile fields. The minimal opt-in profile reaches final generation as untrusted data,
separate from privileged instructions; routing decisions and estimates receive none.
The assessment call may receive that same consent-gated profile.

Tenant execution leases, shared Redis capacity,
provider-slot heartbeats, current authorization, cancellation on disconnect,
privacy-epoch checks, strict mutation schemas and canonical idempotency
fingerprints are preserved. Every model call passes through
`AiPolicy.reserveProvider`. Vertex safety thresholds are listed below.

- Hate speech and sexually explicit content: `BLOCK_LOW_AND_ABOVE`.
- Dangerous content and harassment: `BLOCK_MEDIUM_AND_ABOVE`.

Responses assessment allows 6,144 output tokens. Generation allows
16,384 for Terra and 32,768 for Sol or Astra. The first-event, idle and
overall deadlines are defined in `build-config.js`. One transient retry
is possible before visible output. Safety failures, invalid JSON and
truncation cannot trigger a silent switch to another provider.
Budget admission and settlement use the active model rates. Historical
rates in `telemetry/pricing.js` are for reading earlier records only.

## Vertex identity

Neon uses the global Vertex endpoint through its dedicated client.
The SDK receives an explicit project, location and ADC credentials.
Static credential files are rejected for Build in production. Explicit
credential paths are validated before SDK construction. Application code
does not create a shared remote cache of user documents.

## Verification

Run `npm run check` and `npm test` with the declared Node 24 runtime. Coverage
includes model-call counts, all thinking levels, consent-gated profile access,
streaming-before-completion, malformed JSON, safety stops, no fallback, sanitization,
provider admission and full reservations, cancellation, tenant persistence,
idempotency, privacy revocation and safe Google Suggestions rendering.

Local tests use provider fixtures and do not deploy or modify IAM.

## Astra admission and recovery

Astra Build requires authenticated identity and an authoritative Redis primary. The first
assessment and generation share a Build operation ID. Individual assessment mutations
retain their existing per-request idempotency keys. A direct generation is admitted before
provider dispatch. A separate refinement has its own operation ID. Estimates remain local.

A single owner-scoped Redis Lua transition fences the active workflow and checks Redis
server time against the rolling 30-minute window. The first Astra dispatch records one
start. Later phases and retries reuse it. An assessment awaiting input holds the active
slot for 30 minutes. A lease that expires before dispatch can be reclaimed. If a dispatch
has no trusted provider terminal evidence, the Redis record keeps the workflow blocked
for Astra. Reconcile such a record only after verifying the original request is terminal.
Redis availability, write durability and a non-evicting admission store are production
requirements for preserving this guarantee across failover.

After three starts, a new Astra request uses the existing Auto flow. The same operation
keeps that decision through assessment and generation. The result records the actual
generator and a backend-issued Auto notice. Manual archive saves verify the notice receipt
against the owner and strategy content. Other models continue to use the existing owner
execution leases.

## Localization release gate

All developers and coding agents must follow the [five-language policy](localization.md). New and modified user-facing content ships together in `az`, `en`, `tr`, `es` and `ru`. Translation parity, safe interpolation, plural rules, browser checks and offline email rendering are required for completion and release.
