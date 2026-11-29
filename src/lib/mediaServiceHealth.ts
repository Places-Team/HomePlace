import { limitedJson } from "./outbound";
import type { ArrQueueProblem } from "./mediaDownloadStatus";

export type MediaServiceIssue = {
  key: string;
  service: "sonarr" | "radarr" | "prowlarr";
  server: string;
  severity: "warning" | "error";
  source: string;
  message: string;
  indexerPause?: { name: string; until: string };
};

type HealthTarget = Pick<MediaServiceIssue, "service" | "server"> & {
  id: string;
  url: string;
  apiKey: string;
};

function diagnosticText(value: string, apiKey: string) {
  return value
    .replace(/https?:\/\/[^\s<>"']+/gi, (address) => {
      try {
        return new URL(address).origin;
      } catch {
        return "[URL]";
      }
    })
    .replaceAll(apiKey, "[redacted]")
    .trim();
}

type ArrQueueStatus = {
  status?: unknown;
  trackedDownloadState?: unknown;
  trackedDownloadStatus?: unknown;
  errorMessage?: unknown;
  statusMessages?: unknown;
};

export function arrQueueMessage(row: ArrQueueStatus, apiKey: string): string | undefined {
  const direct = typeof row.errorMessage === "string" ? row.errorMessage.trim() : "";
  const groups = Array.isArray(row.statusMessages) ? row.statusMessages : [];
  const message = direct || groups
    .flatMap((group) => Array.isArray(group?.messages) ? group.messages : [])
    .find((value): value is string => typeof value === "string" && !!value.trim());
  return message ? diagnosticText(message, apiKey).slice(0, 500) : undefined;
}

export function arrQueueProblem(row: ArrQueueStatus, apiKey: string): ArrQueueProblem | undefined {
  const serial = `${row.status ?? ""} ${row.trackedDownloadState ?? ""} ${row.trackedDownloadStatus ?? ""}`;
  const direct = typeof row.errorMessage === "string" ? row.errorMessage.trim() : "";
  const severity = direct || /error|failed/i.test(serial) ? "error"
    : /warning/i.test(serial) ? "warning" : undefined;
  if (!severity) return;
  return { severity, message: arrQueueMessage(row, apiKey) };
}

export async function readMediaServiceHealth(target: HealthTarget): Promise<MediaServiceIssue[]> {
  const { service, server, id, url, apiKey } = target;
  const key = `${service}:${id}`;
  const error = (suffix: string, message: string): MediaServiceIssue[] => [
    { key: `${key}:${suffix}`, service, server, severity: "error", source: "Connection", message },
  ];
  const version = service === "prowlarr" ? 1 : 3;

  let response: Response;
  try {
    response = await fetch(`${url}/api/v${version}/health`, {
      headers: { "X-Api-Key": apiKey },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    return error("offline", `Could not connect to ${server}`);
  }
  if (!response.ok) return error("http", `${server} returned HTTP ${response.status}`);

  const payload = await limitedJson<unknown>(response).catch(() => null);
  if (!Array.isArray(payload)) return error("response", `${server} returned an invalid health response`);

  return payload.flatMap((entry, index): MediaServiceIssue[] => {
    if (typeof entry?.message !== "string") return [];
    const message = diagnosticText(entry.message, apiKey).slice(0, 500);
    if (!message) return [];
    const source = typeof entry.source === "string"
      ? diagnosticText(entry.source, apiKey).slice(0, 100) || "Health"
      : "Health";
    return [{
      key: `${key}:${source}:${index}`,
      service,
      server,
      severity: entry.type === "error" ? "error" : "warning",
      source,
      message,
    }];
  });
}

export async function readProwlarrIndexerPauses(
  { url, apiKey }: Pick<HealthTarget, "url" | "apiKey">,
  now = Date.now(),
): Promise<MediaServiceIssue[]> {
  const options = {
    headers: { "X-Api-Key": apiKey },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(3500),
  } as const;
  const readRows = async (endpoint: "indexerstatus" | "indexer") => {
    try {
      const response = await fetch(`${url}/api/v1/${endpoint}`, options);
      if (!response.ok) return [];
      const rows = await limitedJson<unknown>(response);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };

  const pauses = (await readRows("indexerstatus")).flatMap((row) => {
    if (!Number.isSafeInteger(row?.indexerId) || row.indexerId < 1 || typeof row.disabledTill !== "string") {
      return [];
    }
    const until = Date.parse(row.disabledTill);
    return until > now ? [{ id: Number(row.indexerId), until }] : [];
  });
  if (!pauses.length) return [];

  const names = new Map<number, string>();
  for (const indexer of await readRows("indexer")) {
    if (Number.isSafeInteger(indexer?.id) && typeof indexer.name === "string") {
      const name = diagnosticText(indexer.name, apiKey).slice(0, 100);
      if (name) names.set(indexer.id, name);
    }
  }
  return pauses.map(({ id, until }) => ({
    key: `prowlarr:indexer-pause:${id}`,
    service: "prowlarr",
    server: "Prowlarr",
    severity: "warning",
    source: "Indexer",
    message: "",
    indexerPause: {
      name: names.get(id) ?? `#${id}`,
      until: new Date(until).toISOString(),
    },
  }));
}
