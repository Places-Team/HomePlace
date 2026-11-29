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

export function queuedTorrentHash(rows: unknown, tag: string): string | undefined {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (typeof row?.hash !== "string" || !/^[a-f0-9]{40,64}$/i.test(row.hash) ||
        typeof row.tags !== "string" || !row.tags.split(",").some((value: string) => value.trim() === tag)) continue;
    return row.hash;
  }
}
