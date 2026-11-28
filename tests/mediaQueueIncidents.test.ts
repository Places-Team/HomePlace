import assert from "node:assert/strict";
import test from "node:test";
import { classifyMediaQueueItem, mediaQueueEvidence, mediaQueueResource } from "../src/lib/incidents/mediaQueuePolicy";

test("only explicit queue problems open media incidents", () => {
  assert.equal(classifyMediaQueueItem({ status: "completed", trackedDownloadState: "importPending", trackedDownloadStatus: "ok" }), "waiting-import");
  assert.equal(classifyMediaQueueItem({ status: "paused", trackedDownloadState: "downloading", trackedDownloadStatus: "ok" }), "unknown");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "importBlocked", trackedDownloadStatus: "warning" }), "import-blocked");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "importPending", trackedDownloadStatus: "warning" }), "import-blocked");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "downloading", status: "failed" }), "download-failed");
});

test("only recognized active or imported states can confirm recovery", () => {
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "ignored" }), "unknown");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "imported" }), "imported");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "downloading", status: "downloading" }), "downloading");
  assert.equal(classifyMediaQueueItem({ trackedDownloadState: "importing", status: "completed" }), "importing");
});

test("queue identity is scoped to its instance and the download without storing upstream IDs", () => {
  const url = "https://private.test/sonarr";
  const row = { id: 12, downloadId: "private-download-id" };
  assert.equal(mediaQueueResource("sonarr", url, row), mediaQueueResource("sonarr", url, { ...row, status: "failed" }));
  assert.notEqual(mediaQueueResource("sonarr", url, row), mediaQueueResource("sonarr", url, { ...row, downloadId: "replacement" }));
  assert.notEqual(mediaQueueResource("sonarr", url, row), mediaQueueResource("sonarr", url + "2", row));
  assert.equal(mediaQueueResource("sonarr", url, {}), null);
  assert.doesNotMatch(mediaQueueResource("sonarr", url, row)!, /private/);
});

test("known import diagnostics are retained as categories without paths", () => {
  const observed = mediaQueueEvidence("sonarr", "Sonarr", {
    id: 12, series: { title: "Fixture series" }, trackedDownloadState: "importBlocked",
    statusMessages: [{ messages: ["Import failed, path does not exist or is not accessible by Sonarr: /private/data"] }],
  });
  assert.equal(observed.reason, "path-unavailable");
  assert.doesNotMatch(JSON.stringify(observed), /private\/data/);
});
