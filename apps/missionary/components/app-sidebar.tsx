"use client";

import {
  TenantLink as Link,
  useRoutePathname as usePathname,
} from "@asym/auth/tenant-navigation";
import { siteConfig } from "@asym/config/site-client";
import { crossAppHref } from "@asym/database/document-reload";
import { usePendingFollowRequestCount } from "@asym/database/hooks";
import { useCheckInOffered } from "@asym/database/hooks/check-in";
import { knownCounts } from "@asym/database/missionary-tasks";
import { useTaskCounts } from "@asym/lib/hooks";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { AppIcon } from "@asym/ui/components/shadcn/icons/AppIcon";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@asym/ui/components/shadcn/sidebar";

import { getNavGroups } from "./navigation-items";
import { useExpensesOffered } from "./own-expenses-data";
import { useSupportOffered } from "./own-support-data";
import { SidebarAccountMenu } from "./sidebar-account-menu";
import { useResourcesOffered } from "./resources-offered";
import { useStartingGuideEntry } from "./starting-guide-data";

import type { UserRole } from "./navigation-items";

interface AppSidebarProps {
  role?: UserRole;
  tenantLogo?: string;
  tenantName?: string;
}

export function isActivePath(pathname: string, href: string) {
  return href === "/"
    ? pathname === "/"
    : pathname === href || pathname.startsWith(`${href}/`);
}

export function AppSidebar({
  role = "donor",
  tenantLogo,
  tenantName = siteConfig.name,
}: AppSidebarProps) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();
  const isMissionary = role === "missionary";
  const resources = useResourcesOffered({ enabled: isMissionary });
  const support = useSupportOffered({ enabled: isMissionary });
  const guide = useStartingGuideEntry({ enabled: isMissionary });
  const checkIn = useCheckInOffered({ enabled: isMissionary });
  const expenses = useExpensesOffered({ enabled: isMissionary });
  const groups = getNavGroups(role, { resources, checkIn, support, expenses });
  const taskCounts = knownCounts(useTaskCounts({ enabled: isMissionary }));

  const followRequests =
    usePendingFollowRequestCount({ enabled: isMissionary }).data ?? 0;

  // Counts are always in words: a bare "4" beside Updates would read as four
  // updates. The spoken name says it in full and contains the visible words.
  const cues = new Map<string, { shown: string; spoken: string }>();

  if (taskCounts && taskCounts.overdue > 0) {
    const overdue = `${taskCounts.overdue} overdue`;
    cues.set("/tasks", { shown: overdue, spoken: overdue });
  }

  if (isMissionary && followRequests > 0) {
    cues.set(
      "/feed",
      followRequests === 1
        ? { shown: "1 request", spoken: "1 request to follow you" }
        : {
            shown: `${followRequests} requests`,
            spoken: `${followRequests} requests to follow you`,
          },
    );
  }

  // The shell persists across routes, so the mobile sheet must close itself
  // when a destination is chosen.
  const closeOnMobile = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const roleLabel = role.charAt(0).toUpperCase() + role.slice(1);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="p-3">
        <Link
          href="/"
          onClick={closeOnMobile}
          className="group flex min-w-0 items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          {tenantLogo ? (
            <Avatar className="size-8">
              <AvatarImage src={tenantLogo} alt="" />
              <AvatarFallback>{tenantName.charAt(0)}</AvatarFallback>
            </Avatar>
          ) : (
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sm font-semibold text-sidebar-primary-foreground">
              {tenantName.charAt(0)}
            </div>
          )}{" "}
          <div className="flex min-w-0 flex-col group-data-[collapsible=icon]:sr-only">
            <span className="truncate text-sm font-semibold leading-tight tracking-tight text-sidebar-foreground">
              {tenantName}
            </span>
          </div>{" "}
          <span className="sr-only">home</span>
        </Link>
      </SidebarHeader>
      <SidebarContent
        className="px-2"
        role="navigation"
        aria-label="Missionary workspace"
      >
        {groups.map((group, index) => (
          <SidebarGroup key={group.label ?? index} className="p-0">
            {group.label ? (
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            ) : null}
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {group.items.map((item) => {
                  const isActive = isActivePath(pathname, item.href);
                  const cue = cues.get(item.href) ?? null;

                  return (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton
                        render={
                          item.targetApp ? (
                            <a
                              href={crossAppHref(item.targetApp, item.href)}
                              aria-current={isActive ? "page" : undefined}
                              aria-label={
                                cue ? `${item.title}, ${cue.spoken}` : undefined
                              }
                              onClick={closeOnMobile}
                            />
                          ) : (
                            <Link
                              href={item.href}
                              aria-current={isActive ? "page" : undefined}
                              aria-label={
                                cue ? `${item.title}, ${cue.spoken}` : undefined
                              }
                              onClick={closeOnMobile}
                            />
                          )
                        }
                        isActive={isActive}
                        tooltip={
                          cue ? `${item.title} · ${cue.spoken}` : item.title
                        }
                      >
                        <AppIcon icon={item.icon} animated={isActive} />
                        <span className="truncate">{item.title}</span>
                        {cue ? (
                          <span
                            aria-hidden="true"
                            className="ml-auto shrink-0 text-xs font-medium tabular-nums"
                          >
                            {cue.shown}
                          </span>
                        ) : null}
                      </SidebarMenuButton>
                      {/* Collapsed to icons, the words hide with the label:
                          this dot marks the icon and the tooltip names the
                          count. The menu item is the positioning parent. */}
                      {cue ? (
                        <span
                          data-attention-dot=""
                          aria-hidden="true"
                          className="pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full bg-sidebar-primary ring-2 ring-sidebar group-data-[collapsible=icon]:block"
                        />
                      ) : null}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="mt-auto p-2">
        {/* No shared VT name here: the sidebar persists across routes, so it
            can never form a legal unmount/mount pair with the profile page's
            avatar (names must be mounted one-at-a-time). */}
        <SidebarAccountMenu
          roleLabel={roleLabel}
          guideOffered={guide.data?.state === "offered"}
        />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
