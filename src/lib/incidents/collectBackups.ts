import "server-only";
import { randomUUID } from "node:crypto";
import { settings } from "../config";
import { prisma } from "../db";
import { pbsBackupReader, pbsConfig } from "../services";
import { assessBackup, parseBackupExpectations } from "./backupPolicy";
import { BACKUP_POLL_MS } from "./backups";
import { ingestObservations } from "./journal";
import type { Observation } from "./observations";

const SOURCE_ID = "internal:pbs";
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

export async function collectBackups() {
  const expectations = parseBackupExpectations(process.env.HOMEPLACE_PBS_BACKUPS?.trim() || "[]");
  if (!expectations.success || !expectations.data.length) return;
  const cfg = await pbsConfig();
  const reader = cfg ? pbsBackupReader(cfg) : null;
  const observations: Observation[] = [];
  for (const job of expectations.data) {
    const [snapshots, tasks] = reader ? await Promise.all([reader.snapshots(job), reader.attempt(job)]) : [
      { status: "not-configured" as const }, { status: "not-configured" as const, attempt: null },
    ];
    const observedAt = new Date();
    observations.push({ eventId: randomUUID(), resourceId: `backup:${job.id}`, kind: "backup.sample", observedAt: observedAt.toISOString(),
      reading: assessBackup(job, snapshots, tasks.attempt, observedAt, tasks.status),
    });
  }
  const source = await prisma.monitorSource.upsert({ where: { id: SOURCE_ID }, create: { id: SOURCE_ID }, update: {} });
  await ingestObservations(SOURCE_ID, { previousCheckpoint: source.checkpoint, checkpoint: randomUUID(), replay: false, observations }, new Date());
}

async function poll() {
  if (running) return;
  running = true;
  try { await collectBackups(); }
  catch { console.error("PBS backup evidence collection failed"); }
  finally { running = false; }
}

export function startBackupCollector() {
  if (timer || !settings.monitorEnabled() || !process.env.HOMEPLACE_PBS_BACKUPS?.trim()) return;
  const expectations = parseBackupExpectations(process.env.HOMEPLACE_PBS_BACKUPS);
  if (!expectations.success) {
    console.error("Invalid HOMEPLACE_PBS_BACKUPS configuration");
    return;
  }
  if (!expectations.data.length) return;
  setTimeout(() => void poll(), 12_000).unref();
  timer = setInterval(() => void poll(), BACKUP_POLL_MS);
  timer.unref();
}
