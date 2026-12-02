import "server-only";
import { revalidatePath } from "next/cache";
import { prisma } from "../db";

export function refreshIncidentViews(id: string) {
  revalidatePath("/monitoring");
  revalidatePath("/monitoring/incidents");
  revalidatePath(`/monitoring/incidents/${id}`);
}

export async function markSeen(id: string) {
  const { count } = await prisma.infrastructureIncident.updateMany({
    where: { id, seenAt: null },
    data: { seenAt: new Date() },
  });
  if (count) refreshIncidentViews(id);
}
