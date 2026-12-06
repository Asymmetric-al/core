import { Footer } from "@asym/ui/components/public/footer";
import { SiteNavbar } from "@asym/ui/components/public/navbar";
import { Suspense } from "react";

import { SiteFooterBrand, SiteHeader } from "./site-chrome";
import { FooterPortalSection } from "./website-portal-link";

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <Suspense fallback={<SiteNavbar site={null} />}>
        <SiteHeader />
      </Suspense>
      <main id="main-content" tabIndex={-1} className="outline-none">
        {children}
      </main>
      <Footer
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
      />
    </>
  );
}
