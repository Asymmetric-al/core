import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Staff documents" };

export default function Page() {
  return <PageClient />;
}
