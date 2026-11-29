import assert from "node:assert/strict";
import test from "node:test";
import { configureLocalRuntime, LOCAL_ORIGIN } from "../src/services/security/local-runtime.js";

const secrets = { HELMER_LOCAL_SESSION_SECRET: "local-session-fixture", HELMER_LOCAL_AUTH_SECRET: "local-auth-fixture" };

test("the development launcher uses canonical loopback services and preserves paid API controls", () => {
  const env = {
    ...secrets, APP_URL: "https://helmeros.com", ALLOWED_ORIGINS: "https://helmeros.com",
    GOOGLE_REDIRECT_URI: "https://helmeros.com/api/auth/google/callback",
    R2_ENDPOINT: "https://storage.example.test", REDIS_URL: "rediss://redis.example.test",
    SESSION_SECRET: "deployment-session-fixture", RESEND_API_KEY: "deployment-mail-fixture",
    OPENAI_API_KEY: "deployment-provider-fixture", AI_USER_DAILY_USD: "5", ENABLE_BUILD_SEARCH_GROUNDING: "true",
  };
  configureLocalRuntime(env);
  assert.equal(env.APP_URL, LOCAL_ORIGIN);
  assert.equal(env.ALLOWED_ORIGINS, LOCAL_ORIGIN);
  assert.equal(env.TRUSTED_ORIGINS, LOCAL_ORIGIN);
  assert.equal(env.GOOGLE_REDIRECT_URI, LOCAL_ORIGIN + "/api/auth/google/callback");
  assert.equal(env.MICROSOFT_REDIRECT_URI, LOCAL_ORIGIN + "/api/auth/microsoft/callback");
  assert.equal(env.HELMER_LISTEN_HOST, "127.0.0.1");
  assert.equal(new URL(env.REDIS_URL).hostname, "127.0.0.1");
  assert.equal(env.REQUIRE_REDIS, "true");
  assert.equal(env.R2_ENDPOINT, "");
  assert.equal(env.RESEND_API_KEY, "");
  assert.equal(env.SESSION_SECRET, secrets.HELMER_LOCAL_SESSION_SECRET);
  assert.equal(env.OPENAI_API_KEY, "deployment-provider-fixture");
  assert.equal(env.PAID_API_TEST_OPENAI_API_KEY, undefined);
  assert.equal(env.ALLOW_PAID_API_TESTS, undefined);
  assert.equal(env.AI_USER_DAILY_USD, "5");
  assert.equal(env.ENABLE_BUILD_SEARCH_GROUNDING, "true");
});

test("the local launcher refuses deployment and external Redis configurations", () => {
  for (const NODE_ENV of ["production", "test"]) {
    const env = { ...secrets, NODE_ENV };
    assert.throws(() => configureLocalRuntime(env), /development environment/);
    assert.equal(env.HELMER_LOCAL_RUNTIME, undefined);
  }
  assert.throws(() => configureLocalRuntime({ ...secrets, HELMER_LOCAL_REDIS_URL: "rediss://example.test" }), /loopback Redis/);
  assert.throws(() => configureLocalRuntime({}), /LOCAL_SESSION_SECRET/);
  assert.throws(() => configureLocalRuntime({ ...secrets, HELMER_LOCAL_TURNSTILE_SITE_KEY: "fixture" }), /both local Turnstile/);
});
