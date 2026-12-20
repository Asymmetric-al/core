import { clientEnv } from "@asym/env";

import { DEFAULT_SITE_URL, siteConfigShared } from "./site-shared";
import type { SiteVerification } from "./site-shared";

const resolvedSiteUrl =
  clientEnv.NEXT_PUBLIC_SITE_URL ||
  clientEnv.NEXT_PUBLIC_APP_URL ||
  DEFAULT_SITE_URL;

const verification: SiteVerification = {
  google: undefined,
  bing: undefined,
  yandex: undefined,
};

export const siteConfig = {
  ...siteConfigShared,
  url: resolvedSiteUrl,
  verification,
} as const;

export type SiteConfig = typeof siteConfig;

export const brandConfig = {
  name: siteConfig.name,
  shortName: siteConfig.shortName,
  tagline: siteConfig.tagline,
  logo: siteConfig.logo,
};
