#!/bin/sh
# Print a node_exporter textfile sample for Debian and Ubuntu hosts.
set -eu
test "$(uname -s)" = Linux
test -r /etc/debian_version
test -d /run && test -x /run
reboot=0
if test -e /run/reboot-required; then reboot=1; fi

release=
for link in /boot/vmlinuz /vmlinuz; do
  if ! kernel=$(readlink -e "$link"); then continue; fi
  case "${kernel##*/}" in
    vmlinuz-*) release=${kernel##*/vmlinuz-}; break ;;
  esac
done
case "$release" in *[!a-zA-Z0-9_.+-]*) release= ;; esac

printf '# TYPE homeplace_linux_maintenance_timestamp_seconds gauge\n'
printf 'homeplace_linux_maintenance_timestamp_seconds{reboot_required="%s",installed_release="%s"} %s\n' \
  "$reboot" "$release" "$(date +%s)"

# The success stamp is stronger evidence than the mtimes of individual lists.
if stamp=$(stat -c %Y /var/lib/apt/periodic/update-success-stamp 2>/dev/null); then
  now=$(date +%s)
  if [ "$stamp" -le "$now" ] && [ "$((now - stamp))" -le 86400 ] &&
     upgrades=$(LC_ALL=C timeout 10s apt list --upgradable 2>/dev/null); then
    count=$(printf '%s\n' "$upgrades" | awk '/\[upgradable from:/ { count++ } END { print count + 0 }')
    printf '# TYPE homeplace_linux_apt_index_timestamp_seconds gauge\n'
    printf 'homeplace_linux_apt_index_timestamp_seconds %s\n' "$stamp"
    printf '# TYPE homeplace_linux_pending_package_upgrades gauge\n'
    printf 'homeplace_linux_pending_package_upgrades %s\n' "$count"
  fi
fi
