import { z } from "zod";

const HOUR_MS = 3_600_000;
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const label = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._()-]+$/u);
const timestamp = z.string().datetime({ offset: true });
const hours = z.number().int().positive().max(8_760);
const failureDomain = z.enum(["same-host", "independent", "unknown"]);
const verification = z.enum(["passed", "failed", "unknown"]);
const sourceStatus = z.enum(["ok", "access-denied", "unavailable", "unknown", "not-configured"]);
const componentState = z.enum(["covered", "missing", "overdue", "unknown", "excluded"]);
const componentBase = { id: key, label };
const component = z.discriminatedUnion("method", [
  z.object({ ...componentBase, method: z.literal("archive"), filename: key }).strict(),
  z.object({ ...componentBase, method: z.literal("record"), recordedAt: timestamp.optional(), maxAgeHours: hours.optional() }).strict(),
  z.object({ ...componentBase, method: z.literal("excluded") }).strict(),
]);
const restoreTest = z.object({ at: timestamp, components: z.array(key).min(1).max(16) }).strict();
const taskFilter = z.object({ node: key, workerType: key, workerId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,199}$/) }).strict();
const job = z.object({
  id: key, label, store: key, namespace: z.string().max(200).refine(value => !value || value.split("/").every(part => key.safeParse(part).success)).default(""),
  type: z.enum(["vm", "ct", "host"]), backupId: key, maxAgeHours: hours, failureDomain,
  components: z.array(component).min(1).max(16), restoreTest: restoreTest.optional(), task: taskFilter.optional(), inventoryComplete: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  const ids = new Set(value.components.map(item => item.id));
  if (ids.size !== value.components.length || value.restoreTest?.components.some(id => !ids.has(id))) {
    ctx.addIssue({ code: "custom", message: "Invalid backup component references" });
  }
});
const jobs = z.array(job).max(20).refine(value => new Set(value.map(item => item.id)).size === value.length, "Duplicate job ID");

export type BackupExpectation = z.infer<typeof job>;
export type BackupSourceStatus = z.infer<typeof sourceStatus>;
export type BackupSnapshot = { at: string; files: string[] | null; verification: z.infer<typeof verification> };
export type BackupSnapshots = { status: "ok"; snapshots: BackupSnapshot[]; unreadableSnapshots?: boolean } | { status: Exclude<BackupSourceStatus, "ok"> };
const attempt = z.object({ at: timestamp, outcome: z.enum(["running", "passed", "warning", "failed", "unknown"]) }).strict();
export type BackupAttempt = z.infer<typeof attempt>;

export const backupReadingSchema = z.object({
  label, failureDomain, maxAgeHours: hours,
  snapshotSource: sourceStatus, attemptSource: sourceStatus,
  snapshotState: z.enum(["fresh", "overdue", "missing", "unknown"]), lastSnapshotAt: timestamp.nullable(),
  verification, unreadableSnapshots: z.boolean(), lastAttempt: attempt.nullable(), restoreTest: restoreTest.nullable(),
  components: z.array(z.object({ ...componentBase, state: componentState, evidenceAt: timestamp.nullable() }).strict()).max(16),
}).strict();
export type BackupReading = z.infer<typeof backupReadingSchema>;

export function parseBackupExpectations(value: string) {
  try { return jobs.safeParse(JSON.parse(value)); }
  catch { return jobs.safeParse(null); }
}

export function backupSetupStatus(sourceConfigured: boolean, config: string | undefined, resourceIds: readonly string[]) {
  if (!sourceConfigured) return "no-source";
  const parsed = parseBackupExpectations(config?.trim() || "[]");
  if (!parsed.success) return "invalid-expectations";
  if (!parsed.data.length) return "no-expectations";
  const observed = new Set(resourceIds);
  return parsed.data.some(job => !observed.has(`backup:${job.id}`)) ? "awaiting-readings" : null;
}

function age(at: string, now: Date) {
  const result = now.getTime() - Date.parse(at);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

export function assessBackup(
  expectation: BackupExpectation, source: BackupSnapshots, lastAttempt: BackupAttempt | null, now: Date,
  attemptSource: BackupSourceStatus = lastAttempt ? "ok" : "not-configured",
): BackupReading {
  const snapshots = source.status === "ok" ? source.snapshots : [];
  const latest = snapshots.filter(snapshot => age(snapshot.at, now) !== null)
    .reduce<BackupSnapshot | null>((current, item) => !current || Date.parse(item.at) > Date.parse(current.at) ? item : current, null);
  const maxAge = expectation.maxAgeHours * HOUR_MS;
  const unreadableSnapshots = source.status === "ok" && source.unreadableSnapshots === true;
  const snapshotState = latest ? (age(latest.at, now)! > maxAge ? "overdue" : "fresh")
    : source.status === "ok" && snapshots.length === 0 && !unreadableSnapshots ? "missing" : "unknown";
  const components = expectation.components.map((entry): BackupReading["components"][number] => {
    const { id, label: componentLabel } = entry;
    const base = { id, label: componentLabel, evidenceAt: null };
    if (entry.method === "excluded") return { ...base, state: "excluded" };
    if (entry.method === "record") {
      const elapsed = entry.recordedAt ? age(entry.recordedAt, now) : null;
      if (elapsed === null || !entry.recordedAt) return { ...base, state: "unknown" };
      return { ...base, evidenceAt: entry.recordedAt, state: elapsed > (entry.maxAgeHours ?? expectation.maxAgeHours) * HOUR_MS ? "overdue" : "covered" };
    }
    if (!latest) return { ...base, state: snapshotState === "missing" ? "missing" : "unknown" };
    if (!latest.files) return { ...base, state: "unknown" };
    if (!latest.files.includes(entry.filename)) return { ...base, state: "missing" };
    return { ...base, evidenceAt: latest.at, state: snapshotState === "overdue" ? "overdue" : "covered" };
  });
  return {
    label: expectation.label, failureDomain: expectation.failureDomain, maxAgeHours: expectation.maxAgeHours,
    snapshotSource: source.status, attemptSource, snapshotState, lastSnapshotAt: latest?.at ?? null,
    verification: latest?.verification ?? "unknown", unreadableSnapshots, lastAttempt: lastAttempt && age(lastAttempt.at, now) !== null ? lastAttempt : null,
    restoreTest: expectation.restoreTest && age(expectation.restoreTest.at, now) !== null ? expectation.restoreTest : null,
    components,
  };
}

export function backupAttemptFailedAfterSnapshot(reading: BackupReading): boolean {
  return reading.lastAttempt?.outcome === "failed" &&
    (!reading.lastSnapshotAt || Date.parse(reading.lastAttempt.at) > Date.parse(reading.lastSnapshotAt));
}

export function evaluateBackup(reading: BackupReading): "ok" | "problem" | "unknown" {
  if (reading.snapshotState === "missing" || reading.snapshotState === "overdue" || reading.verification === "failed" ||
      backupAttemptFailedAfterSnapshot(reading) || reading.components.some(item => item.state === "missing" || item.state === "overdue")) return "problem";
  if (reading.snapshotState === "unknown" || reading.unreadableSnapshots || reading.components.some(item => item.state === "unknown") ||
      (reading.attemptSource === "ok" && (!reading.lastAttempt || reading.lastAttempt.outcome === "unknown")) ||
      reading.attemptSource === "access-denied" || reading.attemptSource === "unavailable" || reading.attemptSource === "unknown") return "unknown";
  return "ok";
}
