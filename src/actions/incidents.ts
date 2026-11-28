"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

import { validIncidentId } from "@/lib/incidents/reviewPath";

function refresh(id: string) {
  revalidatePath("/monitoring");
  revalidatePath("/monitoring/incidents");
  revalidatePath(`/monitoring/incidents/${id}`);
}

export async function markIncidentSeen(id: string): Promise<void> {
  await requireRole("admin");
  if (!validIncidentId(id)) return;
  await prisma.infrastructureIncident.updateMany({ where: { id, seenAt: null }, data: { seenAt: new Date() } });
  refresh(id);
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
  refresh(id);
}
