export const incidentCategories = ["storage", "hosts", "docker", "network", "backups", "media"] as const;
export const incidentReviewStatuses = ["unseen", "seen"] as const;

export type IncidentCategory = typeof incidentCategories[number];
export type IncidentReviewStatus = typeof incidentReviewStatuses[number];

export function incidentFilters(category: unknown, review: unknown) {
  return {
    category: incidentCategories.find(value => value === category),
    review: incidentReviewStatuses.find(value => value === review),
  };
}

export type IncidentCursor = { at: Date; id: string };

export function parseIncidentCursor(value: unknown): IncidentCursor | undefined {
  if (typeof value !== "string" || value.length > 115) return;
  const match = /^([0-9]{1,15}):([\w-]{1,99})$/.exec(value);
  if (!match) return;
  return { at: new Date(Number(match[1])), id: match[2] };
}
