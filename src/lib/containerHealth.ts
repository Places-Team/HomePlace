import "server-only";
import { settings } from "./config";
import { listContainers } from "./docker";
import { recordDockerPoll } from "./incidents/dockerJournal";

const CHECK_INTERVAL_MS = 60_000;
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

async function checkContainerHealth() {
  if (running) return;
  running = true;
  try {
    const containers = await listContainers(undefined, { allowCached: false });
    await recordDockerPoll(containers);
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
