import { DashboardHome } from "@asym/missionary/components/dashboard-home";

import { StartingGuideInvitation } from "@/components/starting-guide-invitation";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { absolute: "Home | Missionary Workspace" },
  description: "Overview of your missionary activity and key metrics.",
};

export default function MissionaryDashboardPage() {
  return <DashboardHome belowHeaderSlot={<StartingGuideInvitation />} />;
}
