# Security Policy & Operational Protocols

## Reporting Security Issues

If you discover a security vulnerability within Helmer / Marketify.ai, please send an email to the security team or repository administrator. Please do not disclose vulnerabilities publicly until they have been patched.

---

## Operational Security & Architecture Rules

All mandatory security, validation, multi-tenancy, AI execution, artifact sandboxing, grounding, authentication, and verification rules are maintained in a single canonical file: [AGENTS.md](./AGENTS.md).

## Localization release gate

All developers and coding agents must follow the [five-language policy](docs/localization.md). New and modified user-facing content ships together in `az`, `en`, `tr`, `es` and `ru`. Translation parity, safe interpolation, plural rules, browser checks and offline email rendering are required for completion and release.
