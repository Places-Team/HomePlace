import { THIN_POOL_SAMPLE, thinPoolKinds } from "./thinPoolPolicy";
import { DOCKER_LOOP_KIND, DOCKER_LOOP_OBSERVATION } from "./dockerJournal";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { IncidentCategory, IncidentCursor, IncidentReviewStatus } from "./filters";
import { prisma } from "../db";
import { isKernelPointIncident, isPointIncident, OOM_KINDS, observationSchema, projectDiskLinkIncidents, sourceBatchSchema, type Observation, type SourceBatch } from "./observations";
import { monitoringSourceIds } from "./sourceAuth";
import { recoverSourceHeartbeat, SOURCE_HEARTBEAT_KIND, SOURCE_STALE_MS } from "./sourceHeartbeat";
import { recordFilesystem } from "./filesystems";
import { recordAvailability } from "./availability";
import { recordBackup } from "./backups";
import { recordSmartReading, SMART_SOURCE } from "./smartHistory";
import { incidentMountChecks, incidentServiceChecks, relatedDiskIncidents } from "./relatedIncidents";
import { pressureSignalForKind, pressureSignals } from "./hostPressurePolicy";

const LINK_KINDS = ["disk.link-lost", "disk.link-recovered"];
const ALERT_WINDOW_MS = 5 * 60_000;
const POINT_NOTIFICATION_INTERVAL_MS = 5 * 60_000;

export class CheckpointConflict extends Error {}
export class UnknownMonitorSource extends Error {}

function facts(event: Observation): string {
  if ("reading" in event) return JSON.stringify(event.reading);
  return JSON.stringify(event.kind === "disk.smart" ? { verdict: event.verdict } : {});
}

async function projectResource(
  tx: Prisma.TransactionClient,
  sourceId: string,
  resourceId: string,
  alertableIds: ReadonlySet<string>,
) {
  const rows = await tx.monitorObservation.findMany({ where: { sourceId, resourceId, kind: { in: LINK_KINDS } } });
  const projected = projectDiskLinkIncidents(rows.map(row => observationSchema.parse({
    eventId: row.eventId, resourceId, observedAt: row.observedAt.toISOString(), kind: row.kind,
  })));
  const scope = { sourceId, resourceId, kind: "disk.link" };
  const existing = await tx.infrastructureIncident.findMany({ where: scope, orderBy: { startedAt: "asc" } });
  const kept = new Set<string>();
  for (const state of projected) {
    const startedAt = new Date(state.startedAt);
    const lastObservedAt = new Date(state.lastObservedAt);
    const previous = existing.find(row => !kept.has(row.id) && row.openingEventId === state.openingEventId) ??
      existing.find(row => !kept.has(row.id) && row.startedAt >= startedAt && row.startedAt <= lastObservedAt &&
        !projected.some(other => other.openingEventId === row.openingEventId));
    if (previous && previous.openingEventId === state.openingEventId && previous.occurrences === state.occurrences &&
        previous.recoveryEventId === state.recoveryEventId && previous.lastObservedAt.getTime() === lastObservedAt.getTime()) {
      kept.add(previous.id);
      continue;
    }
    const values = {
      ...scope, openingEventId: state.openingEventId, startedAt, lastObservedAt,
      recoveredAt: state.recoveredAt ? new Date(state.recoveredAt) : null,
      recoveryEventId: state.recoveryEventId, occurrences: state.occurrences, impact: state.impact, severity: "error",
    };
    const incident = previous
      ? await tx.infrastructureIncident.update({ where: { id: previous.id }, data: values })
      : await tx.infrastructureIncident.create({ data: values });
    kept.add(incident.id);

    const transitions = [
      { kind: "opened", eventId: state.openingEventId, observedAt: startedAt, notify: !state.recoveredAt },
      ...(values.recoveredAt && state.recoveryEventId ? [{
        kind: "recovered", eventId: state.recoveryEventId, observedAt: values.recoveredAt,
        notify: previous ? !previous.recoveredAt : alertableIds.has(state.openingEventId),
      }] : []),
    ];
    await tx.incidentTransition.updateMany({
      where: {
        incidentId: incident.id, deliveryState: "pending",
        OR: [
          { eventId: { notIn: transitions.map(row => row.eventId) } },
          ...(values.recoveredAt ? [{ kind: "opened" }] : []),
        ],
      },
      data: { deliveryState: "suppressed" },
    });
    for (const transition of transitions) {
      const { kind, eventId, observedAt, notify } = transition;
      const identity = { incidentId: incident.id, eventId, kind };
      await tx.incidentTransition.upsert({
        where: { incidentId_eventId_kind: identity }, update: {},
        create: { ...identity, observedAt, deliveryState: notify && alertableIds.has(eventId) ? "pending" : "suppressed" },
      });
    }
  }
  const superseded = existing.filter(row => !kept.has(row.id)).map(row => row.id);
  if (superseded.length) await tx.infrastructureIncident.deleteMany({ where: { id: { in: superseded } } });
}

