import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { hashOpaqueToken } from "../auth/password.js";
import { hasVerifiedWorkspaceIdentity } from "../auth/workspace-identity.js";
import { GUEST_COOKIE, clearGuestCookie, parseCookies, resolveGuestSecret, verifyGuestCookie } from "./session.js";

export { GUEST_COOKIE, clearGuestCookie, parseCookies };
export const SESSION_COOKIE = "helmer_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const PENDING_REGISTRATION_COOKIE = "helmer_pending_registration";
export const PENDING_REGISTRATION_TTL_SECONDS = 10 * 60;
export const PENDING_REGISTRATION_PATH = "/complete-registration";

const PENDING_GATE_EXEMPT_API_PATHS = new Set([
  "/api/health",
  "/ready",
  "/api/auth/config",
  "/api/security/config",
  "/api/legal/release",
  "/api/auth/pending-registration",
  "/api/auth/pending-registration/confirm",
  "/api/auth/pending-registration/cancel",
  "/api/auth/logout",
  "/api/auth/login",
  "/api/auth/signup",
  "/api/auth/register",
  "/api/auth/username-availability",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/email-verification/resend",
  "/api/auth/email-verification/confirm",
  "/api/auth/google/nonce",
  "/api/auth/google",
  "/api/auth/google/authorize",
  "/api/auth/google/callback",
  "/api/auth/google/enrollment/email",
  "/api/auth/google/enrollment/confirm",
]);

const PENDING_GATE_EXEMPT_PAGE_PATHS = new Set([
  PENDING_REGISTRATION_PATH,
  "/terms",
  "/terms-of-service",
  "/privacy",
  "/privacy-policy",
  "/faq",
  "/suallar",
  "/about",
  "/haqqimizda",
  "/login",
  "/signin",
  "/signup",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
]);

function secureRequest(req) {
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  return process.env.NODE_ENV === "production" || req.secure || forwarded === "https";
}

export function pendingRegistrationCookieName(req) {
  return `${secureRequest(req) ? "__Host-" : ""}${PENDING_REGISTRATION_COOKIE}`;
}

export function createPendingRegistrationToken() {
  return randomBytes(32).toString("base64url");
}

export function pendingRegistrationStoreKey(tokenId) {
  return hashOpaqueToken(`pending_registration:${tokenId}`);
}

export function signPendingRegistrationToken(tokenId, secret = resolveGuestSecret()) {
  const signature = createHmac("sha256", secret)
    .update(`pending_registration:${tokenId}`)
    .digest("base64url");
  return `${tokenId}.${signature}`;
}

