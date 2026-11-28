export function validIncidentId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9]{12,64}$/.test(id);
}

export function incidentReviewPath(id: unknown): string | undefined {
  return validIncidentId(id) ? `/monitoring/incidents/${id}#incident-review` : undefined;
}
