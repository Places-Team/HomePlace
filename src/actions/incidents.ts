"use server";

import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { markSeen, refreshIncidentViews } from "@/lib/incidents/review";

import { validIncidentId } from "@/lib/incidents/reviewPath";

export async function markIncidentSeen(id: string): Promise<void> {
  await requireRole("admin");
  if (!validIncidentId(id)) return;
  await markSeen(id);
}

export async function muteIncident(id: string, enabled: boolean): Promise<void> {
  await requireRole("admin");
  if (!validIncidentId(id) || typeof enabled !== "boolean") return;
  await prisma.$transaction(async tx => {
    await tx.infrastructureIncident.updateMany({ where: { id }, data: { mutedUntil: enabled ? new Date(Date.now() + 60 * 60_000) : null } });
    if (enabled) await tx.incidentTransition.updateMany({
      where: { incidentId: id, deliveryState: "pending" }, data: { deliveryState: "suppressed" },
    });
  });
  refreshIncidentViews(id);
}
