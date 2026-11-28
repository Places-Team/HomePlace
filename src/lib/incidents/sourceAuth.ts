import { createHash, timingSafeEqual } from "node:crypto";

function configuredDigests(config: string | undefined) {
  const digests = new Map<string, string>();
  if (!config) return digests;
  let entries: unknown;
  try { entries = JSON.parse(config); } catch { return digests; }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return digests;
  for (const [id, digest] of Object.entries(entries)) {
    if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)) {
      digests.set(id, digest);
    }
  }
  return digests;
}

export function monitoringSourceIds(config: string | undefined): string[] {
  return Array.from(configuredDigests(config).keys()).sort();
}

export function matchesMonitoringCredential(config: string | undefined, sourceId: string, authorization: string | null): boolean {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) return false;
  const digest = configuredDigests(config).get(sourceId);
  return !!digest && timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(digest, "hex"));
}
