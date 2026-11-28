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

export async function relatedDiskIncidents(
  disk: { kind: string; sourceId: string; resourceId: string; startedAt: Date },
  configuration: string | undefined,
) {
  if (disk.kind !== "disk.link" || !configuration?.trim()) return [];
  let decoded: unknown;
  try {
    decoded = JSON.parse(configuration);
  } catch {
    return [];
  }
  const parsed = links.safeParse(decoded);
  if (!parsed.success) return [];

  const dependencies = parsed.data.filter(({ disk: owner }) =>
    owner.sourceId === disk.sourceId && owner.resourceId === disk.resourceId,
  );
  const mountWindowEnd = new Date(disk.startedAt.getTime() + WINDOW_MS);
  const chains = await Promise.all(dependencies.map(async ({ mount, httpTargetId }) => {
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
  }));
  const distinct = [...new Map(chains.flat().map(row => [row.id, row])).values()];
  if (!distinct.length) return [];

  const observations = await prisma.monitorObservation.findMany({
    where: { OR: distinct.map(row => ({ sourceId: row.sourceId, eventId: row.openingEventId })) },
    select: { sourceId: true, eventId: true, facts: true },
  });
  const facts = new Map(observations.map(row => [JSON.stringify([row.sourceId, row.eventId]), row.facts]));
  return distinct.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map(row => {
    const evidence = facts.get(JSON.stringify([row.sourceId, row.openingEventId]));
    const label = !evidence ? null : row.kind === "filesystem.mount"
      ? decodeFilesystemReading(evidence)?.path : decodeHttpEvidence(evidence)?.label;
    return { ...row, label: label ?? row.resourceId };
  });
}
