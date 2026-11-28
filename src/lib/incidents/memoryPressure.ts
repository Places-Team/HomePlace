import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { queryRange } from "../prometheus";
import { assessMemoryPressure, decodeMemoryPressure, MEMORY_PRESSURE_KIND, MEMORY_PRESSURE_WINDOW_MINUTES, type MemoryPressure } from "./memoryPressurePolicy";
import { updateSampleProblem } from "./sampleProblems";

export const MEMORY_PRESSURE_SOURCE = "internal:memory-pressure";

export async function recordMemoryPressure(samples: readonly MemoryPressure[], now: Date) {
  const confirmed = samples.filter(row => row.state !== "unknown");
  if (!confirmed.length) return;
  await prisma.$transaction(async tx => {
    await tx.monitorSource.upsert({ where: { id: MEMORY_PRESSURE_SOURCE }, create: { id: MEMORY_PRESSURE_SOURCE }, update: {} });
    for (const { resourceId, reading, observedAt, state } of confirmed) {
      const scope = { sourceId: MEMORY_PRESSURE_SOURCE, resourceId, kind: MEMORY_PRESSURE_KIND };
      const latest = await tx.infrastructureIncident.findFirst({ where: scope, orderBy: { lastObservedAt: "desc" } });
      if ((latest && latest.lastObservedAt >= observedAt) || (state === "ok" && (!latest || latest.recoveredAt))) continue;
      const eventId = randomUUID();
      const changed = await updateSampleProblem(tx, { scope, state, eventId, observedAt, severity: "warn", alertable: true });
      if (changed) await tx.monitorObservation.create({ data: {
        ...scope, kind: "host.memory-pressure-sample", eventId, observedAt, ingestedAt: now, facts: JSON.stringify(reading),
      } });
    }
  });
}

export async function collectMemoryPressure(jobMatcher: string, now = new Date()) {
  const metric = `node_pressure_memory_stalled_seconds_total{job=~${jobMatcher}}`;
  const up = `up{job=~${jobMatcher}}`;
  const expression = [
    `rate(${metric}[2m])`, `(${up} == 1)`,
    `((time() - timestamp(${up})) < 90)`, `((time() - timestamp(${metric})) < 90)`,
  ].join(" and ");
  const end = Math.floor(now.getTime() / 60_000) * 60_000;
  const data = await queryRange(expression, MEMORY_PRESSURE_WINDOW_MINUTES, MEMORY_PRESSURE_WINDOW_MINUTES, end);
  const samples = data.flatMap(row => assessMemoryPressure(row, end) ?? []).slice(0, 200);
  await recordMemoryPressure(samples, now);
}

export async function memoryPressureLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const events = await prisma.monitorObservation.findMany({
    where: { sourceId: MEMORY_PRESSURE_SOURCE, eventId: { in: eventIds } },
    select: { eventId: true, facts: true },
  });
  return new Map(events.flatMap(event => {
    const reading = decodeMemoryPressure(event.facts);
    return reading ? [[event.eventId, reading.label]] : [];
  }));
}
