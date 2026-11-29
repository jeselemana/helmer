import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { readTenantObject, writeTenantObject } from "../http/r2-storage.js";
import { TenantLockManager } from "./tenant-lock.js";
import { writeJsonAtomically } from "./atomic-json-store.js";

// Historical records stay in place for existing accounts. Only account erasure
// touches them, using tombstones readable by an older revision during rollout.
const prefix = "up-v1";

export class LegacyAccountData {
  constructor(dataDir) {
    this.directory = path.join(dataDir, prefix);
    this.locks = new TenantLockManager(this.directory);
  }

  async deleteAllByOwner(ownerId) {
    if (!/^(?:usr_)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ownerId)) {
      throw new Error("Invalid account owner");
    }
    const key = createHash("sha256").update(ownerId).digest("hex");
    const file = path.join(this.directory, `${key}.json`);

    if (await localFileExists(file)) {
      await this.locks.runInLock(key, async () => {
        const record = await readLocal(file);
        if (record !== undefined && !alreadyErased(record, ownerId)) {
          await writeJsonAtomically(file, erasedRecord(record));
        }
      });
    }

    for (let attempt = 0; attempt < 12; attempt++) {
      const { record, etag, notFound } = await readTenantObject(prefix, key, { force: true });
      if (notFound || alreadyErased(record, ownerId)) return;
      if (!etag) throw new Error("Missing legacy account record version");
      if (await writeTenantObject(prefix, key, erasedRecord(record), etag)) return;
    }
    throw new Error("Legacy account erasure could not acquire a current record version");
  }
}

function alreadyErased(record, ownerId) {
  if (record?.ownerId !== ownerId || record.schemaVersion !== 1 ||
      !Array.isArray(record.challenges) || !Array.isArray(record.transactions)) {
    throw new Error("Legacy account record schema or ownership mismatch");
  }
  return record.deleted === true;
}

function erasedRecord(record) {
  return {
    ownerId: record.ownerId,
    schemaVersion: 1,
    revision: (record.revision ?? 0) + 1,
    deleted: true,
    challenges: [],
    transactions: [],
    events: [],
  };
}

async function readLocal(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function localFileExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
