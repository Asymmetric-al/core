import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Sealed case" };

export default function Page() {
  return <PageClient />;
}
