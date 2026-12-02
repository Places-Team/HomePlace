import { decodeAvailability } from "./availability";
import { decodeBackup } from "./backups";
import { backupAttemptFailedAfterSnapshot } from "./backupPolicy";
import { enEvidenceLabels, ruEvidenceLabels } from "./evidenceLabels";
import { decodeMediaQueueEvidence } from "./mediaQueuePolicy";
import { bytes, percent } from "../format";
import { DOCKER_LOOP_OBSERVATION, decodeDockerEvidence } from "./dockerJournal";
import { decodeFilesystemReading } from "./filesystems";
import { evaluateFilesystem } from "./hostSources";
import { HOST_BOOT_KIND, decodeHostBoot } from "./hostBootEvidence";
import { decodeHostPressure, pressureSignalForKind } from "./hostPressurePolicy";
import { decodeHttpEvidence } from "./httpJournal";

import { isDiskErrorEvent, isOomEvent } from "./observations";
import { decodeSmartReading } from "./smartHistory";
import { SOURCE_HEARTBEAT_KIND, decodeSourceHeartbeat } from "./sourceHeartbeat";
import { THIN_POOL_SAMPLE, decodeThinPool, thinPoolKinds } from "./thinPoolPolicy";

type Message = { title: string; body: string };
type Evidence = { kind: string; facts: string; sourceId?: string; resourceId?: string };
const resourceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

