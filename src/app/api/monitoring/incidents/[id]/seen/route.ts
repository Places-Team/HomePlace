import { canEdit } from "@/lib/auth";
import { appUrl, settings } from "@/lib/config";
import { markSeen } from "@/lib/incidents/review";
import { validIncidentId } from "@/lib/incidents/reviewPath";
import { isSameOriginRequest } from "@/lib/security";
import { currentUser } from "@/lib/session";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request.headers, appUrl(), settings.trustProxyHeaders())) {
    return new Response(null, { status: 403 });
  }
  const user = await currentUser();
  if (!user) return new Response(null, { status: 401 });
  if (!canEdit(user)) return new Response(null, { status: 403 });
  const { id } = await params;
  if (!validIncidentId(id)) return new Response(null, { status: 400 });

  await markSeen(id);
  return new Response(null, { status: 204 });
}