export function verifyPendingRegistrationCookie(cookieValue, secret = resolveGuestSecret()) {
  if (!cookieValue || typeof cookieValue !== "string" || cookieValue.length > 200) return null;
  const dotIndex = cookieValue.indexOf(".");
  if (dotIndex === -1) return null;
  const tokenId = cookieValue.slice(0, dotIndex);
  const signature = cookieValue.slice(dotIndex + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(tokenId) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
  const expected = createHmac("sha256", secret)
    .update(`pending_registration:${tokenId}`)
    .digest("base64url");
  const sigBuf = Buffer.from(signature, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return null;
  try {
    return timingSafeEqual(sigBuf, expBuf) ? tokenId : null;
  } catch {
    return null;
  }
}

export function setPendingRegistrationCookie(req, res, tokenId) {
  const signed = signPendingRegistrationToken(tokenId);
  res.append(
    "Set-Cookie",
    `${pendingRegistrationCookieName(req)}=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${PENDING_REGISTRATION_TTL_SECONDS}${secureRequest(req) ? "; Secure" : ""}`,
  );
}

export function clearPendingRegistrationCookie(req, res) {
  res.append(
    "Set-Cookie",
    `${pendingRegistrationCookieName(req)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureRequest(req) ? "; Secure" : ""}`,
  );
}

export function setSessionCookie(req, res, token) {
  res.append("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureRequest(req) ? "; Secure" : ""}`);
}

export function clearSessionCookie(req, res) {
  res.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureRequest(req) ? "; Secure" : ""}`);
}

export function createSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function createIdentityMiddleware({ authStore, userRepository }) {
  async function attachPendingRegistration(req, res, cookies) {
    const rawPending = cookies[pendingRegistrationCookieName(req)];
    if (!rawPending) return;
    const tokenId = verifyPendingRegistrationCookie(rawPending);
    if (!tokenId) {
      clearPendingRegistrationCookie(req, res);
      return;
    }
    const pendingKey = pendingRegistrationStoreKey(tokenId);
    const record = typeof authStore?.getResetToken === "function"
      ? await authStore.getResetToken(pendingKey)
      : null;
    if (!record || record.purpose !== "pending_registration") {
      clearPendingRegistrationCookie(req, res);
      return;
    }
    req.pendingRegistration = {
      ...record,
      id: pendingKey,
      tokenId,
    };
  }

  return async function identity(req, res, next) {
    try {
      const cookies = parseCookies(req.headers.cookie);
      req.guestOwnerId = verifyGuestCookie(cookies[GUEST_COOKIE]);
      const rawToken = cookies[SESSION_COOKIE];
      if (!rawToken || rawToken.length > 200) {
        await attachPendingRegistration(req, res, cookies);
        return next();
      }
      const sessionId = hashOpaqueToken(rawToken);
      const canPreloadStore = typeof userRepository?.readStore === "function";
      const [session, preloadedStore] = await Promise.all([
        authStore.getSession(sessionId),
        canPreloadStore ? userRepository.readStore({ force: false, clone: false, raw: true }).catch(() => null) : Promise.resolve(null),
      ]);
      if (!session) {
        clearSessionCookie(req, res);
        await attachPendingRegistration(req, res, cookies);
        return next();
      }
      let user = Array.isArray(preloadedStore?.users)
        ? (typeof userRepository?.extractUserById === "function"
            ? userRepository.extractUserById(preloadedStore, session.userId)
            : (preloadedStore.users.find((item) => item.id === session.userId) || null))
        : await userRepository.findById(session.userId);
      const needsCloudRevalidation = Boolean(
        !user ||
        (userRepository?.cloud && (session.authVersion !== (user.authVersion || 1) || !hasVerifiedWorkspaceIdentity(user)))
      );
      if (needsCloudRevalidation && typeof userRepository.syncFromR2 === "function") {
        await userRepository.syncFromR2(true).catch(() => {});
        user = await userRepository.findById(session.userId);
      }
      if (!user) {
        clearSessionCookie(req, res);
        await attachPendingRegistration(req, res, cookies);
        return next();
      }
      if (session.protocolVersion !== 2 || session.authVersion !== (user.authVersion || 1)) {
        await authStore.deleteSession(sessionId);
        clearSessionCookie(req, res);
        await attachPendingRegistration(req, res, cookies);
        return next();
      }
      if (user.passwordChangedAt && session.createdAt) {
        const passwordChangedTime = new Date(user.passwordChangedAt).getTime();
        if (passwordChangedTime > session.createdAt + 1000) {
          if (authStore?.deleteSession) {
            await authStore.deleteSession(sessionId).catch(() => {});
          }
          clearSessionCookie(req, res);
          await attachPendingRegistration(req, res, cookies);
          return next();
        }
      }
      if (user.status === "deleted" || (user.scheduledDeletionAt && new Date(user.scheduledDeletionAt) <= new Date())) {
        if (authStore?.invalidateUserSessions) {
          await authStore.invalidateUserSessions(user.id).catch(() => {});
        } else {
          await authStore.deleteSession(sessionId).catch(() => {});
        }
        clearSessionCookie(req, res);
        await attachPendingRegistration(req, res, cookies);
        return next();
      }
      req.auth = { user, sessionId, session };
      req.user = user;
      req.ownerId = user.id;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function enforcePendingRegistrationGate(req, res, next) {
  if (!req.pendingRegistration || req.user) return next();
  const normalizedPath = String(req.path || "/").replace(/\/{2,}/g, "/").toLowerCase().replace(/\/+$/, "") || "/";
  if (PENDING_GATE_EXEMPT_API_PATHS.has(normalizedPath)) return next();

  const isApiRoute =
    normalizedPath === "/api" ||
    normalizedPath.startsWith("/api/") ||
    normalizedPath === "/admin/api" ||
    normalizedPath.startsWith("/admin/api/");

  if (isApiRoute) {
    res.set("Cache-Control", "no-store");
    return res.status(403).json({
      error: "Qeydiyyatı tamamlamaq üçün yaş və hüquqi razılıq təsdiqi tələb olunur.",
      code: "PENDING_REGISTRATION_REQUIRED",
      redirectTo: PENDING_REGISTRATION_PATH,
    });
  }

  if ((req.method === "GET" || req.method === "HEAD") && PENDING_GATE_EXEMPT_PAGE_PATHS.has(normalizedPath)) {
    return next();
  }

  res.set("Cache-Control", "no-store");
  if (req.method === "GET" || req.method === "HEAD") {
    return res.redirect(302, PENDING_REGISTRATION_PATH);
  }
  return res.status(403).json({
    error: "Qeydiyyatı tamamlamaq üçün yaş və hüquqi razılıq təsdiqi tələb olunur.",
    code: "PENDING_REGISTRATION_REQUIRED",
    redirectTo: PENDING_REGISTRATION_PATH,
  });
}

export function requireAuth(req, res, next) {
  if (hasVerifiedWorkspaceIdentity(req.auth?.user) && (!req.auth.user.status || req.auth.user.status === 'active')) return next();
  if (req.pendingRegistration) {
    res.set("Cache-Control", "no-store");
    return res.status(403).json({
      error: "Qeydiyyatı tamamlamaq üçün yaş və hüquqi razılıq təsdiqi tələb olunur.",
      code: "PENDING_REGISTRATION_REQUIRED",
      redirectTo: PENDING_REGISTRATION_PATH,
    });
  }
  return res.status(401).json({ error: "Davam etmək üçün hesabına daxil ol.", code: "AUTH_REQUIRED" });
}

export function isModelImprovementEnabled(req) {
  if (req?.user?.settings) {
    return req.user.settings.modelImprovement === true && req.user.settings.personalIntelligence !== false;
  }
  return false;
}

