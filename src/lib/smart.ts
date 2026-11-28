import "server-only";
import { randomUUID } from "node:crypto";
import { getSetting, setSetting, prisma } from "./db";
import { proxmoxConfig } from "./integrations";
import { nodes, disks, diskSmart, type DiskSmartCounters } from "./proxmox";
import { settings } from "./config";
import { ingestObservations } from "./incidents/journal";
import type { Observation } from "./incidents/observations";
import { SMART_POLL_MS, SMART_SOURCE, smartResourceLinks } from "./incidents/smartHistory";
import { smartHealthVerdict, smartReadingSchema } from "./incidents/smartPolicy";

/**
 * Read disk SMART through Proxmox and retain counter changes in the journal.
 * A known remap count establishes the baseline for its disk. Current unsafe
 * readings, such as pending sectors or a failed verdict, can open an incident.
 */

export type SmartDisk = {
  node: string;
  stableId: string | null;
  devpath: string;
  model: string;
  sizeGB: number;
  health: string;
  wearout?: number;
  type: string;
  counters: DiskSmartCounters;
};

/**
 * What to watch, and whether to watch at all.
 *
 * This is an open-source panel and not everyone wants a disk nanny, so the whole
 * thing is switchable and each counter is opt-out. Defaults are "on and watch
 * everything" — the useful behaviour for the people who do want it.
 */
export type SmartConfig = { enabled: boolean; reallocated: boolean; pending: boolean; uncorrectable: boolean; health: boolean };
const CONFIG_KEY = "smart.config";

export async function smartConfig(): Promise<SmartConfig> {
  const c = await getSetting<Partial<SmartConfig> | null>(CONFIG_KEY, null);
  return {
    enabled: c?.enabled ?? true,
    reallocated: c?.reallocated ?? true,
    pending: c?.pending ?? true,
    uncorrectable: c?.uncorrectable ?? true,
    health: c?.health ?? true,
  };
}

export async function saveSmartConfig(input: SmartConfig): Promise<void> {
  await setSetting(CONFIG_KEY, input);
}

let cache: { at: number; disks: SmartDisk[] } | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

/** Current SMART for every physical disk Proxmox can see. Cached five minutes. */
export async function smartDisks(): Promise<SmartDisk[]> {
  if (cache && Date.now() - cache.at < 300_000) return cache.disks;
  if (!(await proxmoxConfig())) return [];

  const out: SmartDisk[] = [];
  for (const node of await nodes()) {
    for (const disk of await disks(node.node)) {
      out.push({
        node: node.node,
        stableId: disk.stableId,
        devpath: disk.devpath,
        model: disk.model,
        sizeGB: Math.round(disk.size / 1e9),
        health: disk.health,
        wearout: disk.wearout,
        type: disk.type,
        counters: await diskSmart(node.node, disk.devpath),
      });
    }
  }
  cache = { at: Date.now(), disks: out };
  return out;
}

/** Keep one baseline per physical disk and publish changes through the incident journal. */
export async function collectSmartReadings(): Promise<void> {
  const { enabled, ...flags } = await smartConfig();
  if (!enabled) return;
  const current = await smartDisks();
  const links = smartResourceLinks(process.env.HOMEPLACE_SMART_RESOURCES);
  const now = new Date();
  const readings: Observation[] = [];
  for (const disk of current) {
    if (!disk.stableId) continue;
    const safeLabel = disk.model.trim().replace(/[^\p{L}\p{N} ._()+-]/gu, "").slice(0, 100);
    const { reportedVerdict, ...counters } = disk.counters;
    const reading = smartReadingSchema.safeParse({ ...counters, node: disk.node, label: safeLabel || "Disk", verdict: smartHealthVerdict(reportedVerdict, disk.health) });
    if (!reading.success) continue;
    readings.push({
      kind: "disk.smart-reading", resourceId: disk.stableId, eventId: randomUUID(),
      observedAt: now.toISOString(), reading: reading.data, flags, linkedResourceId: links.get(disk.stableId) ?? null,
    });
  }
  if (!readings.length) return;
  const source = await prisma.monitorSource.upsert({ where: { id: SMART_SOURCE }, create: { id: SMART_SOURCE }, update: {} });
  let cursor = source.checkpoint;
  for (let offset = 0; offset < readings.length; offset += 50) {
    const result = await ingestObservations(SMART_SOURCE, {
      previousCheckpoint: cursor, checkpoint: randomUUID(), replay: false, observations: readings.slice(offset, offset + 50),
    }, now);
    cursor = result.checkpoint;
  }
}

async function poll() {
  if (running) return;
  running = true;
  try { await collectSmartReadings(); }
  catch { console.error("SMART evidence collection failed"); }
  finally { running = false; }
}

export function startSmartCollector() {
  if (timer || !settings.monitorEnabled()) return;
  setTimeout(() => void poll(), 18_000).unref();
  timer = setInterval(() => void poll(), SMART_POLL_MS);
  timer.unref();
}
