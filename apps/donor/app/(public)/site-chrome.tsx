import { readPublicSite } from "@asym/api/cms/public";
import { isCoreName } from "@asym/auth/core-names";
import { donorAccountAddress } from "@asym/auth/donor-account-zone";
import {
  isPublicReleaseAdmissionOn,
  verifySiteChromeProof,
} from "@asym/auth/release-admission";
import {
  ACCOUNT_TENANT_HEADER,
  NAME_GENERATION_HEADER,
  PATHNAME_HEADER,
  SITE_CHROME_STAMP_HEADER,
  SITE_ID_HEADER,
} from "@asym/auth/request-headers";
import { siteConfig } from "@asym/config/site";
import { pageMetadata } from "@asym/lib/seo";
import {
  CoreFooterIntroduction,
  Footer,
  FooterBrand,
  FooterCredit,
} from "@asym/ui/components/public/footer";
import {
  Navbar,
  NavbarClient,
  SiteFooterBrandSlot,
  SiteFooterMenuSlot,
  SiteFooterCreditSlot,
  SiteNavbar,
  SyncSiteChrome,
} from "@asym/ui/components/public/navbar";
import { headers } from "next/headers";
import { cache } from "react";

import { footerPortalSection, portalHref } from "./website-portal-link";

import type { PublicSite } from "@asym/api/cms/public";
import type { Metadata } from "next";

import { addressName } from "@/lib/address-name";
import {
  CORE_DEFAULT_METADATA,
  NO_APP_ICON,
  organizationMetadata,
} from "@/lib/brand-metadata";
import { initials } from "@/lib/donor-display";
import {
  isProxySkippedPath,
  CANONICAL_ID,
  parsePositiveInteger,
  publicRequestHost,
} from "@/lib/public-release-request";

type ServedSite =
  | { kind: "core" }
  | { kind: "account"; organization: string }
  | { kind: "organization"; host: string; site: PublicSite | null };

export function createSiteChrome(verify: typeof verifySiteChromeProof) {
  const servedSite = cache(async (): Promise<ServedSite> => {
    const requestHeaders = await headers();
    const host = publicRequestHost(requestHeaders);

    if (!host) {
      return { kind: "core" };
    }

    const address = donorAccountAddress(host);

    if (address.kind !== "outside") {
      const tenantId = requestHeaders.get(ACCOUNT_TENANT_HEADER);

      if (
        address.kind !== "label" ||
        !tenantId ||
        !CANONICAL_ID.test(tenantId)
      ) {
        return { kind: "organization", host, site: null };
      }

      return {
        kind: "account",
        organization: await addressName(host, tenantId),
      };
    }

    if (isCoreName(host)) {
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
      !CANONICAL_ID.test(verifiedSiteId) ||
      verifiedGeneration === null ||
      !(await verify(host, pathname, stamp))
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

  async function SiteHeader() {
    const served = await servedSite();

    if (served.kind === "core") {
      return <Navbar />;
    }

    if (served.kind === "account") {
      const portal = await portalHref();

      return (
        <NavbarClient
          siteName={served.organization}
          shortName={initials(served.organization)}
          {...(portal !== null && { homeHref: portal })}
        />
      );
    }

    return <SiteNavbar site={served.site} />;
  }

  async function siteFooterBrand() {
    const served = await servedSite();

    if (served.kind === "core") {
      return (
        <>
          <FooterBrand
            name={siteConfig.name}
            shortName={siteConfig.shortName}
          />
          <CoreFooterIntroduction />
        </>
      );
    }

    if (served.kind === "account") {
      return (
        <FooterBrand
          name={served.organization}
          shortName={initials(served.organization)}
        />
      );
    }

    return <SiteFooterBrandSlot initialName={served.site?.name ?? null} />;
  }

  return { servedSite, SiteHeader, siteFooterBrand };
}

export const { servedSite, SiteHeader, siteFooterBrand } = createSiteChrome(
  verifySiteChromeProof,
);

export async function siteFooterMenu() {
  const served = await servedSite();

  return served.kind === "organization" ? (
    <SiteFooterMenuSlot initialMenu={served.site?.footerMenu ?? []} />
  ) : null;
}

export async function siteFooterCredit() {
  const served = await servedSite();

  if (served.kind === "core") {
    return <FooterCredit />;
  }

  if (served.kind === "account") {
    return null;
  }

  return (
    <SiteFooterCreditSlot initialCredit={served.site?.footerCredit ?? false} />
  );
}

export async function SiteFooter() {
  const [menu, brand, giving, credit] = await Promise.all([
    siteFooterMenu(),
    siteFooterBrand(),
    footerPortalSection(),
    siteFooterCredit(),
  ]);

  return <Footer menu={menu} brand={brand} giving={giving} credit={credit} />;
}

export async function SiteChromeSync() {
  const served = await servedSite();

  if (served.kind !== "organization") {
    return null;
  }

  return <SyncSiteChrome site={served.site} />;
}

function isAbsoluteMetadataTitle(
  title: Metadata["title"],
): title is { absolute: string } {
  return typeof title === "object" && title !== null && "absolute" in title;
}

function isDefaultMetadataTitle(
  title: Metadata["title"],
): title is Extract<Metadata["title"], { default: string }> {
  return typeof title === "object" && title !== null && "default" in title;
}

function isStringMetadataTitle(title: Metadata["title"]): title is string {
  return typeof title === "string";
}

function extractBaseTitle(title: Metadata["title"]): string {
  if (isAbsoluteMetadataTitle(title)) {
    return title.absolute;
  }

  if (isStringMetadataTitle(title)) {
    return title;
  }

  if (isDefaultMetadataTitle(title)) {
    return title.default;
  }

  return "";
}

export async function publicLayoutMetadata(): Promise<Metadata> {
  const served = await servedSite();

  if (served.kind === "core") {
    return CORE_DEFAULT_METADATA;
  }

  if (served.kind === "account") {
    return organizationMetadata(served.organization);
  }

  const siteName = served.site?.name ?? null;
  const openGraph: NonNullable<Metadata["openGraph"]> = { type: "website" };

  if (siteName) {
    openGraph.siteName = siteName;
  }

  const metadata: Metadata = {
    ...NO_APP_ICON,
    title: {
      default: siteName ?? "Page",
      template: "%s",
    },
    openGraph,
  };

  if (siteName) {
    metadata.applicationName = siteName;
  }

  return metadata;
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

  const pageTitle = extractBaseTitle(base.title);
  const description = base.description ?? undefined;
  let title = pageTitle;
  let siteName: string | null;

  if (served.kind === "account") {
    title = `${pageTitle} | ${served.organization}`;
    siteName = served.organization;
  } else {
    siteName = served.site?.name ?? null;
  }

  const openGraph: NonNullable<Metadata["openGraph"]> = {
    type: "website",
    title,
    description,
  };

  if (siteName) {
    openGraph.siteName = siteName;
  }

  const metadata: Metadata = {
    title: { absolute: title },
    description,
    openGraph,
    twitter: {
      card: "summary",
      title,
      description,
    },
  };

  if (siteName) {
    metadata.applicationName = siteName;
  }

  if (base.robots !== undefined && base.robots !== null && base.robots !== "") {
    metadata.robots = base.robots;
  }

  return metadata;
}
