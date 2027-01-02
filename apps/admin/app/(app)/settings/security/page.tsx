import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Security" };

export default function Page() {
  return <PageClient />;
}
