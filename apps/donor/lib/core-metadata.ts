import { isCoreName } from "@asym/auth/core-names";
import { siteConfig } from "@asym/config/site";
import { headers } from "next/headers";

import { publicRequestHost } from "./public-release-request";

import type { Metadata } from "next";

export const CORE_DEFAULT_METADATA: Metadata = {
  metadataBase: new URL(siteConfig.url),
  applicationName: siteConfig.name,
  title: {
    default: `${siteConfig.name} | ${siteConfig.tagline}`,
    template: `%s | ${siteConfig.name}`,
  },
  description: siteConfig.description,
  keywords: [...siteConfig.keywords],
  authors: [{ name: siteConfig.name, url: siteConfig.url }],
  creator: siteConfig.name,
  publisher: siteConfig.name,
  openGraph: {
    type: "website",
    locale: siteConfig.locale,
    siteName: siteConfig.name,
    title: `${siteConfig.name} | ${siteConfig.tagline}`,
    description: siteConfig.description,
    images: [
      {
        url: siteConfig.ogImage,
        width: 1200,
        height: 630,
        alt: `${siteConfig.name} - ${siteConfig.tagline}`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `${siteConfig.name} | ${siteConfig.tagline}`,
    description: siteConfig.description,
    images: [siteConfig.ogImage],
    creator: siteConfig.social.twitter,
  },
  verification: {
    google: siteConfig.verification.google,
  },
  category: siteConfig.category,
  other: {
    "msvalidate.01": siteConfig.verification.bing || "",
  },
};

export function coreLeafMetadata(leaf: {
  title: string;
  description: string;
}): Metadata {
  return {
    ...CORE_DEFAULT_METADATA,
    title: `${leaf.title} | ${siteConfig.name}`,
    description: leaf.description,
  };
}

export async function hostDefaultMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);

  return !host || isCoreName(host) ? CORE_DEFAULT_METADATA : {};
}

export async function hostLeafMetadata(leaf: {
  title: string;
  description: string;
}): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);

  return !host || isCoreName(host)
    ? coreLeafMetadata(leaf)
    : { title: leaf.title, description: leaf.description };
}
