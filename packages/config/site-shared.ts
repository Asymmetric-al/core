export const DEFAULT_SITE_URL = "https://givehope.org";

export type SiteVerification = Readonly<
  Record<"google" | "bing" | "yandex", string | undefined>
>;

interface OptionalSiteDetails {
  phone: string | undefined;
  address: Record<
    "region" | "city" | "street" | "postalCode",
    string | undefined
  >;
  youtube: string | undefined;
}

const details: OptionalSiteDetails = {
  phone: undefined,
  address: {
    region: undefined,
    city: undefined,
    street: undefined,
    postalCode: undefined,
  },
  youtube: undefined,
};

export const siteConfigShared = {
  name: "GiveHope",
  shortName: "GH",
  tagline: "Missionary support",
  description:
    "Meet missionaries, read their ministry updates and choose whom to support.",
  ogImage: "/og-image.png",
  logo: "/logo.png",
  favicon: "/favicon.ico",

  organization: {
    type: "NGO" as const,
    foundingDate: "2019",
    nonprofitStatus: "501c3",
    email: "support@givehope.org",
    phone: details.phone,
    address: {
      country: "US",
      ...details.address,
    },
  },

  social: {
    twitter: "@givehope",
    twitterUrl: "https://twitter.com/givehope",
    facebook: "https://facebook.com/givehope",
    instagram: "https://instagram.com/givehope",
    linkedin: "https://linkedin.com/company/givehope",
    youtube: details.youtube,
  },

  keywords: [
    "missionary support",
    "charitable giving",
    "humanitarian aid",
    "direct donations",
    "nonprofit",
    "field workers",
    "missionary profiles",
    "ministry updates",
    "christian missions",
    "global outreach",
  ],

  locale: "en_US",
  language: "en",
  category: "nonprofit",

  routes: {
    auth: {
      login: "/",
      register: "/",
    },
    dashboards: {
      admin: "/",
      missionary: "/",
      donor: "/donor-dashboard",
    },
  },

  footer: {
    social: [
      { platform: "facebook", href: "#" },
      { platform: "instagram", href: "#" },
      { platform: "twitter", href: "#" },
      { platform: "linkedin", href: "#" },
    ],
    legal: [
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms of Service", href: "/terms" },
      { label: "Cookie Policy", href: "/cookies" },
    ],
    copyright: "© 2025 GiveHope. Registered 501(c)(3) nonprofit.",
    poweredBy: {
      name: "Asymmetric.al",
      url: "https://asymmetric.al/",
    },
  },
} as const;
