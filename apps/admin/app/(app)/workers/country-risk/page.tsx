import type { Metadata } from "next";

import { CountryRiskPage } from "@/features/mission-control/workers/country-risk";

export const metadata: Metadata = { title: "Country risk" };

export default function Page() {
  return <CountryRiskPage />;
}
