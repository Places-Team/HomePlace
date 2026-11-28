const en = {
  title: "Incident journal", active: "Active problems", recovered: "Recent recoveries", recurring: "Recurring",
  coverage: "Source coverage", noSource: "No kernel journal source configured",
  noSourceHint: "Short outages between polls may go unnoticed.", missing: "No data", current: "Receiving data",
  stale: "Stale data", lastGap: "Last journal gap", lastSuccess: "Last received", noneActive: "No recorded active problems",
  noneRecovered: "No recorded recoveries", loss: "Disk connection lost", started: "Started", last: "Last observation",
  restored: "Recovered", source: "Source", impact: "Service impact", unknown: "Unknown", severity: "Severity", critical: "High",
  timeline: "Timeline", repeat: "Loss events", nextAction: "What to check",
  check: "Check the disk connection and power, look for repeat errors, and verify the latest backup.",
  smart: "Latest SMART observation", passed: "Passed", failed: "Failed",
  filesystems: "Filesystems", available: "Available", used: "Used", inodeUsed: "Inodes used", warning: "Warning",
  mountLost: "Expected mount unavailable", capacityLow: "Filesystem capacity low", mountMatched: "Mounted", mountMissing: "Mount missing",
  mountMismatch: "Wrong filesystem", backing: "Backing mount", possibleImpact: "Dependent services", startupRisk: "Services at risk on next start",
  mountCheck: "Check the mount and filesystem identity before writing to this path.",
  capacityCheck: "Check filesystem usage and recent growth. Check inode usage if free space is available.",
  events: {
    "disk.link-lost": "SATA connection lost", "disk.link-recovered": "SATA connection restored",
    "disk.controller-reset": "Controller reset", "disk.read-error": "Read error", "disk.write-error": "Write error",
    "disk.filesystem-error": "Filesystem error", "disk.read-only": "Filesystem switched to read-only", "disk.smart": "SMART check",
  },
};

const ru: typeof en = {
  title: "Журнал инцидентов", active: "Активные проблемы", recovered: "Недавние восстановления", recurring: "Повторяется",
  coverage: "Источники данных", noSource: "Источник журнала ядра не настроен",
  noSourceHint: "Краткие сбои между опросами могут остаться незамеченными.", missing: "Нет данных", current: "Источник отвечает",
  stale: "Данные устарели", lastGap: "Последний пробел в журнале", lastSuccess: "Последние данные", noneActive: "Активных проблем в журнале нет",
  noneRecovered: "Восстановления ещё не записаны", loss: "Потеря связи с диском", started: "Начало", last: "Последнее наблюдение",
  restored: "Восстановилось", source: "Источник", impact: "Влияние на сервисы", unknown: "Неизвестно", severity: "Важность", critical: "Высокая",
  timeline: "Хронология", repeat: "Потери связи", nextAction: "Что проверить",
  check: "Проверьте подключение и питание диска, повторяемость ошибок и свежесть резервной копии.",
  smart: "Последнее наблюдение SMART", passed: "Пройден", failed: "Не пройден",
  filesystems: "Файловые системы", available: "Свободно", used: "Занято", inodeUsed: "Занято inode", warning: "Предупреждение",
  mountLost: "Ожидаемый диск недоступен", capacityLow: "Мало места в файловой системе", mountMatched: "Смонтировано", mountMissing: "Диск не смонтирован",
  mountMismatch: "Смонтирован другой диск", backing: "Фактическая точка монтирования", possibleImpact: "Зависимые сервисы", startupRisk: "Риск при следующем запуске",
  mountCheck: "Проверьте монтирование и идентификатор файловой системы перед записью в эту папку.",
  capacityCheck: "Проверьте расход места и его рост. Если место есть, проверьте свободные inode.",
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
  if (kind === "filesystem.mount") return copy.mountLost;
  if (kind === "filesystem.capacity") return copy.capacityLow;
  return copy.loss;
}

export function mountStateLabel(state: "matched" | "missing" | "mismatch" | "unknown", copy: ReturnType<typeof incidentCopy>) {
  return { matched: copy.mountMatched, missing: copy.mountMissing, mismatch: copy.mountMismatch, unknown: copy.missing }[state];
}
