"use client";

import { useTenantRouter as useRouter } from "@asym/auth/tenant-navigation";
import { useCheckInOffered } from "@asym/database/hooks/check-in";
import { NavigationCommandPalette } from "@asym/ui/components/primitives/navigation-command-palette";

import { getNavItems } from "./navigation-items";
import { useSupportOffered } from "./own-support-data";
import { useResourcesOffered } from "./resources-offered";

export function MissionaryNavigationSearch() {
  const router = useRouter();
  const resources = useResourcesOffered({ enabled: true });
  const checkIn = useCheckInOffered({ enabled: true });
  const support = useSupportOffered({ enabled: true });

  return (
    <NavigationCommandPalette
      title="Missionary navigation"
      triggerLabel="Search missionary pages"
      items={getNavItems("missionary", { resources, checkIn, support }).map(
        ({ title, href }) => ({
          label: title,
          href,
        }),
      )}
      onNavigate={(href) => router.push(href)}
    />
  );
}
