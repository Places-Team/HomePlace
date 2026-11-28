# Retained Linux kernel observations

HomePlace accepts typed observations from a source with its own credential. The reader walks the retained kernel journal with a cursor and submits only recognized disk evidence. It sends no raw kernel messages. Use read access to the journal on the machine that generated the events, such as the Proxmox host for SATA events on a physical disk. A guest kernel journal provides a different view.

Set `HOMEPLACE_MONITOR_SOURCES` to a JSON object mapping source IDs to lowercase SHA-256 digests of their tokens. A token is 32 random bytes encoded as unpadded base64url. Store the original token in a file readable only by the collector. Schedule a single invocation at a time and use a private directory for the persistent state file.

The reader requires Node.js 20.10 or later and `journalctl` with forward `--lines=+N` and JSON cursor support. Run `node scripts/monitoring/read-linux-journal.mjs /path/to/collector.json` with configuration in this form:

```json
{
  "sourceId": "pve-kernel",
  "serverUrl": "https://homeplace.example",
  "tokenFile": "/var/lib/homeplace-monitor/token",
  "stateFile": "/var/lib/homeplace-monitor/state.json",
  "resourceMap": {
    "ata2": "disk:vault"
  }
}
```

Verify the mapping on the source host before enabling collection. Review it after hardware or enumeration changes. Add explicit resource mappings for device-name messages when needed. The reader posts up to 100 entries per invocation and resumes in order. If a response is lost, it retries the persisted batch with the same checkpoint. If retention removes the cursor, it records a gap and starts from the oldest retained entry. If local state is lost while HomePlace still has the checkpoint, restore local state or provision a new source identity. Historical replay preserves incident evidence and suppresses new alerts for those observations.

This collector records SATA link, controller reset, read/write, and supported ext4 observations. A user-visible incident is currently projected for a SATA loss and recovery. Other evidence is retained for subsequent journal projections. A successful SMART test does not erase a recorded SATA outage.