export async function ingestObservations(sourceId: string, input: SourceBatch, now: Date) {
  const batch = sourceBatchSchema.parse(input);
  const batchHash = createHash("sha256").update(JSON.stringify(batch)).digest("hex");
  return prisma.$transaction(async tx => {
    const source = await tx.monitorSource.findUnique({ where: { id: sourceId } });
    if (!source) throw new UnknownMonitorSource("Unknown monitoring source");
    if (source.checkpoint === batch.checkpoint && source.lastBatchHash === batchHash) {
      return { inserted: 0, checkpoint: batch.checkpoint };
    }
    if (source.checkpoint !== batch.previousCheckpoint || source.checkpoint === batch.checkpoint) {
      throw new CheckpointConflict("Monitoring checkpoint conflict");
    }
    const changed = await tx.monitorSource.updateMany({
      where: { id: sourceId, checkpoint: batch.previousCheckpoint },
      data: { checkpoint: batch.checkpoint, lastBatchHash: batchHash, lastSuccessAt: source.lastSuccessAt && source.lastSuccessAt > now ? source.lastSuccessAt : now },
    });
    if (changed.count !== 1) throw new CheckpointConflict("Monitoring checkpoint changed");
    if (!sourceId.startsWith("internal:")) await recoverSourceHeartbeat(tx, sourceId, now);

    if (batch.gap) {
      await tx.monitorObservation.create({ data: {
        sourceId, eventId: `gap:${batchHash}`, resourceId: sourceId, kind: "source.gap",
        observedAt: now, ingestedAt: now,
        facts: JSON.stringify({ reason: batch.gap, from: source.lastSuccessAt?.toISOString() ?? null, detectedAt: now.toISOString() }),
      } });
    }

    const resources = new Set<string>();
    const alertableIds = new Set<string>();
    let inserted = 0;
    const ordered = [...batch.observations].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
    for (const event of ordered) {
      const { eventId, resourceId, kind } = event;
      const observedAt = new Date(event.observedAt);
      const observedFacts = facts(event);
      const previous = await tx.monitorObservation.findUnique({ where: { sourceId_eventId: { sourceId, eventId } } });
      if (previous) {
        if (previous.kind !== kind || previous.resourceId !== resourceId ||
            previous.observedAt.getTime() !== observedAt.getTime() || previous.facts !== observedFacts) {
          throw new CheckpointConflict("Observation identity conflict");
        }
        continue;
      }
      const age = now.getTime() - observedAt.getTime();
      if (!batch.replay && age >= 0 && age <= ALERT_WINDOW_MS) alertableIds.add(eventId);
      if (event.kind === "availability.sample") {
        if (age < -30_000 || !(await recordAvailability(tx, sourceId, event, observedFacts, alertableIds.has(eventId)))) continue;
      }
      if (event.kind === "backup.sample" && (age < -30_000 || !(await recordBackup(tx, sourceId, event, observedFacts, alertableIds.has(eventId))))) continue;
      if (event.kind === "disk.smart-reading" && (age < -30_000 || !(await recordSmartReading(tx, sourceId, event, observedFacts, alertableIds.has(eventId))))) continue;
      await tx.monitorObservation.create({ data: { sourceId, eventId, resourceId, kind, observedAt, ingestedAt: now, facts: observedFacts } });
      inserted++;
      if (isKernelPointIncident(kind)) {
        const incident = await tx.infrastructureIncident.create({ data: {
          sourceId, resourceId, kind, openingEventId: eventId, startedAt: observedAt, lastObservedAt: observedAt,
          // Use the historical bucket for point events. There is no recovery observation.
          recoveredAt: observedAt, occurrences: 1, severity: kind === "host.cgroup-oom" ? "warn" : "error", impact: "unknown",
        } });
        if (alertableIds.has(eventId)) {
          const recentAlert = await tx.infrastructureIncident.findFirst({
            where: {
              sourceId, resourceId, kind,
              startedAt: {
                gt: new Date(observedAt.getTime() - POINT_NOTIFICATION_INTERVAL_MS),
                lt: new Date(observedAt.getTime() + POINT_NOTIFICATION_INTERVAL_MS),
              },
              transitions: { some: { kind: "observed" } },
            },
            select: { id: true },
          });
          if (!recentAlert) {
            await tx.incidentTransition.create({ data: {
              incidentId: incident.id, eventId, kind: "observed", observedAt, deliveryState: "pending",
            } });
          }
        }
      }
      if (LINK_KINDS.includes(kind)) resources.add(resourceId);
      if (event.kind === "filesystem.sample" && age >= -30_000) {
        await recordFilesystem(tx, sourceId, event, observedFacts, alertableIds.has(eventId));
      }
    }
    for (const resourceId of resources) await projectResource(tx, sourceId, resourceId, alertableIds);
    return { inserted, checkpoint: batch.checkpoint };
  });
}

