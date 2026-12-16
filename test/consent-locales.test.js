import assert from "node:assert/strict";
import test from "node:test";
import { SignupSchema, parseBody } from "../src/auth/validation.js";
import { LEGAL_REVISION } from "../public/legal-revision.js";
import { t } from "../public/i18n.js";
import { security } from "../public/locales/security.js";

for (const language of ["az", "en", "tr", "es", "ru"]) {
  test("strict signup consent errors use the selected language: " + language, () => {
    const valid = {
      language, fullName: "Example Person", username: "example_person",
      email: "example@example.org", password: "ExampleOnly12345",
      ageConfirmed: true, legalRevision: LEGAL_REVISION,
    };
    assert.equal(parseBody(SignupSchema, valid).ageConfirmed, true);
    assert.throws(() => parseBody(SignupSchema, { ...valid, extra: true }), { code: "VALIDATION_ERROR" });
    for (const [field, value] of Object.entries({ ageConfirmed: false, legalRevision: "obsolete" })) {
      const message = security[language][field];
      assert.ok(message && message === t("securityUi." + field, {}, language));
      if (language !== "az") assert.notEqual(message, security.az[field]);
      assert.throws(() => parseBody(SignupSchema, { ...valid, [field]: value }), {
        message, code: "VALIDATION_ERROR", details: [{ field, message }],
      });
    }
  });
}
