import assert from "node:assert/strict";
import test from "node:test";
import { arrQueueProblem, readMediaServiceHealth, readProwlarrIndexerPauses } from "../src/lib/mediaServiceHealth";

const prowlarr = {
  service: "prowlarr" as const,
  server: "Prowlarr",
  id: "default",
  url: "http://prowlarr:9696",
  apiKey: "fixture-key",
};

test("reads Prowlarr health with its own API version and keeps credentials out of issues", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "http://prowlarr:9696/api/v1/health");
    assert.equal(new Headers(options.headers).get("X-Api-Key"), "fixture-key");
    assert.equal(options.redirect, "error");
    return Response.json([
      null,
      { source: "ProxyCheck", type: "error", message: "Failed to test http://user:password@proxy:8191/check?token=other-secret using fixture-key" },
    ]);
  });

  const [issue] = await readMediaServiceHealth(prowlarr);
  assert.equal(issue.service, "prowlarr");
  assert.equal(issue.source, "ProxyCheck");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /http:\/\/proxy:8191/);
  assert.doesNotMatch(issue.message, /fixture-key|password|other-secret/);
});

test("keeps Sonarr on v3 and reports an authentication error", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "http://sonarr:8989/api/v3/health");
    return new Response(null, { status: 401 });
  });
  const [issue] = await readMediaServiceHealth({ ...prowlarr, service: "sonarr", server: "Sonarr", url: "http://sonarr:8989" });
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /401/);
});

test("distinguishes a valid empty health response from a malformed one", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.deepEqual(await readMediaServiceHealth(prowlarr), []);
  fetchMock.mock.mockImplementation(async () => Response.json({}));
  const [issue] = await readMediaServiceHealth(prowlarr);
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /invalid health response/);
});

test("shows only active Prowlarr cooldowns with the indexer name and end time", async (t) => {
  const now = Date.parse("2026-11-29T10:00:00Z");
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("X-Api-Key"), "fixture-key");
    assert.equal(options.redirect, "error");
    if (url.endsWith("/indexerstatus")) return Response.json([
      { indexerId: 10, disabledTill: "2026-11-29T10:15:00Z" },
      { indexerId: 11, disabledTill: "2026-11-29T09:59:00Z" },
      { indexerId: 12, disabledTill: "invalid" },
      { indexerId: 13, disabledTill: null },
    ]);
    assert.match(url, /\/api\/v1\/indexer$/);
    return Response.json([{ id: 10, name: "Example indexer", fields: [{ value: "private-token" }] }]);
  });

  const issues = await readProwlarrIndexerPauses(prowlarr, now);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].indexerPause, {
    name: "Example indexer",
    until: "2026-11-29T10:15:00.000Z",
  });
  assert.doesNotMatch(JSON.stringify(issues), /private-token|fixture-key/);
});

test("skips the indexer catalog when there are no cooldowns", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.deepEqual(await readProwlarrIndexerPauses(prowlarr), []);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("retains the actionable Arr queue message without exposing credentials", () => {
  assert.deepEqual(arrQueueProblem({
    trackedDownloadStatus: "warning",
    statusMessages: [{ messages: ["", "Cannot import from http://host/download?apikey=sensitive"] }],
  }, "fixture-key"), { severity: "warning", message: "Cannot import from http://host" });
  assert.deepEqual(arrQueueProblem({ status: "failed" }, "fixture-key"), { severity: "error", message: undefined });
  assert.equal(arrQueueProblem({ status: "completed", trackedDownloadStatus: "ok" }, "fixture-key"), undefined);
});
