import assert from "node:assert/strict";
import test from "node:test";
import { projectDiskLinkIncidents } from "../src/lib/incidents/observations";

test("retains recovered SATA loss after a passing SMART test", () => {
  const resourceId = "pve:vault-disk";
  const loss = { eventId: "a", resourceId, kind: "disk.link-lost", observedAt: "2026-11-26T18:10:00.000Z" } as const;
  const recovery = { eventId: "b", resourceId, kind: "disk.link-recovered", observedAt: "2026-11-26T18:10:01.000Z" } as const;
  const smart = { eventId: "c", resourceId, kind: "disk.smart", observedAt: "2026-11-26T18:11:00.000Z", verdict: "passed" } as const;
  const [incident] = projectDiskLinkIncidents([smart, recovery, loss]);
  assert.deepEqual(incident, {
    resourceId, openingEventId: "a", startedAt: loss.observedAt, lastObservedAt: recovery.observedAt,
    recoveredAt: recovery.observedAt, recoveryEventId: "b", occurrences: 1, impact: "unknown",
  });
  assert.equal(projectDiskLinkIncidents([loss, smart])[0].recoveredAt, null);
});

test("keeps independent disks and separate outages apart", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 10, 26, 18, 10, seconds)).toISOString();
  const loss = { eventId: "1", resourceId: "vault", kind: "disk.link-lost", observedAt: at(0) } as const;
  const recovery = { eventId: "2", resourceId: "vault", kind: "disk.link-recovered", observedAt: at(1) } as const;
  const incidents = projectDiskLinkIncidents([
    loss, recovery, { ...loss, eventId: "3", observedAt: at(20) },
    { ...recovery, eventId: "4", resourceId: "shares", observedAt: at(21) },
  ]);
  assert.equal(incidents.length, 2);
  assert.equal(incidents[0].recoveredAt, at(1));
  assert.equal(incidents[1].recoveredAt, null);
});
