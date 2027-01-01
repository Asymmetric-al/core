"use client";

import { useRoutePathname as usePathname } from "@asym/auth/tenant-navigation";
import { SkipLink } from "@asym/ui/components/primitives/skip-link";
import {
  SidebarProvider,
  SidebarInset,
} from "@asym/ui/components/shadcn/sidebar";
import { RouteMainViewTransitionBoundary } from "@asym/ui/components/view-transitions";

import { AppHeader } from "./app-header";
import { AppSidebar, isActivePath } from "./app-sidebar";
import { getNavItems } from "./navigation-items";
import type { UserRole } from "./navigation-items";
import { useExpensesOffered } from "./own-expenses-data";
import { useSupportOffered } from "./own-support-data";

interface AppShellProps {
  children: React.ReactNode;
  role?: UserRole;
  title?: string;
  tenantLogo?: string;
  tenantName?: string;
  navigation?: React.ReactNode;
}

export function AppShell({
  children,
  role = "donor",
  title,
  tenantLogo,
  tenantName,
  navigation,
}: AppShellProps) {
  const pathname = usePathname();

  const isMissionary = role === "missionary";
  const support = useSupportOffered({ enabled: isMissionary });
  const expenses = useExpensesOffered({ enabled: isMissionary });

  const sectionLabel = getNavItems(role, {
    resources: true,
    checkIn: true,
    support,
    expenses,
  }).find((item) => isActivePath(pathname, item.href))?.title;

  return (
    <SidebarProvider>
      <SkipLink targetId="workspace-content" />
      <AppSidebar role={role} tenantLogo={tenantLogo} tenantName={tenantName} />
      <SidebarInset className="flex min-h-svh min-w-0 flex-col">
        <AppHeader
          title={title}
          sectionLabel={sectionLabel}
          navigation={navigation}
        />
        <RouteMainViewTransitionBoundary>
          <div
            id="workspace-content"
            tabIndex={-1}
            className="container-responsive flex-1 py-responsive-section"
          >
            {children}
          </div>
        </RouteMainViewTransitionBoundary>
      </SidebarInset>
    </SidebarProvider>
  );
}
