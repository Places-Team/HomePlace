import { NextResponse } from "next/server";
import { authorizeMobile } from "@/lib/linkMobile";
import { boundedJson } from "@/lib/linkRequest";
import { decideProgressiveUpload, acknowledgeProgressiveReceive } from "@/lib/linkProgressiveTransfers";

const headers = { "cache-control": "no-store" };
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await authorizeMobile(request, "share.relay");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
  const { id } = await context.params;
  const body = await boundedJson(request);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !body || typeof body !== "object") return NextResponse.json({ error: "invalid decision" }, { status: 400, headers });
  const input = body as Record<string, unknown>;
  let changed = false;
  if (input.automatic !== undefined && typeof input.automatic !== "boolean") return NextResponse.json({ error: "invalid automatic decision" }, { status: 400, headers });
  if (input.action === "accept" || input.action === "reject") changed = await decideProgressiveUpload(id, auth.device.id, input.action, input.automatic === true);
  else if (input.action === "received" && typeof input.size === "number" && Number.isSafeInteger(input.size) && input.size > 0 &&
    typeof input.sha256 === "string" && /^[a-f0-9]{64}$/.test(input.sha256)) {
    changed = await acknowledgeProgressiveReceive(id, auth.device.id, input.size, input.sha256);
  } else return NextResponse.json({ error: "invalid decision" }, { status: 400, headers });
  return changed ? NextResponse.json({ ok: true }, { headers }) : NextResponse.json({ error: "upload unavailable or decision conflicts with state" }, { status: 404, headers });
}
