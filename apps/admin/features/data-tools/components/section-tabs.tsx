"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import {
  TenantLink as Link,
  useRoutePathname,
} from "@asym/auth/tenant-navigation";
import { NavTabs, NavTabsLink } from "@asym/ui/components/primitives/nav-tabs";

import type { DataToolsTab } from "../tabs";

export function SectionTabs({ tabs }: { tabs: readonly DataToolsTab[] }) {
  const pathname = useRoutePathname();

  return (
    <NavTabs wrap aria-label={DATA_TOOLS_WORDS.sections}>
      {tabs.map(({ href, label }) => (
        <NavTabsLink
          key={href}
          active={pathname === href || pathname.startsWith(`${href}/`)}
          render={<Link href={href} />}
        >
          {label}
        </NavTabsLink>
      ))}
    </NavTabs>
  );
}
