import assert from "node:assert/strict";
import test from "node:test";
import { readMediaServiceHealth } from "../src/lib/mediaServiceHealth";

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
