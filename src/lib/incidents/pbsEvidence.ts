import type { BackupAttempt, BackupExpectation, BackupSnapshots } from "./backupPolicy";

function row(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function epoch(value: unknown): string | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 253_402_300_799
    ? new Date(value * 1000).toISOString() : null;
}

export function pbsSnapshotEvidence(input: unknown, job: Pick<BackupExpectation, "type" | "backupId">): BackupSnapshots {
  const data = row(input)?.data;
  if (!Array.isArray(data)) return { status: "unknown" };
  const snapshots: Extract<BackupSnapshots, { status: "ok" }>["snapshots"] = [];
  let lastUnreadable = -Infinity;
  let lastReadable = -Infinity;
  for (const value of data) {
    const candidate = row(value);
    if (!candidate || candidate["backup-type"] !== job.type || candidate["backup-id"] !== job.backupId) {
      lastUnreadable = Infinity;
      continue;
    }
    const at = epoch(candidate["backup-time"]);
    const entries = candidate.files;
    // PBS omits aggregate size when it cannot read the archive manifest.
    if (!at || typeof candidate.size !== "number" || !Number.isFinite(candidate.size) || candidate.size < 0 || !Array.isArray(entries)) {
      lastUnreadable = Math.max(lastUnreadable, at ? Date.parse(at) : Infinity);
      continue;
    }
    const filenames = entries.map(entry => row(entry)?.filename);
    if (!filenames.every((name): name is string => typeof name === "string" && name.length > 0)) {
      lastUnreadable = Math.max(lastUnreadable, Date.parse(at));
      continue;
    }
    const verify = row(candidate.verification)?.state;
    snapshots.push({ at, files: filenames, verification: verify === "ok" ? "passed" : verify === "failed" ? "failed" : "unknown" });
    lastReadable = Math.max(lastReadable, Date.parse(at));
  }
  return { status: "ok", snapshots, unreadableSnapshots: lastUnreadable !== -Infinity && lastUnreadable >= lastReadable };
}

export function pbsLastAttempt(input: unknown, filter: NonNullable<BackupExpectation["task"]>): { status: "ok" | "unknown"; attempt: BackupAttempt | null } {
  const data = row(input)?.data;
  if (!Array.isArray(data)) return { status: "unknown", attempt: null };
  let latest: BackupAttempt | null = null;
  for (const value of data) {
    const task = row(value);
    if (!task || (task.worker_type ?? task["worker-type"]) !== filter.workerType ||
        (task.worker_id ?? task["worker-id"]) !== filter.workerId) continue;
    const at = epoch(task.starttime);
    if (!at) return { status: "unknown", attempt: null };
    if (latest && Date.parse(latest.at) >= Date.parse(at)) continue;
    const state = typeof task.status === "string" ? task.status : "";
    const outcome = state === "OK" ? "passed" : state.startsWith("WARNINGS:") ? "warning" : state ? "failed"
      : task.endtime == null ? "running" : "unknown";
    latest = { at, outcome };
  }
  return { status: "ok", attempt: latest };
}
