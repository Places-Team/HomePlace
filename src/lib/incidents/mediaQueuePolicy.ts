import { createHash } from "node:crypto";
import { z } from "zod";

export const MEDIA_QUEUE_STATES = [
  "download-failed", "import-blocked", "downloading", "waiting-import", "importing", "imported", "unknown",
] as const;
export type MediaQueueState = typeof MEDIA_QUEUE_STATES[number];
type Row = Record<string, unknown>;

const label = z.string().min(1).max(140).regex(/^[\p{L}\p{N} ._()'’!,+&-]+$/u);
const evidenceSchema = z.object({
  label, instance: label, service: z.enum(["sonarr", "radarr"]), state: z.enum(MEDIA_QUEUE_STATES),
  reason: z.enum(["path-unavailable", "permission-denied", "no-importable-files"]).optional(),
}).strict();
export type MediaQueueEvidence = z.infer<typeof evidenceSchema>;

function lower(value: unknown) {
  return typeof value === "string" ? value.toLowerCase() : "";
}

export function classifyMediaQueueItem(item: Row): MediaQueueState {
  const tracked = lower(item.trackedDownloadState);
  const health = lower(item.trackedDownloadStatus);
  const status = lower(item.status);
  if (tracked === "ignored") return "unknown";
  if (tracked === "failed" || tracked === "failedpending" || status === "failed" || status === "deleted") return "download-failed";
  const importing = ["importpending", "importblocked", "importing"].includes(tracked);
  const warning = ["warning", "error"].includes(health) || ["warning", "error"].includes(status) ||
    (typeof item.errorMessage === "string" && item.errorMessage.trim().length > 0);
  if (tracked === "importblocked" || (importing && warning)) return "import-blocked";
  if (health === "error" || status === "error") return "download-failed";
  if (warning) return "unknown";
  if (tracked === "imported") return "imported";
  if (tracked === "importing") return "importing";
  if (tracked === "importpending") return "waiting-import";
  if (tracked === "downloading" && status === "downloading") return "downloading";
  return "unknown";
}

export function mediaQueueResource(service: MediaQueueEvidence["service"], endpoint: string, item: Row) {
  const id = item.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  const downloadId = typeof item.downloadId === "string" && item.downloadId.length <= 256 ? item.downloadId : "";
  return `media:${createHash("sha256").update(JSON.stringify([service, endpoint, id, downloadId])).digest("hex").slice(0, 32)}`;
}

export function mediaQueueEvidence(service: MediaQueueEvidence["service"], instance: string, item: Row): MediaQueueEvidence {
  // Only catalog titles go to the journal. Queue release names and error messages may contain private URLs.
  const catalog = item[service === "sonarr" ? "series" : "movie"];
  const title = catalog && typeof catalog === "object" ? (catalog as Row).title : null;
  const safeTitle = label.safeParse(title);
  const safeInstance = label.safeParse(instance);
  const state = classifyMediaQueueItem(item);
  return {
    service, instance: safeInstance.success ? safeInstance.data : service === "sonarr" ? "Sonarr" : "Radarr",
    label: safeTitle.success ? safeTitle.data : `Download ${item.id}`, state,
    ...(state === "import-blocked" ? { reason: importReason(item) } : {}),
  };
}

function importReason(item: Row): MediaQueueEvidence["reason"] {
  const entries = Array.isArray(item.statusMessages) ? item.statusMessages.slice(0, 20) : [];
  const messages = [item.errorMessage, ...entries.flatMap(entry => {
    const list = entry && typeof entry === "object" ? (entry as Row).messages : null;
    return Array.isArray(list) ? list.slice(0, 10) : [];
  })];
  for (const value of messages) {
    if (typeof value !== "string") continue;
    const message = value.slice(0, 500);
    if (/path does not exist or is not accessible|remote path mapping/i.test(message)) return "path-unavailable";
    if (/permission denied|access to the path .+ is denied/i.test(message)) return "permission-denied";
    if (/no files found are eligible for import|no video files were found/i.test(message)) return "no-importable-files";
  }
}

export function decodeMediaQueueEvidence(facts: string) {
  try {
    const result = evidenceSchema.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
