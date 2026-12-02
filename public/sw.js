/*
 * Service worker — deliberately almost empty.
 *
 * Its job is to make the panel installable on a phone, not to cache it. A
 * dashboard exists to show the *current* state of a server, and a service
 * worker serving yesterday's page from cache would be showing a confident lie:
 * green dots for services that went down an hour ago.
 *
 * So: static assets are cached (they are content-hashed and safe), and
 * everything else goes to the network every time. When the network is gone,
 * the browser's own offline page is the honest answer.
 */

const STATIC_CACHE = "homeplace-static-v2";

self.addEventListener("install", (event) => {
  // Take over immediately instead of waiting for every tab to close — this is
  // one person's panel, not a site with a hundred open sessions.
  self.skipWaiting();
  event.waitUntil(caches.open(STATIC_CACHE));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/*
 * Push notifications.
 *
 * The payload is written by the server (see lib/push.ts). Clicking focuses an
 * already-open panel rather than opening a second copy of it — on a phone,
 * ending up with four HomePlace windows is its own small annoyance.
 */
self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "HomePlace", body: event.data.text() };
  }

  const target = notificationDestination(payload.url);
  const actions = incidentId(target) && typeof payload.reviewLabel === "string" && payload.reviewLabel
    ? [{ action: "mark-seen", title: payload.reviewLabel }]
    : [];
  event.waitUntil(
    self.registration.showNotification(payload.title || "HomePlace", {
      body: payload.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      // A tag replaces an earlier notification with the same one: a service
      // flapping should not stack up ten identical lines.
      tag: payload.tag || "homeplace",
      requireInteraction: payload.urgent === true,
      actions,
      data: { url: target.pathname + target.search + target.hash },
    })
  );
});

function notificationDestination(value) {
  const home = new URL("/", self.location.origin);
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return home;
  try {
    const target = new URL(value, home);
    return target.origin === home.origin ? target : home;
  } catch {
    return home;
  }
}

function incidentId(target) {
  return /^\/monitoring\/incidents\/([a-z0-9]{12,64})$/.exec(target.pathname)?.[1];
}

async function openNotificationDestination(target) {
  const incident = incidentId(target);
  const entry = incident ? new URL(`/login?incident=${incident}`, target).href : target.href;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const exact = windows.find(client => client.url === target.href || client.url === entry);
  if (exact) {
    try {
      return await exact.focus();
    } catch { /* The window may have closed. */ }
  }

  for (const client of windows) {
    if (client === exact) continue;
    try {
      const navigated = await client.navigate(entry);
      if (navigated) return await navigated.focus();
    } catch { /* Try the next window, then open a new one. */ }
  }
  return self.clients.openWindow(entry);
}

async function handleNotificationClick(target, action) {
  const incident = incidentId(target);
  if (action === "mark-seen" && incident) {
    try {
      const endpoint = new URL(`/api/monitoring/incidents/${incident}/seen`, target);
      const response = await fetch(endpoint.href, { method: "POST", credentials: "same-origin", redirect: "error" });
      if (response.status === 204) return;
    } catch { /* Let the user review the incident in HomePlace. */ }
  }
  return openNotificationDestination(target);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(handleNotificationClick(notificationDestination(event.notification.data?.url), event.action));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Build output is content-hashed; icon cache changes with STATIC_CACHE.
  const cacheable = url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icon-");
  if (!cacheable) return;

  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((response) => {
          const copy = response.clone();
          caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
    )
  );
});
