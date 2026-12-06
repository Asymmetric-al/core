import { readPublicSite } from "@asym/api/cms/public";
import { isCoreName } from "@asym/auth/core-names";
import { isPublicReleaseAdmissionOn } from "@asym/auth/release-admission";
import { siteConfig } from "@asym/config/site";
import { FooterBrand } from "@asym/ui/components/public/footer";
import { Navbar, SiteNavbar } from "@asym/ui/components/public/navbar";
import { headers } from "next/headers";
import { cache } from "react";

import type { PublicSite } from "@asym/api/cms/public";

import { publicRequestHost } from "@/lib/public-release-request";

type ServedSite =
  | { kind: "core" }
  | { kind: "organization"; host: string; site: PublicSite | null };

export const servedSite = cache(async (): Promise<ServedSite> => {
  if (!isPublicReleaseAdmissionOn()) return { kind: "core" };
  const host = publicRequestHost(await headers());
  if (!host || isCoreName(host)) return { kind: "core" };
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
  return served.site?.name ? <FooterBrand name={served.site.name} /> : null;
}
