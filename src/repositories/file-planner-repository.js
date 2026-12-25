import { guestVisible, guestQuota } from "../services/security/guest-retention.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  isR2Configured,
  readPlannerObject,
  writePlannerObject,
  deletePlannerObject,
  readTenantObject,
  writeTenantObject,
} from "../http/r2-storage.js";
import { readLegacyMigrationMarker, writeLegacyMigrationMarker } from "./legacy-migration-marker.js";
import { TenantLockManager } from "./tenant-lock.js";
import { storageCorruption, writeJsonAtomically } from "./atomic-json-store.js";

export class FilePlannerRepository {
  /**
   * @param {string} filePath - Path to planner.json or planner directory
   * @param {any} redis - Optional Redis client
   * @param {object} options - Optional overrides for cloud functions
   */
  constructor(filePath, redis = null, options = {}) {
    this.filePath = filePath;
    this.redis = redis;
    this.cloud = options.cloud ?? isR2Configured();
    this.hasCustomCloudReads = Boolean(options.readCloud);
    this.hasCustomCloudWrites = Boolean(options.writeCloud);
    this.readCloud = options.readCloud || readPlannerObject;
    this.writeCloud = options.writeCloud || writePlannerObject;
    this.deleteCloud = options.deleteCloud || deletePlannerObject;

    // Resolve directories and legacy file paths
    if (filePath && path.extname(filePath) === ".json") {
      this.legacyFilePath = filePath;
      this.plannerDir = path.join(path.dirname(filePath), "planner");
    } else {
      this.legacyFilePath = filePath ? path.join(filePath, "planner.json") : null;
      this.plannerDir = filePath
        ? (path.basename(filePath) === "planner" ? filePath : path.join(filePath, "planner"))
        : path.join(process.cwd(), "data", "planner");
    }
    this.baseDir = this.plannerDir;
    this.migrationMarkerPath = path.join(this.plannerDir, ".migration_done");
    this.migrationMarkerRedisKey = "helmer:migration:planner-v1:done";
    this.migrationMarkerCloudKey = "migrations/planner-v1.done.json";
    this.readLegacyCloud = options.readLegacyCloud !== undefined
      ? options.readLegacyCloud
      : ((this.cloud && !this.hasCustomCloudReads && isR2Configured())
        ? () => readTenantObject("planner.json", { force: false })
        : null);
    this.readMigrationMarkerCloud = options.readMigrationMarkerCloud !== undefined
      ? options.readMigrationMarkerCloud
      : ((this.cloud && !this.hasCustomCloudReads && isR2Configured())
        ? () => readTenantObject(this.migrationMarkerCloudKey, { force: false })
        : null);
    this.writeMigrationMarkerCloud = options.writeMigrationMarkerCloud !== undefined
      ? options.writeMigrationMarkerCloud
      : ((this.cloud && !this.hasCustomCloudWrites && isR2Configured())
        ? (marker) => writeTenantObject(this.migrationMarkerCloudKey, marker, null).catch(() => false)
        : null);

    const baseLockDir = this.plannerDir
      ? path.dirname(this.plannerDir)
      : path.join(process.cwd(), "data");
    this.lockManager = new TenantLockManager(baseLockDir);

    // In-memory per-tenant queue Map: tenantKey -> Promise
    this.tenantQueues = new Map();

    // Track last synced ETag/digest per tenantKey to skip redundant disk/Redis writes on unchanged R2 reads
    this.syncedShardTags = new Map();
    this.inFlightTenantReads = new Map();

    // Migration memoization promise
    this._migrationPromise = null;
  }

  /**
   * Compute deterministic 64-character SHA-256 tenant hash.
   * @param {string} ownerId
   * @returns {string}
   */
  tenantKey(ownerId) {
    if (!ownerId || typeof ownerId !== "string") {
      throw new Error("Invalid ownerId for planner repository");
    }
    return createHash("sha256").update(ownerId.trim()).digest("hex");
  }

  /**
   * Local filesystem path for tenant shard.
   * @param {string} tenantKey
   * @returns {string}
   */
  tenantFilePath(tenantKey) {
    return path.join(this.plannerDir, `${tenantKey}.json`);
  }

  /**
   * Redis key for tenant planner tasks.
   * @param {string} ownerId
   * @returns {string}
   */
  tenantRedisKey(ownerId) {
    return `marketify:store:planner:${ownerId}`;
  }

  /**
   * Ensure storage directory exists and startup migration has executed.
   */
  async ensure() {
    await fs.mkdir(this.plannerDir, { recursive: true });
    await this.ensureMigrated();
  }

  /**
   * Idempotent migration trigger.
   */
  async ensureMigrated() {
    if (!this._migrationPromise) {
      this._migrationPromise = this.migrateLegacyPlannerIfPresent().catch((err) => {
        this._migrationPromise = null;
        throw err;
      });
    }
    return this._migrationPromise;
  }

