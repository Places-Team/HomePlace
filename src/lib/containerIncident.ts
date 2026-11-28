/** A Docker state change must persist before it becomes a notification. */
export type ContainerIncidentState = {
  state: "up" | "pending" | "restarting" | "down";
  since: Date;
  notifiedAt: Date | null;
};

export const CONTAINER_DOWN_DELAY_MS = 5 * 60_000;

export type ContainerUptimeSnapshot = { id: string; seconds: number | null; at: number; resolution?: number; restarts?: number[] };

/** Docker's list endpoint includes a human-readable uptime, even without inspect access. */
export function dockerUptime(status: string): { seconds: number | null; resolution?: number } {
  if (/^Up less than a second/i.test(status)) return { seconds: 0, resolution: 1 };
  if (/^Up about a minute\b/i.test(status)) return { seconds: 60, resolution: 60 };
  const match = /^Up (\d+) (second|minute|hour|day|week|month|year)s?/i.exec(status);
  if (!match) return { seconds: null };
  const unitSeconds: Record<string, number> = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000,
    year: 31536000,
  };
  const resolution = unitSeconds[match[2].toLowerCase()];
  return { seconds: Number(match[1]) * resolution, resolution };
}

export function dockerUptimeSeconds(status: string): number | null {
  return dockerUptime(status).seconds;
}

/** Detect a restart between probes, where the brief restarting state was missed. */
export function observedRestart(previous: ContainerUptimeSnapshot | undefined, current: ContainerUptimeSnapshot): boolean {
  if (!previous || current.at - previous.at > 24 * 60 * 60_000) return false;
  if (previous.id !== current.id) return true;
  if (previous.seconds === null || current.seconds === null) return false;
  if (previous.seconds >= 300 && current.seconds + 120 < previous.seconds) return true;
  const elapsed = (current.at - previous.at) / 1000;
  return elapsed > 0 && elapsed <= 150 && current.resolution !== undefined &&
    current.seconds + current.resolution + 15 < previous.seconds + elapsed;
}

export function nextContainerIncident(
  previous: ContainerIncidentState | null,
  problem: boolean,
  restarting: boolean,
  now: Date,
): { state: ContainerIncidentState; changed: boolean; event?: "down" | "up" | "restart" } {
  if (!previous) {
    return {
      state: { state: problem ? "pending" : "up", since: now, notifiedAt: null },
      changed: true,
    };
  }

  if (!problem) {
    if (previous.state === "up") return { state: previous, changed: false };
    return {
      state: { state: "up", since: now, notifiedAt: null },
      changed: true,
      event: previous.state === "down" ? "up" : previous.state === "restarting" ? "restart" : undefined,
    };
  }

  if (previous.state === "up") {
    return {
      state: { state: restarting ? "restarting" : "pending", since: now, notifiedAt: null },
      changed: true,
    };
  }
  if (previous.state === "down") return { state: previous, changed: false };
  if (now.getTime() - previous.since.getTime() >= CONTAINER_DOWN_DELAY_MS) {
    return {
      state: { state: "down", since: previous.since, notifiedAt: null },
      changed: true,
      event: "down",
    };
  }
  if (restarting && previous.state !== "restarting") {
    return { state: { ...previous, state: "restarting" }, changed: true };
  }
  return { state: previous, changed: false };
}
