"use client";

import { useTenantRouter as useRouter } from "@asym/auth/tenant-navigation";
import { NavigationCommandPalette } from "@asym/ui/components/primitives/navigation-command-palette";

import { useCheckInOffered } from "./check-in-data";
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
