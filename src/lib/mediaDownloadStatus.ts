type Peers = { seeders?: number; leechers?: number };

export function releasePeerCount(release: Peers): number | undefined {
  if (release.seeders === undefined && release.leechers === undefined) return;
  return (release.seeders ?? 0) + (release.leechers ?? 0);
}

export function compareReleasePeers(a: Peers, b: Peers) {
  return (releasePeerCount(b) ?? -1) - (releasePeerCount(a) ?? -1) || (b.seeders ?? -1) - (a.seeders ?? -1);
}

export function qbitAcceptedAdd(status: number, body: string) {
  const result = body.trim().toLowerCase();
  // The Web API can return a successful HTTP status with "Fails." in the body.
  return status >= 200 && status < 300 && (result === "ok." || result === "ok" || result === "");
}
