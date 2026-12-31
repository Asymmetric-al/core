import { siteConfig } from "@asym/config/site";

import type { Metadata } from "next";

export const CORE_DEFAULT_METADATA: Metadata = {
  metadataBase: new URL(siteConfig.url),
  applicationName: siteConfig.name,
  title: {
    default: `${siteConfig.name} | ${siteConfig.tagline}`,
    template: `%s | ${siteConfig.name}`,
  },
  icons: { icon: "/icon.svg" },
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

export const NO_APP_ICON: Metadata = { icons: { icon: "data:," } };

export function organizationMetadata(organization: string): Metadata {
  return {
    ...NO_APP_ICON,
    applicationName: organization,
    title: { default: organization, template: `%s | ${organization}` },
    openGraph: { type: "website", siteName: organization },
  };
}
