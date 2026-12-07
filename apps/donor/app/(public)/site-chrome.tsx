import { readPublicSite } from "@asym/api/cms/public";
import { isCoreName } from "@asym/auth/core-names";
import {
  isPublicReleaseAdmissionOn,
  verifySiteChromeProof,
} from "@asym/auth/release-admission";
import {
  PATHNAME_HEADER,
  SITE_CHROME_STAMP_HEADER,
} from "@asym/auth/request-headers";
import { siteConfig } from "@asym/config/site";
import { FooterBrand, FooterCredit } from "@asym/ui/components/public/footer";
import {
  Navbar,
  SiteFooterBrandSlot,
  SiteFooterCreditSlot,
  SiteNavbar,
  SyncSiteChrome,
} from "@asym/ui/components/public/navbar";
import { headers } from "next/headers";
import { cache } from "react";

import type { PublicSite } from "@asym/api/cms/public";

import {
  isProxySkippedPath,
  publicRequestHost,
} from "@/lib/public-release-request";

type ServedSite =
  | { kind: "core" }
  | { kind: "organization"; host: string; site: PublicSite | null };

export const servedSite = cache(async (): Promise<ServedSite> => {
  if (!isPublicReleaseAdmissionOn()) return { kind: "core" };
  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);
  if (!host || isCoreName(host)) return { kind: "core" };
  const pathname = requestHeaders.get(PATHNAME_HEADER);
  const stamp = requestHeaders.get(SITE_CHROME_STAMP_HEADER);
  if (
    !pathname ||
    isProxySkippedPath(pathname) ||
    !(await verifySiteChromeProof(host, pathname, stamp))
  ) {
    return { kind: "organization", host, site: null };
  }
  return { kind: "organization", host, site: await readPublicSite(host) };
});

export async function SiteHeader() {
  const served = await servedSite();
  return served.kind === "core" ? (
    <Navbar />
  ) : (
    <SiteNavbar site={served.site} />
  );
}

export async function SiteFooterBrand() {
  const served = await servedSite();
  if (served.kind === "core") {
    return (
      <FooterBrand name={siteConfig.name} shortName={siteConfig.shortName} />
    );
  }
  return <SiteFooterBrandSlot initialName={served.site?.name ?? null} />;
}

export async function SiteFooterCredit() {
  const served = await servedSite();
  if (served.kind === "core") {
    return <FooterCredit />;
  }
  return (
    <SiteFooterCreditSlot initialCredit={served.site?.footerCredit ?? false} />
  );
}

export async function SiteChromeSync() {
  const served = await servedSite();
  if (served.kind !== "organization") return null;
  return <SyncSiteChrome site={served.site} />;
}
