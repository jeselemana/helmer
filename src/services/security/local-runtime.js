export const LOCAL_ORIGIN = "http://localhost:5050";

export function configureLocalRuntime(env) {
  if (env.NODE_ENV === "production" || env.NODE_ENV === "test" || env.NODE_TEST_CONTEXT || env.K_SERVICE) {
    throw new Error("The local launcher requires a development environment.");
  }
  const redisUrl = new URL(env.HELMER_LOCAL_REDIS_URL || "redis://127.0.0.1:6380");
  if (redisUrl.protocol !== "redis:" || !["localhost", "127.0.0.1", "[::1]"].includes(redisUrl.hostname)) {
    throw new Error("HELMER_LOCAL_REDIS_URL must point to a dedicated loopback Redis instance.");
  }
  if (!env.HELMER_LOCAL_SESSION_SECRET?.trim() || !env.HELMER_LOCAL_AUTH_SECRET?.trim()) {
    throw new Error("Set HELMER_LOCAL_SESSION_SECRET and HELMER_LOCAL_AUTH_SECRET in .env.local.");
  }

  const localTurnstile = env.HELMER_LOCAL_TURNSTILE_SITE_KEY || env.HELMER_LOCAL_TURNSTILE_SECRET_KEY;
  if (localTurnstile && !(env.HELMER_LOCAL_TURNSTILE_SITE_KEY && env.HELMER_LOCAL_TURNSTILE_SECRET_KEY)) {
    throw new Error("Set both local Turnstile keys together.");
  }
  if (localTurnstile) {
    env.TURNSTILE_SITE_KEY = env.HELMER_LOCAL_TURNSTILE_SITE_KEY;
    env.TURNSTILE_SECRET_KEY = env.HELMER_LOCAL_TURNSTILE_SECRET_KEY;
  } else {
    env.TURNSTILE_SITE_KEY = "";
    env.TURNSTILE_SECRET_KEY = "";
  }

  Object.assign(env, {
    NODE_ENV: "development",
    HELMER_LOCAL_RUNTIME: "true",
    HELMER_LISTEN_HOST: "127.0.0.1",
    PORT: "5050",
    APP_URL: LOCAL_ORIGIN,
    ALLOWED_ORIGINS: LOCAL_ORIGIN,
    TRUSTED_ORIGINS: LOCAL_ORIGIN,
    GOOGLE_REDIRECT_URI: `${LOCAL_ORIGIN}/api/auth/google/callback`,
    MICROSOFT_REDIRECT_URI: `${LOCAL_ORIGIN}/api/auth/microsoft/callback`,
    SESSION_SECRET: env.HELMER_LOCAL_SESSION_SECRET,
    AUTH_SECRET: env.HELMER_LOCAL_AUTH_SECRET,
    REDIS_URL: redisUrl.href,
    REQUIRE_REDIS: "true",
    R2_ENDPOINT: "",
    R2_ACCESS_KEY_ID: "",
    R2_SECRET_ACCESS_KEY: "",
    RESEND_API_KEY: env.HELMER_LOCAL_RESEND_API_KEY || "",
    SMTP_HOST: env.HELMER_LOCAL_SMTP_HOST || "",
    SMTP_USER: env.HELMER_LOCAL_SMTP_USER || "",
    SMTP_PASSWORD: env.HELMER_LOCAL_SMTP_PASSWORD || "",
    SMTP_PASS: "",
  });
}
