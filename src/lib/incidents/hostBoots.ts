import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { prometheusAvailability } from "../prometheus";
import { AVAILABILITY_STALE_MS, prometheusTargetSamples } from "./availabilityPolicy";
import { HOST_BOOT_KIND, decodeHostBoot } from "./hostBootEvidence";

export const HOST_BOOT_SOURCE = "internal:host-boots";

export async function collectHostBoots(jobMatcher: string, now = new Date()) {
  const result = await prometheusAvailability(`node_boot_time_seconds{job=~${jobMatcher}}`);
  if (result?.status !== "online") return;
  const samples = prometheusTargetSamples(result.samples, now)
    .filter(({ value, observedAt }) => Number.isSafeInteger(value) && value > 0 && value * 1000 <= observedAt.getTime())
    .slice(0, 200);
  if (!samples.length) return;

  await prisma.$transaction(async tx => {
    for (const { resourceId, observedAt, label, value } of samples) {
      const key = `monitoring.boot:${resourceId}`;
      const previous = await tx.setting.findUnique({ where: { key }, select: { value: true } });
      const baseline = previous ? decodeHostBoot(previous.value) : null;
      const seenAt = observedAt.getTime();
      if (baseline && seenAt <= baseline.seenAt) continue;

      const bootAt = value * 1000;
      const facts = JSON.stringify({ label, seenAt, bootAt });
      await tx.setting.upsert({ where: { key }, create: { key, value: facts }, update: { value: facts } });
      if (!baseline || bootAt <= baseline.seenAt) continue;

      const sourceId = HOST_BOOT_SOURCE;
      const kind = HOST_BOOT_KIND;
      const eventId = randomUUID();
      const startedAt = new Date(bootAt);
      await tx.monitorSource.upsert({ where: { id: sourceId }, create: { id: sourceId }, update: {} });
      await tx.monitorObservation.create({ data: { sourceId, kind, resourceId, eventId, observedAt: startedAt, ingestedAt: now, facts } });
      const incident = await tx.infrastructureIncident.create({ data: {
        sourceId, kind, resourceId, openingEventId: eventId, startedAt, lastObservedAt: startedAt,
        recoveredAt: startedAt, occurrences: 1, severity: "warn", impact: "unknown",
      } });
      const age = now.getTime() - bootAt;
      if (age >= 0 && age <= AVAILABILITY_STALE_MS) {
        await tx.incidentTransition.create({ data: {
          incidentId: incident.id, eventId, kind: "observed", observedAt: startedAt, deliveryState: "pending",
        } });
      }
    }
  });
}

export async function hostBootLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const rows = await prisma.monitorObservation.findMany({
    where: { sourceId: HOST_BOOT_SOURCE, eventId: { in: eventIds } },
    select: { eventId: true, facts: true },
  });
  return new Map(rows.flatMap(row => {
    const reading = decodeHostBoot(row.facts);
    return reading ? [[row.eventId, reading.label]] : [];
  }));
}
