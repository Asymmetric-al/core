import { renderEvePage } from "./render-page";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Eve operations",
  description:
    "Observe and control Eve governance state before autonomous operation.",
};

export default async function Page() {
  return await renderEvePage();
}
