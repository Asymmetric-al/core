"use client";

import {
  TenantLink as Link,
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import {
  findNavDestination,
  getNavItemsByRole,
  getNavSectionsByRole,
} from "@asym/config/navigation";
import type { NavItem, Role } from "@asym/config/navigation";
import { MCProvider, useMC } from "@asym/lib/mission-control/context";
import { ROLE_LABELS } from "@asym/lib/mission-control/roles";
import { AgentBridge } from "@asym/ui/components/primitives/agent-bridge";
import type { AgentPermission } from "@asym/ui/components/primitives/agent-bridge";
import { SkipLink } from "@asym/ui/components/primitives/skip-link";
import {
  ShortcutHelp,
  ShortcutHelpMenuItem,
} from "@asym/ui/components/primitives/shortcut-help";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@asym/ui/components/shadcn/breadcrumb";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { AppIcon } from "@asym/ui/components/shadcn/icons/AppIcon";
import { Separator } from "@asym/ui/components/shadcn/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@asym/ui/components/shadcn/sidebar";
import ProfileDropdown, {
  initialsOf,
} from "@asym/ui/components/shadcn-studio/blocks/dropdown-profile";
import type { ProfileDropdownMenuItem } from "@asym/ui/components/shadcn-studio/blocks/dropdown-profile";
import { RouteMainViewTransitionBoundary } from "@asym/ui/components/view-transitions";
import { cn } from "@asym/ui/lib/utils";
import {
  ChevronRight,
  Info,
  LockKeyhole,
  Shield,
  UserRound,
  Users,
} from "lucide-react";
import { useState } from "react";

import type { MCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import type { ReactNode } from "react";

import {
  ShellNavigationProvider,
  useShellNavigation,
} from "@/components/studio/shell-navigation-guard";
import { EmergencyNotice } from "@/features/mission-control/care/components/sealed-care/emergency-notice";
import { useGrantedNavItems } from "@/features/mission-control/components/granted-nav-items";
import { MissionControlNavigationSearch } from "@/features/mission-control/components/navigation-search";
import { runDetached } from "@/lib/detached";

type NavDestination = NonNullable<ReturnType<typeof findNavDestination>>;

// What an agent may do in Mission Control's (app) routes: reorder Support's
// macro actions, the one UI SDK sortable list there. The label pins the grant
// to that list. No `confirm` yet, so a step under `data-agent-confirm` stays
// with the person. Web Studio renders outside this shell; the Payload layout
// mounts its bridge (`WEB_STUDIO_AGENT_PERMISSIONS`).
const AGENT_PERMISSIONS: AgentPermission[] = [
  { component: "sortable-list", label: "Macro actions", actions: ["move"] },
];

const ACCOUNT_MENU_ITEM: ProfileDropdownMenuItem = {
  label: "Account",
  href: "/account",
  icon: UserRound,
};

const IDENTITY_MENU_ITEM: ProfileDropdownMenuItem = {
  label: "Worker identity access",
  href: "/settings/security",
  icon: LockKeyhole,
};

const ABOUT_MENU_ITEM: ProfileDropdownMenuItem = {
  label: "About",
  href: "/help/about",
  icon: Info,
};

function profileMenuItems(
  role: Role,
  capabilities: readonly string[],
): ProfileDropdownMenuItem[] {
  // Mirror the sidebar: the shortcuts are its Administration pages.
  const administration = getNavItemsByRole(role, capabilities).find(
    (item) => item.id === "admin",
  );

  if (!administration) {
    return [ACCOUNT_MENU_ITEM, IDENTITY_MENU_ITEM, ABOUT_MENU_ITEM];
  }

  const staffDirectory = administration.items?.find(
    (item) => item.id === "admin-teams",
  );

  return [
    ACCOUNT_MENU_ITEM,
    IDENTITY_MENU_ITEM,
    { label: "Administration", href: "/settings", icon: Shield },
    ...(staffDirectory
      ? [
          {
            label: staffDirectory.title,
            href: staffDirectory.href,
            icon: Users,
          },
        ]
      : []),
    ABOUT_MENU_ITEM,
  ];
}

function NavIcon({ item, active }: { item: NavItem; active: boolean }) {
  return <AppIcon icon={item.icon} animated={active} />;
}

function useCloseMobileSidebar() {
  const { isMobile, setOpenMobile } = useSidebar();

  return () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
}

function NavEntry({
  item,
  current,
}: {
  item: NavItem;
  current: NavDestination | null;
}) {
  const { state, isMobile } = useSidebar();
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const inModule = [current?.item.id, current?.sub?.id].includes(item.id);
  const open = userOpen ?? inModule;
  const subItems = item.items ?? [];
  const closeMobileSidebar = useCloseMobileSidebar();

  if (subItems.length === 0) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          render={<Link href={item.href} onClick={closeMobileSidebar} />}
          isActive={inModule}
          aria-current={inModule ? "page" : undefined}
          tooltip={item.title}
        >
          <NavIcon item={item} active={inModule} />
          <span className="truncate">{item.title}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  if (state === "collapsed" && !isMobile) {
    return (
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                isActive={inModule}
                tooltip={item.title}
                aria-label={`${item.title} pages`}
              >
                <NavIcon item={item} active={inModule} />
                <span className="truncate">{item.title}</span>
              </SidebarMenuButton>
            }
          />
          <DropdownMenuContent side="right" align="start">
            <DropdownMenuGroup>
              <DropdownMenuItem
                render={<Link href={item.href} />}
                aria-current={
                  inModule && (!current?.sub || current.sub.href === item.href)
                    ? "page"
                    : undefined
                }
              >
                {item.title}
              </DropdownMenuItem>
              {subItems
                .filter((sub) => sub.href !== item.href)
                .map((sub) => (
                  <DropdownMenuItem
                    key={sub.id}
                    render={<Link href={sub.href} />}
                    aria-current={
                      current?.sub?.id === sub.id ? "page" : undefined
                    }
                  >
                    {sub.title}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    );
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setUserOpen}
      // The collapsible root IS the list item: a wrapper div inside the menu
      // <ul> breaks list semantics (axe list).
      render={<SidebarMenuItem splitAction />}
    >
      <SidebarMenuButton
        render={<Link href={item.href} onClick={closeMobileSidebar} />}
        isActive={inModule}
        tooltip={item.title}
      >
        <NavIcon item={item} active={inModule} />
        <span className="truncate">{item.title}</span>
      </SidebarMenuButton>
      <CollapsibleTrigger
        render={
          <SidebarMenuAction
            aria-label={`${open ? "Hide" : "Show"} ${item.title} pages`}
          >
            <ChevronRight className="transition-transform duration-200 in-data-panel-open:rotate-90" />
          </SidebarMenuAction>
        }
      />
      <CollapsibleContent className="basis-full">
        <SidebarMenuSub aria-label={`${item.title} pages`}>
          {subItems.map((sub) => {
            const subActive = current?.sub?.id === sub.id;

            return (
              <SidebarMenuSubItem key={sub.id}>
                <SidebarMenuSubButton
                  render={<Link href={sub.href} onClick={closeMobileSidebar} />}
                  isActive={subActive}
                  aria-current={subActive ? "page" : undefined}
                >
                  <span className="truncate">{sub.title}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}

function organizationInitial(name: string) {
  return name.trim().charAt(0).toUpperCase() || "M";
}

function AppSidebar() {
  const pathname = usePathname();
  const { role, tenant, capabilities } = useMC();
  const granted = useGrantedNavItems();
  const current = findNavDestination(pathname, granted);
  const tenantName = tenant?.name?.trim();
  const organization = tenantName || "Mission Control";
  const closeMobileSidebar = useCloseMobileSidebar();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="p-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<Link href="/" onClick={closeMobileSidebar} />}
              tooltip={organization}
            >
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
              >
                {organizationInitial(organization)}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold leading-tight">
                  {organization}
                </span>
                {/* Without a tenant name the title already says it. */}
                {tenantName && tenantName !== "Mission Control" ? (
                  <span className="truncate text-xs leading-tight text-muted-foreground">
                    Mission Control
                  </span>
                ) : null}
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent className="px-2">
        {getNavSectionsByRole(role, capabilities, granted).map((group) => (
          <SidebarGroup key={group.section} className="p-0">
            {group.label ? (
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            ) : null}
            <SidebarGroupContent>
              <SidebarMenu
                className="gap-0.5"
                aria-label={group.label ?? "Home"}
              >
                {group.items.map((item) => (
                  <NavEntry key={item.id} item={item} current={current} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarRail />
    </Sidebar>
  );
}

const UNLISTED_PAGES: { href: string; title: string }[] = [
  { href: "/account", title: "Your account" },
  { href: "/help/about", title: "About" },
  { href: "/sign", title: "Sign Studio" },
];

function ModuleCrumb({ item, isPage }: { item: NavItem; isPage: boolean }) {
  const { role, capabilities } = useMC();
  const granted = useGrantedNavItems();
  const title = <span className="block truncate">{item.title}</span>;

  if (isPage) {
    return <BreadcrumbPage>{title}</BreadcrumbPage>;
  }

  const canOpen = getNavItemsByRole(role, capabilities, granted).some(
    (offered) => offered.href === item.href,
  );

  return canOpen ? (
    <BreadcrumbLink truncate render={<Link href={item.href} />}>
      {title}
    </BreadcrumbLink>
  ) : (
    title
  );
}

function HeaderBreadcrumbs() {
  const pathname = usePathname();
  const current = findNavDestination(pathname, useGrantedNavItems());

  if (!current) {
    const page = UNLISTED_PAGES.find(
      (entry) =>
        pathname === entry.href || pathname.startsWith(`${entry.href}/`),
    );

    if (!page) {
      return null;
    }

    return (
      <div className="min-w-0">
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage>
                <span className="block truncate">{page.title}</span>
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    );
  }

  const { item, sub } = current;
  const showSub = sub !== null && sub.href !== item.href;
  const moduleIsPage = !showSub && pathname === item.href;
  const subIsPage = showSub && pathname === sub.href;

  return (
    <div className="min-w-0">
      <Breadcrumb>
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className={cn("min-w-0", showSub && "max-sm:hidden")}>
            <ModuleCrumb item={item} isPage={moduleIsPage} />
          </BreadcrumbItem>
          {showSub ? (
            <>
              <BreadcrumbSeparator className="max-sm:hidden" />
              <BreadcrumbItem className="min-w-0">
                {subIsPage ? (
                  <BreadcrumbPage>
                    <span className="block truncate">{sub.title}</span>
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink truncate render={<Link href={sub.href} />}>
                    <span className="block truncate">{sub.title}</span>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </>
          ) : null}
        </BreadcrumbList>
      </Breadcrumb>
    </div>
  );
}

function AppHeader() {
  const { user, signOut, role, tenant, capabilities } = useMC();
  const granted = useGrantedNavItems();
  const account = user && { ...user, email: user.signInEmail ?? "" };
  const router = useRouter();
  const roleLabel = ROLE_LABELS[role];
  const { requestAction } = useShellNavigation();

  return (
    <header className="sticky top-0 z-50 w-full border-b bg-background print:hidden">
      <div className="@container/mc-header flex h-12 items-center gap-2 px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-1 h-4" />
        <HeaderBreadcrumbs />
        <div className="ml-auto flex items-center gap-1">
          <MissionControlNavigationSearch
            role={role}
            capabilities={capabilities}
            granted={granted}
            onNavigate={(href) => requestAction(() => router.push(href))}
          />
          <ProfileDropdown
            trigger={
              <Button variant="ghost" size="icon-sm">
                <Avatar size="sm">
                  {account?.avatarUrl ? (
                    <AvatarImage src={account.avatarUrl} alt="" />
                  ) : null}
                  <AvatarFallback>
                    {account?.name || account?.email ? (
                      initialsOf(account.name || account.email)
                    ) : (
                      <UserRound aria-hidden="true" />
                    )}
                  </AvatarFallback>
                </Avatar>{" "}
                <span className="sr-only">Open profile menu</span>
              </Button>
            }
            user={account}
            detail={[roleLabel, tenant?.name].filter(Boolean).join(" · ")}
            menuItems={profileMenuItems(role, capabilities)}
            onSignOut={() => {
              requestAction(() => {
                runDetached(signOut());
              });
            }}
          >
            <ShortcutHelpMenuItem />
          </ProfileDropdown>
        </div>
      </div>
    </header>
  );
}

function ApplicationShell({ children }: { children: ReactNode }) {
  const { fullscreen } = useShellNavigation();

  return (
    <SidebarProvider>
      <SkipLink targetId="mission-control-content" />
      {fullscreen ? null : (
        <div className="contents print:hidden">
          <AppSidebar />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {fullscreen ? (
          <div inert aria-hidden="true" className="h-12 border-b" />
        ) : (
          <AppHeader />
        )}
        <EmergencyNotice />
        <RouteMainViewTransitionBoundary>
          <main
            id="mission-control-content"
            aria-label="Mission Control workspace"
            tabIndex={-1}
            className="flex min-w-0 flex-1 flex-col"
          >
            {children}
          </main>
        </RouteMainViewTransitionBoundary>
      </div>
    </SidebarProvider>
  );
}

export function MCShell({
  children,
  initialState,
}: {
  children: ReactNode;
  initialState?: MCBootstrapState | null;
}) {
  const pathname = usePathname();

  const isPayloadAdmin =
    pathname === "/web-studio" || pathname.startsWith("/web-studio/");

  return (
    <MCProvider initialState={initialState}>
      {isPayloadAdmin ? (
        children
      ) : (
        <ShellNavigationProvider>
          <ApplicationShell>{children}</ApplicationShell>
          <AgentBridge allow={AGENT_PERMISSIONS} />
          <ShortcutHelp />
        </ShellNavigationProvider>
      )}
    </MCProvider>
  );
}
