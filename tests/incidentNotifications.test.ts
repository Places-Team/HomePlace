import assert from "node:assert/strict";
import test from "node:test";
import { incidentDeliveryDecision, maintenanceWindow, nextDeliveryAttempt } from "../src/lib/incidents/notificationPolicy";

const now = new Date("2026-11-29T18:00:00Z");
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const incident = { sourceId: "lab", resourceId: "disk:vault", mutedUntil: null, recoveredAt: null };

test("maintenance applies to the observed time and optional matching scope", () => {
  const config = JSON.stringify([{ from: at(-30).toISOString(), until: at(-10).toISOString(), sourceId: "lab", resourceId: "disk:vault" }]);
  assert.ok(maintenanceWindow(config, incident, at(-20)));
  assert.equal(maintenanceWindow(config, incident, now), null);
  assert.equal(maintenanceWindow(config, { ...incident, resourceId: "disk:other" }, at(-20)), null);
  assert.equal(incidentDeliveryDecision({ kind: "opened", observedAt: at(-20), incident }, now, config), "suppressed");
});

test("muting suppresses the notification and recovery supersedes an undelivered opening", () => {
  assert.equal(incidentDeliveryDecision({ kind: "worsened", observedAt: at(-1), incident: { ...incident, mutedUntil: at(15) } }, now), "suppressed");
  const recovered = { ...incident, recoveredAt: at(-1) };
  assert.equal(incidentDeliveryDecision({ kind: "opened", observedAt: at(-3), incident: recovered }, now), "suppressed");
  assert.equal(incidentDeliveryDecision({ kind: "recovered", observedAt: at(-1), incident: recovered }, now), "deliver");
});

test("old transitions expire and quiet hours defer without spending a retry", () => {
  assert.equal(incidentDeliveryDecision({ kind: "opened", observedAt: at(-1500), incident }, now), "expired");
  assert.deepEqual(nextDeliveryAttempt(now, 1, true), { attempts: 1, retryAt: at(5) });
  assert.equal(nextDeliveryAttempt(now, 3, false), null);
});
