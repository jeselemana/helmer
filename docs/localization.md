# Helmer localization

## Five-language release policy

Helmer supports Azərbaycan dili (`az`), English (`en`), Türkçe (`tr`), neutral international Español (`es`) and Русский (`ru`). Every developer and AI coding agent must deliver every new or changed feature, component, message, notification, error, email, document, accessibility label, legal text and other user-visible copy in all five languages in the same change. Keep official product names unchanged. Hardcoded user-facing strings and reliance on fallback to hide missing translations are prohibited.

Use the existing catalogs, matching keys and interpolation variables, locale-appropriate plural rules, and locale-aware date, time and number formatting. Keep the interface language independent of the requested AI response language. Five-language verification is mandatory for the Definition of Done and release readiness. Follow the [localization checklist](#verification) and block release on gaps.

## Architecture

`public/languages.js` defines the ordered allowlist and locale tags. Use it for strict schema enums, persistence and normalization. Invalid or absent preferences default to Azerbaijani. Preserve the account preference, `helmer_language` storage, the document language, cross-tab storage events and `helmer:language-change`. Keep the active identity checks around asynchronous settings changes.

Use `t(key, params)` and `TRANSLATIONS` in `public/i18n.js` for application strings. The locale modules supply data to that dictionary. Preserve the existing structured FAQ, legal, export and email catalogs. Keep Azerbaijani legal text authoritative and preserve numbering, links and revision dates. Use whole sentences with named placeholders. Select grammatical forms using `Intl.PluralRules` when counts affect wording, including Russian one, few, many and other forms. Use locale-aware formatters and explicit time zones in mail.

Render interpolated text with textContent or safe element helpers. Escape HTML in HTML contexts, validate links separately and never translate user or model content implicitly. Keep all privacy and tenant boundaries intact.

## Verification

- Run `npm run check` and `npm test` with isolated test Redis. The recursive parity tests inspect actual dictionary leaves without lookup fallback. Missing keys, missing placeholders, empty translations and incompatible structured values block release.
- Check login, signup, account changes, reload and cross-tab behavior for every language. Include narrow mobile and desktop Chrome, long Spanish and Russian strings, keyboard and accessible labels, error and loading states, and console diagnostics.
- Check Ask, Build, Planner, Split View, background work, archive, exports, FAQ and legal pages. Verify changed translations in all modes, preserving product names and language choices in user prompts.
- Render HTML and plain text for every email in all languages with mock transports. Verify escaped hostile input, links, date, duration, time zone and Auto masking. No real email, paid requests or production credentials in tests.
- Record coverage and unresolved issues. A passing parity test alone cannot establish translation quality or release readiness.
