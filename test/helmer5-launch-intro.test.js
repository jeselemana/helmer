import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { FileUserRepository } from "../src/repositories/file-user-repository.js";
import { FileAuthStore } from "../src/auth/auth-store.js";
import { createAuthRouter, publicUser } from "../src/http/auth-router.js";
import { createIdentityMiddleware, createSessionToken } from "../src/http/auth-middleware.js";
import { hashOpaqueToken } from "../src/auth/password.js";
import { ReleaseDismissSchema } from "../src/auth/validation.js";
import { TRANSLATIONS } from "../public/i18n.js";

test("public/helmer-5-banner.jpg exists and is a valid JPEG asset", async () => {
  const bannerPath = path.join(process.cwd(), "public/helmer-5-banner.jpg");
  const buf = await fs.readFile(bannerPath);
  assert.ok(buf.length > 5000, "Banner file is non-empty");
  assert.equal(buf[0], 0xff, "JPEG SOI marker byte 0");
  assert.equal(buf[1], 0xd8, "JPEG SOI marker byte 1");
});

test("ReleaseDismissSchema strictly validates releaseId and rejects unknown fields", () => {
  const ok = ReleaseDismissSchema.safeParse({ releaseId: "helmer-5" });
  assert.equal(ok.success, true);
  assert.equal(ok.data.releaseId, "helmer-5");

  const unknownField = ReleaseDismissSchema.safeParse({ releaseId: "helmer-5", extra: true });
  assert.equal(unknownField.success, false, "Unknown fields must be rejected (.strict())");

  const badFormat = ReleaseDismissSchema.safeParse({ releaseId: "../etc/passwd" });
  assert.equal(badFormat.success, false, "Invalid releaseId characters must be rejected");
});

test("POST /api/auth/releases/dismiss persists account-level dismissal across sessions and devices", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "helmer5-release-dismiss-"));
  try {
    const userRepository = new FileUserRepository(path.join(tmpDir, "users.json"));
    const authStore = new FileAuthStore(path.join(tmpDir, "auth.json"));
    const app = express();
    app.use(express.json());
    app.use(createIdentityMiddleware({ authStore, userRepository }));
    app.use("/api/auth", createAuthRouter({ authStore, userRepository }));

    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      // Unauthenticated request is rejected
      const unauthRes = await fetch(`${baseUrl}/api/auth/releases/dismiss`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ releaseId: "helmer-5" }),
      });
      assert.equal(unauthRes.status, 401);

      // Create user and two independent sessions (simulating two devices)
      const user = await userRepository.create({
        fullName: "Helmer Tester",
        username: "helmertester",
        email: "tester@example.com",
        passwordHash: "dummy-hash",
      });
      assert.deepEqual(publicUser(user).settings.dismissedReleases, []);

      const tokenDeviceA = createSessionToken();
      await authStore.createSession(hashOpaqueToken(tokenDeviceA), user.id, 3600, {
        authVersion: user.authVersion,
      });
      const tokenDeviceB = createSessionToken();
      await authStore.createSession(hashOpaqueToken(tokenDeviceB), user.id, 3600, {
        authVersion: user.authVersion,
      });

      // Dismiss on Device A
      const dismissRes = await fetch(`${baseUrl}/api/auth/releases/dismiss`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `helmer_session=${tokenDeviceA}`,
        },
        body: JSON.stringify({ releaseId: "helmer-5" }),
      });
      assert.equal(dismissRes.status, 200);
      const dismissJson = await dismissRes.json();
      assert.deepEqual(dismissJson.dismissedReleases, ["helmer-5"]);
      assert.deepEqual(dismissJson.user.settings.dismissedReleases, ["helmer-5"]);

      // Idempotent second call does not duplicate
      const secondRes = await fetch(`${baseUrl}/api/auth/releases/dismiss`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `helmer_session=${tokenDeviceA}`,
        },
        body: JSON.stringify({ releaseId: "helmer-5" }),
      });
      assert.equal(secondRes.status, 200);
      const secondJson = await secondRes.json();
      assert.deepEqual(secondJson.dismissedReleases, ["helmer-5"]);

      // Device B immediately sees the persisted dismissal via /api/auth/me
      const meDeviceB = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: `helmer_session=${tokenDeviceB}` },
      });
      assert.equal(meDeviceB.status, 200);
      const meJson = await meDeviceB.json();
      assert.deepEqual(meJson.user.settings.dismissedReleases, ["helmer-5"]);

      // Supports future releases cleanly
      const futureRes = await fetch(`${baseUrl}/api/auth/releases/dismiss`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `helmer_session=${tokenDeviceB}`,
        },
        body: JSON.stringify({ releaseId: "helmer-5.5" }),
      });
      assert.equal(futureRes.status, 200);
      const futureJson = await futureRes.json();
      assert.deepEqual(futureJson.dismissedReleases, ["helmer-5", "helmer-5.5"]);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Frontend launch intro: HTML, i18n, script.js, and style.css meet design, accessibility, and XSS requirements", async () => {
  const [html, js, css] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "public/index.html"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8"),
    fs.readFile(path.join(process.cwd(), "public/style.css"), "utf8"),
  ]);

  assert.ok(html.includes('id="releaseIntroOverlay"'), "releaseIntroOverlay exists in index.html");

  // i18n parity
  assert.equal(TRANSLATIONS.az.releaseIntro.title, "Introducing Helmer 5");
  assert.equal(TRANSLATIONS.en.releaseIntro.title, "Introducing Helmer 5");
  assert.equal(TRANSLATIONS.az.releaseIntro.cta, "Explore Helmer 5");
  assert.equal(TRANSLATIONS.en.releaseIntro.cta, "Explore Helmer 5");

  // Script structure & safety
  const introStart = js.indexOf("export const CURRENT_RELEASE_INTRO_ID =");
  const introEnd = js.indexOf("window.addEventListener(\"helmer:language-change\", () => {", introStart);
  assert.ok(introStart !== -1 && introEnd > introStart, "Release intro block exists in script.js");
  const introBlock = js.slice(introStart, introEnd);
  assert.ok(!introBlock.includes(".innerHTML"), "Release intro strictly avoids innerHTML");
  assert.ok(introBlock.includes("/helmer-5-banner.jpg"), "Uses original Helmer 5 banner asset");
  assert.ok(introBlock.includes("/api/auth/releases/dismiss"), "Persists dismissal to account-level API");
  assert.ok(js.includes("closeReleaseIntro({ immediate: true })"), "Workspace reset closes intro immediately on account change/logout");
  assert.ok(js.includes("maybeShowReleaseIntro(user, epoch, expectedUserId)"), "Boot sequence invokes maybeShowReleaseIntro after auth resolution");

  // CSS minimalism, Inter font, zero CLS aspect-ratio, reduced motion
  assert.ok(css.includes(".release-intro-overlay {"), "release-intro-overlay is styled");
  assert.ok(css.includes("aspect-ratio: 16 / 9;"), "Banner container reserves 16:9 aspect ratio to prevent layout shift");
  assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"), "Reduced motion preference is respected");
});
