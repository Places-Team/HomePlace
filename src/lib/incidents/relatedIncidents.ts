import { z } from "zod";
import { prisma } from "../db";
import { decodeFilesystemReading } from "./filesystems";
import { decodeHttpEvidence, HTTP_SOURCE } from "./httpJournal";

const WINDOW_MS = 5 * 60_000;
const sourceIdentity = z.object({
  sourceId: z.string().min(1).max(128),
  resourceId: z.string().min(1).max(128),
}).strict();
const links = z.array(z.object({
  disk: sourceIdentity,
  mount: sourceIdentity,
  httpTargetId: z.string().min(1).max(128).optional(),
}).strict()).max(32);

const select = {
  id: true, sourceId: true, resourceId: true, kind: true, startedAt: true, recoveredAt: true, openingEventId: true,
} as const;
const orderBy = [{ startedAt: "asc" }, { id: "asc" }] as const;

type Dependency = z.infer<typeof links>[number];
type IncidentIdentity = { id: string; kind: string; sourceId: string; resourceId: string; startedAt: Date };

function matchesResource(left: z.infer<typeof sourceIdentity>, right: z.infer<typeof sourceIdentity>) {
  return left.sourceId === right.sourceId && left.resourceId === right.resourceId;
}

async function downstreamIncidents(disk: IncidentIdentity, { mount, httpTargetId }: Dependency) {
  const mountWindowEnd = new Date(disk.startedAt.getTime() + WINDOW_MS);
  const mountIncident = await prisma.infrastructureIncident.findFirst({
    where: { ...mount, kind: "filesystem.mount", startedAt: { gte: disk.startedAt, lte: mountWindowEnd } },
    orderBy: [...orderBy], select,
  });
  if (!mountIncident) return [];
  if (!httpTargetId) return [mountIncident];

  const serviceWindowEnd = new Date(mountIncident.startedAt.getTime() + WINDOW_MS);
  const before = mountIncident.recoveredAt && mountIncident.recoveredAt < serviceWindowEnd
    ? mountIncident.recoveredAt : serviceWindowEnd;
  const service = await prisma.infrastructureIncident.findFirst({
    where: {
      sourceId: HTTP_SOURCE, resourceId: httpTargetId, kind: "network.http",
      startedAt: { gte: mountIncident.startedAt, lte: before },
    },
    orderBy: [...orderBy], select,
  });
  return service ? [mountIncident, service] : [mountIncident];
}

async function upstreamIncidents(incident: IncidentIdentity, dependencies: Dependency[]) {
  const relevant = dependencies.filter(({ mount, httpTargetId }) => incident.kind === "filesystem.mount"
    ? matchesResource(mount, incident)
    : incident.sourceId === HTTP_SOURCE && httpTargetId === incident.resourceId);
  if (!relevant.length) return [];

  const lookback = incident.kind === "filesystem.mount" ? WINDOW_MS : 2 * WINDOW_MS;
  const candidates = await prisma.infrastructureIncident.findMany({
    where: {
      kind: "disk.link",
      OR: relevant.map(({ disk }) => disk),
      startedAt: { gte: new Date(incident.startedAt.getTime() - lookback), lte: incident.startedAt },
    },
    orderBy: [{ startedAt: "desc" }, { id: "asc" }],
    take: 32,
    select,
  });

  // Use the same selection rules in both directions. A nearby disk event alone
  // is insufficient to link an HTTP outage when no mount incident was observed.
  const matches = await Promise.all(candidates.map(async disk => {
    for (const dependency of relevant) {
      if (!matchesResource(dependency.disk, disk)) continue;
      const downstream = await downstreamIncidents(disk, dependency);
      if (downstream.some(row => row.id === incident.id)) return disk;
    }
    return null;
  }));
  return matches.filter(row => row !== null);
}

