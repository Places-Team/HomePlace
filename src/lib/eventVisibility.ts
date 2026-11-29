import type { Prisma } from "@prisma/client";

export function visibleEvents(userId: string, canReviewIncidents: boolean): Prisma.EventWhereInput {
  return {
    OR: [{ userId: null }, { userId }],
    ...(canReviewIncidents ? {} : { type: { not: "incident" } }),
  };
}
