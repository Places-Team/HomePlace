import { NextResponse } from "next/server";
import { appUrl, settings } from "@/lib/config";
import { boundedJson, checkDeviceActionRateLimit } from "@/lib/linkRequest";
import { addRawMediaRelease, listDownloads } from "@/lib/media";
import { isSameOriginRequest } from "@/lib/security";
import { currentUser } from "@/lib/session";
import { canEdit } from "@/lib/auth";

export async function GET() {
  if (!await currentUser()) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await listDownloads(), { headers: { "cache-control": "private, no-store" } });
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!canEdit(user) || !isSameOriginRequest(request.headers, appUrl(), settings.trustProxyHeaders())) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const body = await boundedJson(request);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "invalid release" }, { status: 400 });
  const { kind, query, releaseId } = body as Record<string, unknown>;
  if ((kind !== "movie" && kind !== "tv") || typeof query !== "string" || !query.trim() ||
      query.length > 160 || typeof releaseId !== "string" || !/^[a-f0-9]{24}$/.test(releaseId)) {
    return NextResponse.json({ error: "invalid release" }, { status: 400 });
  }
  if (!checkDeviceActionRateLimit(user.id, "media-download", 10).allowed) {
    return NextResponse.json({ error: "too many requests" }, { status: 429 });
  }
  const result = await addRawMediaRelease({ kind, query, releaseId });
  return NextResponse.json(result, { status: result.ok ? 202 : 502 });
}