function configuredDependencies(configuration: string | undefined): Dependency[] | null {
  if (!configuration?.trim()) return [];
  try {
    const parsed = links.safeParse(JSON.parse(configuration));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const resourceKey = ({ sourceId, resourceId }: z.infer<typeof sourceIdentity>) =>
  JSON.stringify([sourceId, resourceId]);

export function diskMountCoverage<T extends z.infer<typeof sourceIdentity> & { reading: { path: string } }>(
  filesystems: readonly T[],
  configuration = process.env.HOMEPLACE_INCIDENT_DEPENDENCIES,
) {
  const dependencies = configuredDependencies(configuration);
  const observed = new Set(filesystems.map(resourceKey));
  const mapped = new Map((dependencies ?? []).map(({ mount }) => [resourceKey(mount), mount]));
  return {
    invalid: dependencies === null,
    unlinked: filesystems.filter(row => row.reading.path !== "/" && !mapped.has(resourceKey(row))),
    unobserved: [...mapped.entries()].filter(([key]) => !observed.has(key)).map(([, mount]) => mount),
  };
}

type IncidentInterval = IncidentIdentity & { lastObservedAt: Date; recoveredAt: Date | null };

export async function incidentMountChecks(incident: IncidentInterval, configuration: string | undefined) {
  if (incident.kind !== "disk.link") return [];
  const targets = new Map((configuredDependencies(configuration) ?? [])
    .filter(({ disk }) => matchesResource(disk, incident))
    .map(({ mount }) => [resourceKey(mount), mount]));
  const observedAt = { gte: incident.startedAt, lte: incident.recoveredAt ?? incident.lastObservedAt };

  return Promise.all([...targets.values()].map(async (mount) => {
    const sample = await prisma.monitorObservation.findFirst({
      where: { ...mount, kind: "filesystem.sample", observedAt },
      orderBy: [{ observedAt: "desc" }, { eventId: "desc" }],
      select: { observedAt: true, facts: true },
    });
    const reading = sample && decodeFilesystemReading(sample.facts);
    return {
      ...mount,
      path: reading?.path ?? mount.resourceId,
      state: reading?.mountState ?? "unknown" as const,
      at: reading ? sample?.observedAt ?? null : null,
      backingMount: reading?.backingMount ?? null,
    };
  }));
}

export async function incidentServiceChecks(
  incident: IncidentInterval,
  configuration: string | undefined,
) {
  if (incident.kind !== "disk.link" && incident.kind !== "filesystem.mount") return [];
  const relatedTargets = new Set((configuredDependencies(configuration) ?? [])
    .filter(({ disk, mount }) => matchesResource(incident.kind === "disk.link" ? disk : mount, incident))
    .flatMap(({ httpTargetId }) => httpTargetId ? [httpTargetId] : []));
  const window = { gte: incident.startedAt, lte: incident.recoveredAt ?? incident.lastObservedAt };

  return Promise.all([...relatedTargets].map(async (targetId) => {
    const [item, success, failed] = await Promise.all([
      prisma.item.findUnique({ where: { id: targetId }, select: { title: true } }),
      prisma.uptimeCheck.findFirst({
        where: { itemId: targetId, at: window, ok: true, status: { gte: 100, lte: 599 } },
        orderBy: { at: "desc" },
        select: { at: true, status: true },
      }),
      prisma.infrastructureIncident.findFirst({
        where: { sourceId: HTTP_SOURCE, resourceId: targetId, kind: "network.http", startedAt: window },
        orderBy: [...orderBy],
        select: { startedAt: true },
      }),
    ]);
    return {
      targetId,
      label: item?.title ?? targetId,
      success,
      failure: failed ? { at: failed.startedAt } : null,
    };
  }));
}

export async function relatedDiskIncidents(incident: IncidentIdentity, configuration: string | undefined) {
  if (!["disk.link", "filesystem.mount", "network.http"].includes(incident.kind)) return [];
  const dependencies = configuredDependencies(configuration);
  if (!dependencies?.length) return [];
  const matches = incident.kind === "disk.link"
    ? (await Promise.all(dependencies
      .filter(({ disk }) => matchesResource(disk, incident))
      .map(dependency => downstreamIncidents(incident, dependency)))).flat()
    : await upstreamIncidents(incident, dependencies);
  const distinct = [...new Map(matches.map(row => [row.id, row])).values()];
  if (!distinct.length) return [];

  const observations = await prisma.monitorObservation.findMany({
    where: { OR: distinct.map(row => ({ sourceId: row.sourceId, eventId: row.openingEventId })) },
    select: { sourceId: true, eventId: true, facts: true },
  });
  const facts = new Map(observations.map(row => [JSON.stringify([row.sourceId, row.eventId]), row.facts]));
  return distinct.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map(row => {
    const evidence = facts.get(JSON.stringify([row.sourceId, row.openingEventId]));
    const label = evidence && row.kind === "filesystem.mount" ? decodeFilesystemReading(evidence)?.path
      : evidence && row.kind === "network.http" ? decodeHttpEvidence(evidence)?.label : null;
    return { ...row, label: label ?? row.resourceId };
  });
}
