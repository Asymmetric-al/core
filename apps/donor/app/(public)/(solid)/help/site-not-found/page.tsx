import { notFound } from "next/navigation";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { absolute: "Page not found" },
  robots: { index: false },
};

export const instant = false;

export default function SiteNotFoundPage(): never {
  notFound();
}
