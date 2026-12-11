import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const GUEST_COOKIE = "helmer_guest";
const COOKIE_NAME = GUEST_COOKIE;
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const PUBLIC_READ_PATHS = new Set([
  "/api/auth/config",
  "/api/security/config",
  "/api/legal/release",
]);

let warnedAboutFallbackSecret = false;

export function resolveGuestSecret(env = process.env) {
  const secret = env.SESSION_SECRET || env.AUTH_SECRET;
  if (env.NODE_ENV === "production" && (!secret || !secret.trim())) {
    throw new Error("Fatal: SESSION_SECRET or AUTH_SECRET environment variable is required in production mode.");
  }
  if (secret && secret.trim()) return secret.trim();
  if (!warnedAboutFallbackSecret) {
    warnedAboutFallbackSecret = true;
    console.warn("⚠️ SESSION_SECRET is not set; guest cookies are signed with a public development key.");
  }
  return "helmer_guest_hmac_secret_fallback_key";
}

export function parseCookies(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf("=");
        if (separator === -1) return [part, ""];
        try {
          return [part.slice(0, separator), decodeURIComponent(part.slice(separator + 1))];
        } catch {
          return [part.slice(0, separator), ""];
        }
      }),
  );
}

export function isValidGuestId(value) {
  return /^guest_[0-9a-f-]{36}$/i.test(value || "");
}

export function signGuestId(guestId, secret = resolveGuestSecret()) {
  const signature = createHmac("sha256", secret).update(guestId).digest("hex").slice(0, 32);
  return `${guestId}.${signature}`;
}

export function verifyGuestCookie(cookieValue, secret = resolveGuestSecret()) {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const dotIndex = cookieValue.indexOf(".");
  if (dotIndex === -1) return null;
  const guestId = cookieValue.slice(0, dotIndex);
  const signature = cookieValue.slice(dotIndex + 1);
  if (!isValidGuestId(guestId)) return null;
  const expected = createHmac("sha256", secret).update(guestId).digest("hex").slice(0, 32);
  if (signature.length !== expected.length) return null;
  try {
    if (timingSafeEqual(Buffer.from(signature, "utf8"), Buffer.from(expected, "utf8"))) {
      return guestId;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearGuestCookie(req, res) {
  const forwardedProtocol = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const secure = process.env.NODE_ENV === "production" || req.secure || forwardedProtocol === "https";
  res.append(
    "Set-Cookie",
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`,
  );
}

export function shouldIssueGuestCookie(req) {
  if (req.method !== "GET" && req.method !== "HEAD") return true;
  const path = req.path.toLowerCase().replace(/\/+$/, "") || "/";
  return /^\/(?:api|admin)(?:\/|$)/.test(path) && !PUBLIC_READ_PATHS.has(path);
}

export function guestSession(req, res, next, { issueCookie = true } = {}) {
  const cookies = parseCookies(req.headers.cookie);
  const rawCookie = cookies[COOKIE_NAME];
  const verifiedGuestId = verifyGuestCookie(rawCookie);
  const ownerId = verifiedGuestId || `guest_${randomUUID()}`;

  if (!verifiedGuestId && issueCookie) {
    const forwardedProtocol = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const secure = process.env.NODE_ENV === "production" || req.secure || forwardedProtocol === "https";
    const signedValue = signGuestId(ownerId);
    res.append(
      "Set-Cookie",
      `${COOKIE_NAME}=${encodeURIComponent(signedValue)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ONE_YEAR_SECONDS}${
        secure ? "; Secure" : ""
      }`,
    );
  }

  req.ownerId = ownerId;
  next();
}
