import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../src/lib/db";
import { beginUpload, appendUploadChunk, finishUpload, cancelUpload, pruneUploadSessions, UPLOAD_CHUNK_BYTES } from "../src/lib/linkResumableUploads";
import { progressiveStatus, decideProgressiveUpload, readProgressiveChunk, acknowledgeProgressiveReceive } from "../src/lib/linkProgressiveTransfers";
import { POST as beginRoute } from "../src/app/api/link/mobile/share/uploads/route";
import { GET as statusRoute, POST as finalRoute } from "../src/app/api/link/mobile/share/uploads/[id]/route";
import { POST as decisionRoute } from "../src/app/api/link/mobile/share/uploads/[id]/decision/route";
import { GET as chunksRoute } from "../src/app/api/link/mobile/share/uploads/[id]/chunks/route";
import { GET as targetsRoute } from "../src/app/api/link/mobile/share/route";
import { writeCommittedChunk } from "../src/lib/linkUploadChunks";

assert.match(process.env.DATABASE_URL ?? "", /^file:\/(?:private\/)?tmp\/homeplace-plants-[A-Za-z0-9]{6}\/test.db$/);

async function main() {
  const owner = await prisma.user.create({ data: { name: "Progressive owner" } });
  const foreign = await prisma.user.create({ data: { name: "Foreign owner" } });
  async function device(name: string, userId = owner.id, progressive = true) {
    const capabilities = JSON.stringify(["share.send", "file.receive", ...(progressive ? ["file.progressive.receive"] : [])].map(name => ({ name, version: 1, constraints: {} })));
    return prisma.linkDevice.create({ data: { name, userId, platform: "linux", platformVersion: "test", appVersion: "test", publicKey: "test", credentialHash: createHash("sha256").update(name.padEnd(48, "x")).digest("hex"),
      permissions: '["share.relay"]', capabilities, approvedCapabilities: capabilities } });
  }
  const sender = await device("source");
  const receiver = await device("target");
  const outsider = await device("other", foreign.id);
  const legacy = await device("legacy", owner.id, false);
  const first = Buffer.alloc(UPLOAD_CHUNK_BYTES, 7), last = Buffer.from("last bytes");
  const all = Buffer.concat([first, last]), size = all.length;
  const input = { source: { ...sender, userId: owner.id }, targetDeviceId: receiver.id, filename: "driver.bin", mimeType: "application/octet-stream", size, progressive: true, requestKey: "progressive-test-001" };
  assert.ok("error" in await beginUpload({ ...input, targetDeviceId: legacy.id }));
  const created = await beginUpload(input);
  assert.ok(!("error" in created));
  if ("error" in created) throw Error(created.error);
  const id = created.id;
  const context = { params: Promise.resolve({ id }) };
  const req = (device: { name: string }, method = "GET", body?: object, query = "") => new Request(`http://localhost/api/link/mobile/share/uploads/${id}${query}`, {
    method, headers: { authorization: `Bearer ${device.name.padEnd(48, "x")}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await chunksRoute(new Request("http://localhost/chunks?offset=0"), context)).status, 401);
  assert.equal((await chunksRoute(req(outsider, "GET", undefined, "?offset=0"), context)).status, 404);
  const targetResponse = await targetsRoute(req(sender));
  const targetJson = await targetResponse.json();
  assert.equal(targetJson.targets.find((target: { id: string }) => target.id === receiver.id).progressiveFileVersion, 1);
  assert.equal(targetJson.targets.find((target: { id: string }) => target.id === legacy.id).progressiveFileVersion, null);
  assert.equal((await statusRoute(req(receiver), context)).status, 200);
  assert.equal((await decisionRoute(req(outsider, "POST", { action: "accept" }), context)).status, 404);
  const viaHttp = await beginRoute(req(sender, "POST", { ...input, source: undefined }));
  assert.equal(viaHttp.status, 201);
  assert.equal((await viaHttp.json()).id, id);
  const event = await prisma.linkDeviceEvent.findFirstOrThrow({ where: { deviceId: receiver.id, kind: "share.offer" } });
  assert.equal(JSON.parse(event.payload).type, "file.progressive");
  assert.equal(JSON.parse(event.payload).sessionId, id);
  assert.equal(JSON.parse(event.payload).sameAccount, true);
  const retry = await beginUpload(input);
  assert.ok(!("error" in retry));
  if (!("error" in retry)) assert.equal(retry.id, id);
  assert.equal(await prisma.linkDeviceEvent.count({ where: { deviceId: receiver.id, kind: "share.offer" } }), 1);
  assert.ok("error" in await beginUpload({ ...input, filename: "different.bin" }));
  assert.equal(await progressiveStatus(id, outsider.id), null);
  assert.equal((await readProgressiveChunk(id, receiver.id, 0)).status, 404);
  assert.equal(await decideProgressiveUpload(id, outsider.id, "accept"), false);
  assert.equal(await decideProgressiveUpload(id, receiver.id, "accept"), true);
  assert.equal((await decisionRoute(req(receiver, "POST", { action: "accept" }), context)).status, 200);
  const waitResponse = await chunksRoute(req(receiver, "GET", undefined, "?offset=0"), context);
  assert.equal(waitResponse.status, 202); assert.equal(waitResponse.headers.get("retry-after"), "2");
  assert.equal((await readProgressiveChunk(id, receiver.id, 0)).status, 202);
  const persisted = await prisma.linkUploadSession.findUniqueOrThrow({ where: { id } });
  await writeCommittedChunk(id, persisted.encryptedKey, 0, first);
  assert.equal((await readProgressiveChunk(id, receiver.id, 0)).status, 202, "durable bytes without committed DB offset are still private");
  assert.deepEqual(await appendUploadChunk(id, sender.id, 0, first), { offset: first.length });
  assert.deepEqual(await appendUploadChunk(id, sender.id, 0, first), { error: "offset mismatch", offset: first.length, status: 409 });
  await prisma.$disconnect();
  assert.equal((await progressiveStatus(id, receiver.id))?.status, "uploading");
  const chunk = await readProgressiveChunk(id, receiver.id, 0);
  assert.equal(chunk.status, 200);
  if ("bytes" in chunk) assert.deepEqual(chunk.bytes, first);
  const httpChunk = await chunksRoute(req(receiver, "GET", undefined, "?offset=0"), context);
  assert.equal(httpChunk.status, 200);
  assert.equal(httpChunk.headers.get("cache-control"), "no-store");
  assert.equal(httpChunk.headers.get("x-homeplace-next-offset"), String(first.length));
  assert.deepEqual(Buffer.from(await httpChunk.arrayBuffer()), first);
  const repeated = await readProgressiveChunk(id, receiver.id, 0);
  if ("bytes" in repeated) assert.deepEqual(repeated.bytes, first); else assert.fail("retry must return committed bytes");
  assert.equal((await readProgressiveChunk(id, receiver.id, 1)).status, 409);
  assert.equal((await readProgressiveChunk(id, receiver.id, first.length)).status, 202);
  assert.ok("error" in await finishUpload(id, { ...sender, userId: owner.id }));
  await prisma.linkDevice.update({ where: { id: receiver.id }, data: { permissions: "[]" } });
  assert.equal((await readProgressiveChunk(id, receiver.id, 0)).status, 404);
  await prisma.linkDevice.update({ where: { id: receiver.id }, data: { permissions: '["share.relay"]' } });
  await appendUploadChunk(id, sender.id, first.length, last);
  const final = await finishUpload(id, { ...sender, userId: owner.id });
  assert.ok(!("error" in final));
  const sha256 = createHash("sha256").update(all).digest("hex");
  assert.equal((await progressiveStatus(id, receiver.id))?.sha256, sha256);
  assert.deepEqual(await finishUpload(id, { ...sender, userId: owner.id }), final);
  const finalizedHttp = await finalRoute(req(sender, "POST"), context);
  assert.equal(finalizedHttp.status, 201);
  assert.deepEqual(await finalizedHttp.json(), { id, status: "complete", size, sha256 });
  assert.equal(await prisma.linkFileTransfer.count(), 0, "must not create a second full-size transfer");
  assert.equal(await acknowledgeProgressiveReceive(id, receiver.id, size, "0".repeat(64)), false);
  assert.equal(await acknowledgeProgressiveReceive(id, receiver.id, size, sha256), true);
  assert.equal(await acknowledgeProgressiveReceive(id, receiver.id, size, sha256), true);
  assert.equal((await readProgressiveChunk(id, receiver.id, 0)).status, 410);
  assert.equal((await chunksRoute(req(receiver, "GET", undefined, "?offset=0"), context)).status, 410);

  for (const action of ["reject", "cancel", "expire", "corrupt"] as const) {
    const session = await beginUpload({ ...input, requestKey: `progressive-${action}-001` });
    if ("error" in session) throw Error(session.error);
    await decideProgressiveUpload(session.id, receiver.id, "accept");
    await appendUploadChunk(session.id, sender.id, 0, first);
    if (action === "reject") assert.equal(await decideProgressiveUpload(session.id, receiver.id, "reject"), true);
    if (action === "cancel") assert.equal(await cancelUpload(session.id, sender.id), true);
    if (action === "expire") {
      await prisma.linkUploadSession.update({ where: { id: session.id }, data: { expiresAt: new Date(0) } });
      await pruneUploadSessions();
    }
    if (action === "corrupt") {
      const file = path.join(process.env.DATA_DIR!, "link-upload-sessions", session.id, "0");
      const encrypted = await readFile(file); encrypted[15] ^= 1; await writeFile(file, encrypted);
      assert.equal((await readProgressiveChunk(session.id, receiver.id, 0)).status, 410);
      assert.equal((await progressiveStatus(session.id, receiver.id))?.status, "failed");
    } else assert.notEqual((await readProgressiveChunk(session.id, receiver.id, 0)).status, 200);
  }
  await prisma.linkDevice.update({ where: { id: outsider.id }, data: { allowHouseholdShares: true } });
  const household = await beginUpload({ ...input, targetDeviceId: outsider.id, requestKey: "household-test-001" });
  if ("error" in household) throw Error(household.error);
  assert.equal(await decideProgressiveUpload(household.id, outsider.id, "accept", true), false);
  assert.equal(await decideProgressiveUpload(household.id, outsider.id, "accept"), true);
  assert.equal(await cancelUpload(household.id, sender.id), true);
  const revoked = await beginUpload({ ...input, requestKey: "revoked-source-001" });
  if ("error" in revoked) throw Error(revoked.error);
  await decideProgressiveUpload(revoked.id, receiver.id, "accept");
  await appendUploadChunk(revoked.id, sender.id, 0, first);
  await prisma.linkDevice.update({ where: { id: sender.id }, data: { revokedAt: new Date() } });
  assert.equal(await progressiveStatus(revoked.id, receiver.id), null);
  assert.equal((await readProgressiveChunk(revoked.id, receiver.id, 0)).status, 404);
  console.log("PASS: early committed chunks, consent, ownership, idempotency, integrity, cancellation and expiry");
}
void main().finally(() => prisma.$disconnect());
