import assert from "node:assert/strict";
import test from "node:test";
import { assessBackup, backupSetupStatus, evaluateBackup, parseBackupExpectations, type BackupExpectation } from "../src/lib/incidents/backupPolicy";
import { pbsLastAttempt, pbsSnapshotEvidence } from "../src/lib/incidents/pbsEvidence";

const now = new Date("2026-11-28T10:00:00Z");
const recorded = "2026-11-28T06:00:00.000Z";
const backup: BackupExpectation = {
  id: "vm100", label: "DockerHub VM", store: "backups", type: "vm", backupId: "100", namespace: "", maxAgeHours: 25,
  failureDomain: "same-host", components: [
    { id: "system", label: "System disk", method: "archive", filename: "drive-scsi0.img.fidx" },
    { id: "vault", label: "Vault", method: "archive", filename: "drive-scsi1.img.fidx" },
    { id: "sql", label: "Nextcloud PostgreSQL", method: "record" },
    { id: "media", label: "Replaceable media", method: "excluded" },
  ],
};

test("backup setup distinguishes missing source, invalid expectations and samples still pending", () => {
  const config = JSON.stringify([backup]);
  assert.equal(backupSetupStatus(false, config, []), "no-source");
  assert.equal(backupSetupStatus(true, "invalid", []), "invalid-expectations");
  assert.equal(backupSetupStatus(true, "[]", []), "no-expectations");
  assert.equal(backupSetupStatus(true, config, ["backup:unrelated"]), "awaiting-readings");
  assert.equal(backupSetupStatus(true, config, ["backup:vm100"]), null);
  assert.equal(backupSetupStatus(true, JSON.stringify([backup, { ...backup, id: "vm101" }]), ["backup:vm100"]), "awaiting-readings");
});

test("reports uncovered disks and missing database evidence alongside a fresh VM snapshot", () => {
  const reading = assessBackup(backup, {
    status: "ok", snapshots: [{ at: recorded, files: ["drive-scsi0.img.fidx"], verification: "passed" }],
  }, null, now);
  assert.equal(reading.snapshotState, "fresh");
  assert.equal(reading.failureDomain, "same-host");
  assert.deepEqual(reading.components.map(item => item.state), ["covered", "missing", "unknown", "excluded"]);
  assert.equal(evaluateBackup(reading), "problem");
});

test("keeps the last attempt, verification and restore evidence independent", () => {
  const attempt = { at: "2026-11-28T09:00:00.000Z", outcome: "failed" } as const;
  const reading = assessBackup({ ...backup, restoreTest: { at: recorded, components: ["system"] } }, {
    status: "ok", snapshots: [{ at: recorded, files: null, verification: "failed" }],
  }, attempt, now);
  assert.equal(reading.lastSnapshotAt, recorded);
  assert.equal(reading.verification, "failed");
  assert.deepEqual(reading.lastAttempt, attempt);
  assert.deepEqual(reading.restoreTest, { at: recorded, components: ["system"] });
});

test("distinguishes an overdue backup, a successful empty reading and unavailable metadata", () => {
  const old = { at: "2026-11-23T10:00:00.000Z", files: null, verification: "unknown" } as const;
  assert.equal(assessBackup(backup, { status: "ok", snapshots: [old] }, null, now).snapshotState, "overdue");
  assert.equal(assessBackup(backup, { status: "ok", snapshots: [] }, null, now).snapshotState, "missing");
  const noData = assessBackup(backup, { status: "access-denied" }, null, now);
  assert.equal(noData.snapshotState, "unknown");
  assert.equal(evaluateBackup(noData), "unknown");
});

test("rejects invalid backup scopes and restore entries for unlisted components", () => {
  assert.equal(parseBackupExpectations(JSON.stringify([{ ...backup, namespace: "../vault" }])).success, false);
  assert.equal(parseBackupExpectations(JSON.stringify([{ ...backup, restoreTest: { at: recorded, components: ["unknown"] } }])).success, false);
  assert.equal(parseBackupExpectations(JSON.stringify([backup])).success, true);
});

test("unreadable PBS manifests do not establish a successful backup", () => {
  const snapshot = { "backup-type": "vm", "backup-id": "100", "backup-time": Date.parse(recorded) / 1000,
    files: [{ filename: "drive-scsi0.img.fidx" }] };
  const evidence = pbsSnapshotEvidence({ data: [snapshot] }, backup);
  const reading = assessBackup(backup, evidence, null, now);
  assert.equal(reading.snapshotState, "unknown");
  assert.equal(reading.unreadableSnapshots, true);
  assert.equal(reading.components[0].state, "unknown");
});

test("PBS task evidence uses the exact worker and keeps raw task errors out of the journal", () => {
  const filter = { node: "localhost", workerType: "backup", workerId: "backups:vm/100" };
  const result = pbsLastAttempt({ data: [
    { worker_type: "backup", worker_id: "backups:vm/101", starttime: 1795860000, status: "OK" },
    { worker_type: "backup", worker_id: "backups:vm/100", starttime: 1795856400, status: "task error containing private detail" },
  ] }, filter);
  assert.equal(result.attempt?.outcome, "failed");
  assert.equal(JSON.stringify(result).includes("private detail"), false);
});
