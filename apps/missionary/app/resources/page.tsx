import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Resources",
  description: "Guidance your organization offers you.",
};

export default function Page() {
  return <PageClient />;
}
