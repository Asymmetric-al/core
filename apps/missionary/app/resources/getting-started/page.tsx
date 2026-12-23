import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Getting started",
  description: "Suggestions from your organization to help you begin.",
};

export default function Page() {
  return <PageClient />;
}
