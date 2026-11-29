export const LINUX_MAINTENANCE_METRIC = "homeplace_linux_maintenance_timestamp_seconds";

type HostSample = { metric: Record<string, string>; value: number };

type HostMaintenance = {
  runningRelease?: string;
  installedRelease?: string;
  rebootRequired?: boolean;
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

  const { installed_release, reboot_required } = snapshots[0].metric;
  return {
    ...result,
    installedRelease: releaseLabel(installed_release),
    rebootRequired: reboot_required === "1" ? true : reboot_required === "0" ? false : undefined,
  };
}
