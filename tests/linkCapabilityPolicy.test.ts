import { test } from "node:test";
import assert from "node:assert/strict";
import { activeApprovedCapabilities, canRelayClipboard, withinApprovedCapabilities } from "../src/lib/linkCapabilityPolicy";
import { createLinkInfo, parseLinkCapabilities } from "../src/lib/linkProtocol";

test("progressive receive is explicitly approved version one and backed by the server feature", () => {
  const capability = { name: "file.progressive.receive", version: 1, constraints: {} };
  assert.deepEqual(parseLinkCapabilities([capability]), [capability]);
  assert.equal(parseLinkCapabilities([{ ...capability, version: 2 }]), null);
  assert.equal(withinApprovedCapabilities("[]", [capability]), false);
  assert.equal(activeApprovedCapabilities(JSON.stringify([capability]), JSON.stringify([capability])).has(capability.name), true);
  assert.equal(createLinkInfo({ serverId: "test", serverName: "test", maxFileBytes: 1 }).features.progressiveFiles, true);
});

const approved = JSON.stringify([
  { name: "notification.receive", version: 1, constraints: {} },
  { name: "clipboard.send", version: 1, constraints: { mode: "foreground" } },
]);

test("heartbeat may temporarily report a subset and later restore it", () => {
  assert.equal(withinApprovedCapabilities(approved, []), true);
  assert.equal(withinApprovedCapabilities(approved, [
    { name: "clipboard.send", version: 1, constraints: { mode: "foreground" } },
  ]), true);
  assert.equal(withinApprovedCapabilities(approved, JSON.parse(approved)), true);
});

test("heartbeat cannot add or strengthen a capability beyond pairing approval", () => {
  assert.equal(withinApprovedCapabilities(approved, [
    { name: "file.receive", version: 1, constraints: {} },
  ]), false);
  assert.equal(withinApprovedCapabilities(approved, [
    { name: "clipboard.send", version: 2, constraints: { mode: "foreground" } },
  ]), false);
  assert.equal(withinApprovedCapabilities(approved, [
    { name: "clipboard.send", version: 1, constraints: {} },
  ]), false);
  assert.equal(withinApprovedCapabilities("not json", []), false);
});

test("clipboard relay requires both capability and approved permission", () => {
  const sending = JSON.stringify([{ name: "clipboard.send", version: 1, constraints: {} }]);
  assert.equal(canRelayClipboard(sending, "[]"), false);
  assert.equal(canRelayClipboard(sending, JSON.stringify(["clipboard.relay"])), true);
  assert.equal(canRelayClipboard("[]", JSON.stringify(["clipboard.relay"])), false);
  assert.equal(canRelayClipboard(sending, "invalid"), false);
});

test("legacy or expanded live capabilities never authorize a target action", () => {
  const live = JSON.stringify([{ name: "system.lock", version: 1, constraints: {} }]);
  assert.equal(activeApprovedCapabilities(live, null).has("system.lock"), false);
  assert.equal(activeApprovedCapabilities(live, approved).has("system.lock"), false);
  assert.equal(activeApprovedCapabilities(approved, approved).has("clipboard.send"), true);
});
