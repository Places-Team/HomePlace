import { z } from "zod";
import { filesystemReadingSchema } from "./hostSources";
import { availabilityReadingSchema } from "./availabilityPolicy";
import { backupReadingSchema } from "./backupPolicy";
import { smartFlagsSchema, smartReadingSchema } from "./smartPolicy";
import { HOST_BOOT_KIND } from "./hostBootEvidence";

const resourceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const cursor = z.string().regex(/^[A-Za-z0-9._:;=+-]{1,512}$/);
const base = { eventId: cursor, resourceId, observedAt: z.string().datetime({ offset: true }) };
export const OOM_KINDS = ["host.oom", "host.cgroup-oom"] as const;
export const DISK_ERROR_KINDS = ["disk.read-error", "disk.write-error", "disk.filesystem-error", "disk.read-only"] as const;

export function isOomEvent(kind: string): kind is typeof OOM_KINDS[number] {
  return kind === OOM_KINDS[0] || kind === OOM_KINDS[1];
}

export function isDiskErrorEvent(kind: string): kind is typeof DISK_ERROR_KINDS[number] {
  return DISK_ERROR_KINDS.some(candidate => candidate === kind);
}

export function isKernelPointIncident(kind: string) {
  return isOomEvent(kind) || isDiskErrorEvent(kind);
}

export function isPointIncident(kind: string) {
  return isKernelPointIncident(kind) || kind === HOST_BOOT_KIND;
}

export const observationSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("disk.link-lost") }).strict(),
  z.object({ ...base, kind: z.literal("disk.link-recovered") }).strict(),
  z.object({ ...base, kind: z.literal("disk.smart"), verdict: z.enum(["passed", "failed", "unknown"]) }).strict(),
  z.object({ ...base, kind: z.literal("disk.smart-reading"), reading: smartReadingSchema, flags: smartFlagsSchema, linkedResourceId: resourceId.nullable() }).strict(),
  z.object({ ...base, kind: z.literal("filesystem.sample"), reading: filesystemReadingSchema }).strict(),
  z.object({ ...base, kind: z.literal("availability.sample"), reading: availabilityReadingSchema }).strict(),
  z.object({ ...base, kind: z.literal("backup.sample"), reading: backupReadingSchema }).strict(),
  z.object({ ...base, kind: z.enum(OOM_KINDS), resourceId: z.literal("memory") }).strict(),
  z.object({ ...base, kind: z.enum(["disk.controller-reset", ...DISK_ERROR_KINDS]) }).strict(),
]);

export const sourceBatchSchema = z.object({
  previousCheckpoint: cursor.nullable(),
  checkpoint: cursor,
  replay: z.boolean(),
  gap: z.literal("cursor-expired").optional(),
  observations: z.array(observationSchema).max(100),
}).strict();

export type Observation = z.infer<typeof observationSchema>;
export type SourceBatch = z.infer<typeof sourceBatchSchema>;

export type ProjectedDiskLinkIncident = {
  resourceId: string;
  openingEventId: string;
  startedAt: string;
  lastObservedAt: string;
  recoveredAt: string | null;
  recoveryEventId: string | null;
  occurrences: number;
  impact: "unknown";
};

export function projectDiskLinkIncidents(observations: readonly Observation[]): ProjectedDiskLinkIncident[] {
  const active = new Map<string, ProjectedDiskLinkIncident>();
  const incidents: ProjectedDiskLinkIncident[] = [];
  const seen = new Set<string>();
  const linkEvents = observations.filter(event => event.kind === "disk.link-lost" || event.kind === "disk.link-recovered");
  const order = { "disk.link-lost": 0, "disk.link-recovered": 1 };
  const chronological = linkEvents.sort((a, b) =>
    Date.parse(a.observedAt) - Date.parse(b.observedAt) || order[a.kind] - order[b.kind] || a.eventId.localeCompare(b.eventId),
  );
  for (const event of chronological) {
    if (seen.has(event.eventId)) continue;
    seen.add(event.eventId);
    const at = new Date(event.observedAt).toISOString();
    const current = active.get(event.resourceId);
    if (event.kind === "disk.link-recovered") {
      if (current) {
        current.recoveredAt = at;
        current.recoveryEventId = event.eventId;
        current.lastObservedAt = at;
        active.delete(event.resourceId);
      }
    } else if (current) {
      current.lastObservedAt = at;
      current.occurrences++;
    } else {
      const incident: ProjectedDiskLinkIncident = {
        resourceId: event.resourceId, openingEventId: event.eventId, startedAt: at, lastObservedAt: at,
        recoveredAt: null, recoveryEventId: null, occurrences: 1, impact: "unknown",
      };
      active.set(event.resourceId, incident);
      incidents.push(incident);
    }
  }
  return incidents;
}
