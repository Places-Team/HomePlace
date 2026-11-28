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
