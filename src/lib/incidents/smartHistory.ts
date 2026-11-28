import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { Observation } from "./observations";
import { smartCounters, smartReadingSchema, smartStatus } from "./smartPolicy";
import { updateSampleProblem } from "./sampleProblems";

export const SMART_SOURCE = "internal:smart";
export const SMART_POLL_MS = 60 * 60_000;
type Sample = Extract<Observation, { kind: "disk.smart-reading" }>;

export function decodeSmartReading(facts: string) {
  try {
    const parsed = smartReadingSchema.safeParse(JSON.parse(facts));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function smartResourceLinks(value: string | undefined) {
  const links = new Map<string, string>();
  if (!value || value.length > 20_000) return links;
  try {
    const config: unknown = JSON.parse(value);
    if (!config || typeof config !== "object" || Array.isArray(config)) return links;
    const seen = new Set<string>();
    for (const [key, resource] of Object.entries(config)) {
      if (!/^disk:[a-f0-9]{24}$/.test(key) || typeof resource !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(resource) || seen.has(resource) || /^disk:[a-f0-9]{24}$/.test(resource)) return new Map<string, string>();
      seen.add(resource);
      links.set(key, resource);
    }
    return links;
  } catch {
    return links;
  }
}

export async function recordSmartReading(tx: Prisma.TransactionClient, sourceId: string, event: Sample, facts: string, alertable: boolean) {
  const observedAt = new Date(event.observedAt);
  const identity = { sourceId, resourceId: event.resourceId };
  const where = { sourceId_resourceId: identity };
  const previous = await tx.monitoredDiskSmart.findUnique({ where });
  if (previous && previous.observedAt >= observedAt) return false;
  const lastKnown = previous ? decodeSmartReading(previous.baseline) : null;
  const baseline = { ...event.reading };
  if (lastKnown) {
    for (const key of smartCounters) if (baseline[key] === null) baseline[key] = lastKnown[key];
    if (baseline.verdict === "unknown") baseline.verdict = lastKnown.verdict;
  }
  const values = { observedAt, facts, linkedResourceId: event.linkedResourceId, baseline: JSON.stringify(baseline) };
  await tx.monitoredDiskSmart.upsert({ where, create: { ...identity, ...values }, update: values });
  const { state, severity } = smartStatus(event.reading, lastKnown, event.flags);
  const changed = await updateSampleProblem(tx, {
    scope: { ...identity, kind: "disk.smart" }, state, severity, eventId: event.eventId, observedAt, alertable,
  });
  return changed || previous?.facts !== facts;
}

export async function listSmartReadings(now: Date) {
  const rows = await prisma.monitoredDiskSmart.findMany({
    where: { sourceId: SMART_SOURCE }, orderBy: { resourceId: "asc" }, take: 100,
    select: { sourceId: true, resourceId: true, linkedResourceId: true, observedAt: true, facts: true },
  });
  return rows.flatMap(({ facts, ...row }) => {
    const reading = decodeSmartReading(facts);
    return reading ? [{ ...row, reading, stale: now.getTime() - row.observedAt.getTime() >= 2 * SMART_POLL_MS }] : [];
  });
}

export async function readSmartHistory(resourceId: string) {
  if (!/^disk:[a-f0-9]{24}$/.test(resourceId)) return null;
  const where = { sourceId: SMART_SOURCE, resourceId };
  const [current, rows] = await Promise.all([
    prisma.monitoredDiskSmart.findUnique({ where: { sourceId_resourceId: where } }),
    prisma.monitorObservation.findMany({ where: { ...where, kind: "disk.smart-reading" }, orderBy: { observedAt: "desc" }, take: 30 }),
  ]);
  const reading = current && decodeSmartReading(current.facts);
  if (!current || !reading) return null;
  return { observedAt: current.observedAt, resourceId, linkedResourceId: current.linkedResourceId, reading,
    history: rows.flatMap(row => {
      const previous = decodeSmartReading(row.facts);
      return previous ? [{ eventId: row.eventId, observedAt: row.observedAt, reading: previous }] : [];
    }),
  };
}
