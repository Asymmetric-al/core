"use client";

import { useTenantRouter as useRouter } from "@asym/auth/tenant-navigation";
import { NavigationCommandPalette } from "@asym/ui/components/primitives/navigation-command-palette";

import { getNavItems } from "./navigation-items";
import { useResourcesOffered } from "./starting-guide-data";

export function MissionaryNavigationSearch() {
  const router = useRouter();
  const resources = useResourcesOffered({ enabled: true });

  return (
    <NavigationCommandPalette
      title="Missionary navigation"
      triggerLabel="Search missionary pages"
      items={getNavItems("missionary", { resources }).map(
        ({ title, href }) => ({
          label: title,
          href,
        }),
      )}
      onNavigate={(href) => router.push(href)}
    />
  );
}
