import fs from "node:fs/promises";
import path from "node:path";

/**
 * Checks whether a legacy migration has already completed on local disk,
 * in Redis, or in durable R2 storage. When found in Redis or R2, best-effort
 * backfills the faster layers so subsequent cold starts avoid re-scanning.
 *
 * @param {object} params
 * @param {string} params.localMarkerPath
 * @param {any} [params.redis]
 * @param {string} params.redisKey
 * @param {(() => Promise<{ record?: any, notFound?: boolean } | null>) | null} [params.readCloudMarker]
 * @returns {Promise<boolean>}
 */
export async function readLegacyMigrationMarker({
  localMarkerPath,
  redis = null,
  redisKey,
  readCloudMarker = null,
}) {
  // 1. Local disk marker
  if (localMarkerPath) {
    try {
      await fs.access(localMarkerPath);
      return true;
    } catch {
      // Not present locally
    }
  }

  // 2. Shared Redis marker (survives ephemeral container restarts)
  if (redis?.isReady && redisKey && typeof redis.get === "function") {
    try {
      const raw = await redis.get(redisKey);
      if (raw) {
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === "object" && (parsed.completedAt || parsed.migratedAt || parsed.version >= 1)) {
          await writeLocalMarkerBestEffort(localMarkerPath, { ...parsed, skippedFrom: "redis" });
          return true;
        }
      }
    } catch {
      // Fall through to cloud marker
    }
  }

  // 3. Durable R2 marker (survives both container restarts and cold Redis)
  if (typeof readCloudMarker === "function") {
    try {
      const res = await readCloudMarker();
      const record = res?.record;
      if (
        res &&
        !res.notFound &&
        record &&
        typeof record === "object" &&
        !Array.isArray(record) &&
        (record.completedAt || record.migratedAt || record.version >= 1)
      ) {
        if (redis?.isReady && redisKey && typeof redis.set === "function") {
          await redis.set(redisKey, JSON.stringify(record)).catch(() => {});
        }
        await writeLocalMarkerBestEffort(localMarkerPath, { ...record, skippedFrom: "r2" });
        return true;
      }
    } catch {
      // Best effort: fall through so migration can check source safely
    }
  }

  return false;
}

/**
 * Persists a durable legacy migration completion marker across local disk,
 * Redis, and R2 (best-effort, non-destructive).
 *
 * @param {object} params
 * @param {string} params.localMarkerPath
 * @param {any} [params.redis]
 * @param {string} params.redisKey
 * @param {((marker: object) => Promise<any>) | null} [params.writeCloudMarker]
 * @param {object} [params.marker]
 * @returns {Promise<object>}
 */
export async function writeLegacyMigrationMarker({
  localMarkerPath,
  redis = null,
  redisKey,
  writeCloudMarker = null,
  marker = {},
}) {
  const payload = {
    version: 1,
    completedAt: new Date().toISOString(),
    ...marker,
  };

  await writeLocalMarkerBestEffort(localMarkerPath, payload);

  if (redis?.isReady && redisKey && typeof redis.set === "function") {
    await redis.set(redisKey, JSON.stringify(payload)).catch(() => {});
  }

  if (typeof writeCloudMarker === "function") {
    try {
      await writeCloudMarker(payload);
    } catch {
      // Best effort; concurrent replica may already have created marker (412)
    }
  }

  return payload;
}

async function writeLocalMarkerBestEffort(localMarkerPath, payload) {
  if (!localMarkerPath) return;
  try {
    await fs.mkdir(path.dirname(localMarkerPath), { recursive: true });
    await fs.writeFile(localMarkerPath, JSON.stringify(payload), "utf8");
  } catch {
    // Best effort on local ephemeral filesystem
  }
}