export type IncidentQuery = {
  sourceId?: string;
  resourceId?: string;
  limit?: number;
  state?: "active" | "recovered";
  category?: IncidentCategory;
  review?: IncidentReviewStatus;
  before?: IncidentCursor;
};

const categoryConditions: Record<IncidentCategory, Prisma.InfrastructureIncidentWhereInput> = {
  storage: { OR: ["disk.", "filesystem.", "storage."].map(prefix => ({ kind: { startsWith: prefix } })) },
  hosts: {
    OR: ["host.", "availability.", "source."].map(prefix => ({ kind: { startsWith: prefix } })),
    NOT: { kind: "availability.docker-api" },
  },
  docker: { OR: [{ kind: { startsWith: "docker." } }, { kind: "availability.docker-api" }] },
  network: { kind: { startsWith: "network." } },
  backups: { kind: { startsWith: "backup." } },
  media: { kind: { startsWith: "media." } },
};

function summarize<T extends { kind: string; recoveredAt: Date | null; occurrences: number }>(incident: T) {
  const status = isPointIncident(incident.kind) ? "observed" : incident.recoveredAt ? "recovered" : incident.occurrences > 1 ? "recurring" : "active";
  return { ...incident, status };
}

export async function listIncidents({ sourceId, resourceId, limit = 100, state, category, review, before }: IncidentQuery = {}) {
  const rows = await prisma.infrastructureIncident.findMany({
    where: {
      sourceId, resourceId,
      recoveredAt: state === "active" ? null : state === "recovered" ? { not: null } : undefined,
      seenAt: review === "unseen" ? null : review === "seen" ? { not: null } : undefined,
      ...(category ? categoryConditions[category] : {}),
      AND: before ? [{
        OR: [
          { lastObservedAt: { lt: before.at } },
          { lastObservedAt: before.at, id: { gt: before.id } },
        ],
      }] : undefined,
    },
    orderBy: [{ lastObservedAt: "desc" }, { id: "asc" }], take: Math.min(200, Math.max(1, limit)),
  });
  return rows.map(summarize);
}

