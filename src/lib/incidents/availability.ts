import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { AVAILABILITY_STALE_MS, availabilityReadingSchema, evaluateAvailability } from "./availabilityPolicy";
import type { Observation } from "./observations";
import { updateSampleProblem } from "./sampleProblems";

type Sample = Extract<Observation, { kind: "availability.sample" }>;

export function decodeAvailability(facts: string) {
  try {
    const result = availabilityReadingSchema.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function recordAvailability(tx: Prisma.TransactionClient, sourceId: string, event: Sample, facts: string, alertable: boolean) {
  const observedAt = new Date(event.observedAt);
  const identity = { sourceId, resourceId: event.resourceId };
  const where = { sourceId_resourceId: identity };
  const previous = await tx.monitoredAvailability.findUnique({ where });
  if (previous && previous.observedAt >= observedAt) return false;
  await tx.monitoredAvailability.upsert({ where, create: { ...identity, observedAt, facts }, update: { observedAt, facts } });

  const reading = event.reading;
  let state = evaluateAvailability(reading);
  if (state === "problem" && (reading.target === "exporter" || reading.target === "integration" || reading.target === "docker-api")) {
    const preceding = previous ? decodeAvailability(previous.facts) : null;
    const repeated = reading.target === "docker-api"
      ? preceding?.target === "docker-api" && evaluateAvailability(preceding) === "problem"
      : preceding?.status === reading.status;
    const confirmed = previous && repeated && observedAt.getTime() - previous.observedAt.getTime() < AVAILABILITY_STALE_MS;
    if (!confirmed) state = "unknown";
  }
  const changedIncident = await updateSampleProblem(tx, {
    scope: { ...identity, kind: `availability.${reading.target}` }, state, eventId: event.eventId, observedAt, alertable,
    severity: reading.target === "node" || reading.target === "guest" ? "error" : "warn",
  });
  return changedIncident || previous?.facts !== facts;
}

export async function listAvailability(now: Date) {
  const rows = await prisma.monitoredAvailability.findMany({ orderBy: [{ sourceId: "asc" }, { resourceId: "asc" }], take: 500 });
  const readings = rows.flatMap(({ facts, ...row }) => {
    const reading = decodeAvailability(facts);
    if (!reading) return [];
    return [{ ...row, reading, stale: now.getTime() - row.observedAt.getTime() >= AVAILABILITY_STALE_MS }];
  });
  const integration = new Map(readings.filter(row => row.reading.target === "integration").map(row => [`${row.sourceId}/${row.resourceId}`, row]));
  return readings.map(row => {
    const api = row.reading.target === "guest" ? "api:guests" : row.reading.target === "node" ? "api:nodes" : "api:prometheus";
    const source = integration.get(`${row.sourceId}/${api}`);
    return { ...row, stale: row.stale || (row.reading.target !== "integration" && !!source && (source.stale || source.reading.status !== "online")) };
  });
}
