import assert from "node:assert/strict";
import test from "node:test";
import { readHostMaintenance } from "../src/lib/hostMaintenance";

const now = 1_800_000_000;
const running = { metric: { __name__: "node_uname_info", release: "6.8.0-40" }, value: 1 };
const update = {
  metric: { __name__: "homeplace_linux_maintenance_timestamp_seconds", installed_release: "6.8.0-41", reboot_required: "1" },
  value: now - 30,
};

test("reports a fresh reboot flag and installed kernel", () => {
  assert.deepEqual(readHostMaintenance([running, update], now), {
    runningRelease: "6.8.0-40", installedRelease: "6.8.0-41", rebootRequired: true,
  });
});

test("a stale, missing, or conflicting collector does not imply the host is up to date", () => {
  for (const data of [
    [running],
    [running, { ...update, value: now - 901 }],
    [running, update, { ...update, metric: { ...update.metric, reboot_required: "0" } }],
  ]) {
    assert.deepEqual(readHostMaintenance(data, now), { runningRelease: "6.8.0-40" });
  }
});

test("a fresh negative reboot flag is distinct from unknown", () => {
  const reading = readHostMaintenance([{ ...update, metric: { ...update.metric, reboot_required: "0" } }], now);
  assert.equal(reading.rebootRequired, false);
});

test("reports the cached update count only while the APT index and collector are fresh", () => {
  const sample = (name: string, value: number, job = "node") => ({
    metric: { __name__: name, instance: "debian:9100", job }, value,
  });
  const collector = { ...update, metric: { ...update.metric, instance: "debian:9100", job: "node" } };
  const checked = sample("homeplace_linux_apt_index_timestamp_seconds", now - 60_000);
  const count = sample("homeplace_linux_pending_package_upgrades", 94);
  assert.equal(readHostMaintenance([collector, checked, count], now).pendingUpgrades, 94);
  assert.equal(readHostMaintenance([collector, checked, { ...count, value: 0 }], now).pendingUpgrades, 0);
  for (const rows of [
    [collector, { ...checked, value: now - 86_401 }, count],
    [collector, checked, sample(count.metric.__name__, 94, "other")],
    [collector, count],
    [checked, count],
  ]) {
    assert.equal(readHostMaintenance(rows, now).pendingUpgrades, undefined);
  }
});
