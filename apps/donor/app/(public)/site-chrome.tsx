import { readPublicSite } from "@asym/api/cms/public";
import { isCoreName } from "@asym/auth/core-names";
import {
  isPublicReleaseAdmissionOn,
  verifySiteChromeProof,
} from "@asym/auth/release-admission";
import {
  NAME_GENERATION_HEADER,
  PATHNAME_HEADER,
  SITE_CHROME_STAMP_HEADER,
  SITE_ID_HEADER,
} from "@asym/auth/request-headers";
import { siteConfig } from "@asym/config/site";
import { pageMetadata } from "@asym/lib/seo";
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
import type { Metadata } from "next";

import { CORE_DEFAULT_METADATA } from "@/lib/core-metadata";
import {
  isProxySkippedPath,
  publicRequestHost,
} from "@/lib/public-release-request";

type ServedSite =
  | { kind: "core" }
  | { kind: "organization"; host: string; site: PublicSite | null };

const CANONICAL_SITE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

function parsePositiveInteger(value: string | null): number | null {
  if (value === null || !POSITIVE_INTEGER.test(value)) {
    return null;
  }

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) ? parsed : null;
}

export const servedSite = cache(async (): Promise<ServedSite> => {
  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);

  if (!host || isCoreName(host)) {
    return { kind: "core" };
  }

  if (!isPublicReleaseAdmissionOn()) {
    return { kind: "organization", host, site: null };
  }

  const pathname = requestHeaders.get(PATHNAME_HEADER);
  const stamp = requestHeaders.get(SITE_CHROME_STAMP_HEADER);
  const verifiedSiteId = requestHeaders.get(SITE_ID_HEADER);

  const verifiedGeneration = parsePositiveInteger(
    requestHeaders.get(NAME_GENERATION_HEADER),
  );

  if (
    !pathname ||
    isProxySkippedPath(pathname) ||
    !verifiedSiteId ||
    !CANONICAL_SITE_ID.test(verifiedSiteId) ||
    verifiedGeneration === null ||
    !(await verifySiteChromeProof(host, pathname, stamp))
  ) {
    return { kind: "organization", host, site: null };
  }

  const site = await readPublicSite(host);

  if (
    !site ||
    site.siteId !== verifiedSiteId ||
    site.generation !== verifiedGeneration
  ) {
    return { kind: "organization", host, site: null };
  }

  return { kind: "organization", host, site };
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

  if (served.kind !== "organization") {
    return null;
  }

  return <SyncSiteChrome site={served.site} />;
}

export async function publicLayoutMetadata(): Promise<Metadata> {
  const served = await servedSite();

  if (served.kind === "core") {
    return CORE_DEFAULT_METADATA;
  }

  const siteName = served.site?.name ?? null;

  return {
    title: {
      default: siteName ?? "Page",
      template: "%s",
    },
    ...(siteName ? { applicationName: siteName } : {}),
    openGraph: {
      type: "website",
      ...(siteName ? { siteName } : {}),
    },
  };
}

export async function publicLeafMetadata(
  key: keyof typeof pageMetadata,
): Promise<Metadata> {
  const base = pageMetadata[key];
  const served = await servedSite();

  if (served.kind === "core") {
    return {
      ...base,
      twitter: {
        ...base.twitter,
        creator: siteConfig.social.twitter,
      },
    };
  }

  const title =
    typeof base.title === "object" && base.title && "absolute" in base.title
      ? base.title.absolute
      : String(base.title ?? "");

  const description = base.description ?? undefined;
  const siteName = served.site?.name ?? null;

  return {
    title: { absolute: title },
    ...(siteName ? { applicationName: siteName } : {}),
    description,
    openGraph: {
      type: "website",
      title,
      description,
      ...(siteName ? { siteName } : {}),
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
    ...(base.robots ? { robots: base.robots } : {}),
  };
}
