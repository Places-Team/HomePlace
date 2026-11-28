import assert from "node:assert/strict";
import test from "node:test";
import { evaluateFilesystem, type FilesystemReading } from "../src/lib/incidents/hostSources";
import { inspectMount } from "../scripts/monitoring/read-linux-mounts.mjs";

const GiB = 1024 ** 3;
const reading: FilesystemReading = {
  path: "/", mountState: "matched", backingMount: "/", totalBytes: 146 * GiB, availableBytes: 18 * GiB,
  totalInodes: 100, availableInodes: 30, warnAvailableBytes: 20 * GiB, warnUsedPercent: 85,
  dependents: [], startupDependents: [],
};

test("keeps capacity risk tied to the measured guest filesystem", () => {
  assert.equal(evaluateFilesystem(reading).capacity, "low");
  assert.equal(evaluateFilesystem({ ...reading, path: "/shares", backingMount: "/shares", totalBytes: 3700 * GiB, availableBytes: 1480 * GiB }).capacity, "ok");
  assert.equal(evaluateFilesystem({ ...reading, path: "/vault", mountState: "missing" }).capacity, "unknown");
});

test("inode exhaustion can raise a risk by itself and missing inode data cannot clear it", () => {
  const ampleSpace = { ...reading, availableBytes: 90 * GiB };
  assert.equal(evaluateFilesystem({ ...ampleSpace, availableInodes: 4 }).capacity, "low");
  assert.equal(evaluateFilesystem({ ...ampleSpace, availableInodes: null }).capacity, "unknown");
});

test("an existing directory on the root disk is not the expected mount", async () => {
  const map = { path: "/vault", resourceId: "disk:vault", uuid: "vault-uuid", dependents: ["Nextcloud"], startupDependents: ["Docker"] };
  const deps = {
    canonicalPath: async (path: string) => path,
    resolveMount: () => ({ target: "/", uuid: "root-uuid", fsroot: "/", id: "10" }),
    readSpace: () => { throw new Error("must not sample the fallback as vault"); },
  };
  const result = await inspectMount(map, deps);
  assert.equal(result.mountState, "missing");
  assert.equal(result.backingMount, "/");
  assert.equal(result.totalBytes, null);
  assert.deepEqual(result.dependents, ["Nextcloud"]);
  assert.deepEqual(result.startupDependents, ["Docker"]);
  assert.equal((await inspectMount(map, { ...deps, resolveMount: () => ({ target: "/vault", uuid: "other-uuid", fsroot: "/", id: "11" }) })).mountState, "mismatch");
});

test("a mount change during sampling does not establish recovery or capacity", async () => {
  const map = { path: "/vault", resourceId: "disk:vault", uuid: "vault-uuid" };
  let read = 0;
  const reading = await inspectMount(map, {
    canonicalPath: async (path: string) => path,
    resolveMount: () => ({ target: "/vault", uuid: "vault-uuid", fsroot: "/", id: String(++read) }),
    readSpace: async () => ({ totalBytes: 100, availableBytes: 70, totalInodes: 10, availableInodes: 7 }),
  });
  assert.equal(reading.mountState, "unknown");
  assert.equal(reading.availableBytes, null);
});
