"use client";

"use memo";

import { siteConfig } from "@asym/config/site-client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import type { ReactNode } from "react";

import { FooterBrand, FooterCredit, siteInitials } from "./footer";
import {
  FooterNavigation,
  NavbarClient,
  SiteSkipLinkProvider,
} from "./navbar-client";
import type { PublicMenuItem } from "@asym/lib/cms/public-menu";

export interface ServedSiteChrome {
  name: string | null;
  menu: readonly PublicMenuItem[];
  footerMenu?: readonly PublicMenuItem[];
  footerCredit?: boolean;
}

const SiteChromeValueContext = createContext<
  ServedSiteChrome | null | undefined
>(undefined);

const SiteChromeSetterContext = createContext<
  ((site: ServedSiteChrome | null) => void) | null
>(null);

function sameSiteChrome(
  left: ServedSiteChrome | null | undefined,
  right: ServedSiteChrome | null,
): boolean {
  if (left === undefined) {
    return false;
  }

  if (left === null || right === null) {
    return left === right;
  }

  if (
    left.name !== right.name ||
    Boolean(left.footerCredit) !== Boolean(right.footerCredit) ||
    left.menu.length !== right.menu.length
  ) {
    return false;
  }

  return (
    JSON.stringify(left.menu) === JSON.stringify(right.menu) &&
    JSON.stringify(left.footerMenu) === JSON.stringify(right.footerMenu)
  );
}

export function SiteChromeProvider({ children }: { children: ReactNode }) {
  const [site, setSite] = useState<ServedSiteChrome | null | undefined>(
    undefined,
  );

  const updateSite = useCallback((next: ServedSiteChrome | null) => {
    setSite((current) => (sameSiteChrome(current, next) ? current : next));
  }, []);

  return (
    <SiteChromeSetterContext.Provider value={updateSite}>
      <SiteChromeValueContext.Provider value={site}>
        <SiteSkipLinkProvider>{children}</SiteSkipLinkProvider>
      </SiteChromeValueContext.Provider>
    </SiteChromeSetterContext.Provider>
  );
}

export function SyncSiteChrome({ site }: { site: ServedSiteChrome | null }) {
  const setSite = useContext(SiteChromeSetterContext);
  useEffect(() => {
    setSite?.(site);
  }, [setSite, site]);

  return null;
}

export function SiteFooterBrandSlot({
  initialName,
}: {
  initialName: string | null;
}) {
  const override = useContext(SiteChromeValueContext);
  const name = override === undefined ? initialName : (override?.name ?? null);

  return name ? <FooterBrand name={name} /> : null;
}

export function SiteFooterMenuSlot({
  initialMenu,
}: {
  initialMenu: readonly PublicMenuItem[];
}) {
  const override = useContext(SiteChromeValueContext);

  return (
    <FooterNavigation
      items={
        override === undefined ? initialMenu : (override?.footerMenu ?? [])
      }
    />
  );
}

export function SiteFooterCreditSlot({
  initialCredit,
}: {
  initialCredit: boolean;
}) {
  const override = useContext(SiteChromeValueContext);

  const show =
    override === undefined ? initialCredit : Boolean(override?.footerCredit);

  return show ? <FooterCredit /> : null;
}

export function Navbar() {
  return (
    <NavbarClient siteName={siteConfig.name} shortName={siteConfig.shortName} />
  );
}

export function SiteNavbar({ site }: { site: ServedSiteChrome | null }) {
  const override = useContext(SiteChromeValueContext);
  const resolved = override === undefined ? site : override;

  if (resolved === null) {
    return <NavbarClient />;
  }

  if (resolved.name === null) {
    return <NavbarClient navLinks={resolved.menu} />;
  }

  return (
    <NavbarClient
      siteName={resolved.name}
      shortName={siteInitials(resolved.name)}
      homeHref="/"
      navLinks={resolved.menu}
    />
  );
}

export { MenuPreview, NavbarClient } from "./navbar-client";

export type { NavLink } from "./navbar-client";
