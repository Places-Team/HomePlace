import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { inspectMount, validateMounts } from "./read-linux-mounts.mjs";

const BATCH_SIZE = 100;
const CURSOR = /^[A-Za-z0-9._:;=+-]{1,512}$/;
const KERNEL_RULES = [
  [/^(ata\d+): SATA link down\b/, "disk.link-lost"],
  [/^(ata\d+): SATA link up\b/, "disk.link-recovered"],
  [/^(ata\d+): (?:hard|soft) resetting link\b/, "disk.controller-reset"],
  [/\bI\/O error, dev ([A-Za-z0-9_-]+), .*\b(?:op 0x0\(READ\)|READ)\b/i, "disk.read-error"],
  [/\bI\/O error, dev ([A-Za-z0-9_-]+), .*\b(?:op 0x1\(WRITE\)|WRITE)\b/i, "disk.write-error"],
  [/^EXT4-fs error \(device ([A-Za-z0-9_-]+)\)/, "disk.filesystem-error"],
  [/^EXT4-fs \(([A-Za-z0-9_-]+)\): Remounting filesystem read-only\b/, "disk.read-only"],
];

export function kernelObservation(entry, map) {
  if (entry._TRANSPORT !== "kernel" || typeof entry.MESSAGE !== "string" ||
      typeof entry.__CURSOR !== "string" || !CURSOR.test(entry.__CURSOR) ||
      typeof entry.__REALTIME_TIMESTAMP !== "string" || !/^\d{1,17}$/.test(entry.__REALTIME_TIMESTAMP)) return null;
  const observedAt = new Date(Math.trunc(Number(entry.__REALTIME_TIMESTAMP) / 1000)).toISOString();
  const oom = /^(Out of memory|Memory cgroup out of memory): Killed process \d+\b/.exec(entry.MESSAGE);
  if (oom) {
    const kind = oom[1] === "Out of memory" ? "host.oom" : "host.cgroup-oom";
    return { eventId: entry.__CURSOR, resourceId: "memory", observedAt, kind };
  }
  for (const [pattern, kind] of KERNEL_RULES) {
    const match = pattern.exec(entry.MESSAGE);
    if (!match || !Object.hasOwn(map, match[1])) continue;
    const resourceId = map[match[1]];
    if (typeof resourceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(resourceId)) continue;
    return { eventId: entry.__CURSOR, resourceId, observedAt, kind };
  }
  return null;
}

function readKernelEntries(cursor, limit) {
  const output = execFileSync("journalctl", [
    "--no-pager", "--quiet", "--output=json", "--output-fields=MESSAGE,_TRANSPORT", `--lines=+${limit}`,
    ...(cursor ? [`--cursor=${cursor}`] : []), "_TRANSPORT=kernel",
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 20_000 });
  const entries = output.split("\n").filter(Boolean).map(line => JSON.parse(line));
  if (entries.some(entry => typeof entry.__CURSOR !== "string" || !CURSOR.test(entry.__CURSOR))) {
    throw new Error("The journal returned an invalid cursor");
  }
  return entries;
}

async function saveState(path, state) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
  await rename(temporary, path);
}

async function loadState(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { checkpoint: null, cursor: null };
  }
}

async function main([configPath, option]) {
  if (!configPath || (option !== undefined && option !== "--check")) {
    throw new Error("Usage: read-linux-journal.mjs <config.json> [--check]");
  }
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const mounts = config.mounts ?? [];
  validateMounts(mounts);
  const readJournal = config.kernelJournal !== false;
  if (!readJournal && !mounts.length) throw new Error("Configure a journal or at least one mount");
  if (typeof config.sourceId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(config.sourceId)) throw new Error("Invalid monitoring source ID");
  if (option === "--check") {
    const entries = readJournal ? readKernelEntries(null, BATCH_SIZE) : [];
    const recognized = entries.filter(entry => kernelObservation(entry, config.resourceMap ?? {})).length;
    const readings = await Promise.all(mounts.map(async mount => {
      const reading = await inspectMount(mount);
      return {
        path: reading.path, mountState: reading.mountState, backingMount: reading.backingMount,
        totalBytes: reading.totalBytes, availableBytes: reading.availableBytes,
        totalInodes: reading.totalInodes, availableInodes: reading.availableInodes,
      };
    }));
    console.log(JSON.stringify({
      source: config.sourceId,
      journal: readJournal ? { recordsChecked: entries.length, recognized } : null,
      mounts: readings,
    }));
    if (readings.some(reading => reading.mountState !== "matched") || (readJournal && !entries.length)) process.exitCode = 1;
    return;
  }
  const url = new URL(`/api/monitoring/sources/${config.sourceId}/observations`, config.serverUrl);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("The monitoring endpoint requires HTTPS");
  const token = (await readFile(config.tokenFile, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid monitoring token file");
  let state = await loadState(config.stateFile);
  if (!state.pending) {
    if (state.cursor !== null && (typeof state.cursor !== "string" || !CURSOR.test(state.cursor))) throw new Error("Invalid saved journal cursor");
    const capacity = BATCH_SIZE - mounts.length;
    let entries = [];
    let gap = false;
    if (readJournal) {
      entries = readKernelEntries(state.cursor, capacity + (state.cursor ? 1 : 0));
      gap = state.cursor !== null && entries[0]?.__CURSOR !== state.cursor;
      if (gap) entries = readKernelEntries(null, capacity);
      else if (state.cursor) entries.shift();
    }
    const observations = entries.map(entry => kernelObservation(entry, config.resourceMap ?? {})).filter(Boolean);
    for (const mount of mounts) {
      const reading = await inspectMount(mount);
      observations.push({ eventId: randomUUID(), resourceId: mount.resourceId, observedAt: new Date().toISOString(), kind: "filesystem.sample", reading });
    }
    state = {
      ...state,
      pending: {
        cursor: entries.at(-1)?.__CURSOR ?? (gap ? null : state.cursor),
        body: {
          previousCheckpoint: state.checkpoint,
          checkpoint: randomUUID(),
          replay: readJournal && (!state.cursor || gap),
          ...(gap ? { gap: "cursor-expired" } : {}),
          observations,
        },
      },
    };
    await saveState(config.stateFile, state);
  }
  const { body, cursor } = state.pending;
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok || (await response.json()).checkpoint !== body.checkpoint) throw new Error(`Monitoring batch was not acknowledged (${response.status})`);
  await saveState(config.stateFile, { checkpoint: body.checkpoint, cursor });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`Monitoring collection failed: ${error.message}`);
    process.exitCode = 1;
  });
}
