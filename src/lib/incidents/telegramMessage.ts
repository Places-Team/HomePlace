import { bytes, percent } from "../format";
import { DOCKER_LOOP_OBSERVATION, decodeDockerEvidence } from "./dockerJournal";
import { decodeFilesystemReading } from "./filesystems";
import { evaluateFilesystem } from "./hostSources";
import { decodeHostPressure, pressureSignalForKind } from "./hostPressurePolicy";
import { decodeHttpEvidence } from "./httpJournal";

type Message = { title: string; body: string };
type Evidence = { kind: string; facts: string };

// Use only validated fields from the observation that triggered this alert.
export function incidentTelegramMessage(
  message: Message,
  incidentKind: string,
  locale: string,
  observation: Evidence | null,
): Message | undefined {
  if (!observation) return;
  const ru = locale === "ru";
  const { kind, facts } = observation;

  if (incidentKind.startsWith("docker.") && (kind === "docker.observation" || kind === DOCKER_LOOP_OBSERVATION)) {
    const reading = decodeDockerEvidence(facts);
    if (!reading) return;
    const states = {
      stopped: ru ? "Контейнер остановлен" : "Container stopped",
      unhealthy: ru ? "Проверка здоровья не прошла" : "Health check failed",
      restarting: ru ? "Контейнер перезапускается" : "Container is restarting",
      running: ru ? "Контейнер работает" : "Container is running",
      replaced: ru ? "Контейнер заменён" : "Container replaced",
      "restart-observed": ru ? "Контейнер перезапустился" : "Container restarted",
      "restart-loop": ru ? "Повторные перезапуски" : "Repeated restarts",
    };
    const status = states[reading.status];
    const resource = `${reading.label} · ${reading.host}`;
    if (incidentKind === "docker.restart") return { title: status, body: resource };
    const count = reading.restartCount === undefined ? "" : ` · ${reading.restartCount}`;
    return { title: message.title, body: `${resource}\n${status}${count}` };
  }

  const signal = pressureSignalForKind(incidentKind);
  if (signal?.sampleKind === kind) {
    const reading = decodeHostPressure(facts);
    if (!reading) return;
    const latency = incidentKind === "disk.read-latency" || incidentKind === "disk.write-latency";
    const swap = incidentKind === "host.swap-activity";
    const factor = latency ? 1000 : swap ? 1 : 100;
    const unit = latency ? (ru ? "мс" : "ms") : swap ? (ru ? "стр./с" : "pages/s") : "%";
    const number = new Intl.NumberFormat(ru ? "ru-RU" : "en-US", { maximumFractionDigits: 1 });
    const min = number.format(reading.minimum * factor);
    const max = number.format(reading.maximum * factor);
    const value = min === max ? min : `${min}–${max}`;
    return { ...message, body: `${message.body}\n${reading.label} · ${value} ${unit}` };
  }

  if (incidentKind === "filesystem.capacity" && kind === "filesystem.sample") {
    const reading = decodeFilesystemReading(facts);
    if (!reading) return;
    const { usedPercent, inodeUsedPercent } = evaluateFilesystem(reading);
    const details = [reading.path];
    if (reading.availableBytes !== null && usedPercent !== null) {
      details.push(ru ? `Свободно ${bytes(reading.availableBytes)} · занято ${percent(usedPercent, 1)}`
        : `${bytes(reading.availableBytes)} free · ${percent(usedPercent, 1)} used`);
    }
    if (inodeUsedPercent !== null) {
      details.push(ru ? `Занято inode: ${percent(inodeUsedPercent, 1)}` : `Inodes used: ${percent(inodeUsedPercent, 1)}`);
    }
    return { ...message, body: `${message.body}\n${details.join("\n")}` };
  }

  if (incidentKind === "filesystem.mount" && kind === "filesystem.sample") {
    const reading = decodeFilesystemReading(facts);
    if (reading) return { ...message, body: `${message.body} · ${reading.path}` };
  }
  if (incidentKind === "network.http" && kind === "network.observation") {
    const reading = decodeHttpEvidence(facts);
    if (reading) {
      const result = reading.status ? `HTTP ${reading.status}` : undefined;
      return { ...message, body: [message.body, reading.label, result].filter(Boolean).join(" · ") };
    }
  }
}
