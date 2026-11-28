import "server-only";
import { settings } from "./config";
import { dockerInventory } from "./docker";
import { recordDockerPoll } from "./incidents/dockerJournal";
import { dockerAvailabilityReading } from "./incidents/availabilityPolicy";
import { publishAvailability } from "./incidents/publishAvailability";

const CHECK_INTERVAL_MS = 60_000;
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

export async function collectDockerHealth(at?: Date) {
  const results = await dockerInventory();
  const now = at ?? new Date();
  const readings = results.map(({ host, status }) => dockerAvailabilityReading(host.key, host.label, status));
  await publishAvailability("internal:docker-api", readings, now);
  await recordDockerPoll(results.flatMap(result => result.status === "online" ? result.containers : []), now);
}

async function checkContainerHealth() {
  if (running) return;
  running = true;
  try {
    await collectDockerHealth();
  } catch {
    console.error("Docker incident collection failed");
  } finally {
    running = false;
  }
}

export function startContainerHealthCollector() {
  if (timer || !settings.monitorEnabled()) return;
  setTimeout(() => void checkContainerHealth(), 21_000).unref();
  timer = setInterval(() => void checkContainerHealth(), CHECK_INTERVAL_MS);
  timer.unref();
}
