import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { matchesMonitoringCredential } from "../src/lib/incidents/sourceAuth";
import { sourceBatchSchema } from "../src/lib/incidents/observations";

test("monitoring credentials are bound to the configured source", () => {
  const token = "a".repeat(43);
  const config = JSON.stringify({ pve: createHash("sha256").update(token).digest("hex") });
  assert.equal(matchesMonitoringCredential(config, "pve", `Bearer ${token}`), true);
  assert.equal(matchesMonitoringCredential(config, "dockerhub", `Bearer ${token}`), false);
  assert.equal(matchesMonitoringCredential(config, "pve", `Bearer ${"b".repeat(43)}`), false);
  assert.equal(matchesMonitoringCredential(config, "pve", null), false);
});

test("observations reject arbitrary log text and record retention gaps", () => {
  const batch = { previousCheckpoint: "old", checkpoint: "new", replay: true, observations: [] };
  assert.equal(sourceBatchSchema.safeParse({ ...batch, gap: "cursor-expired" }).success, true);
  assert.equal(sourceBatchSchema.safeParse({ ...batch, observations: [{
    eventId: "first", resourceId: "disk:vault", kind: "disk.link-lost",
    observedAt: "2026-11-26T18:10:00Z", message: "raw journal line",
  }] }).success, false);
});
