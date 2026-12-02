import { pageMetadata, FAQJsonLd, BreadcrumbJsonLd } from "@asym/lib/seo";

import { FAQPageClient } from "./faq-client";
import { FAQ_DATA } from "./faq-data";

import type { Metadata } from "next";

export const metadata: Metadata = pageMetadata.faq;

export default function FAQPage() {
  return (
    <>
      <FAQJsonLd questions={FAQ_DATA} />
      <BreadcrumbJsonLd
        items={[
          { name: "Home", href: "/" },
          { name: "FAQ", href: "/faq" },
        ]}
      />
      <FAQPageClient />
    </>
  );
}
