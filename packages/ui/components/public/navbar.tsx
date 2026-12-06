"use client";
"use memo";

import { siteConfig } from "@asym/config/site-client";

import { siteInitials } from "./footer";
import { NavbarClient, type NavLink } from "./navbar-client";

export interface ServedSiteChrome {
  name: string | null;
  menu: readonly NavLink[];
}

export function Navbar() {
  return (
    <NavbarClient siteName={siteConfig.name} shortName={siteConfig.shortName} />
  );
}

export function SiteNavbar({ site }: { site: ServedSiteChrome | null }) {
  if (site === null) return <NavbarClient />;
  if (site.name === null) return <NavbarClient navLinks={site.menu} />;
  return (
    <NavbarClient
      siteName={site.name}
      shortName={siteInitials(site.name)}
      homeHref="/"
      navLinks={site.menu}
    />
  );
}

export type { NavLink } from "./navbar-client";
