import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { backupReadingSchema, evaluateBackup } from "./backupPolicy";
import type { Observation } from "./observations";
import { updateSampleProblem } from "./sampleProblems";

export const BACKUP_POLL_MS = 10 * 60_000;
type Sample = Extract<Observation, { kind: "backup.sample" }>;

export function decodeBackup(facts: string) {
  try {
    const result = backupReadingSchema.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function recordBackup(tx: Prisma.TransactionClient, sourceId: string, event: Sample, facts: string, alertable: boolean) {
  const observedAt = new Date(event.observedAt);
  const identity = { sourceId, resourceId: event.resourceId };
  const where = { sourceId_resourceId: identity };
  const previous = await tx.monitoredBackup.findUnique({ where });
  if (previous && previous.observedAt >= observedAt) return false;
  const priorReading = previous && decodeBackup(previous.facts);
  const reading = !event.reading.lastSnapshotAt && event.reading.snapshotState === "unknown" && priorReading?.lastSnapshotAt
    ? { ...event.reading, lastSnapshotAt: priorReading.lastSnapshotAt } : event.reading;
  const retained = reading === event.reading ? facts : JSON.stringify(reading);
  await tx.monitoredBackup.upsert({ where, create: { ...identity, observedAt, facts: retained }, update: { observedAt, facts: retained } });
  const changed = await updateSampleProblem(tx, {
    scope: { ...identity, kind: "backup.coverage" }, state: evaluateBackup(reading), eventId: event.eventId,
    observedAt, alertable, severity: reading.verification === "failed" ? "error" : "warn",
  });
  return changed || previous?.facts !== retained;
}

export async function listBackupReadings(now: Date) {
  const rows = await prisma.monitoredBackup.findMany({ orderBy: [{ sourceId: "asc" }, { resourceId: "asc" }], take: 50 });
  return rows.flatMap(({ facts, ...row }) => {
    const reading = decodeBackup(facts);
    if (!reading) return [];
    return [{ ...row, reading, stale: now.getTime() - row.observedAt.getTime() > 2 * BACKUP_POLL_MS }];
  });
}
