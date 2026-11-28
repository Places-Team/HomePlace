import { execFileSync } from "node:child_process";
import { realpath, statfs } from "node:fs/promises";

const GiB = 1024 ** 3;
const SAFE_PATH = /^\/(?:[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*)?$/;
const LABEL = /^[\p{L}\p{N} ._-]{1,64}$/u;

export function validateMounts(mounts) {
  if (!Array.isArray(mounts) || mounts.length > 20) throw new Error("Configure at most 20 mounts");
  const ids = new Set();
  for (const mount of mounts) {
    if (!mount || typeof mount !== "object") throw new Error("Invalid mount configuration");
    const { path, resourceId, uuid, fsroot, warnAvailableBytes, warnUsedPercent, dependents = [], startupDependents = [] } = mount;
    if (typeof path !== "string" || !SAFE_PATH.test(path) || path.length > 160 || path.split("/").some(part => part === "." || part === "..") ||
        typeof resourceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(resourceId) || ids.has(resourceId) ||
        (!(path === "/" && uuid === undefined) && (typeof uuid !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(uuid))) ||
        fsroot !== undefined && (typeof fsroot !== "string" || !SAFE_PATH.test(fsroot)) ||
        warnAvailableBytes !== undefined && (!Number.isSafeInteger(warnAvailableBytes) || warnAvailableBytes < 1) ||
        warnUsedPercent !== undefined && (!Number.isInteger(warnUsedPercent) || warnUsedPercent < 1 || warnUsedPercent > 100) ||
        [dependents, startupDependents].some(list => !Array.isArray(list) || list.length > 12 || list.some(label => typeof label !== "string" || !LABEL.test(label)))) {
      throw new Error("Invalid mount configuration");
    }
    ids.add(resourceId);
  }
}

function resolveMount(path) {
  const output = execFileSync("findmnt", ["--json", "--list", "--target", path, "--output", "TARGET,UUID,FSROOT,ID"], {
    encoding: "utf8", timeout: 1500, maxBuffer: 32 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  const mounts = JSON.parse(output).filesystems;
  if (mounts?.length !== 1 || !mounts[0].id) throw new Error("Mount identity is unavailable");
  return mounts[0];
}

async function readSpace(path) {
  const stats = await statfs(path, { bigint: true });
  const safe = value => value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
  const totalBytes = safe(stats.blocks * stats.bsize);
  const totalInodes = safe(stats.files);
  return {
    totalBytes,
    availableBytes: totalBytes === null ? null : safe(stats.bavail * stats.bsize),
    totalInodes,
    availableInodes: totalInodes === null ? null : safe(stats.ffree),
  };
}

async function canonicalPath(path) {
  try { return await realpath(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export async function inspectMount(mount, dependencies = { resolveMount, readSpace, canonicalPath }) {
  const { path, uuid, fsroot = "/" } = mount;
  const unknown = {
    path, mountState: "unknown", backingMount: null,
    totalBytes: null, availableBytes: null, totalInodes: null, availableInodes: null,
    warnAvailableBytes: mount.warnAvailableBytes ?? 20 * GiB, warnUsedPercent: mount.warnUsedPercent ?? 85,
    dependents: mount.dependents ?? [], startupDependents: mount.startupDependents ?? [],
  };
  try {
    const resolved = dependencies.canonicalPath ? await dependencies.canonicalPath(path) : path;
    if (resolved === null) return { ...unknown, mountState: "missing" };
    if (resolved !== path) return unknown;
    const before = dependencies.resolveMount(path);
    if (!SAFE_PATH.test(before.target) || before.target.length > 160) return unknown;
    const base = { ...unknown, backingMount: before.target };
    if (before.target !== path) return { ...base, mountState: "missing" };
    if (uuid && !before.uuid) return base;
    if ((uuid && before.uuid.toLowerCase() !== uuid.toLowerCase()) || before.fsroot !== fsroot) {
      return { ...base, mountState: "mismatch" };
    }
    let space;
    try { space = await dependencies.readSpace(path); } catch { space = {}; }
    const after = dependencies.resolveMount(path);
    if (after.id !== before.id || after.target !== before.target || after.uuid !== before.uuid || after.fsroot !== before.fsroot) return unknown;
    return { ...base, ...space, mountState: "matched" };
  } catch {
    return unknown;
  }
}
