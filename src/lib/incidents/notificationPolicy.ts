import { z } from "zod";
import { isDiskErrorEvent, type DISK_ERROR_KINDS } from "./observations";

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const windows = z.array(z.object({
  from: z.string().datetime({ offset: true }), until: z.string().datetime({ offset: true }),
  sourceId: identifier.optional(), resourceId: identifier.optional(),
}).strict().refine(row => Date.parse(row.from) < Date.parse(row.until))).max(100);
type Scope = { sourceId: string; resourceId: string };

export function maintenanceWindow(config: string | undefined, scope: Scope, at: Date) {
  if (!config) return null;
  try {
    const result = windows.safeParse(JSON.parse(config));
    if (!result.success) return null;
    return result.data.find(row =>
      (!row.sourceId || row.sourceId === scope.sourceId) && (!row.resourceId || row.resourceId === scope.resourceId) &&
      Date.parse(row.from) <= at.getTime() && at.getTime() < Date.parse(row.until),
    ) ?? null;
  } catch {
    return null;
  }
}

export function incidentDeliveryDecision(transition: {
  kind: string; observedAt: Date; incident: Scope & { mutedUntil: Date | null; recoveredAt: Date | null };
}, now: Date, schedule?: string) {
  const { incident, observedAt, kind } = transition;
  if (now.getTime() - observedAt.getTime() > 24 * 60 * 60_000) return "expired";
  if ((incident.mutedUntil && incident.mutedUntil > observedAt) ||
      maintenanceWindow(schedule, incident, observedAt) || maintenanceWindow(schedule, incident, now) ||
      (incident.recoveredAt && kind !== "recovered" && kind !== "restart" && kind !== "observed")) return "suppressed";
  return "deliver";
}

export function nextDeliveryAttempt(now: Date, attempts: number, quiet: boolean) {
  if (quiet) return { attempts, retryAt: new Date(now.getTime() + 5 * 60_000) };
  const wait = [30_000, 120_000, 600_000][attempts];
  return wait === undefined ? null : { attempts: attempts + 1, retryAt: new Date(now.getTime() + wait) };
}

const labels = {
  ru: { opened: "Открыт инцидент", worsened: "Проблема усилилась", recovered: "Инцидент завершён", details: "Подробности в журнале HomePlace",
    disk: "Связь с диском", mount: "Монтирование диска", capacity: "Свободное место или inode", backup: "Резервное копирование", availability: "Доступность инфраструктуры", collector: "Доставка данных Linux-сборщика", poolData: "Мало места для данных тонкого пула", poolMetadata: "Мало места для метаданных тонкого пула", dockerLoop: "Повторные перезапуски контейнера",
    oom: "Нехватка памяти на хосте", cgroupOom: "Достигнут лимит памяти группы", oomBody: "Ядро Linux завершило процесс", pressure: "Устойчивое давление на память", ioPressure: "Устойчивые задержки дискового ввода-вывода", cpuPressure: "Устойчивое ожидание процессора", swapActivity: "Устойчивая выгрузка памяти в swap", diskWrite: "Устойчивые задержки записи на диск", diskRead: "Устойчивые задержки чтения с диска" },
  en: { opened: "Incident opened", worsened: "Incident worsened", recovered: "Incident recovered", details: "Open the HomePlace incident journal for details",
    disk: "Disk connection", mount: "Disk mount", capacity: "Free space or inodes", backup: "Backup coverage", availability: "Infrastructure availability", collector: "Linux collector data delivery", poolData: "Thin pool data space is low", poolMetadata: "Thin pool metadata space is low", dockerLoop: "Repeated container restarts",
    oom: "Host ran out of memory", cgroupOom: "Memory group limit reached", oomBody: "The Linux kernel killed a process", pressure: "Sustained memory pressure", ioPressure: "Sustained disk I/O pressure", cpuPressure: "Sustained CPU contention", swapActivity: "Sustained swap-out", diskWrite: "Sustained disk write latency", diskRead: "Sustained disk read latency" },
};

const diskErrors = {
  ru: {
    "disk.read-error": "Ошибка чтения с диска",
    "disk.write-error": "Ошибка записи на диск",
    "disk.filesystem-error": "Ошибка файловой системы",
    "disk.read-only": "Файловая система перешла в режим чтения",
  },
  en: {
    "disk.read-error": "Disk read error",
    "disk.write-error": "Disk write error",
    "disk.filesystem-error": "Filesystem error",
    "disk.read-only": "Filesystem switched to read-only",
  },
} satisfies Record<"ru" | "en", Record<typeof DISK_ERROR_KINDS[number], string>>;

export function incidentMessage(kind: string, locale: string, incidentKind: string) {
  const copy = locale === "ru" ? labels.ru : labels.en;
  if (kind === "restart") return { title: locale === "ru" ? "Обнаружен перезапуск" : "Restart detected", body: "Docker" };
  if (kind === "observed" && incidentKind === "host.boot") {
    return { title: locale === "ru" ? "Хост Linux перезагрузился" : "Linux host rebooted", body: copy.details };
  }
  if (kind === "observed" && isDiskErrorEvent(incidentKind)) {
    return { title: diskErrors[locale === "ru" ? "ru" : "en"][incidentKind], body: copy.details };
  }
  if (kind === "observed") return {
    title: incidentKind === "host.cgroup-oom" ? copy.cgroupOom : copy.oom,
    body: copy.oomBody,
  };
  const topics: Record<string, string> = { "storage.thin-pool-data": copy.poolData, "storage.thin-pool-metadata": copy.poolMetadata, "source.heartbeat": copy.collector, "host.memory-pressure": copy.pressure, "host.io-pressure": copy.ioPressure, "host.cpu-pressure": copy.cpuPressure, "host.swap-activity": copy.swapActivity, "disk.write-latency": copy.diskWrite, "disk.read-latency": copy.diskRead, "disk.link": copy.disk, "disk.smart": "SMART", "filesystem.mount": copy.mount, "filesystem.capacity": copy.capacity, "backup.coverage": copy.backup, "docker.container": "Docker", "docker.restart-loop": copy.dockerLoop, "availability.docker-api": "Docker API", "media.queue": "Sonarr / Radarr" };
  const body = topics[incidentKind] ?? (incidentKind.startsWith("availability.") ? copy.availability : copy.details);
  return { title: kind === "worsened" ? copy.worsened : kind === "recovered" ? copy.recovered : copy.opened, body };
}
