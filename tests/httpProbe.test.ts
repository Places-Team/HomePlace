import assert from "node:assert/strict";
import test from "node:test";
import { classifyProbeError, probeHttp } from "../src/lib/httpProbe";

test("classifies transport errors from their codes without retaining exception text", () => {
  const errors = [
    ["ENOTFOUND", "dns"], ["EAI_AGAIN", "dns"], ["UND_ERR_CONNECT_TIMEOUT", "timeout"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
    ["ECONNREFUSED", "connection-refused"], ["ECONNRESET", "connection"],
  ] as const;
  for (const [code, result] of errors) {
    assert.equal(classifyProbeError(new TypeError("request failed", { cause: { code, message: "secret" } })), result);
  }
  assert.equal(classifyProbeError(new DOMException("secret", "TimeoutError")), "timeout");
  assert.equal(classifyProbeError(new Error("DNS failed secret")), "unknown");
});

test("preserves reachability for login and redirect responses and records gateway failures", async () => {
  for (const [status, kind, ok] of [[401, "http-auth", true], [302, "http-response", true], [502, "http-gateway", false], [500, "http-server", false]] as const) {
    const result = await probeHttp("https://fixture.test/private", async () => new Response(null, { status }));
    assert.equal(result.status, status);
    assert.equal(result.kind, kind);
    assert.equal(result.ok, ok);
  }
  const cloudflare = await probeHttp("https://fixture.test/private", async () => new Response(null, {
    status: 522, headers: { server: "cloudflare", "cf-ray": "fixture" },
  }));
  assert.equal(cloudflare.kind, "http-gateway");
  assert.equal(cloudflare.error, "HTTP 522");
});

test("transport detail is safe and probes cancel unused response bodies", async () => {
  const denied = await probeHttp("https://fixture.test/secret", async () => {
    throw new TypeError("Authorization Bearer secret", { cause: { code: "ECONNREFUSED" } });
  });
  assert.equal(denied.error, "Connection refused");
  assert.equal(JSON.stringify(denied).includes("secret"), false);
  let cancelled = false;
  await probeHttp("https://fixture.test/private", async (_url, options) => {
    assert.equal(options?.redirect, "manual");
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  });
  assert.equal(cancelled, true);
});
