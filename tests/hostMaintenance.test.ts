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