  /**
   * Migrate legacy monolithic planner.json / Redis / R2 into per-tenant shards.
   */
  async migrateLegacyPlannerIfPresent() {
    let localLegacyExists = false;
    if (this.legacyFilePath) {
      try {
        await fs.access(this.legacyFilePath);
        localLegacyExists = true;
      } catch {}
    }

    const hasDurableMarker = await readLegacyMigrationMarker({
      localMarkerPath: this.migrationMarkerPath,
      redis: this.redis,
      redisKey: this.migrationMarkerRedisKey,
      readCloudMarker: this.readMigrationMarkerCloud,
    });

    // If migration already finished and there is no unmigrated local legacy file, exit early
    if (hasDurableMarker && !localLegacyExists) {
      return { migratedCount: 0, tenantsCount: 0, skipped: true };
    }

    let legacyRecords = null;
    let legacyCloudReadFailed = false;

    // 1. Check local legacy file
    if (this.legacyFilePath && localLegacyExists) {
      try {
        const raw = await fs.readFile(this.legacyFilePath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          legacyRecords = parsed;
        }
      } catch (err) {
        if (err.code !== "ENOENT") {
          console.error("Error reading legacy local planner.json:", err?.message || err);
        }
      }
    }

    // 2. Check R2 legacy object if not found locally (and migration was not already marked done)
    if (!hasDurableMarker && (!legacyRecords || legacyRecords.length === 0) && typeof this.readLegacyCloud === "function") {
      try {
        const r2Res = await this.readLegacyCloud();
        const r2Data = Array.isArray(r2Res) ? r2Res : r2Res?.record;
        if (Array.isArray(r2Data) && r2Data.length > 0) {
          legacyRecords = r2Data;
        }
      } catch (err) {
        legacyCloudReadFailed = true;
        console.error("Error reading legacy R2 planner.json:", err?.message || err);
      }
    }

    // 3. Check legacy Redis global key if still empty (and migration was not already marked done)
    if (!hasDurableMarker && (!legacyRecords || legacyRecords.length === 0) && this.redis?.isReady) {
      try {
        const rawRedis = await this.redis.get("marketify:store:planner");
        if (rawRedis) {
          const parsed = JSON.parse(rawRedis);
          if (Array.isArray(parsed) && parsed.length > 0) {
            legacyRecords = parsed;
          }
        }
      } catch (err) {
        console.error("Error reading legacy Redis planner:", err?.message || err);
      }
    }

    if (!legacyRecords || !Array.isArray(legacyRecords) || legacyRecords.length === 0) {
      if (this.redis?.isReady && typeof this.redis.del === "function") {
        await this.redis.del("marketify:store:planner").catch(() => {});
      }
      if (!legacyCloudReadFailed) {
        // Mark migration as done so we never search legacy stores on subsequent boots
        await writeLegacyMigrationMarker({
          localMarkerPath: this.migrationMarkerPath,
          redis: this.redis,
          redisKey: this.migrationMarkerRedisKey,
          writeCloudMarker: this.writeMigrationMarkerCloud,
          marker: { migratedAt: new Date().toISOString(), empty: true },
        });
      }
      return { migratedCount: 0, tenantsCount: 0 };
    }

    console.log(`[FilePlannerRepository] Discovered ${legacyRecords.length} legacy planner tasks. Migrating to per-tenant shards...`);

    // Group by ownerId
    const byOwner = new Map();
    for (const record of legacyRecords) {
      if (!record || !record.ownerId) continue;
      if (!byOwner.has(record.ownerId)) {
        byOwner.set(record.ownerId, []);
      }
      byOwner.get(record.ownerId).push(record);
    }

    await fs.mkdir(this.plannerDir, { recursive: true });

    let migratedRecordsCount = 0;
    let migrationIncomplete = false;
    const isCloud = this.cloud ?? isR2Configured();
    for (const [ownerId, records] of byOwner.entries()) {
      const tenantKey = this.tenantKey(ownerId);
      const snapshot = await this.readTenantDataWithEtag(ownerId, tenantKey, { coalesce: false }).catch(() => null);
      if (!snapshot) {
        migrationIncomplete = true;
        continue;
      }
      const { records: existing, etag, notFound, tombstone } = snapshot;
      if (tombstone) {
        continue;
      }
      // If tenant already has an authoritative shard in R2, do not merge stale legacy records
      if (isCloud && !notFound && etag) {
        continue;
      }
      const existingIds = new Set((existing || []).map((r) => r.id));

      const merged = [...existing];
      let added = 0;
      for (const rec of records) {
        if (!existingIds.has(rec.id)) {
          merged.push(rec);
          existingIds.add(rec.id);
          added++;
        }
      }

      if (added === 0) {
        continue;
      }

      let committed = !isCloud;
      if (isCloud) {
        let currentEtag = etag;
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            this.inFlightTenantReads.delete(tenantKey);
            const success = await this.writeCloud(tenantKey, merged, currentEtag);
            this.inFlightTenantReads.delete(tenantKey);
            if (success) {
              committed = true;
              break;
            }
          } catch (err) {
            this.inFlightTenantReads.delete(tenantKey);
            console.error(`Failed to migrate shard to R2 for tenant ${tenantKey}:`, err?.message || err);
            break;
          }
          const fresh = await this.readTenantDataWithEtag(ownerId, tenantKey, { coalesce: false }).catch(() => null);
          if (!fresh || fresh.tombstone || (!fresh.notFound && fresh.etag)) {
            committed = true;
            break;
          }
          currentEtag = fresh.etag;
        }
      }

