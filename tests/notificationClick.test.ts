import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://homeplace.example";
const incident = "clxincident000001";
const incidentPath = `/monitoring/incidents/${incident}`;
const signIn = `${origin}/login?incident=${incident}`;

type WindowClient = {
  url: string;
  navigate: (url: string) => Promise<WindowClient | null>;
  focus: () => Promise<unknown>;
};

async function click(notificationUrl: string, windows: WindowClient[], action = "", request?: typeof fetch) {
  const calls: string[] = [];
  let listener: ((event: unknown) => void) | undefined;
  runInNewContext(worker, {
    URL,
    fetch: request,
    self: {
      location: { origin },
      addEventListener(name: string, callback: (event: unknown) => void) {
        if (name === "notificationclick") listener = callback;
      },
      clients: {
        matchAll: async () => windows,
        openWindow: async (url: string) => { calls.push(url); },
      },
    },
  });
  assert.ok(listener);
  let lifetime: Promise<unknown> | undefined;
  listener({
    action,
    notification: { data: { url: notificationUrl }, close() {} },
    waitUntil(task: Promise<unknown>) { lifetime = task; },
  });
  assert.ok(lifetime);
  await lifetime;
  return calls;
}

test("notification clicks await incident navigation before focusing the resulting window", async () => {
  const steps: string[] = [];
  const existing: WindowClient = {
    url: `${origin}/monitoring`,
    async navigate(url) {
      steps.push("navigate");
      await Promise.resolve();
      steps.push("navigated");
      return { ...existing, url, async focus() { steps.push("focus result"); } };
    },
    async focus() { steps.push("focus old window"); },
  };
  assert.deepEqual(await click(incidentPath, [existing]), []);
  assert.deepEqual(steps, ["navigate", "navigated", "focus result"]);
});

test("notification clicks preserve the incident through login when opening a new window", async () => {
  assert.deepEqual(await click(incidentPath, []), [signIn]);
});

test("a stale window cannot prevent a notification from opening its destination", async () => {
  const stale: WindowClient = {
    url: `${origin}/monitoring`,
    async navigate() { throw new Error("Window closed"); },
    async focus() { assert.fail("Cannot focus a closed window"); },
  };
  assert.deepEqual(await click(incidentPath, [stale]), [signIn]);
});

test("notification clicks reuse an exact destination and leave other HomePlace windows untouched", async () => {
  let focused = false;
  const exact: WindowClient = {
    url: `${origin}/media?tab=requests`,
    async navigate() { assert.fail("Already at destination"); },
    async focus() { focused = true; },
  };
  const other: WindowClient = {
    ...exact, url: `${origin}/media`,
    async focus() { assert.fail("Another window is already showing the destination"); },
  };
  assert.deepEqual(await click("/media?tab=requests", [other, exact]), []);
  assert.equal(focused, true);
});

test("notification clicks accept only local paths", async () => {
  for (const url of ["https://evil.example/", "//evil.example/", "/\\evil.example/", "/\\[invalid"]) {
    assert.deepEqual(await click(url, []), [`${origin}/`]);
  }
});

test("mark as seen sends one authenticated POST without opening a window", async () => {
  const calls: unknown[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push([url, options?.method, options?.credentials]);
    return new Response(null, { status: 204 });
  };
  assert.deepEqual(await click(incidentPath, [], "mark-seen", request), []);
  assert.deepEqual(calls, [[`${origin}/api/monitoring/incidents/${incident}/seen`, "POST", "same-origin"]]);
});

test("mark as seen opens the incident when the session has expired", async () => {
  const request: typeof fetch = async () => new Response(null, { status: 401 });
  assert.deepEqual(await click(incidentPath, [], "mark-seen", request), [signIn]);
});