export async function journalCoverage(now: Date) {
  const ids = monitoringSourceIds(process.env.HOMEPLACE_MONITOR_SOURCES);
  if (!ids.length) return [];
  const [sources, gaps] = await Promise.all([
    prisma.monitorSource.findMany({ where: { id: { in: ids } }, select: { id: true, lastSuccessAt: true } }),
    prisma.monitorObservation.groupBy({ by: ["sourceId"], where: { sourceId: { in: ids }, kind: "source.gap" }, _max: { observedAt: true } }),
  ]);
  const sourceById = new Map(sources.map(source => [source.id, source.lastSuccessAt]));
  const gapById = new Map(gaps.map(gap => [gap.sourceId, gap._max.observedAt]));
  return ids.map(id => {
    const lastSuccess = sourceById.get(id) ?? null;
    return { id, lastSuccess, lastGap: gapById.get(id) ?? null, stale: !lastSuccess || now.getTime() - lastSuccess.getTime() >= SOURCE_STALE_MS };
  });
}

export async function readIncident(id: string, links = process.env.HOMEPLACE_INCIDENT_DEPENDENCIES) {
  const row = await prisma.infrastructureIncident.findUnique({ where: { id } });
  if (!row) return null;
  const where = { sourceId: row.sourceId, resourceId: row.resourceId };
  const pressure = pressureSignalForKind(row.kind);
  const timelineKind = row.kind === thinPoolKinds.data ? `${THIN_POOL_SAMPLE}:data`
    : row.kind === thinPoolKinds.metadata ? `${THIN_POOL_SAMPLE}:metadata`
    : row.kind.startsWith("filesystem.") ? "filesystem.sample"
    : row.kind.startsWith("availability.") ? "availability.sample"
    : row.kind.startsWith("backup.") ? "backup.sample"
    : row.kind === "disk.smart" ? "disk.smart-reading"
    : row.kind === DOCKER_LOOP_KIND ? DOCKER_LOOP_OBSERVATION
    : row.kind.startsWith("docker.") ? "docker.observation"
    : row.kind === "network.http" ? "network.observation"
    : row.kind === "media.queue" ? "media.queue-observation"
    : row.kind === SOURCE_HEARTBEAT_KIND ? SOURCE_HEARTBEAT_KIND
    : pressure ? pressure.sampleKind
    : { notIn: ["filesystem.sample", "availability.sample", "backup.sample", "disk.smart-reading", "docker.observation", "network.observation", "media.queue-observation", SOURCE_HEARTBEAT_KIND, ...Object.values(pressureSignals).map(signal => signal.sampleKind), ...OOM_KINDS] };
  const [recent, legacySmart, linkedSmart, openingObservation, relatedIncidents, serviceChecks, mountChecks] = await Promise.all([
    isPointIncident(row.kind) ? [] : prisma.monitorObservation.findMany({
      where: {
        ...where, observedAt: { gte: row.startedAt, lte: row.lastObservedAt }, eventId: { not: row.openingEventId },
        kind: timelineKind,
      },
      orderBy: [{ observedAt: "desc" }, { kind: "desc" }, { eventId: "desc" }], take: 49,
    }),
    prisma.monitorObservation.findFirst({
      where: { ...where, kind: "disk.smart" }, orderBy: [{ observedAt: "desc" }, { eventId: "desc" }],
    }),
    row.kind.startsWith("disk.") ? prisma.monitoredDiskSmart.findFirst({
      where: { sourceId: SMART_SOURCE, OR: [{ resourceId: row.resourceId }, { linkedResourceId: row.resourceId }] },
      orderBy: { observedAt: "desc" }, select: { observedAt: true, resourceId: true, facts: true },
    }) : null,
    prisma.monitorObservation.findUnique({ where: { sourceId_eventId: { sourceId: row.sourceId, eventId: row.openingEventId } } }),
    relatedDiskIncidents(row, links),
    incidentServiceChecks(row, links),
    incidentMountChecks(row, links),
  ]);
  const timeline = recent.reverse();
  if (openingObservation) timeline.unshift(openingObservation);
  const currentSmart = linkedSmart && (!legacySmart || linkedSmart.observedAt >= legacySmart.observedAt) ? linkedSmart : legacySmart;
  return { ...summarize(row), timeline, currentSmart, linkedSmart, openingObservation, relatedIncidents, serviceChecks, mountChecks };
}
