import { Footer } from "@asym/ui/components/public/footer";
import {
  SiteChromeProvider,
  SiteNavbar,
} from "@asym/ui/components/public/navbar";
import { Suspense } from "react";

import {
  publicLayoutMetadata,
  SiteFooterBrand,
  SiteFooterCredit,
  SiteFooterMenu,
  SiteHeader,
} from "./site-chrome";
import { FooterPortalSection } from "./website-portal-link";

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
      <Footer
        menu={
          <Suspense fallback={null}>
            <SiteFooterMenu />
          </Suspense>
        }
        brand={
          <Suspense fallback={null}>
            <SiteFooterBrand />
          </Suspense>
        }
        giving={
          <Suspense fallback={null}>
            <FooterPortalSection />
          </Suspense>
        }
        credit={
          <Suspense fallback={null}>
            <SiteFooterCredit />
          </Suspense>
        }
      />
    </SiteChromeProvider>
  );
}
