import { siteConfig } from "@asym/config/site";

import type { Metadata } from "next";

const SITE_URL = siteConfig.url;

export function createMetadata({
  title,
  description,
  path = "",
  image,
  noIndex = false,
  type = "website",
  publishedTime,
  modifiedTime,
  authors,
}: {
  title: string;
  description: string;
  path?: string;
  image?: string;
  noIndex?: boolean;
  type?: "website" | "article";
  publishedTime?: string;
  modifiedTime?: string;
  authors?: string[];
}): Metadata {
  const url = `${SITE_URL}${path}`;
  const ogImage = image || siteConfig.ogImage;

  return {
    title,
    description,
    alternates: {
      canonical: url,
    },
    openGraph: {
      title,
      description,
      url,
      siteName: siteConfig.name,
      locale: siteConfig.locale,
      type,
      ...(type === "article" && {
        publishedTime,
        modifiedTime,
        authors,
      }),
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage],
      creator: siteConfig.social.twitter,
    },
    ...(noIndex && {
      robots: {
        index: false,
        follow: false,
      },
    }),
  };
}

export function createWorkerMetadata({
  name,
  location,
  description,
  id,
  image,
}: {
  name: string;
  location: string;
  description: string;
  id: string;
  image?: string;
}): Metadata {
  const title = `Support ${name} - Missionary in ${location}`;
  const metaDescription = `Partner with ${name} serving in ${location}. ${description.slice(0, 120)}...`;
  const url = `${SITE_URL}/workers/${id}`;
  const ogImage = image || siteConfig.ogImage;

  return {
    title,
    description: metaDescription,
    alternates: {
      canonical: url,
    },
    openGraph: {
      title,
      description: metaDescription,
      url,
      siteName: siteConfig.name,
      locale: siteConfig.locale,
      type: "profile",
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          alt: `${name} - Field Worker`,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: metaDescription,
      images: [ogImage],
      creator: siteConfig.social.twitter,
    },
  };
}

export const pageMetadata = {
  privacy: createMetadata({
    title: "Privacy Policy",
    description:
      "Review the donor application's privacy policy for account, payment, donation, and technical data handling.",
    path: "/privacy",
  }),

  terms: createMetadata({
    title: "Terms of Service",
    description:
      "Review the donor application terms of service covering platform use, accounts, and donation-related transactions.",
    path: "/terms",
  }),

  cookies: createMetadata({
    title: "Cookie Policy",
    description:
      "Review the donor application cookie policy, including essential-cookie defaults and the present consent scope.",
    path: "/cookies",
  }),

  checkout: createMetadata({
    title: "Complete Your Donation",
    description: "Review the recipient and amount before completing your gift.",
    path: "/checkout",
    noIndex: true,
  }),
};
