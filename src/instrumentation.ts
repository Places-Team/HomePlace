/** Personal schedules start on server boot, including mobile-only installations. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startDeviceCleanup } = await import("./lib/linkDeviceRemoval");
    await startDeviceCleanup();
    const { startPlantReminderScheduler } = await import(
      "./lib/plantReminders"
    );
    startPlantReminderScheduler();
    const { startAvailabilityCollector } = await import("./lib/incidents/collectAvailability");
    startAvailabilityCollector();
    const { startBackupCollector } = await import("./lib/incidents/collectBackups");
    startBackupCollector();
    const { startIncidentNotificationWorker } = await import("./lib/incidents/dispatch");
    startIncidentNotificationWorker();
    const { startSmartCollector } = await import("./lib/smart");
    startSmartCollector();
    const { startContainerHealthCollector } = await import("./lib/containerHealth");
    startContainerHealthCollector();
    const { startMediaQueueCollector } = await import("./lib/incidents/mediaQueue");
    startMediaQueueCollector();
  }
}
