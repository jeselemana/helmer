import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ExcelJS archive branches expand Unicode filenames and respect exclusions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "helmer-{glob}-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "nested"));
  await writeFile(join(dir, "nested", "Bakı.txt"), "üç");
  await writeFile(join(dir, "skip.txt"), "excluded");
  const load = createRequire(import.meta.resolve("exceljs"));
  const archiveRequire = createRequire(load.resolve("archiver"));
  const options = { cwd: dir, ignore: ["skip.txt"] };
  for (const branch of [archiveRequire, createRequire(archiveRequire.resolve("zip-stream"))]) {
    const { file } = branch("archiver-utils");
    const fromUtils = createRequire(branch.resolve("archiver-utils"));
    const glob = fromUtils("glob");
    assert.deepEqual(glob.sync("**/*.txt", options), ["nested/Bakı.txt"]);
    assert.deepEqual(await glob.glob("**/*.txt", options), ["nested/Bakı.txt"]);
    assert.deepEqual(file.expand(options, "**/*.txt"), ["nested/Bakı.txt"]);
    assert.deepEqual(file.expand({ cwd: dir }, ["**/*.txt", "!skip.txt"]), ["nested/Bakı.txt"]);
    assert.deepEqual(file.expand(options, "*.csv"), []);
  }
  const archive = load("archiver")("zip");
  const chunks = [];
  archive.on("data", chunk => chunks.push(chunk));
  const done = once(archive, "end");
  archive.glob("**/*.txt", options);
  await archive.finalize();
  await done;
  const zip = await load("jszip").loadAsync(Buffer.concat(chunks), { checkCRC32: true });
  assert.equal(await zip.file("nested/Bakı.txt").async("string"), "üç");
  assert.equal(zip.file("skip.txt"), null);
});
