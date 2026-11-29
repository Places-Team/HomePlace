import { isDiskErrorEvent } from "@/lib/incidents/observations";

const en = {
  filterCategory: "Category", filterReview: "Review status", allCategories: "All categories", allReviews: "All statuses",
  applyFilters: "Apply filters", clearFilters: "Clear filters", noIncidentMatches: "No incidents match these filters",
  reviewStatuses: { unseen: "Unseen", seen: "Seen" },
  categories: { storage: "Disks and storage", hosts: "Hosts and collectors", docker: "Docker", network: "Network", backups: "Backups", media: "Media" },
  title: "Incident journal", active: "Active problems", recovered: "Recent recoveries", recurring: "Recurring",
  risks: "Needs attention", history: "Recent activity", moreHistory: "More events",
  olderHistory: "Older incidents", latestHistory: "Latest incidents", noOlderHistory: "No older incidents",
  readings: "Monitor readings", noneRisks: "No warnings in the available readings",
  capacityOutlook: "Filesystem capacity forecast", backupRestoreMissing: "No restore test recorded",
  sourceWarning: "Check data sources", restarted: "Restarted",
  sourceSilence: "Collector stopped reporting",
  sourceSilenceCheck: "Check the collector schedule, its latest run, and the connection to HomePlace.",
  temporalLink: "Related in time",
  temporalNote: "Events follow a configured dependency. The cause is unconfirmed.",
  oom: "Process killed by the kernel (OOM)", cgroupOom: "Process killed at its memory group limit",
  oomCheck: "Review memory pressure and swap activity on this host around the event.",
  cgroupOomCheck: "Review the affected container or service and its memory limit.",
  observed: "Recorded",
  thinPools: "Proxmox thin pools", noThinPools: "No thin pool readings", poolData: "Pool data", poolMetadata: "Pool metadata",
  poolDataFull: "Thin pool data space is low", poolMetadataFull: "Thin pool metadata space is low",
  poolCheck: "Check the thin pool in Proxmox, including its data and metadata capacity.",
  hostBoot: "Linux host rebooted",
  hostBootCheck: "Check the host journal for the reboot reason and confirm that expected services started.",
  diskErrorCheck: "Check the affected device, kernel messages, SMART readings, and the latest backup.",
  ioPressure: "Sustained disk I/O pressure", ioPressureWindow: "Full I/O stalls over 10 min",
  ioPressureCheck: "Review storage latency and disk activity on this host.",
  cpuPressure: "Sustained CPU contention", cpuPressureWindow: "CPU wait over 10 min",
  cpuPressureCheck: "Check which processes or containers compete for CPU and review their CPU limits.",
  diskReadLatency: "Sustained disk read latency", diskReadWindow: "Average read latency over 10 min",
  diskReadCheck: "Review read load and disk latency for this device.", diskReadUnconfirmed: "Current read latency unconfirmed",
  diskWriteLatency: "Sustained disk write latency", diskWriteWindow: "Average write latency over 10 min",
  diskWriteCheck: "Review write load and disk latency for this device.", diskWriteUnconfirmed: "Current write latency unconfirmed",
  swapActivity: "Sustained swap-out", swapActivityWindow: "Pages written to swap over 10 min",
  swapActivityCheck: "Check memory pressure and which processes are using the most RAM.",
  pagesPerSecond: "pages/s", swapUnconfirmed: "Current swap activity unconfirmed",
  memoryPressure: "Sustained memory pressure", pressureUnconfirmed: "Current pressure unconfirmed",
  pressureWindow: "Full memory stalls over 10 min", pressureCheck: "Review memory usage and swap activity on this host.",
  coverage: "Source coverage", noSource: "No kernel journal source configured",
  noSourceHint: "Short outages between polls may go unnoticed.", missing: "No data", current: "Receiving data",
  stale: "Stale data", lastGap: "Last journal gap", lastSuccess: "Last received", noneActive: "No recorded active problems",
  noneRecovered: "No recorded recoveries", loss: "Disk connection lost", started: "Started", last: "Last observation",
  restored: "Recovered", source: "Source", impact: "Service impact", unknown: "Unknown", severity: "Severity", critical: "High",
  timeline: "Timeline", repeat: "Loss events", nextAction: "What to check",
  check: "Check the disk connection and power, look for repeat errors, and verify the latest backup.",
  smart: "Latest SMART observation", passed: "Passed", failed: "Failed",
  smartDisks: "Disk SMART", noSmart: "No SMART readings", smartRisk: "SMART indicators worsened", smartSettled: "Indicators stabilized",
  smartVerdict: "SMART verdict", smartTest: "Last self-test", smartHistory: "Reading history", smartResource: "Disk ID", smartLink: "Linked resource",
  smartCheck: "Review the counter history, device connection and current backup before acting.",
  smartMetrics: { reallocated: "Reallocated sectors", pending: "Pending sectors", uncorrectable: "Uncorrectable sectors", interfaceErrors: "Interface errors", mediaErrors: "NVMe media errors", errorLogEntries: "NVMe error log entries", temperature: "Temperature", wearPercent: "NVMe endurance used" },
  filesystems: "Filesystems", available: "Available", used: "Used", inodeUsed: "Inodes used", warning: "Warning",
  capacityForecast: "Warning threshold around", capacityTrend: "Free space decreasing by", perDay: "per day",
  inodeForecast: "95% inode usage around", inodeTrend: "Free inodes decreasing by",
  dockerUnavailable: "Container unavailable", dockerRestart: "Container restart detected", dockerRestarts: "Recent container restarts", dockerRestartLoop: "Repeated container restarts",
  dockerCheck: "Check the container state, health check and recent logs on its Docker host.",
  dockerStates: { "restart-loop": "Repeated restarts in five minutes", unhealthy: "Health check failed", stopped: "Stopped", restarting: "Restarting", running: "Running", "restart-observed": "Restart observed", replaced: "Container replaced" },
  mountLost: "Expected mount unavailable", capacityLow: "Filesystem capacity low", mountMatched: "Mounted", mountMissing: "Mount missing",
  mountMismatch: "Wrong filesystem", backing: "Backing mount", possibleImpact: "Dependent services", startupRisk: "Services at risk on next start",
  mountCheck: "Check the mount and filesystem identity before writing to this path.",
  capacityCheck: "Check filesystem usage and recent growth. Check inode usage if free space is available.",
  availability: "Hosts and virtual machines", noAvailability: "No host availability readings",
  sourceFailed: "Monitoring source failed", exporterFailed: "Exporter scrape failed", nodeOffline: "Proxmox node offline", guestStopped: "Expected guest stopped",
  availabilityCheck: "Check the source response and verify the target from a separate observation point.",
  guestCheck: "Check the guest state and its last tasks in Proxmox.",
  availabilityKinds: { integration: "API", node: "Proxmox node", guest: "Guest", exporter: "Exporter", "docker-api": "Docker API" },
  availabilityStates: { online: "Responding", offline: "Offline", running: "Running", stopped: "Stopped", unknown: "No data", "api-unavailable": "API unavailable", "access-denied": "Access denied", "scrape-failed": "Scrape failed", "invalid-response": "Invalid response" },
  dockerApiIssue: "Docker API check failed",
  mediaQueueIssue: "Media queue problem", mediaQueueCheck: "Check the download and import status in the media queue.",
  mediaQueueLink: "Open downloads", mediaQueueUnconfirmed: "Outcome unconfirmed",
  mediaQueueStates: { "download-failed": "Download failed", "import-blocked": "Import blocked", downloading: "Downloading", "waiting-import": "Waiting for import", importing: "Importing", imported: "Imported", unknown: "Unknown" },
  mediaQueueReasons: { "path-unavailable": "Path unavailable", "permission-denied": "Access to file denied", "no-importable-files": "No eligible files found" },
  httpIssue: "HTTP check failed", httpCheck: "Check DNS, connectivity or service logs according to the observed failure.", probeLocation: "Observation point", homeplaceServer: "HomePlace server",
  httpStates: { "http-response": "HTTP response", "http-auth": "Authorization response", "http-client": "HTTP client error", "http-gateway": "Gateway or proxy error",
    "http-server": "HTTP server error", "missing-address": "No address", dns: "DNS lookup failed", timeout: "Request timed out", tls: "TLS error",
    "connection-refused": "Connection refused", connection: "Connection failed", unknown: "Unknown request failure" },
  backups: "Backup coverage", noBackups: "No backup coverage readings", backupIssue: "Backup coverage risk",
  backupCheck: "Review the configured backup scope, latest task, PBS verification and restore evidence.",
  backupSnapshot: "Last confirmed snapshot", backupAge: "Snapshot age", backupCadence: "Maximum age", backupAttempt: "Last attempt", backupVerify: "PBS verification",
  backupRestore: "Restore test", backupScope: "Protected components", backupManifest: "Some snapshot manifests could not be read",
  backupUnconfirmed: "Coverage unconfirmed",
  openBackupSettings: "Open integration settings",
  backupSetup: {
    "no-source": "PBS connection not configured",
    "no-expectations": "Backup coverage rules not configured",
    "invalid-expectations": "Invalid backup coverage rules",
    "awaiting-readings": "Waiting for backup readings",
  },
  markSeen: "Mark as seen", seen: "Seen", muteHour: "Mute for 1 hour", unmute: "Unmute",
  mutedUntil: "Muted until", maintenance: "Scheduled maintenance",
  backupDomains: { "same-host": "Same physical host", independent: "Independent host", unknown: "Host independence unknown" },
  backupStates: { fresh: "Fresh snapshot", overdue: "Overdue", missing: "No snapshot", unknown: "No snapshot evidence" },
  backupComponents: { covered: "Evidence found", missing: "Missing", overdue: "Overdue", unknown: "Not confirmed", excluded: "Excluded" },
  backupSources: { ok: "Available", "access-denied": "Access denied", unavailable: "Unavailable", unknown: "No data", "not-configured": "Not configured" },
  backupAttempts: { passed: "Succeeded", running: "Running", warning: "Warnings", failed: "Failed", unknown: "Unknown" },
  events: {
    "disk.link-lost": "SATA connection lost", "disk.link-recovered": "SATA connection restored",
    "disk.controller-reset": "Controller reset", "disk.read-error": "Read error", "disk.write-error": "Write error",
    "disk.filesystem-error": "Filesystem error", "disk.read-only": "Filesystem switched to read-only", "disk.smart": "SMART check",
  },
};

