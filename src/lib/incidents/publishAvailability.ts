import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { ingestObservations } from "./journal";
import type { AvailabilitySample } from "./availabilityPolicy";

export async function publishAvailability(sourceId: string, readings: AvailabilitySample[], now: Date) {
  if (!readings.length) return;
  const source = await prisma.monitorSource.upsert({ where: { id: sourceId }, create: { id: sourceId }, update: {} });
  let previousCheckpoint = source.checkpoint;
  for (let offset = 0; offset < readings.length; offset += 50) {
    const batch = await ingestObservations(sourceId, {
      previousCheckpoint, checkpoint: randomUUID(), replay: false,
      observations: readings.slice(offset, offset + 50).map(({ resourceId, reading, observedAt }) => ({
        kind: "availability.sample", eventId: randomUUID(), resourceId, observedAt: observedAt ?? now.toISOString(), reading,
      })),
    }, now);
    previousCheckpoint = batch.checkpoint;
  }
}
