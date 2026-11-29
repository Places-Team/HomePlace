export const LINUX_MAINTENANCE_METRIC = "homeplace_linux_maintenance_timestamp_seconds";

export const LINUX_APT_INDEX_METRIC = "homeplace_linux_apt_index_timestamp_seconds";
export const LINUX_PENDING_UPGRADES_METRIC = "homeplace_linux_pending_package_upgrades";

type HostSample = { metric: Record<string, string>; value: number };

type HostMaintenance = {
  runningRelease?: string;
  installedRelease?: string;
  rebootRequired?: boolean;
  pendingUpgrades?: number;
};

const releaseLabel = (value: string | undefined) =>
  value && /^[\w.+-]{1,100}$/.test(value) ? value : undefined;

export function readHostMaintenance(samples: readonly HostSample[], now = Date.now() / 1000): HostMaintenance {
  const running = new Set(samples.filter(({ metric }) => metric.__name__ === "node_uname_info")
    .map(({ metric }) => releaseLabel(metric.release)).filter(Boolean));
  const snapshots = samples.filter(({ metric, value }) =>
    metric.__name__ === LINUX_MAINTENANCE_METRIC &&
    Number.isFinite(value) && value >= now - 900 && value <= now + 30);
  const result: HostMaintenance = running.size === 1 ? { runningRelease: [...running][0] } : {};
  if (snapshots.length !== 1) return result;

  const snapshot = snapshots[0];
  const { installed_release, reboot_required, instance, job } = snapshot.metric;
  const fromTarget = (name: string) => samples.filter(({ metric }) =>
    metric.__name__ === name && metric.instance === instance && metric.job === job);
  const index = fromTarget(LINUX_APT_INDEX_METRIC);
  const counts = fromTarget(LINUX_PENDING_UPGRADES_METRIC);
  if (index.length === 1 && counts.length === 1 &&
      index[0].value >= now - 86_400 && index[0].value <= snapshot.value &&
      Number.isSafeInteger(counts[0].value) && counts[0].value >= 0) {
    result.pendingUpgrades = counts[0].value;
  }
  return {
    ...result,
    installedRelease: releaseLabel(installed_release),
    rebootRequired: reboot_required === "1" ? true : reboot_required === "0" ? false : undefined,
  };
}
