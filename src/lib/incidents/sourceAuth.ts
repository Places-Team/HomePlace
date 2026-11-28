import { createHash, timingSafeEqual } from "node:crypto";

export function matchesMonitoringCredential(config: string | undefined, sourceId: string, authorization: string | null): boolean {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token || !config || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(sourceId)) return false;
  let entries: unknown;
  try { entries = JSON.parse(config); } catch { return false; }
  if (!entries || typeof entries !== "object" || Array.isArray(entries) || !Object.hasOwn(entries, sourceId)) return false;
  const digest = (entries as Record<string, unknown>)[sourceId];
  return typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest) &&
    timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(digest, "hex"));
}
