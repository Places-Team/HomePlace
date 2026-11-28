# Progressive device file transfer

## Implementation status

Server tasks 1–3 are implemented locally, without commit, push or deployment.
The deployed server must not be assumed to support this until it advertises
`features.progressiveFiles: true` in `GET /api/link/info`. First delivery is
one Desktop-sent file to Android. Legacy transfers and batches remain unchanged.
All routes use the existing device bearer credential and `share.relay` permission.

## Negotiation

`file.progressive.receive` is a separately approved capability with version `1`.
Version changes are not accepted as an unapproved heartbeat update. Existing
devices do not acquire this capability automatically. The server must expose
target support only from the intersection of live and approved capabilities,
not from its platform name or unapproved reports. `GET /api/link/mobile/share`
adds `progressiveFileVersion: 1 | null` to existing target objects. Select this
path only when both server feature and receiver version are supported. A target
also needs approved `file.receive` and `share.relay`; otherwise use the old flow.

## Canonical HTTP contract

Every operation re-reads both devices and checks revocation, account relationship,
permissions, approved capabilities and expiry. Source requires `share.send`;
target requires `file.receive` and `file.progressive.receive`. Cross-account
sharing requires the target's household opt-in and explicit recipient consent.
Automatic acceptance is restricted to the same account. JSON and chunk responses
are not cacheable. Invalid credentials return `401`, missing permission `403`.

### Create or resume

`POST /api/link/mobile/share/uploads`

```json
{"progressive":true,"requestKey":"a-stable-client-generated-uuid","targetDeviceId":"receiver-id","filename":"driver.exe","mimeType":"application/octet-stream","size":8388618}
```

Persist `requestKey` before the request. It contains 16–80 ASCII letters,
numbers, `_` or `-`, and is unique per source device. Retry the same key after
response loss: it returns the same session without a second offer. Changed
target, sanitized filename, truncated MIME type or size with the same key gives
`409`. A new send requires a new key. Do not combine with `batchFileId`.
Creation returns `201` with the status object below; it atomically persists the
session and queues this early target-scoped `share.offer` before any bytes:

```json
{"type":"file.progressive","sessionId":"session-id","filename":"driver.exe","mimeType":"application/octet-stream","size":8388618,"sourceName":"Work PC","sameAccount":true}
```

No early `transferId` or digest exists. `sameAccount` is server-derived.
Creation enforces file/free-space limits, remaining-byte storage reservations,
three active uploads per source and twenty pending offers per target.
Invalid input is `400`, unavailable target `404`, storage/limit `413`, capacity
`429`. Expired sessions cannot resume. Retention is 24 hours from creation.

### Source and recipient status

`GET /api/link/mobile/share/uploads/{id}` allows only the exact source or target:

```json
{"id":"session-id","size":8388618,"offset":8388608,"uploadedBytes":8388608,"chunkBytes":8388608,"status":"uploading","recipientDecision":"accepted","sha256":null,"expiresAt":"2026-10-08T12:00:00.000Z"}
```

`offset` and `uploadedBytes` are the durable committed source offset.
Statuses are `uploading`, `finalizing`, `complete`, `received`, `failed`,
`canceled`; decisions are `pending`, `accepted`, `rejected`. SHA-256 remains
null until complete and stays in the received tombstone. Unknown, unauthorized,
revoked or expired IDs return `404`. Retries do not extend expiry. A stale
finalization lock is recoverable after one hour; clients must bound retries by
expiry and show waiting/reconnecting instead of indefinite loading.

### Recipient decision and verified receipt

`POST /api/link/mobile/share/uploads/{id}/decision`

- `{"action":"accept"}` records explicit acceptance; a repeat is safe.
- `{"action":"accept","automatic":true}` is allowed only for the same account.
  Clients may use it only with their existing seamless-receiving opt-in enabled.
  Household offers always require explicit consent.
- `{"action":"reject"}` sets canceled/rejected and removes chunks and offer.
- `{"action":"received","size":8388618,"sha256":"<64 lowercase hex>"}` requires
  accepted, complete state and the matching final length/digest. Only send this
  after the platform confirms saving the verified file. It removes encrypted
  chunks/key, retains a received tombstone, and is safe to repeat.

