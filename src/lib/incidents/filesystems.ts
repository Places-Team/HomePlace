import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { evaluateFilesystem, filesystemReadingSchema } from "./hostSources";
import type { Observation } from "./observations";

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

async function updateProblem(
  tx: Prisma.TransactionClient,
  sourceId: string,
  event: Sample,
  kind: "filesystem.mount" | "filesystem.capacity",
  state: "problem" | "ok" | "unknown",
  observedAt: Date,
  alertable: boolean,
) {
  if (state === "unknown") return;
  const scope = { sourceId, resourceId: event.resourceId, kind };
  const active = await tx.infrastructureIncident.findFirst({ where: { ...scope, recoveredAt: null } });
  if (state === "ok" && !active) return;
  if (state === "problem" && active) {
    await tx.infrastructureIncident.update({ where: { id: active.id }, data: { lastObservedAt: observedAt } });
    return;
  }
  const incident = active
    ? await tx.infrastructureIncident.update({ where: { id: active.id }, data: {
      lastObservedAt: observedAt, recoveredAt: observedAt, recoveryEventId: event.eventId,
    } })
    : await tx.infrastructureIncident.create({ data: {
      ...scope, openingEventId: event.eventId, startedAt: observedAt, lastObservedAt: observedAt,
      occurrences: 1, severity: kind === "filesystem.mount" ? "error" : "warn", impact: "unknown",
    } });
  if (active) {
    await tx.incidentTransition.updateMany({
      where: { incidentId: incident.id, kind: "opened", deliveryState: "pending" }, data: { deliveryState: "suppressed" },
    });
  }
  await tx.incidentTransition.create({ data: {
    incidentId: incident.id, eventId: event.eventId, kind: active ? "recovered" : "opened",
    observedAt, deliveryState: alertable ? "pending" : "suppressed",
  } });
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
  const { capacity } = evaluateFilesystem(event.reading);
  await updateProblem(tx, sourceId, event, "filesystem.mount", mount, observedAt, alertable);
  await updateProblem(tx, sourceId, event, "filesystem.capacity", capacity === "low" ? "problem" : capacity, observedAt, alertable);
}

export async function listFilesystemReadings(now: Date) {
  const rows = await prisma.monitoredFilesystem.findMany({ orderBy: [{ sourceId: "asc" }, { resourceId: "asc" }], take: 200 });
  return rows.flatMap(({ facts, ...row }) => {
    const reading = decodeFilesystemReading(facts);
    if (!reading) return [];
    return [{ ...row, reading, ...evaluateFilesystem(reading), stale: now.getTime() - row.observedAt.getTime() > FILESYSTEM_STALE_MS }];
  });
}
