import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { evaluateFilesystem, filesystemReadingSchema } from "./hostSources";
import type { Observation } from "./observations";
import { updateSampleProblem } from "./sampleProblems";

type Sample = Extract<Observation, { kind: "filesystem.sample" }>;
const FILESYSTEM_STALE_MS = 5 * 60_000;

export function decodeFilesystemReading(facts: string) {
  try {
    const result = filesystemReadingSchema.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function recordFilesystem(tx: Prisma.TransactionClient, sourceId: string, event: Sample, facts: string, alertable: boolean) {
  const observedAt = new Date(event.observedAt);
  const identity = { sourceId, resourceId: event.resourceId };
  const where = { sourceId_resourceId: identity };
  const previous = await tx.monitoredFilesystem.findUnique({ where, select: { observedAt: true } });
  // Delayed observations remain available as evidence but cannot supersede a newer reading.
  if (previous && previous.observedAt >= observedAt) return;
  await tx.monitoredFilesystem.upsert({ where, create: { ...identity, observedAt, facts }, update: { observedAt, facts } });
  const { mountState } = event.reading;
  const mount = mountState === "matched" ? "ok" : mountState === "unknown" ? "unknown" : "problem";
  const { capacity, lowBytes, lowInodes, usedPercent, inodeUsedPercent } = evaluateFilesystem(event.reading);
  const { availableBytes } = event.reading;
  const critical = (lowBytes && availableBytes !== null && availableBytes <= 5 * 1024 ** 3 && usedPercent !== null && usedPercent >= 95) ||
    (lowInodes && inodeUsedPercent !== null && inodeUsedPercent >= 99);
  const common = { observedAt, alertable, eventId: event.eventId };
  await updateSampleProblem(tx, { ...common, scope: { ...identity, kind: "filesystem.mount" }, state: mount, severity: "error" });
  await updateSampleProblem(tx, { ...common, scope: { ...identity, kind: "filesystem.capacity" }, state: capacity === "low" ? "problem" : capacity, severity: critical ? "error" : "warn" });
}

export async function listFilesystemReadings(now: Date) {
  const rows = await prisma.monitoredFilesystem.findMany({ orderBy: [{ sourceId: "asc" }, { resourceId: "asc" }], take: 200 });
  return rows.flatMap(({ facts, ...row }) => {
    const reading = decodeFilesystemReading(facts);
    if (!reading) return [];
    return [{ ...row, reading, ...evaluateFilesystem(reading), stale: now.getTime() - row.observedAt.getTime() > FILESYSTEM_STALE_MS }];
  });
}
