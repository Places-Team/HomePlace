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
