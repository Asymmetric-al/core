import { OverviewReport } from "@/features/support-hub/components/reports";
import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";

export default function SupportReportsOverviewPage() {
  return (
    <SupportWorkspaceShell
      section="reports"
      title="Reports overview"
      description="Averages include replies and resolutions after the end date. Wait times are current."
    >
      <OverviewReport />
    </SupportWorkspaceShell>
  );
}

export const metadata = { title: "Overview · Support reports" };
