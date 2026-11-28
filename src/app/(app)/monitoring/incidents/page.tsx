import { redirect } from "next/navigation";

export default function IncidentJournalPage() {
  redirect("/monitoring?view=incidents");
}