// Use only validated fields from the observation that triggered this alert.
export function incidentMessageDetails(
  message: Message,
  incidentKind: string,
  locale: string,
  observation: Evidence | null,
): Message | undefined {
  if (!observation) return;
  const ru = locale === "ru";
  const { kind, facts, sourceId } = observation;
  const source = sourceId && resourceIdPattern.test(sourceId) ? sourceId : undefined;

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

  const copy = ru ? ruEvidenceLabels : enEvidenceLabels;
  if (incidentKind === "filesystem.mount" && kind === "filesystem.sample") {
    const reading = decodeFilesystemReading(facts);
    if (!reading || reading.mountState === "unknown") return;
    const titles = {
      matched: ru ? "Точка монтирования восстановлена" : "Mount restored",
      missing: copy.mountMissing,
      mismatch: copy.mountMismatch,
    };
    const details = [[reading.path, source].filter(Boolean).join(" · ")];
    if (reading.backingMount && reading.backingMount !== reading.path) {
      details.push(`${copy.backing} · ${reading.backingMount}`);
    }
    return { title: titles[reading.mountState], body: details.join("\n") };
  }
  if (source && incidentKind === kind && isOomEvent(kind)) {
    return { ...message, body: `${source}\n${message.body}` };
  }
  const diskLinkTransition = incidentKind === "disk.link" && (kind === "disk.link-lost" || kind === "disk.link-recovered")
    ? kind : null;
  if (diskLinkTransition || (incidentKind === kind && isDiskErrorEvent(kind))) {
    const { resourceId } = observation;
    if (!resourceId || !resourceIdPattern.test(resourceId)) return;
    return {
      title: diskLinkTransition ? copy.diskLinkStates[diskLinkTransition] : message.title,
      body: [resourceId, source].filter(Boolean).join(" · "),
    };
  }
  if (incidentKind === "disk.smart" && kind === "disk.smart-reading") {
    const reading = decodeSmartReading(facts);
    if (!reading) return;
    const counters = ["reallocated", "pending", "uncorrectable", "interfaceErrors", "mediaErrors", "wearPercent"] as const;
    const metrics = counters.flatMap(key => {
      const value = reading[key];
      return value === null ? [] : [`${copy.smartMetrics[key]} ${value}${key === "wearPercent" ? "%" : ""}`];
    });
    const verdicts = ru
      ? { passed: "Пройдена", failed: "Не пройдена", unknown: "Нет данных" }
      : { passed: "Passed", failed: "Failed", unknown: "No data" };
    const body = [
      `${reading.label} · ${reading.node}`, metrics.join(" · "), `SMART · ${verdicts[reading.verdict]}`,
    ].filter(Boolean).join("\n");
    return { ...message, body };
  }
  if (incidentKind === SOURCE_HEARTBEAT_KIND && kind === SOURCE_HEARTBEAT_KIND) {
    const heartbeat = decodeSourceHeartbeat(facts);
    const source = observation.resourceId;
    if (!heartbeat || !source || !resourceIdPattern.test(source)) return;
    const title = heartbeat.status === "missing"
      ? ru ? "Сборщик перестал отправлять данные" : "Collector stopped reporting"
      : ru ? "Сборщик снова отправляет данные" : "Collector is reporting again";
    const timestamp = heartbeat.lastSuccessAt.toISOString().slice(0, 16).replace("T", " ");
    return { title, body: `${source}\n${ru ? "Последний отчёт" : "Last report"} · ${timestamp} UTC` };
  }
  if (incidentKind === HOST_BOOT_KIND && kind === HOST_BOOT_KIND) {
    const boot = decodeHostBoot(facts);
    if (boot) return { ...message, body: boot.label };
  }
  if (incidentKind.startsWith("availability.") && kind === "availability.sample") {
    const reading = decodeAvailability(facts);
    if (!reading || incidentKind !== `availability.${reading.target}`) return;
    const node = reading.target === "guest" && reading.node ? [reading.node] : [];
    return { ...message, body: [message.body, reading.label, ...node, copy.availabilityStates[reading.status]].join(" · ") };
  }
  for (const dimension of ["data", "metadata"] as const) {
    if (incidentKind !== thinPoolKinds[dimension] || kind !== `${THIN_POOL_SAMPLE}:${dimension}`) continue;
    const pool = decodeThinPool(facts);
    const value = pool?.[dimension];
    if (!pool || !value) return;
    const usage = percent(value.used / value.total * 100, 1);
    const measure = dimension === "metadata"
      ? ru ? "Метаданные" : "Metadata"
      : ru ? "Данные" : "Data";
    return { ...message, body: `${pool.label}\n${measure} · ${usage} · ${bytes(value.used)} / ${bytes(value.total)}` };
  }

  if (incidentKind === "media.queue" && kind === "media.queue-observation") {
    const reading = decodeMediaQueueEvidence(facts);
    if (!reading) return;
    const service = reading.service === "sonarr" ? "Sonarr" : "Radarr";
    const status = [copy.mediaQueueStates[reading.state], reading.reason && copy.mediaQueueReasons[reading.reason]]
      .filter(Boolean).join(" · ");
    return { ...message, body: `${service} · ${reading.instance} · ${reading.label}\n${status}` };
  }

  if (incidentKind === "backup.coverage" && kind === "backup.sample") {
    const reading = decodeBackup(facts);
    if (!reading) return;
    const details: string[] = [];
    if (reading.snapshotState !== "fresh") details.push(copy.backupStates[reading.snapshotState]);
    if (reading.verification === "failed") details.push(ru ? "Проверка PBS не прошла" : "PBS verification: Failed");
    if (backupAttemptFailedAfterSnapshot(reading)) details.push(ru ? "Последняя попытка завершилась ошибкой" : "Latest backup attempt failed");
    for (const component of reading.components) {
      if (component.state === "missing" || component.state === "overdue") {
        details.push(`${component.label} · ${copy.backupComponents[component.state]}`);
      }
    }
    if (!details.length) details.push(copy.backupStates[reading.snapshotState]);
    return { ...message, body: [reading.label, ...details].join("\n") };
  }

  if (incidentKind === "network.http" && kind === "network.observation") {
    const reading = decodeHttpEvidence(facts);
    if (reading) {
      const statusCode = reading.status ? `HTTP ${reading.status}` : undefined;
      return { ...message, body: [reading.label, copy.httpStates[reading.kind], statusCode].filter(Boolean).join(" · ") };
    }
  }
}