const ru: typeof en = {
  filterCategory: "Категория", filterReview: "Просмотр", allCategories: "Все категории", allReviews: "Все статусы",
  applyFilters: "Применить", clearFilters: "Сбросить", noIncidentMatches: "Нет инцидентов по выбранным фильтрам",
  reviewStatuses: { unseen: "Не просмотрено", seen: "Просмотрено" },
  categories: { storage: "Диски и хранилища", hosts: "Хосты и сборщики", docker: "Docker", network: "Сеть", backups: "Бэкапы", media: "Медиатека" },
  title: "Журнал инцидентов", active: "Активные проблемы", recovered: "Недавние восстановления", recurring: "Повторяется",
  risks: "Требуют внимания", history: "Недавние события", moreHistory: "Ещё события",
  olderHistory: "Более ранние инциденты", latestHistory: "Последние инциденты", noOlderHistory: "Более ранних инцидентов нет",
  readings: "Показания мониторинга", noneRisks: "В полученных показаниях предупреждений нет",
  capacityOutlook: "Прогноз по файловым системам", backupRestoreMissing: "Проверка восстановления не записана",
  sourceWarning: "Проверьте источники данных", restarted: "Перезапуск",
  sourceSilence: "Сборщик перестал присылать данные",
  sourceSilenceCheck: "Проверьте расписание сборщика, результат последнего запуска и соединение с HomePlace.",
  temporalLink: "Связь по времени",
  temporalNote: "События связаны по настроенной зависимости. Причина сбоя не подтверждена.",
  oom: "Ядро завершило процесс из-за нехватки памяти",
  cgroupOom: "Процесс завершён по лимиту памяти группы",
  oomCheck: "Проверьте нагрузку на память и активность swap на хосте в момент события.",
  cgroupOomCheck: "Проверьте затронутый контейнер или сервис и его лимит памяти.",
  observed: "Зафиксировано",
  thinPools: "Тонкие пулы Proxmox", noThinPools: "Нет показаний тонких пулов", poolData: "Данные пула", poolMetadata: "Метаданные пула",
  poolDataFull: "В тонком пуле мало места для данных", poolMetadataFull: "В тонком пуле мало места для метаданных",
  poolCheck: "Проверьте ёмкость данных и метаданных тонкого пула в Proxmox.",
  hostBoot: "Хост Linux перезагрузился",
  hostBootCheck: "Проверьте причину перезагрузки в журнале хоста и убедитесь, что нужные сервисы запустились.",
  diskErrorCheck: "Проверьте накопитель, сообщения ядра, показания SMART и последнюю резервную копию.",
  ioPressure: "Устойчивые задержки дискового ввода-вывода", ioPressureWindow: "Полный простой из-за ввода-вывода за 10 мин",
  ioPressureCheck: "Проверьте задержку накопителей и нагрузку на диски этого хоста.",
  cpuPressure: "Устойчивое ожидание процессора", cpuPressureWindow: "Ожидание процессора за 10 мин",
  cpuPressureCheck: "Проверьте, какие процессы и контейнеры конкурируют за CPU, и проверьте их лимиты.",
  diskReadLatency: "Устойчивые задержки чтения с диска", diskReadWindow: "Средняя задержка чтения за 10 мин",
  diskReadCheck: "Проверьте нагрузку чтения и задержки этого устройства.", diskReadUnconfirmed: "Текущая задержка чтения не подтверждена",
  diskWriteLatency: "Устойчивые задержки записи на диск", diskWriteWindow: "Средняя задержка записи за 10 мин",
  diskWriteCheck: "Проверьте нагрузку записи и задержки этого устройства.", diskWriteUnconfirmed: "Текущая задержка записи не подтверждена",
  swapActivity: "Устойчивая выгрузка памяти в swap", swapActivityWindow: "Выгрузка страниц в swap за 10 мин",
  swapActivityCheck: "Проверьте давление на память и расход памяти по процессам.",
  pagesPerSecond: "стр./с", swapUnconfirmed: "Текущая активность swap не подтверждена",
  memoryPressure: "Устойчивое давление на память", pressureUnconfirmed: "Текущее давление не подтверждено",
  pressureWindow: "Полный простой из-за памяти за 10 мин", pressureCheck: "Проверьте расход памяти и активность swap на хосте.",
  coverage: "Источники данных", noSource: "Источник журнала ядра не настроен",
  noSourceHint: "Краткие сбои между опросами могут остаться незамеченными.", missing: "Нет данных", current: "Источник отвечает",
  stale: "Данные устарели", lastGap: "Последний пробел в журнале", lastSuccess: "Последние данные", noneActive: "Активных проблем в журнале нет",
  noneRecovered: "Восстановления ещё не записаны", loss: "Потеря связи с диском", started: "Начало", last: "Последнее наблюдение",
  restored: "Восстановилось", source: "Источник", impact: "Влияние на сервисы", unknown: "Неизвестно", severity: "Важность", critical: "Высокая",
  timeline: "Хронология", repeat: "Потери связи", nextAction: "Что проверить",
  check: "Проверьте подключение и питание диска, повторяемость ошибок и свежесть резервной копии.",
  smart: "Последнее наблюдение SMART", passed: "Пройден", failed: "Не пройден",
  smartDisks: "SMART накопителей", noSmart: "Нет показаний SMART", smartRisk: "Ухудшились показатели SMART", smartSettled: "Показатели стабилизировались",
  smartVerdict: "Вердикт SMART", smartTest: "Последний самотест", smartHistory: "История показаний", smartResource: "ID накопителя", smartLink: "Связанный ресурс",
  smartCheck: "Проверьте динамику счётчиков, подключение накопителя и состояние резервной копии.",
  smartMetrics: { reallocated: "Переназначенные секторы", pending: "Ожидают переназначения", uncorrectable: "Неисправимые секторы", interfaceErrors: "Ошибки интерфейса", mediaErrors: "Ошибки носителя NVMe", errorLogEntries: "Записи в журнале ошибок NVMe", temperature: "Температура", wearPercent: "Израсходован ресурс NVMe" },
  filesystems: "Файловые системы", available: "Свободно", used: "Занято", inodeUsed: "Занято inode", warning: "Предупреждение",
  capacityForecast: "Порог предупреждения примерно", capacityTrend: "Свободное место сокращается на", perDay: "в сутки",
  inodeForecast: "95% inode будут заняты примерно", inodeTrend: "Свободных inode становится меньше на",
  dockerUnavailable: "Контейнер недоступен", dockerRestart: "Обнаружен перезапуск контейнера", dockerRestarts: "Недавние перезапуски контейнеров", dockerRestartLoop: "Контейнер перезапускается снова и снова",
  dockerCheck: "Проверьте состояние контейнера, healthcheck и последние записи журнала на хосте Docker.",
  dockerStates: { "restart-loop": "Повторные перезапуски за пять минут", unhealthy: "Healthcheck не пройден", stopped: "Остановлен", restarting: "Перезапускается", running: "Работает", "restart-observed": "Замечен перезапуск", replaced: "Контейнер заменён" },
  mountLost: "Ожидаемый диск недоступен", capacityLow: "Мало места в файловой системе", mountMatched: "Смонтировано", mountMissing: "Диск не смонтирован",
  mountMismatch: "Смонтирован другой диск", backing: "Фактическая точка монтирования", possibleImpact: "Зависимые сервисы", startupRisk: "Риск при следующем запуске",
  mountCheck: "Проверьте монтирование и идентификатор файловой системы перед записью в эту папку.",
  capacityCheck: "Проверьте расход места и его рост. Если место есть, проверьте свободные inode.",
  availability: "Хосты и виртуальные машины", noAvailability: "Нет данных о доступности хостов",
  sourceFailed: "Сбой источника мониторинга", exporterFailed: "Экспортёр не ответил", nodeOffline: "Узел Proxmox недоступен", guestStopped: "Остановлена ожидаемая VM или LXC",
  availabilityCheck: "Проверьте ответ источника и доступность цели из независимой точки наблюдения.",
  guestCheck: "Проверьте состояние и последние задачи гостевой системы в Proxmox.",
  availabilityKinds: { integration: "API", node: "Узел Proxmox", guest: "VM / LXC", exporter: "Экспортёр", "docker-api": "Docker API" },
  availabilityStates: { online: "Отвечает", offline: "Недоступен", running: "Работает", stopped: "Остановлено", unknown: "Нет данных", "api-unavailable": "API недоступен", "access-denied": "Доступ запрещён", "scrape-failed": "Ошибка сбора метрик", "invalid-response": "Некорректный ответ" },
  dockerApiIssue: "Сбой проверки Docker API",
  mediaQueueIssue: "Проблема в очереди медиатеки", mediaQueueCheck: "Проверьте состояние загрузки и импорта в очереди медиатеки.",
  mediaQueueLink: "Открыть загрузки", mediaQueueUnconfirmed: "Исход не подтверждён",
  mediaQueueStates: { "download-failed": "Ошибка загрузки", "import-blocked": "Импорт заблокирован", downloading: "Загружается", "waiting-import": "Ожидает импорта", importing: "Импортируется", imported: "Импортировано", unknown: "Неизвестно" },
  mediaQueueReasons: { "path-unavailable": "Путь недоступен", "permission-denied": "Нет доступа к файлу", "no-importable-files": "Подходящих файлов нет" },
  httpIssue: "Сбой HTTP-проверки", httpCheck: "Проверьте DNS, соединение или журнал сервиса в зависимости от ошибки.", probeLocation: "Точка проверки", homeplaceServer: "Сервер HomePlace",
  httpStates: { "http-response": "Ответ HTTP", "http-auth": "Ответ авторизации", "http-client": "Ошибка запроса HTTP", "http-gateway": "Ошибка шлюза или прокси",
    "http-server": "Ошибка сервера HTTP", "missing-address": "Нет адреса", dns: "Ошибка DNS", timeout: "Время ожидания истекло", tls: "Ошибка TLS",
    "connection-refused": "Соединение отклонено", connection: "Ошибка соединения", unknown: "Неизвестная ошибка запроса" },
  backups: "Покрытие резервными копиями", noBackups: "Нет данных о резервных копиях", backupIssue: "Риск для резервной копии",
  backupCheck: "Проверьте состав копии, последнюю задачу, результат проверки PBS и данные о пробном восстановлении.",
  backupSnapshot: "Последняя подтверждённая копия", backupAge: "Возраст копии", backupCadence: "Допустимый возраст", backupAttempt: "Последняя попытка", backupVerify: "Проверка PBS",
  backupRestore: "Пробное восстановление", backupScope: "Состав копии", backupManifest: "Часть манифестов недоступна для чтения",
  backupUnconfirmed: "Покрытие не подтверждено",
  openBackupSettings: "Открыть настройки интеграций",
  backupSetup: {
    "no-source": "Подключение к PBS не настроено",
    "no-expectations": "Правила проверки бэкапов не заданы",
    "invalid-expectations": "Ошибка в правилах проверки бэкапов",
    "awaiting-readings": "Ожидаются данные о бэкапах",
  },
  markSeen: "Отметить просмотренным", seen: "Просмотрено", muteHour: "Приглушить на час", unmute: "Включить уведомления",
  mutedUntil: "Приглушено до", maintenance: "Запланированные работы",
  backupDomains: { "same-host": "На том же физическом сервере", independent: "На независимом сервере", unknown: "Независимость копии неизвестна" },
  backupStates: { fresh: "Копия свежая", overdue: "Копия просрочена", missing: "Копии нет", unknown: "Копия не подтверждена" },
  backupComponents: { covered: "Подтверждено", missing: "Отсутствует", overdue: "Просрочено", unknown: "Не подтверждено", excluded: "Исключено" },
  backupSources: { ok: "Доступно", "access-denied": "Доступ запрещён", unavailable: "Недоступно", unknown: "Нет данных", "not-configured": "Не настроено" },
  backupAttempts: { passed: "Успешно", running: "Выполняется", warning: "С предупреждениями", failed: "Ошибка", unknown: "Неизвестно" },
  events: {
    "disk.link-lost": "Связь SATA потеряна", "disk.link-recovered": "Связь SATA восстановлена",
    "disk.controller-reset": "Сброс контроллера", "disk.read-error": "Ошибка чтения", "disk.write-error": "Ошибка записи",
    "disk.filesystem-error": "Ошибка файловой системы", "disk.read-only": "Файловая система перешла в режим чтения", "disk.smart": "Проверка SMART",
  },
};

