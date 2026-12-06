import { siteConfig } from "@asym/config/site";

import type { Metadata } from "next";

export function createMetadata({
  title,
  description,
  image,
  noIndex = false,
  type = "website",
  publishedTime,
  modifiedTime,
  authors,
}: {
  title: string;
  description: string;
  image?: string;
  noIndex?: boolean;
  type?: "website" | "article";
  publishedTime?: string;
  modifiedTime?: string;
  authors?: string[];
}): Metadata {
  const ogImage = image || siteConfig.ogImage;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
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

export const pageMetadata = {
  privacy: createMetadata({
    title: "Privacy Policy",
    description:
      "Review the donor application's privacy policy for account, payment, donation, and technical data handling.",
  }),

  terms: createMetadata({
    title: "Terms of Service",
    description:
      "Review the donor application terms of service covering platform use, accounts, and donation-related transactions.",
  }),

  cookies: createMetadata({
    title: "Cookie Policy",
    description:
      "Review the donor application cookie policy, including essential-cookie defaults and the present consent scope.",
  }),

  checkout: createMetadata({
    title: "Complete Your Donation",
    description: "Review the recipient and amount before completing your gift.",
    noIndex: true,
  }),
};
