type Peers = { seeders?: number; leechers?: number };

export function releasePeerCount(release: Peers): number | undefined {
  if (release.seeders === undefined && release.leechers === undefined) return;
  return (release.seeders ?? 0) + (release.leechers ?? 0);
}

export function compareReleasePeers(a: Peers, b: Peers) {
  return (releasePeerCount(b) ?? -1) - (releasePeerCount(a) ?? -1) || (b.seeders ?? -1) - (a.seeders ?? -1);
}

export function qbitAcceptedAdd(status: number, body: string) {
  if (status < 200 || status >= 300) return false;
  const result = body.trim();
  if (/^ok\.?$/i.test(result) || result === "") return true;
  if (!result.startsWith("{")) return false;

  try {
    const { pending_count, success_count } = JSON.parse(result);
    return [pending_count, success_count].some((count) => Number.isSafeInteger(count) && count > 0);
  } catch {
    return false;
  }
}

export function queuedTorrentHash(rows: unknown, tag: string): string | undefined {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (typeof row?.hash !== "string" || !/^[a-f0-9]{40,64}$/i.test(row.hash) ||
        typeof row.tags !== "string" || !row.tags.split(",").some((value: string) => value.trim() === tag)) continue;
    return row.hash;
  }
}

export function arrSearchState(status: string) {
  switch (status.toLowerCase()) {
    case "queued":
    case "started":
    case "running":
      return "searching";
    case "completed":
      return "searched";
    case "failed":
    case "aborted":
    case "cancelled":
      return "failed";
  }
}
