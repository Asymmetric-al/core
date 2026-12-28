import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Conversation from Support" };

export default function Page() {
  return <PageClient />;
}
