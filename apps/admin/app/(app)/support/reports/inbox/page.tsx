import { InboxReport } from "@/features/support-hub/components/reports";
import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";

export default function SupportReportsInboxPage() {
  return (
    <SupportWorkspaceShell
      section="reports"
      title="Messages"
      description="Dates apply to emails and resolutions, even on older conversations."
    >
      <InboxReport />
    </SupportWorkspaceShell>
  );
}

export const metadata = { title: "Messages · Support reports" };
