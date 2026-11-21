import { createPublicKey, verify } from "node:crypto";
import { EmailVerificationRequestSchema, MicrosoftIdentitySchema, MicrosoftTenantIdSchema } from "./validation.js";
import { hashOpaqueToken } from "./password.js";

const ORIGIN = "https://login.microsoftonline.com";
const ISSUER_TEMPLATE = `${ORIGIN}/{tenantid}/v2.0`;
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const ALIASES = new Set(["common", "organizations", "consumers"]);
const CACHE_TTL_MS = 60 * 60 * 1000;
const KEY_REFRESH_INTERVAL_MS = 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
const MAX_RESPONSE_BYTES = 1024 * 1024;

async function readProviderJson(fetcher, url, options) {
  const response = await fetcher(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Microsoft OIDC request failed");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error("Microsoft OIDC response exceeds its limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function cacheProviderValue(load) {
  let entry;
  let pending;
  return async ({ refresh = false } = {}) => {
    if (pending) return pending;
    const now = Date.now();
    if (entry && now - entry.loadedAt < (refresh ? KEY_REFRESH_INTERVAL_MS : CACHE_TTL_MS)) return entry;
    pending = Promise.resolve().then(load).then(value => {
      entry = { loadedAt: Date.now(), value };
      return entry;
    });
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

function decodeJson(segment) {
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) throw new Error("Invalid Microsoft ID token encoding");
  return JSON.parse(bytes.toString("utf8"));
}

export function createMicrosoftOidc({ env = process.env, appUrl, fetcher = globalThis.fetch } = {}) {
  const tenant = String(env.MICROSOFT_TENANT_ID || "").trim().toLowerCase();
  const clientId = String(env.MICROSOFT_CLIENT_ID || "").trim().toLowerCase();
  const secret = env.MICROSOFT_CLIENT_SECRET;
  const redirectUri = env.MICROSOFT_REDIRECT_URI;
  if (!(ALIASES.has(tenant) || MicrosoftTenantIdSchema.safeParse(tenant).success) ||
      !MicrosoftTenantIdSchema.safeParse(clientId).success || !secret?.trim() || !redirectUri) return null;

  try {
    const app = new URL(appUrl);
    const redirect = new URL(redirectUri);
    const canonical = redirect.origin === app.origin && redirect.protocol === "https:";
    const local = env.NODE_ENV !== "production" && redirect.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname) &&
      (redirect.origin === app.origin || (redirect.port || "80") === String(env.PORT || 8080));
    const callback = new URL("/api/auth/microsoft/callback", redirect.origin);
    if (app.username || app.password || (!canonical && !local) || redirectUri !== callback.href) return null;
  } catch {
    return null;
  }

  const tenantIssuer = ISSUER_TEMPLATE.replace("{tenantid}", tenant === "consumers" ? PERSONAL_TENANT : tenant);
  const issuer = tenant === "common" || tenant === "organizations" ? ISSUER_TEMPLATE : tenantIssuer;
  const authorizeEndpoint = `${ORIGIN}/${tenant}/oauth2/v2.0/authorize`;
  const tokenEndpoint = `${ORIGIN}/${tenant}/oauth2/v2.0/token`;
  const jwksEndpoints = new Set([tenant, "common"].map(id => `${ORIGIN}/${id}/discovery/v2.0/keys`));
  const metadata = cacheProviderValue(async () => {
    const discovery = await readProviderJson(fetcher, `${ORIGIN}/${tenant}/v2.0/.well-known/openid-configuration`);
    if (discovery?.issuer !== issuer || discovery.authorization_endpoint !== authorizeEndpoint ||
        discovery.token_endpoint !== tokenEndpoint || !jwksEndpoints.has(discovery.jwks_uri)) {
      throw new Error("Invalid Microsoft OIDC discovery");
    }
    return discovery;
  });
  const keys = cacheProviderValue(async () => {
    const { value: discovery } = await metadata();
    const jwks = await readProviderJson(fetcher, discovery.jwks_uri);
    if (!Array.isArray(jwks?.keys)) throw new Error("Invalid Microsoft signing keys");
    return jwks.keys;
  });

  return {
    callbackOrigin: new URL(redirectUri).origin,
    async authorizationUrl({ state, nonce, codeChallenge, reauth = false }) {
      const { value: discovery } = await metadata();
      const url = new URL(discovery.authorization_endpoint);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        response_mode: "fragment",
        scope: "openid profile email",
        prompt: reauth ? "login" : "select_account",
        ...(reauth ? { max_age: "0" } : {}),
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.href;
    },

    async exchangeAndVerify({ code, codeVerifier, nonceHash, reauthStartedAt }) {
      const { value: discovery } = await metadata();
      const token = await readProviderJson(fetcher, discovery.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: secret,
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });

      const jwt = token?.id_token;
      if (typeof jwt !== "string" || jwt.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) {
        throw new Error("Invalid Microsoft ID token");
      }
      const [encodedHeader, encodedClaims, encodedSignature] = jwt.split(".");
      const header = decodeJson(encodedHeader);
      const claims = decodeJson(encodedClaims);
      if (header?.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 128 ||
          ["crit", "jku", "jwk", "x5u", "x5c"].some(key => Object.hasOwn(header, key))) {
        throw new Error("Invalid Microsoft ID token header");
      }
      const identity = MicrosoftIdentitySchema.parse({ tenantId: claims?.tid, subject: claims?.sub });
      const expectedIssuer = discovery.issuer.replace("{tenantid}", identity.tenantId);
      const boundIssuer = ISSUER_TEMPLATE.replace("{tenantid}", identity.tenantId);
      const now = Math.floor(Date.now() / 1000);
      if (claims.iss !== expectedIssuer || claims.iss !== boundIssuer || claims.ver !== "2.0" ||
          (tenant === "organizations" && identity.tenantId === PERSONAL_TENANT) ||
          claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId) ||
          !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
          !Number.isSafeInteger(claims.iat) || claims.iat > now + CLOCK_SKEW_SECONDS || claims.iat >= claims.exp ||
          (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + CLOCK_SKEW_SECONDS || claims.nbf >= claims.exp)) ||
          typeof claims.nonce !== "string" || hashOpaqueToken(claims.nonce) !== nonceHash ||
          (reauthStartedAt !== undefined && (!Number.isSafeInteger(claims.auth_time) ||
            claims.auth_time < reauthStartedAt - 30 || claims.auth_time > now + CLOCK_SKEW_SECONDS))) {
        throw new Error("Invalid Microsoft ID token claims");
      }

      const matches = key => key?.kid === header.kid && key.kty === "RSA" && key.use === "sig" &&
        (!key.alg || key.alg === "RS256") && (key.issuer === ISSUER_TEMPLATE || key.issuer === boundIssuer);
      let { value: jwks } = await keys();
      if (!jwks.some(matches)) ({ value: jwks } = await keys({ refresh: true }));
      const signature = Buffer.from(encodedSignature, "base64url");
      const signed = Buffer.from(`${encodedHeader}.${encodedClaims}`);
      const verified = jwks.filter(matches).some(key => {
        try {
          const publicKey = createPublicKey({ key: { kty: "RSA", n: key.n, e: key.e }, format: "jwk" });
          return publicKey.asymmetricKeyDetails.modulusLength >= 2048 && verify("RSA-SHA256", signed, publicKey, signature);
        } catch {
          return false;
        }
      });
      if (!verified) throw new Error("Invalid Microsoft ID token signature");
      const profileEmail = EmailVerificationRequestSchema.shape.email.safeParse(claims.email);
      return {
        identity,
        fullName: typeof claims.name === "string" ? claims.name.trim().slice(0, 80) : "",
        profileEmail: profileEmail.success ? profileEmail.data : null,
        preferredUsername: typeof claims.preferred_username === "string" ? claims.preferred_username.slice(0, 254) : "",
      };
    },
  };
}
