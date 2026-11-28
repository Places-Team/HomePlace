import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { evaluateFilesystem, filesystemReadingSchema } from "./hostSources";
import type { Observation } from "./observations";
import { updateSampleProblem } from "./sampleProblems";
import { CAPACITY_HISTORY_HOURS, CAPACITY_HOUR_MS, forecastCapacity, forecastInodes, type CapacitySample } from "./capacityForecast";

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
  const readings = rows.flatMap(({ facts, ...row }) => {
    const reading = decodeFilesystemReading(facts);
    if (!reading) return [];
    return [{ ...row, reading, ...evaluateFilesystem(reading), stale: now.getTime() - row.observedAt.getTime() > FILESYSTEM_STALE_MS }];
  });
  if (!readings.some(row => !row.stale && row.reading.mountState === "matched" &&
      ((row.usedPercent !== null && !row.lowBytes) || (row.inodeUsedPercent !== null && !row.lowInodes)))) {
    return readings.map(row => ({ ...row, forecast: null, inodeForecast: null }));
  }

  // One indexed lookup per time bucket. Keep the overview independent of the collector cadence.
  const history = await prisma.$queryRaw<{ sourceId: string; resourceId: string; at: number | bigint; facts: string }[]>`
    WITH RECURSIVE hours(n) AS (
      SELECT 0 UNION ALL SELECT n + 1 FROM hours WHERE n + 1 < ${CAPACITY_HISTORY_HOURS}
    ), current AS (
      SELECT sourceId, resourceId, observedAt FROM MonitoredFilesystem
      ORDER BY sourceId, resourceId LIMIT 200
    )
    SELECT sample.sourceId, sample.resourceId, sample.observedAt AS at, sample.facts
    FROM current CROSS JOIN hours
    JOIN MonitorObservation AS sample ON sample.rowid = (
      SELECT obs.rowid FROM MonitorObservation AS obs
      WHERE obs.sourceId = current.sourceId AND obs.resourceId = current.resourceId AND obs.kind = 'filesystem.sample'
        AND obs.observedAt < current.observedAt - hours.n * ${CAPACITY_HOUR_MS}
        AND obs.observedAt >= current.observedAt - (hours.n + 1) * ${CAPACITY_HOUR_MS}
      ORDER BY obs.observedAt DESC LIMIT 1
    )
    WHERE current.observedAt >= ${now.getTime() - FILESYSTEM_STALE_MS}
    ORDER BY sample.observedAt ASC
  `;
  const samplesByFilesystem = new Map<string, CapacitySample[]>();
  for (const row of history) {
    const reading = decodeFilesystemReading(row.facts);
    if (!reading) continue;
    const key = JSON.stringify([row.sourceId, row.resourceId]);
    const samples = samplesByFilesystem.get(key) ?? [];
    samples.push({ observedAt: Number(row.at), reading });
    samplesByFilesystem.set(key, samples);
  }
  return readings.map(row => {
    if (row.stale || row.reading.mountState !== "matched") return { ...row, forecast: null, inodeForecast: null };
    const history = samplesByFilesystem.get(JSON.stringify([row.sourceId, row.resourceId])) ?? [];
    const samples = [...history, { observedAt: row.observedAt.getTime(), reading: row.reading }];
    return { ...row, forecast: forecastCapacity(samples), inodeForecast: forecastInodes(samples) };
  });
}
