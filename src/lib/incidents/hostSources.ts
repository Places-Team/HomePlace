import { z } from "zod";

const mountPath = z.string().max(160).regex(/^\/(?:[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*)?$/)
  .refine(path => !path.split("/").some(part => part === "." || part === ".."));
const counters = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const dependencies = z.array(z.string().min(1).max(64).regex(/^[\p{L}\p{N} ._-]+$/u)).max(12);

export const filesystemReadingSchema = z.object({
  path: mountPath,
  mountState: z.enum(["matched", "missing", "mismatch", "unknown"]),
  backingMount: mountPath.nullable(),
  totalBytes: counters,
  availableBytes: counters,
  totalInodes: counters,
  availableInodes: counters,
  warnAvailableBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  warnUsedPercent: z.number().int().min(1).max(100),
  dependents: dependencies,
  startupDependents: dependencies,
}).strict().superRefine((reading, ctx) => {
  const { path, mountState, backingMount, totalBytes, availableBytes, totalInodes, availableInodes } = reading;
  if ((mountState === "matched" || mountState === "mismatch") && backingMount !== path) {
    ctx.addIssue({ code: "custom", path: ["backingMount"], message: "Expected an exact mount" });
  }
  if (mountState === "missing" && backingMount === path) {
    ctx.addIssue({ code: "custom", path: ["backingMount"], message: "Expected a different backing mount" });
  }
  if (mountState !== "matched" && [totalBytes, availableBytes, totalInodes, availableInodes].some(value => value !== null)) {
    ctx.addIssue({ code: "custom", path: ["mountState"], message: "Capacity requires a verified mount" });
  }
  if ((availableBytes !== null && (totalBytes === null || availableBytes > totalBytes)) ||
      (availableInodes !== null && (totalInodes === null || availableInodes > totalInodes))) {
    ctx.addIssue({ code: "custom", path: ["availableBytes"], message: "Available capacity exceeds total capacity" });
  }
});

export type FilesystemReading = z.infer<typeof filesystemReadingSchema>;
export const INODE_WARN_USED_PERCENT = 95;

export function evaluateFilesystem(reading: FilesystemReading) {
  const { totalBytes, availableBytes, totalInodes, availableInodes } = reading;
  const usedPercent = totalBytes && availableBytes !== null ? 100 * (1 - availableBytes / totalBytes) : null;
  const inodeUsedPercent = totalInodes && availableInodes !== null ? 100 * (1 - availableInodes / totalInodes) : null;
  const lowBytes = usedPercent !== null && availableBytes !== null &&
    availableBytes <= reading.warnAvailableBytes && usedPercent >= reading.warnUsedPercent;
  const lowInodes = inodeUsedPercent !== null && inodeUsedPercent >= INODE_WARN_USED_PERCENT;
  const capacity = reading.mountState !== "matched" ? "unknown" : lowBytes || lowInodes ? "low"
    : usedPercent === null || (totalInodes !== 0 && inodeUsedPercent === null) ? "unknown" : "ok";
  return { capacity, usedPercent, inodeUsedPercent, lowBytes, lowInodes } as const;
}
