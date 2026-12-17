import { renderDashboard } from "./dashboard-home";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Home" };

export default async function MissionControlDashboard() {
  return await renderDashboard();
}
