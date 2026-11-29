import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import MediaLoading from "./MediaLoading";
import { pageUser } from "@/lib/pageUser";
import { dict } from "@/i18n";
import { mediaRequestsLoginHref, readMediaRequestView } from "@/lib/mediaPagination";
import {
  discoverMedia,
  jellyfinLibrary,
  jellyfinProfiles,
  listDownloads,
  listMediaRequestPage,
  mediaAutomationTasks,
  mediaServiceIssues,
} from "@/lib/media";
import { servicesForDisplay } from "@/lib/services";
import { MediaLibrary } from "@/components/media/MediaLibrary";
import { watchHistory } from "@/lib/watchHistory";

export const dynamic = "force-dynamic";

function within<T>(
  promise: Promise<T>,
  fallback: T,
  milliseconds = 4000,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) =>
      setTimeout(() => resolve(fallback), milliseconds),
    ),
  ]);
}

export default async function MediaPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string | string[]; filter?: string | string[] }> }) {
  const { tab: requestedTab, q, filter } = await searchParams;
  const requestView = readMediaRequestView(q, filter);
  const initialTab = requestedTab === "requests" || requestedTab === "downloads" || requestedTab === "history" || requestedTab === "library" || requestedTab === "health" ? requestedTab : "discover";
  const user = await pageUser(initialTab === "requests" ? mediaRequestsLoginHref(requestView) : "/login?next=media");
  return (
    <AppShell user={user}>
      <Suspense fallback={<MediaLoading />}>
        <MediaContent user={user} initialTab={initialTab} requestView={requestView} />
      </Suspense>
    </AppShell>
  );
}

async function MediaContent({ user, initialTab, requestView }: {
  user: Awaited<ReturnType<typeof pageUser>>;
  initialTab: React.ComponentProps<typeof MediaLibrary>["initialTab"];
  requestView: ReturnType<typeof readMediaRequestView>;
}) {
  const d = dict(user.locale);
  const services = await servicesForDisplay();
  const [
    discover,
    library,
    requests,
    downloads,
    history,
    profiles,
    serviceIssues,
    automationTasks,
  ] = await Promise.all([
    initialTab === "discover"
      ? within(discoverMedia({ locale: user.locale === "ru" ? "ru" : "en" }), {
        configured: !!services.overseerr.url,
        unavailable: true,
        page: 1,
        pages: 1,
        items: [],
      })
      : Promise.resolve({
        configured: !!services.overseerr.url,
        page: 1,
        pages: 1,
        items: [],
      }),
    within(jellyfinLibrary(user.jellyfinUserId ?? undefined), {
      configured: !!(services.jellyfin.url || services.jellyfin.localUrl),
      items: [],
    }),
    within(listMediaRequestPage(), null),
    within(listDownloads(), {
      configured: !!services.qbittorrent.url,
      items: [],
      unavailable: !!services.qbittorrent.url,
    }),
    watchHistory(user.id),
    within(jellyfinProfiles(), []),
    within(mediaServiceIssues(), []),
    within(mediaAutomationTasks(), []),
  ]);

  return (
    <MediaLibrary
      key={initialTab}
      d={d}
      initialTab={initialTab}
      initialDiscover={discover}
      library={library}
      requests={requests?.requests ?? []}
      initialRequestOffset={requests?.nextOffset ?? null}
      initialRequestTotal={requests?.total ?? null}
      initialRequestView={requestView}
      downloads={downloads}
      initialHistory={history}
      jellyfinProfiles={profiles}
      initialServiceIssues={serviceIssues}
      initialAutomationTasks={automationTasks}
      jellyfinUserId={user.jellyfinUserId ?? ""}
      jellyfin={{
        url: services.jellyfin.url,
        localUrl: services.jellyfin.localUrl,
        appUrl: services.jellyfin.appUrl,
      }}
      canManage={user.role !== "viewer"}
    />
  );
}
