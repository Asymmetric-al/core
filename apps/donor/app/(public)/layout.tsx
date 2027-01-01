import { Footer } from "@asym/ui/components/public/footer";
import {
  SiteChromeProvider,
  SiteNavbar,
} from "@asym/ui/components/public/navbar";
import { Suspense } from "react";

import { publicLayoutMetadata, SiteFooter, SiteHeader } from "./site-chrome";

import type { Metadata } from "next";

export async function generateMetadata(): Promise<Metadata> {
  return await publicLayoutMetadata();
}

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SiteChromeProvider>
      <Suspense fallback={<SiteNavbar site={null} />}>
        <SiteHeader />
      </Suspense>
      <main id="main-content" tabIndex={-1} className="outline-none">
        {children}
      </main>
      <Suspense fallback={<Footer credit={null} />}>
        <SiteFooter />
      </Suspense>
    </SiteChromeProvider>
  );
}
