import { AppShell } from "@/components/AppShell";
import { pageUser } from "@/lib/pageUser";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  return <AppShell user={await pageUser()}>{children}</AppShell>;
}
