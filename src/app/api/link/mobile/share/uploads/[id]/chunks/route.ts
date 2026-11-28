import { NextResponse } from "next/server";
import { authorizeMobile } from "@/lib/linkMobile";
import { readProgressiveChunk } from "@/lib/linkProgressiveTransfers";

const headers = { "cache-control": "no-store" };
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await authorizeMobile(request, "share.relay");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
  const { id } = await context.params;
  const rawOffset = new URL(request.url).searchParams.get("offset");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || rawOffset === null || !/^(0|[1-9]\d{0,10})$/.test(rawOffset)) return NextResponse.json({ error: "invalid upload id or offset" }, { status: 400, headers });
  const result = await readProgressiveChunk(id, auth.device.id, Number(rawOffset));
  if (result.status === 200) return new Response(new Uint8Array(result.bytes), { headers: {
    ...headers, "content-type": "application/octet-stream", "content-length": String(result.bytes.length), "x-homeplace-next-offset": String(result.nextOffset),
  } });
  if (result.status === 204) return new Response(null, { status: 204, headers });
  if (result.status === 202) return NextResponse.json(result, { status: 202, headers: { ...headers, "retry-after": "2" } });
  return NextResponse.json(result, { status: result.status, headers });
}
