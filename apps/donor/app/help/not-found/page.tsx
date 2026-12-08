import { notFound } from "next/navigation";

import type { Metadata } from "next";

import { APPLICATION_NOT_FOUND_METADATA } from "@/components/application-not-found";

export const metadata: Metadata = APPLICATION_NOT_FOUND_METADATA;

export const instant = false;

export default function ApplicationNotFoundPage(): never {
  notFound();
}