      if (!committed) {
        migrationIncomplete = true;
        console.error(`Legacy planner migration skipped local commit for tenant ${tenantKey}: R2 OCC did not converge.`);
        continue;
      }

      migratedRecordsCount += added;
      await this.writeLocalTenant(tenantKey, merged);

      if (this.redis?.isReady) {
        await this.redis.set(this.tenantRedisKey(ownerId), JSON.stringify(merged)).catch(() => {});
      }
    }

    // Rename legacy file to .migrated backup only when every tenant committed cleanly
    if (this.legacyFilePath && !migrationIncomplete) {
      try {
        const backupPath = `${this.legacyFilePath}.migrated`;
        await fs.rename(this.legacyFilePath, backupPath).catch(() => {});
      } catch {}
    }

    // Purge legacy Redis key to prevent resurrection on future restarts (never delete R2 objects)
    if (!migrationIncomplete && this.redis?.isReady && typeof this.redis.del === "function") {
      await this.redis.del("marketify:store:planner").catch(() => {});
    }

    // Write durable persistent marker across local disk, Redis, and R2
    if (!migrationIncomplete && !legacyCloudReadFailed) {
      await writeLegacyMigrationMarker({
        localMarkerPath: this.migrationMarkerPath,
        redis: this.redis,
        redisKey: this.migrationMarkerRedisKey,
        writeCloudMarker: this.writeMigrationMarkerCloud,
        marker: {
          migratedAt: new Date().toISOString(),
          tasksCount: migratedRecordsCount,
          tenantsCount: byOwner.size,
        },
      });
    }

    console.log(`[FilePlannerRepository] Successfully migrated ${migratedRecordsCount} tasks across ${byOwner.size} tenants.`);
    return { migratedCount: migratedRecordsCount, tenantsCount: byOwner.size };
  }

  /**
   * Execute an operation inside a per-tenant lock.
   * Guarantees concurrent operations on the same tenant never interleave across instances or processes.
   * @param {string} ownerId
   * @param {(tenantKey: string) => Promise<any>} fn
   * @returns {Promise<any>}
   */
  async runInTenantLock(ownerId, fn) {
    const tenantKey = this.tenantKey(ownerId);
    return this.lockManager.runInLock(tenantKey, () => fn(tenantKey));
  }

  /**
   * Alias for runInTenantLock.
   */
  async withTenantLock(ownerId, fn) {
    return this.runInTenantLock(ownerId, fn);
  }

  /**
   * Lock across two tenant IDs in deterministic order to prevent deadlocks.
   */
  async withTenantLocks(ownerId1, ownerId2, fn) {
    const key1 = this.tenantKey(ownerId1);
    const key2 = this.tenantKey(ownerId2);
    return this.lockManager.runInMultiLock([key1, key2], () => fn());
  }

  /**
   * Read tenant records and R2 ETag across R2, Redis, and local filesystem.
   * @param {string} tenantKey
   * @returns {ReturnType<typeof readPlannerObject>}
   */
  async readCloudSnapshot(tenantKey, { clone = true, coalesce = true } = {}) {
    if (!coalesce) {
      const res = await this.readCloud(tenantKey, { force: true, clone: false });
      return clone ? structuredClone(res) : res;
    }
    let pending = this.inFlightTenantReads.get(tenantKey);
    if (!pending) {
      pending = Promise.resolve().then(() => this.readCloud(tenantKey, { force: true, clone: false }));
      this.inFlightTenantReads.set(tenantKey, pending);
      const clear = () => { if (this.inFlightTenantReads.get(tenantKey) === pending) this.inFlightTenantReads.delete(tenantKey); };
      pending.then(clear, clear);
    }
    const res = await pending;
    return clone ? structuredClone(res) : res;
  }

  async readTenantDataWithEtag(ownerId, tenantKey, options = {}) {
    // 1. Try Cloudflare R2
    if (this.cloud) {
      try {
        const res = await this.readCloudSnapshot(tenantKey, options);
        const { record, etag, notFound, tombstone } = res || {};
        if (tombstone || (record && typeof record === "object" && !Array.isArray(record) && record._tombstone)) {
          this.syncedShardTags.delete(tenantKey);
          await fs.rm(this.tenantFilePath(tenantKey), { force: true }).catch(() => {});
          if (this.redis?.isReady) {
            await this.redis.del(this.tenantRedisKey(ownerId)).catch(() => {});
          }
          return { records: [], etag, notFound: false, tombstone: true, deletedAt: record?.deletedAt };
        }
        if (record && Array.isArray(record)) {
          const tagKey = etag
            ? `${etag}:${record.length}:${record[0]?.id || ""}:${record[0]?.updatedAt || ""}:${record.at(-1)?.id || ""}:${record.at(-1)?.updatedAt || ""}`
            : createHash("sha256").update(JSON.stringify(record)).digest("hex");
          if (this.syncedShardTags.get(tenantKey) !== tagKey) {
            await this.writeLocalTenant(tenantKey, record).catch(() => {});
            if (this.redis?.isReady) {
              await this.redis.set(this.tenantRedisKey(ownerId), JSON.stringify(record)).catch(() => {});
            }
            this.syncedShardTags.set(tenantKey, tagKey);
          }
          return { records: record, etag, notFound: false, tombstone: false };
        }
        if (notFound || record === null) {
          this.syncedShardTags.delete(tenantKey);
          await fs.rm(this.tenantFilePath(tenantKey), { force: true }).catch(() => {});
          if (this.redis?.isReady) {
            await this.redis.del(this.tenantRedisKey(ownerId)).catch(() => {});
          }
          return { records: [], etag: null, notFound: true, tombstone: false };
        }
        throw storageCorruption("Invalid authoritative tenant shard structure.");
      } catch (err) {
        console.error(`R2 planner read error (${tenantKey}):`, err?.message || err);
        throw err;
      }
    }

    // Local disk is authoritative; Redis may contain a stale mirror after an outage.
    const targetPath = this.tenantFilePath(tenantKey);
    try {
      const raw = await fs.readFile(targetPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed._tombstone) {
        return { records: [], etag: null, notFound: false, tombstone: true, deletedAt: parsed.deletedAt };
      }
      if (!Array.isArray(parsed)) throw storageCorruption("Invalid tenant shard structure.");
      const records = parsed;
      if (records.length > 0 && this.redis?.isReady) {
        const digest = createHash("sha256").update(raw).digest("hex");
        if (this.syncedShardTags.get(tenantKey) !== digest) {
          await this.redis.set(this.tenantRedisKey(ownerId), JSON.stringify(records)).catch(() => {});
          this.syncedShardTags.set(tenantKey, digest);
        }
      }
      return { records, etag: null, notFound: false, tombstone: false };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { records: [], etag: null, notFound: true, tombstone: false };
      }
      if (error instanceof SyntaxError) {
        throw storageCorruption(`Planner shard ${tenantKey} contains invalid JSON.`, error);
      }
      throw error;
    }
  }

  /**
   * Atomic local write using PID + UUID temporary file followed by fs.rename.
   * @param {string} tenantKey
   * @param {any[]} records
   */
  async writeLocalTenant(tenantKey, records) {
    await fs.mkdir(this.plannerDir, { recursive: true });
    await writeJsonAtomically(this.tenantFilePath(tenantKey), records);
  }

  /**
   * Safe atomic local disk write (backward compatibility helper)
   */
  async writeLocalFile(targetPath, records) {
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tempPath, `${JSON.stringify(records, null, 2)}\n`, "utf8");
      await fs.rename(tempPath, targetPath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  /**
   * Optimistic Concurrency Control (OCC) mutation wrapper.
   * Wraps read-modify-write inside in-process tenant queue and retries up to 10 times on R2 412 conflicts.
   * @param {string} ownerId
   * @param {(records: any[]) => { updated?: any[], result?: any } | { records?: any[], result?: any } | any} mutator
   * @returns {Promise<any>}
   */
  async mutateTenant(ownerId, mutator) {
    await this.ensureMigrated();

    return this.runInTenantLock(ownerId, async (tenantKey) => {
      const isCloud = this.cloud ?? isR2Configured();
      const maxAttempts = isCloud ? 10 : 1;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { records, etag, tombstone } = await this.readTenantDataWithEtag(ownerId, tenantKey, { coalesce: false });

        if (tombstone) {
          return null;
        }

        const recordsCopy = JSON.parse(JSON.stringify(records));

        const mutatorOutput = await mutator(recordsCopy);
        const nextRecords = mutatorOutput?.updated !== undefined
          ? mutatorOutput.updated
          : (mutatorOutput?.records !== undefined
            ? mutatorOutput.records
            : (Array.isArray(mutatorOutput) ? mutatorOutput : recordsCopy));
        const returnValue = mutatorOutput?.result !== undefined ? mutatorOutput.result : mutatorOutput;

        // Perform R2 conditional PUT with OCC ETag
        if (isCloud) {
          this.inFlightTenantReads.delete(tenantKey);
          const success = await this.writeCloud(tenantKey, nextRecords, etag);
          this.inFlightTenantReads.delete(tenantKey);
          if (!success) {
            // Precondition failed (412/409): wait with exponential jitter and retry
            await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 40) + attempt * 25));
            continue;
          }
        }

        // Commit to local filesystem and Redis
        this.inFlightTenantReads.delete(tenantKey);
        this.syncedShardTags.delete(tenantKey);
        await this.writeLocalTenant(tenantKey, nextRecords);

        if (this.redis?.isReady) {
          try {
            await this.redis.set(this.tenantRedisKey(ownerId), JSON.stringify(nextRecords));
          } catch (err) {
            console.error(`Redis planner write error (${tenantKey}):`, { name: err?.name, code: err?.code });
          }
        }

        return returnValue;
      }

      const err = Object.assign(new Error("Planner storage concurrency conflict. Maximum retries exceeded."), {
        code: "STORAGE_BUSY",
        statusCode: 503,
      });
      throw err;
    });
  }

  /**
   * Read all records for a specific tenant.
   * @param {string} ownerId
   * @returns {Promise<any[]>}
   */
  async readTenant(ownerId, options = {}) {
    await this.ensureMigrated();
    const tenantKey = this.tenantKey(ownerId);
    const { records, tombstone } = await this.readTenantDataWithEtag(ownerId, tenantKey, options);
    if (tombstone) return [];
    return records.filter((r) => !r.deleted && guestVisible(r, ownerId));
  }

  /**
   * Backwards-compatible readAll method:
   * - If ownerId is provided, returns that tenant's records.
   * - If ownerId is omitted, aggregates records across all local tenant shard files.
   * @param {string} [ownerId]
   * @returns {Promise<any[]>}
   */
  async readAll(ownerId = null) {
    if (ownerId) {
      return this.readTenant(ownerId);
    }

    await this.ensure();

    try {
      const entries = await fs.readdir(this.plannerDir, { withFileTypes: true });
      const aggregated = [];
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".json") && !entry.name.endsWith(".tmp")) {
          try {
            const raw = await fs.readFile(path.join(this.plannerDir, entry.name), "utf8");
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              aggregated.push(...parsed.filter((r) => r && !r.deleted));
            }
          } catch {
            // Ignore malformed shard
          }
        }
      }
      return aggregated;
    } catch (err) {
      console.error("Error reading all planner shards:", err?.message || err);
      return [];
    }
  }

  /**
   * Backwards-compatible writeAll method.
   * Partitions records by ownerId and persists to their respective shards.
   * @param {any[]} records
   */
  async writeAll(records) {
    await this.ensure();
    if (!Array.isArray(records)) return;

    const byOwner = new Map();
    for (const record of records) {
      if (!record || !record.ownerId) continue;
      if (!byOwner.has(record.ownerId)) byOwner.set(record.ownerId, []);
      byOwner.get(record.ownerId).push(record);
    }

    for (const [ownerId, tenantRecords] of byOwner.entries()) {
      await this.mutateTenant(ownerId, () => ({
        updated: tenantRecords,
        result: true,
      }));
    }
  }

  /**
   * Find one active task in the owner's shard.
   * @param {string} id
   * @param {string} ownerId
   */
  async getById(id, ownerId, options = {}) {
    if (!id || !ownerId) return null;
    const records = await this.readTenant(ownerId, { clone: false, ...options });
    const found = records.find((task) => task.id === id && task.ownerId === ownerId && !task.deleted) || null;
    return found ? structuredClone(found) : null;
  }

  async list(ownerId, options = {}) {
    if (!ownerId) return [];
    const records = await this.readTenant(ownerId, options);
    return records
      .filter((task) => !task.deleted && task.ownerId === ownerId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /**
   * Add a batch of tasks for an owner, skipping duplicates.
   * @param {string} ownerId
   * @param {any[]} tasks
   * @returns {Promise<any[]>}
   */
  async addBatch(ownerId, tasks = []) {
    if (!ownerId) throw new Error("ownerId is required to add tasks");
    await this.ensureMigrated();

    return this.mutateTenant(ownerId, async (records) => {
      guestQuota(records, ownerId, 50, tasks.length);
      const now = new Date().toISOString();
      const added = [];

      for (const item of tasks) {
        const rawText = typeof item === "string" ? item : (item.title || item.text || "");
        const cleaned = String(rawText || "")
          .replace(/^[\s\-*•\d.)\]]+/, "")
          .trim();
        const text = cleaned || String(rawText || "").trim();
        if (!text) continue;

        const groupLabel = item.groupLabel || item.timeframe || "Ümumi";
        const timeframe = item.timeframe || groupLabel;
        const title = text;
        const status = item.status || (item.completed ? "completed" : "todo");
        const strategyId = item.strategyId || null;
        const strategyTitle = item.strategyTitle || null;

        // Prevent duplicate task from same strategy with exact same text or title (ignore soft-deleted tasks)
        const isDuplicate = records.some(
          (r) =>
            !r.deleted &&
            r.ownerId === ownerId &&
            ((r.title && r.title.toLowerCase() === title.toLowerCase()) ||
             (r.text && r.text.toLowerCase() === text.toLowerCase())) &&
            r.strategyId === strategyId
        );

        if (!isDuplicate) {
          const isPriority = Boolean(item.isPriority || item.priority === "high");
          const priority = item.priority || (isPriority ? "high" : "normal");
          const newTask = {
            id: randomUUID(),
            ownerId,
            title,
            text,
            timeframe,
            groupLabel,
            status,
            strategyId,
            strategyTitle,
            source: item.source || (strategyId || strategyTitle ? "brief" : "user"),
            ...(item.searchGrounded || item.groundingActive ? { searchGrounded: true } : {}),
            feedback: item.feedback || null,
            isPriority,
            priority,
            completed: status === "completed" || Boolean(item.completed),
            completedAt: (status === "completed" || item.completed) ? now : null,
            createdAt: now,
            updatedAt: now,
          };
          records.unshift(newTask);
          added.push(newTask);
        }
      }

      return { updated: records, result: added };
    });
  }

  /**
   * Update a specific task. Enforces mass-assignment protection.
   * @param {string} id
   * @param {string} ownerId
   * @param {object} changes
   * @returns {Promise<any | null>}
   */
  async update(id, ownerId, changes = {}) {
    if (!id || !ownerId) return null;
    await this.ensureMigrated();

    const targetId = String(id).trim().toLowerCase();
    return this.mutateTenant(ownerId, async (records) => {
      const index = records.findIndex((r) => {
        if (r.deleted) return false;
        const matchesId = String(r.id || "").trim().toLowerCase() === targetId;
        const matchesOwner = !r.ownerId || r.ownerId === ownerId;
        return matchesId && matchesOwner;
      });
      if (index === -1) return { updated: records, result: null };

      const now = new Date().toISOString();
      const existing = records[index];

      const completed = typeof changes.completed === "boolean"
        ? changes.completed
        : (changes.status ? changes.status === "completed" : existing.completed);

      const isPriority = typeof changes.isPriority === "boolean"
        ? changes.isPriority
        : (changes.priority ? changes.priority === "high" : Boolean(existing.isPriority));
      const priority = typeof changes.priority === "string"
        ? changes.priority
        : (isPriority ? "high" : (existing.priority || "normal"));

      const status = typeof changes.status === "string"
        ? changes.status
        : (completed ? "completed" : (existing.status || "todo"));
      const title = changes.title ?? changes.text ?? existing.title ?? existing.text;
      const text = changes.text ?? changes.title ?? existing.text ?? existing.title;
      const timeframe = changes.timeframe ?? changes.groupLabel ?? existing.timeframe ?? existing.groupLabel;
      const groupLabel = changes.groupLabel ?? changes.timeframe ?? existing.groupLabel ?? existing.timeframe;
      const feedback = changes.feedback !== undefined ? changes.feedback : (existing.feedback || null);
      const source = changes.source !== undefined
        ? changes.source
        : (existing.source || (existing.strategyId || existing.strategyTitle ? "brief" : "user"));
      const explanation = changes.explanation !== undefined ? changes.explanation : existing.explanation;
      const userNote = changes.userNote !== undefined ? changes.userNote : existing.userNote;
      const searchGrounded = Boolean(existing.searchGrounded || existing.groundingActive || changes.searchGrounded || changes.groundingActive);

      records[index] = {
        ...existing,
        id: existing.id,
        ownerId: existing.ownerId,
        createdAt: existing.createdAt,
        strategyId: existing.strategyId ?? null,
        ...(searchGrounded ? { searchGrounded: true } : {}),
        title,
        text,
        timeframe,
        groupLabel,
        status,
        isPriority,
        priority,
        source,
        feedback,
        ...(explanation !== undefined ? { explanation } : {}),
        ...(userNote !== undefined ? { userNote } : {}),
        completed,
        completedAt: completed ? (existing.completedAt || now) : null,
        updatedAt: now,
      };

      return { updated: records, result: records[index] };
    });
  }

  /**
   * Update task priorities in batch.
   * @param {string} ownerId
   * @param {string[] | Set<string>} priorityTaskIds
   * @returns {Promise<any[]>}
   */
  async updatePriorities(ownerId, priorityTaskIds = []) {
    if (!ownerId) return [];
    await this.ensureMigrated();

    return this.mutateTenant(ownerId, async (records) => {
      const idSet = priorityTaskIds instanceof Set ? priorityTaskIds : new Set(priorityTaskIds);
      let updatedCount = 0;
      const now = new Date().toISOString();
      for (const record of records) {
        if (!record.deleted && record.ownerId === ownerId) {
          const shouldBePriority = idSet.has(record.id);
          if (Boolean(record.isPriority) !== shouldBePriority || record.priority !== (shouldBePriority ? "high" : "normal")) {
            record.isPriority = shouldBePriority;
            record.priority = shouldBePriority ? "high" : "normal";
            record.updatedAt = now;
            updatedCount++;
          }
        }
      }
      const sorted = records
        .filter((task) => !task.deleted && task.ownerId === ownerId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return { updated: records, result: sorted };
    });
  }

  /**
   * Delete a task by ID (retaining a soft-delete tombstone to prevent resurrection).
   * @param {string} id
   * @param {string} ownerId
   * @returns {Promise<boolean>}
   */
  async delete(id, ownerId) {
    if (!id || !ownerId) return false;
    await this.ensureMigrated();

    const targetId = String(id).trim().toLowerCase();
    return this.mutateTenant(ownerId, async (records) => {
      let matched = false;
      const deletedAt = new Date().toISOString();
      const nextRecords = records.map((r) => {
        if (r.deleted) return r;
        const matchesId = String(r.id || "").trim().toLowerCase() === targetId;
        const matchesOwner = !r.ownerId || r.ownerId === ownerId;
        if (matchesId && matchesOwner) {
          matched = true;
          return {
            id: r.id,
            ownerId: r.ownerId || ownerId,
            deleted: true,
            deletedAt,
          };
        }
        return r;
      });
      if (matched) {
        return { updated: nextRecords, result: true };
      }
      return { updated: records, result: false };
    });
  }

  /**
   * Clear all completed tasks for an owner (retaining soft-delete tombstones).
   * @param {string} ownerId
   * @returns {Promise<number>}
   */
  async clearCompleted(ownerId) {
    if (!ownerId) return 0;
    await this.ensureMigrated();

    return this.mutateTenant(ownerId, async (records) => {
      let count = 0;
      const now = new Date().toISOString();
      const nextRecords = records.map((r) => {
        if (r.deleted) return r;
        const matchesOwner = !r.ownerId || r.ownerId === ownerId;
        const isCompleted = Boolean(r.completed || r.status === "completed");
        if (matchesOwner && isCompleted) {
          count++;
          return {
            id: r.id,
            ownerId: r.ownerId || ownerId,
            deleted: true,
            deletedAt: now,
          };
        }
        return r;
      });
      return { updated: nextRecords, result: count };
    });
  }

  /**
   * Atomically migrate all planner tasks from previousOwnerId (guest) to ownerId (user).
   * @param {string} previousOwnerId
   * @param {string} ownerId
   * @returns {Promise<number>}
   */
  async claimOwner(previousOwnerId, ownerId) {
    if (!previousOwnerId || !ownerId || previousOwnerId === ownerId) return 0;
    await this.ensure();

    const guestKey = this.tenantKey(previousOwnerId);
    const userKey = this.tenantKey(ownerId);

    return this.withTenantLocks(previousOwnerId, ownerId, async () => {
      // 1. Read guest records with ETag
      const guestData = await this.readTenantDataWithEtag(previousOwnerId, guestKey, { coalesce: false });
      const guestRecords = Array.isArray(guestData.records) ? guestData.records.filter(record => !record.deleted && guestVisible(record, previousOwnerId)) : [];
      if (guestRecords.length === 0 || guestData.tombstone) {
        return 0;
      }

      // 2. Read destination records with ETag and perform OCC retry merge
      const isCloud = this.cloud ?? isR2Configured();
      const maxRetries = 5;
      let claimedCount = 0;
      let committed = false;

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        const destData = await this.readTenantDataWithEtag(ownerId, userKey, { coalesce: false });
        if (destData.tombstone) {
          throw new Error("Cannot migrate to a tombstoned/deleted tenant account");
        }
        const userRecords = Array.isArray(destData.records) ? [...destData.records] : [];

        const claimedRecords = guestRecords.map((t) => ({
          ...t,
          ownerId,
        }));

        const existingIds = new Set(
          userRecords.map((r) => String(r.id || "").toLowerCase())
        );
        const existingSignatures = new Set(
          userRecords
            .filter((r) => !r.deleted)
            .map((r) => `${r.strategyId || ""}:${(r.title || r.text || "").toLowerCase()}`)
        );
        const deduplicatedClaimed = claimedRecords.filter(
          (r) =>
            !existingIds.has(String(r.id || "").toLowerCase()) &&
            !existingSignatures.has(`${r.strategyId || ""}:${(r.title || r.text || "").toLowerCase()}`)
        );

        claimedCount = deduplicatedClaimed.length;
        const activeUserRecords = userRecords.filter((r) => !r.deleted);
        const tombstoneUserRecords = userRecords.filter((r) => r.deleted);
        const sortedActive = [...activeUserRecords, ...deduplicatedClaimed].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        const combined = [...sortedActive, ...tombstoneUserRecords];

        if (isCloud) {
          try {
            this.inFlightTenantReads.delete(userKey);
            const success = await this.writeCloud(userKey, combined, destData.etag);
            this.inFlightTenantReads.delete(userKey);
            if (!success) {
              // OCC conflict on destination shard! Wait and retry
              await new Promise((r) => setTimeout(r, 20 * Math.pow(2, attempt) + Math.random() * 20));
              continue;
            }
          } catch (err) {
            this.inFlightTenantReads.delete(userKey);
            console.error(`Failed to write migrated shard to R2 for tenant ${userKey}:`, err?.message || err);
            throw err;
          }
        }

        // Commit updated user shard locally and to Redis AFTER authoritative cloud write
        this.inFlightTenantReads.delete(userKey);
        this.syncedShardTags.delete(userKey);
        await this.writeLocalTenant(userKey, combined);

        if (this.redis?.isReady) {
          await this.redis.set(this.tenantRedisKey(ownerId), JSON.stringify(combined)).catch(() => {});
        }

        committed = true;
        break;
      }

      if (!committed) {
        const conflictErr = Object.assign(new Error(`Migration conflict: destination shard ${userKey} could not be updated after ${maxRetries} attempts`), {
          code: "STORAGE_CONFLICT",
          statusCode: 409,
        });
        throw conflictErr;
      }

      // 3. Purge/cleanup old guest shard ONLY after destination is confirmed written!
      // Check with OCC retry if parallel writes added new unmigrated records to guest shard.
      const migratedIds = new Set(guestRecords.map((r) => r.id));
      if (isCloud) {
        const cleanupMaxRetries = 5;
        let guestRemaining = [];
        let guestCleaned = false;
        for (let attempt = 0; attempt < cleanupMaxRetries; attempt++) {
          const freshGuestData = await this.readTenantDataWithEtag(previousOwnerId, guestKey, { coalesce: false }).catch(() => null);
          if (!freshGuestData || freshGuestData.tombstone || (freshGuestData.etag === null && (!Array.isArray(freshGuestData.records) || freshGuestData.records.length === 0))) {
            guestRemaining = [];
            guestCleaned = true;
            break;
          }
          const freshGuestRecords = Array.isArray(freshGuestData.records) ? freshGuestData.records : [];
          const unmigrated = freshGuestRecords.filter((r) => !r.deleted && !migratedIds.has(r.id));
          guestRemaining = unmigrated;
          this.inFlightTenantReads.delete(guestKey);
          const written = await this.writeCloud(guestKey, unmigrated, freshGuestData.etag).catch(() => false);
          this.inFlightTenantReads.delete(guestKey);
          if (written) {
            guestCleaned = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 20 * Math.pow(2, attempt) + Math.random() * 20));
        }
        if (guestCleaned) {
          this.syncedShardTags.delete(guestKey);
          if (guestRemaining.length > 0) {
            await this.writeLocalTenant(guestKey, guestRemaining);
            if (this.redis?.isReady) {
              await this.redis.set(this.tenantRedisKey(previousOwnerId), JSON.stringify(guestRemaining)).catch(() => {});
            }
          } else {
            await fs.rm(this.tenantFilePath(guestKey), { force: true }).catch(() => {});
            if (this.redis?.isReady) {
              await this.redis.del(this.tenantRedisKey(previousOwnerId)).catch(() => {});
            }
          }
        }
      } else {
        const freshGuestData = await this.readTenantDataWithEtag(previousOwnerId, guestKey, { coalesce: false }).catch(() => ({ records: [] }));
        const freshGuestRecords = Array.isArray(freshGuestData.records) ? freshGuestData.records : [];
        const unmigratedGuestRecords = freshGuestRecords.filter((r) => !r.deleted && !migratedIds.has(r.id));

        if (unmigratedGuestRecords.length > 0) {
          // Parallel write added new records to guest shard: preserve unmigrated records!
          this.syncedShardTags.delete(guestKey);
          await this.writeLocalTenant(guestKey, unmigratedGuestRecords);
          if (this.redis?.isReady) {
            await this.redis.set(this.tenantRedisKey(previousOwnerId), JSON.stringify(unmigratedGuestRecords)).catch(() => {});
          }
        } else {
          // Safely remove guest shard
          this.syncedShardTags.delete(guestKey);
          await fs.rm(this.tenantFilePath(guestKey), { force: true }).catch(() => {});
          if (this.redis?.isReady) {
            await this.redis.del(this.tenantRedisKey(previousOwnerId)).catch(() => {});
          }
        }
      }

      return claimedCount;
    });
  }

  /**
   * Delete all planner tasks belonging to an owner.
   * @param {string} ownerId
   * @returns {Promise<number>}
   */
  async deleteAllByOwner(ownerId) {
    if (!ownerId) return 0;
    await this.ensure();

    return this.runInTenantLock(ownerId, async (tenantKey) => {
      const { records, etag } = await this.readTenantDataWithEtag(ownerId, tenantKey, { coalesce: false });
      const count = Array.isArray(records) ? records.filter((r) => !r.deleted).length : 0;
      const now = new Date().toISOString();

      const tombstoneRecord = {
        _tombstone: true,
        deletedAt: now,
        ownerId,
      };

      // 1. In cloud mode, write OCC-protected tombstone with retry
      const isCloud = this.cloud ?? isR2Configured();
      if (isCloud) {
        let written = false;
        let currentEtag = etag;
        const maxRetries = 5;

        for (let attempt = 0; attempt < maxRetries; attempt++) {
          try {
            this.inFlightTenantReads.delete(tenantKey);
            written = await this.writeCloud(tenantKey, tombstoneRecord, currentEtag);
            this.inFlightTenantReads.delete(tenantKey);
            if (written) break;
          } catch (err) {
            this.inFlightTenantReads.delete(tenantKey);
            console.error(`Failed to write tombstone to R2 for planner tenant ${tenantKey}:`, err?.message || err);
            throw err;
          }

          // Conflict: re-read to get fresh ETag
          const fresh = await this.readTenantDataWithEtag(ownerId, tenantKey, { coalesce: false });
          if (fresh.tombstone) {
            written = true;
            break;
          }
          currentEtag = fresh.etag;
          await new Promise((r) => setTimeout(r, 20 * Math.pow(2, attempt) + Math.random() * 20));
        }

        if (!written) {
          const conflictErr = Object.assign(new Error(`Tenant deletion conflict: failed to write tombstone after ${maxRetries} attempts`), {
            code: "STORAGE_CONFLICT",
            statusCode: 409,
          });
          throw conflictErr;
        }
      }

      // 2. Write tombstone to local shard atomically with 0o600 permissions
      this.syncedShardTags.delete(tenantKey);
      await writeJsonAtomically(this.tenantFilePath(tenantKey), tombstoneRecord);

      // 3. Remove Redis key ONLY AFTER authoritative commit
      if (this.redis?.isReady) {
        await this.redis.del(this.tenantRedisKey(ownerId)).catch(() => {});
      }

      return count;
    });
  }
}
