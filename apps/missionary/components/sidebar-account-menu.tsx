"use client";

// Adapted from ReUI public examples c-sidebar-1 (sidebar account menu) and
// c-skeleton-1 (loading row), MIT-licensed, rebuilt on Core's base-maia
// shadcn primitives.

import { signOutClientSession } from "@asym/auth/client-session";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useAuth } from "@asym/lib/hooks";
import { ShortcutHelpMenuItem } from "@asym/ui/components/primitives/shortcut-help";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@asym/ui/components/shadcn/sidebar";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { BookOpen, ChevronsUpDown, Info, LogOut, Settings } from "lucide-react";
import { useTransition } from "react";

import type { SessionProfile } from "@asym/auth/session-profile";

function displayNameFor(profile: SessionProfile | null, email: string | null) {
  const display = profile?.display_name?.trim();

  if (display) {
    return display;
  }

  const full = [profile?.first_name, profile?.last_name]
    .flatMap((part) => {
      const trimmed = part?.trim();

      return trimmed ? [trimmed] : [];
    })
    .join(" ");

  if (full) {
    return full;
  }

  return email ?? "Your account";
}

function initialsFor(name: string) {
  const letters = name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");

  return letters || "?";
}

/** Signed-in identity and account actions for the sidebar footer. */
export function SidebarAccountMenu({
  roleLabel,
  guideOffered = false,
}: {
  roleLabel: string;
  guideOffered?: boolean;
}) {
  const { profile, user, loading } = useAuth();
  const { isMobile, setOpenMobile } = useSidebar();
  const [isSigningOut, startSigningOut] = useTransition();

  if (loading) {
    return (
      <div
        className="flex h-12 items-center gap-2 px-2 group-data-[collapsible=icon]:px-0"
        aria-hidden
      >
        <Skeleton className="size-8 shrink-0 rounded-full" />
        <div className="flex flex-1 flex-col gap-1.5 group-data-[collapsible=icon]:hidden">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
    );
  }

  const email = user?.email?.trim() || null;
  const name = displayNameFor(profile, email);
  const secondary = email ?? roleLabel;

  const closeOnMobile = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton size="lg" data-testid="account-menu">
                <span className="sr-only">Account menu for</span>{" "}
                <Avatar className="size-8">
                  {profile?.avatar_url ? (
                    <AvatarImage src={profile.avatar_url} alt="" />
                  ) : null}
                  <AvatarFallback>{initialsFor(name)}</AvatarFallback>
                </Avatar>{" "}
                <span className="grid min-w-0 flex-1 text-left leading-tight">
                  <span className="truncate text-sm font-medium">{name}</span>{" "}
                  <span className="truncate text-xs text-sidebar-foreground/70">
                    {secondary}
                  </span>
                </span>
                <ChevronsUpDown className="ml-auto opacity-60" aria-hidden />
              </SidebarMenuButton>
            }
          />
          <DropdownMenuContent side={isMobile ? "top" : "right"} align="end">
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                <div className="flex max-w-64 min-w-48 flex-col gap-0.5">
                  <span className="text-sm font-medium wrap-anywhere text-foreground">
                    {name}
                  </span>
                  {email && email !== name ? (
                    <span className="text-xs font-normal wrap-anywhere">
                      {email}
                    </span>
                  ) : null}
                  <span className="truncate text-xs font-normal">
                    {roleLabel}
                  </span>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                render={<Link href="/settings" />}
                onClick={closeOnMobile}
              >
                <Settings aria-hidden />
                Settings
              </DropdownMenuItem>
              {guideOffered ? (
                <DropdownMenuItem
                  render={<Link href="/resources/getting-started" />}
                  onClick={closeOnMobile}
                >
                  <BookOpen aria-hidden />
                  Getting started
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                render={<Link href="/help/about" />}
                onClick={closeOnMobile}
              >
                <Info aria-hidden />
                About this app
              </DropdownMenuItem>
              <ShortcutHelpMenuItem />
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                data-testid="auth-signout"
                disabled={isSigningOut}
                onClick={() => {
                  startSigningOut(async () => {
                    await signOutClientSession();
                  });
                }}
              >
                <LogOut aria-hidden />
                {isSigningOut ? "Signing out…" : "Sign out"}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
