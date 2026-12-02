export const enEvidenceLabels = {
  smartMetrics: { reallocated: "Reallocated sectors", pending: "Pending sectors", uncorrectable: "Uncorrectable sectors", interfaceErrors: "Interface errors", mediaErrors: "NVMe media errors", errorLogEntries: "NVMe error log entries", temperature: "Temperature", wearPercent: "NVMe endurance used" },
  availabilityStates: { online: "Responding", offline: "Offline", running: "Running", stopped: "Stopped", unknown: "No data", "api-unavailable": "API unavailable", "access-denied": "Access denied", "scrape-failed": "Scrape failed", "invalid-response": "Invalid response" },
  mediaQueueStates: { "download-failed": "Download failed", "import-blocked": "Import blocked", downloading: "Downloading", "waiting-import": "Waiting for import", importing: "Importing", imported: "Imported", unknown: "Unknown" },
  mediaQueueReasons: { "path-unavailable": "Path unavailable", "permission-denied": "Access to file denied", "no-importable-files": "No eligible files found" },
  backupStates: { fresh: "Fresh snapshot", overdue: "Overdue", missing: "No snapshot", unknown: "No snapshot evidence" },
  backupComponents: { covered: "Evidence found", missing: "Missing", overdue: "Overdue", unknown: "Not confirmed", excluded: "Excluded" },
};

export const ruEvidenceLabels = {
  smartMetrics: { reallocated: "Переназначенные секторы", pending: "Ожидают переназначения", uncorrectable: "Неисправимые секторы", interfaceErrors: "Ошибки интерфейса", mediaErrors: "Ошибки носителя NVMe", errorLogEntries: "Записи в журнале ошибок NVMe", temperature: "Температура", wearPercent: "Израсходован ресурс NVMe" },
  availabilityStates: { online: "Отвечает", offline: "Недоступен", running: "Работает", stopped: "Остановлено", unknown: "Нет данных", "api-unavailable": "API недоступен", "access-denied": "Доступ запрещён", "scrape-failed": "Ошибка сбора метрик", "invalid-response": "Некорректный ответ" },
  mediaQueueStates: { "download-failed": "Ошибка загрузки", "import-blocked": "Импорт заблокирован", downloading: "Загружается", "waiting-import": "Ожидает импорта", importing: "Импортируется", imported: "Импортировано", unknown: "Неизвестно" },
  mediaQueueReasons: { "path-unavailable": "Путь недоступен", "permission-denied": "Нет доступа к файлу", "no-importable-files": "Подходящих файлов нет" },
  backupStates: { fresh: "Копия свежая", overdue: "Копия просрочена", missing: "Копии нет", unknown: "Копия не подтверждена" },
  backupComponents: { covered: "Подтверждено", missing: "Отсутствует", overdue: "Просрочено", unknown: "Не подтверждено", excluded: "Исключено" },
};
