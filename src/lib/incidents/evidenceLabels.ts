export const enEvidenceLabels = {
  mediaQueueStates: { "download-failed": "Download failed", "import-blocked": "Import blocked", downloading: "Downloading", "waiting-import": "Waiting for import", importing: "Importing", imported: "Imported", unknown: "Unknown" },
  mediaQueueReasons: { "path-unavailable": "Path unavailable", "permission-denied": "Access to file denied", "no-importable-files": "No eligible files found" },
  backupStates: { fresh: "Fresh snapshot", overdue: "Overdue", missing: "No snapshot", unknown: "No snapshot evidence" },
  backupComponents: { covered: "Evidence found", missing: "Missing", overdue: "Overdue", unknown: "Not confirmed", excluded: "Excluded" },
};

export const ruEvidenceLabels = {
  mediaQueueStates: { "download-failed": "Ошибка загрузки", "import-blocked": "Импорт заблокирован", downloading: "Загружается", "waiting-import": "Ожидает импорта", importing: "Импортируется", imported: "Импортировано", unknown: "Неизвестно" },
  mediaQueueReasons: { "path-unavailable": "Путь недоступен", "permission-denied": "Нет доступа к файлу", "no-importable-files": "Подходящих файлов нет" },
  backupStates: { fresh: "Копия свежая", overdue: "Копия просрочена", missing: "Копии нет", unknown: "Копия не подтверждена" },
  backupComponents: { covered: "Подтверждено", missing: "Отсутствует", overdue: "Просрочено", unknown: "Не подтверждено", excluded: "Исключено" },
};
