import "./globals.css";

import type { Metadata } from "next";

import {
  APPLICATION_NOT_FOUND_METADATA,
  ApplicationNotFound,
} from "@/components/application-not-found";

export const metadata: Metadata = APPLICATION_NOT_FOUND_METADATA;

export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body className="m-0 bg-background font-sans text-foreground">
        <ApplicationNotFound />
      </body>
    </html>
  );
}