export function incidentCopy(locale: string) {
  return locale === "ru" ? ru : en;
}

export function incidentTimeFormat(locale: string) {
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-GB", {
    timeZone: "Europe/Moscow", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  });
}

export function incidentTitle(kind: string, copy: ReturnType<typeof incidentCopy>) {
  if (kind === "storage.thin-pool-data") return copy.poolDataFull;
  if (kind === "storage.thin-pool-metadata") return copy.poolMetadataFull;
  if (kind === "host.boot") return copy.hostBoot;
  if (kind === "disk.read-latency") return copy.diskReadLatency;
  if (kind === "disk.write-latency") return copy.diskWriteLatency;
  if (kind === "host.swap-activity") return copy.swapActivity;
  if (kind === "source.heartbeat") return copy.sourceSilence;
  if (isDiskErrorEvent(kind)) return copy.events[kind];
  if (kind === "host.cpu-pressure") return copy.cpuPressure;
  if (kind === "host.io-pressure") return copy.ioPressure;
  if (kind === "host.memory-pressure") return copy.memoryPressure;
  if (kind === "host.oom") return copy.oom;
  if (kind === "host.cgroup-oom") return copy.cgroupOom;
  if (kind === "filesystem.mount") return copy.mountLost;
  if (kind === "filesystem.capacity") return copy.capacityLow;
  if (kind === "availability.integration") return copy.sourceFailed;
  if (kind === "availability.docker-api") return copy.dockerApiIssue;
  if (kind === "network.http") return copy.httpIssue;
  if (kind === "media.queue") return copy.mediaQueueIssue;
  if (kind === "availability.exporter") return copy.exporterFailed;
  if (kind === "availability.node") return copy.nodeOffline;
  if (kind === "availability.guest") return copy.guestStopped;
  if (kind === "backup.coverage") return copy.backupIssue;
  if (kind === "disk.smart") return copy.smartRisk;
  if (kind === "docker.container") return copy.dockerUnavailable;
  if (kind === "docker.restart-loop") return copy.dockerRestartLoop;
  if (kind === "docker.restart") return copy.dockerRestart;
  return copy.loss;
}

export function mountStateLabel(state: "matched" | "missing" | "mismatch" | "unknown", copy: ReturnType<typeof incidentCopy>) {
  return { matched: copy.mountMatched, missing: copy.mountMissing, mismatch: copy.mountMismatch, unknown: copy.missing }[state];
}
