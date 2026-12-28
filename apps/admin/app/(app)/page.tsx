import { Suspense } from "react";

import { HomeSkeleton, renderDashboard } from "./dashboard-home";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Home" };

async function DashboardContent() {
  return await renderDashboard();
}

export default function MissionControlDashboard() {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <DashboardContent />
    </Suspense>
  );
}
