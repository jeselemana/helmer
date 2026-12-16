import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { putArtifactObject, readArtifactObject, deleteArtifactObject, isR2Configured } from "../http/r2-storage.js";
import { TenantLockManager } from "./tenant-lock.js";
const uuid = z.guid();
const ownerIdentifier = z.string().regex(/^(?:usr_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const mimeTypes = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", pdf: "application/pdf" };

export class ArtifactRepository {
  constructor(directory, redis = null) { this.directory = directory; this.redis = redis; this.queue = Promise.resolve(); this.locks = new TenantLockManager(directory); }
  location(ownerId, id, name = "manifest.json") {
    ownerIdentifier.parse(ownerId); uuid.parse(id);
    const ownerHash = createHash("sha256").update(ownerId).digest("hex");
    return { local: path.join(this.directory, ownerHash, id, name), key: `artifacts/${ownerHash}/${id}/${name}` };
  }
  async read(id, ownerId) {
    const location = this.location(ownerId, id);
    if (isR2Configured()) return readArtifactObject(location.key);
    try { return { buffer: await fs.readFile(location.local), etag: null }; }
    catch (error) { if (error.code === "ENOENT") return { buffer: null, etag: null }; throw error; }
  }
  decode(buffer, id, ownerId) {
    if (!buffer) return null;
    const record = JSON.parse(buffer.toString());
    if (record.deleted) return null;
    if (!mimeTypes[record.extension] || mimeTypes[record.extension] !== record.mimeType || !Array.isArray(record.versions) || record.versions.length > 100) throw new Error("Invalid artifact manifest");
    return record.ownerId === ownerId && record.id === id ? record : null;
  }
  async coordinate(id, ownerId, operation) {
    const hash = createHash("sha256").update(`${ownerId}:${id}`).digest("hex");
    return this.locks.runInLock(hash, async () => {
      if ((process.env.NODE_ENV === "production" && isR2Configured() && (process.env.REDIS_URL || process.env.REQUIRE_REDIS === "true") && !this.redis?.isReady) || (this.redis && !this.redis.isReady)) throw Object.assign(new Error("Artifact coordination unavailable"), { statusCode: 503 });
      const key = `helmer:artifact-lock:${ownerId}:${id}`, token = randomUUID();
      let timer, lost = false;
      const assertLease = async () => {
        if (lost || (this.redis && (!this.redis.isReady || await this.redis.get(key) !== token))) throw Object.assign(new Error("Artifact lease lost"), { statusCode: 503 });
      };
      if (this.redis?.isReady) {
        if (!await this.redis.set(key, token, { NX: true, PX: 60000 })) throw Object.assign(new Error("Artifact update conflict"), { statusCode: 409 });
        timer = setInterval(async () => {
          try { if (!await this.redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('pexpire',KEYS[1],60000) else return 0 end", { keys: [key], arguments: [token] })) lost = true; }
          catch { lost = true; }
        }, 10000); timer.unref();
      }
      try { return await operation(assertLease); }
      finally {
        clearInterval(timer);
        if (this.redis?.isReady) await this.redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", { keys: [key], arguments: [token] }).catch(() => {});
      }
    });
  }
  async publish(id, ownerId, record, etag, assertLease) {
    await assertLease();
    const location = this.location(ownerId, id), data = Buffer.from(JSON.stringify(record));
    if (data.length > 20 * 1024 * 1024) throw new Error("Artifact history size limit exceeded");
    if (isR2Configured()) {
      try { await putArtifactObject(location.key, data, "application/json", etag ? { IfMatch: etag } : { IfNoneMatch: "*" }); }
      catch (error) { if ([409,412].includes(error.$metadata?.httpStatusCode)) error.statusCode = 409; throw error; }
    }
    if (record.deleted) {
      await fs.rm(location.local, { recursive: true, force: true }).catch(() => {});
      return;
    }
    await fs.mkdir(path.dirname(location.local), { recursive: true, mode: 0o700 });
    const temporary = `${location.local}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temporary, data, { mode: 0o600 }); await assertLease(); await fs.rename(temporary, location.local); }
    finally { await fs.unlink(temporary).catch(() => {}); }
  }
  async rollback(artifact, ownerId) {
    return this.coordinate(artifact.id, ownerId, async assertLease => {
      const stored = await this.read(artifact.id, ownerId), record = this.decode(stored.buffer, artifact.id, ownerId);
      if (!record || record.versions.at(-1)?.version !== artifact.version) return;
      const removed = record.versions.pop();
      const binary = this.location(ownerId, record.id, removed.binaryName || `v${removed.version}.${record.extension}`);
      if (!record.versions.length) {
        record.deleted = true;
        const manifest = this.location(ownerId, record.id);
        await deleteArtifactObject(manifest.key);
        await fs.unlink(manifest.local).catch(error => { if (error.code !== "ENOENT") throw error; });
        await fs.rm(path.dirname(manifest.local), { recursive: true, force: true }).catch(() => {});
      } else {
        await this.publish(record.id, ownerId, record, stored.etag, assertLease);
      }
      await deleteArtifactObject(binary.key); await fs.unlink(binary.local).catch(error => { if (error.code !== "ENOENT") throw error; });
    });
  }
  async deleteChatArtifacts(chat) {
    const ids = new Set(chat.messages.flatMap(message => (message.artifacts || []).map(artifact => artifact.id)));
    for (const id of ids) await this.coordinate(id, chat.ownerId, async assertLease => {
      const stored = await this.read(id, chat.ownerId);
      if (!stored.buffer) return;
      const record = JSON.parse(stored.buffer.toString());
      if (record.ownerId !== chat.ownerId || record.chatId !== chat.id) return;
      // Keep the references in the tombstone until binary cleanup succeeds, allowing retries.
      record.deleted = true;
      await this.publish(id, chat.ownerId, record, stored.etag, assertLease);
      for (const version of record.versions) {
        await assertLease();
        const binary = this.location(chat.ownerId, id, version.binaryName || `v${version.version}.${record.extension}`);
        await deleteArtifactObject(binary.key);
        await fs.unlink(binary.local).catch(error => { if (error.code !== "ENOENT") throw error; });
      }
      const manifest = this.location(chat.ownerId, id);
      await deleteArtifactObject(manifest.key);
      await fs.rm(manifest.local, { recursive: true, force: true }).catch(() => {});
    });
  }
}