Success is `200 {"ok":true}`; malformed input `400`; unavailable/conflicting
state, wrong target or digest mismatch `404`. Heartbeat event acknowledgment
does not mean recipient acceptance.

### Upload chunks

`PATCH /api/link/mobile/share/uploads/{id}` is source-only. Send raw bytes with
`x-upload-offset` and `Content-Length`. Nonfinal chunks are exactly 8 MiB; the
last chunk is the exact remaining declared length. Offsets are 8 MiB boundaries.
Success: `200 {"offset":<nextOffset>}`. Retrying an already committed offset:
`409 {"error":"offset mismatch","offset":<committedOffset>,"status":409}`;
resume at that offset or GET status. A durable file written before SQLite
advanced its offset accepts only a byte-identical retry. Changed bytes never
overwrite a committed chunk. Invalid length/offset is `400`; oversized body
`413`; unavailable/nonuploading sessions reject further writes.

Chunks are AES-GCM authenticated with session/offset binding, synced and
atomically published before the SQLite offset advances.

### Receive chunks

`GET /api/link/mobile/share/uploads/{id}/chunks?offset={offset}` is target-only,
after acceptance. Offset is an 8 MiB boundary or exactly the final size.

- `200`: authenticated raw bytes, `Content-Length`, `Content-Type:
  application/octet-stream`, `x-homeplace-next-offset`. Append only at the
  expected private local offset; identical retries return identical bytes.
- `202`: `{"status":202,"waiting":true,"offset":...,"uploadedBytes":...}` with
  `Retry-After: 2`. The chunk is not committed, or finalization is pending.
  This is not EOF, even if the uploaded byte count equals size.
- `204`: finalized EOF at exactly size. Still verify the complete status/digest.
- `409`: invalid/nonboundary/out-of-range offset.
- `404`: no access, no acceptance, expired or revoked session.
- `410`: canceled, failed, received session or corrupted authenticated chunk.

Disk files without a committed SQLite offset remain private. Chunks are bounded
to 8 MiB and authenticated before returning bytes. Keep partial files private;
after restart verify/recompute the local prefix digest and resume its aligned
offset. A chunk integrity failure ends the session rather than returning data.

### Finalize and cancel

Source calls `POST /api/link/mobile/share/uploads/{id}` when offset equals size.
No body is needed. Incomplete/concurrent finalization is `409`; failed/canceled
state `410`. Success and successful retries return `201`:

```json
{"id":"session-id","status":"complete","size":8388618,"sha256":"<64 lowercase hex>"}
```

All fields above are mandatory. The server hashes authenticated chunks
sequentially, without a second full-file copy, and retains them until receipt
or expiry. Finalization retry after receipt returns the same complete digest.
Sender should compare this with its own streamed digest. Receiver must wait for
complete, verify full size/digest and successfully save before acknowledging.
Receiving the final byte alone never authorizes opening/installing the file.

`DELETE /api/link/mobile/share/uploads/{id}` allows the exact source or target
to cancel a progressive session. Success/repeat cancellation is `204`, otherwise
`404`. Status becomes canceled; no more reads/writes. Legacy recipient
cancellation remains unavailable. Terminal metadata remains until expiry so
both sides can see the outcome. Upload maintenance prunes expired data/offers.

Android background scheduling may delay delivery. Do not promise instant
lock-screen transfer or claim server tests prove a real Desktop-to-Android flow.

## Migration

`node scripts/migrate-progressive-upload-sessions.mjs` adds `progressive`,
`recipientDecision`, `sha256`, `progressiveRequestKey` and its source-scoped
unique index to `LinkUploadSession` without replacing the
table or dropping its indexes. It refuses conflicting column definitions
or duplicate request identities, creates a private SQLite backup, checks integrity
and preserves row count.
Old rows retain `progressive = false` and their previous behavior.

Run the migration on a copied database first. Do not run schema push with data
loss against production. The container runs this migration before schema sync,
refusing startup on failure. Publishing requires a copied-production-DB rehearsal
and rollback image; neither live migration nor deployment has been performed.

Verification: `node scripts/test-progressive.mjs` exercises disposable SQLite and
real route handlers; `node scripts/run-plant-tests.mjs batches` checks old batches.
Real client early reception, resumed downloads, platform saving and background
timing still require Desktop/Android implementations and a runtime test.
