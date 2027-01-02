"use client";

import { signOutClientSession } from "@asym/auth/client-session";
import { useRoutePathname } from "@asym/auth/tenant-navigation";
import {
  WEB_STUDIO_CHOOSER_PATH,
  webStudioWebsiteChooserAddress,
} from "@asym/auth/web-studio";
import { withAppBasePath } from "@asym/database/document-reload";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@asym/ui/components/shadcn/breadcrumb";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Separator } from "@asym/ui/components/shadcn/separator";
import { cn } from "@asym/ui/lib/utils";
import { useAuth, useConfig } from "@payloadcms/ui";
import {
  ArrowLeftRight,
  Building2,
  ChevronLeft,
  LogOut,
  UserRound,
  UserRoundCog,
} from "lucide-react";
import type { AuthenticatedUser } from "payload";
import { formatAdminURL } from "payload/shared";

import { WEB_STUDIO_COLLECTIONS } from "../collections/config";
import { releaseOwnLocks } from "../collections/shared/document-workspace/use-document-lock-release";
import { Link } from "../routing";
import { MissionControlLink } from "./mission-control-link";
import { clearPayloadClipboard } from "./payload-clipboard";
import { useWebStudioOrganization } from "./web-studio-document";

type StudioTopBarProps = {
  sectionLabel?: string;
  /** Overrides the section link (stock Payload screens know their own). */
  sectionHref?: string;
  currentLabel?: string;
  /** The document a stock sub-view (Versions, API) belongs to. */
  document?: { label: string; href: string } | null;
  className?: string;
};

function resolveUserLabel(
  user: AuthenticatedUser | null | undefined,
): string | null {
  return user?.email || null;
}

/**
 * The organization Web Studio works in, in the bar itself (council on the
 * joined release, JC3): a person in two organizations sees which one every
 * save goes to without opening the account menu.
 */
function StudioOrganizationName() {
  const organization = useWebStudioOrganization();

  if (!organization) {
    return null;
  }

  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted-foreground max-sm:order-last max-sm:basis-full max-sm:px-1 max-sm:text-xs sm:max-w-96">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:basis-full">
        <Building2 aria-hidden="true" className="size-4 shrink-0" />
        <span className="sr-only">Working in </span>
        <span className="truncate" title={organization.name}>
          {organization.name}
        </span>
        {organization.website ? (
          <>
            <span aria-hidden="true">/</span>
            <span className="sr-only">Website </span>
            <span
              className="truncate font-medium text-foreground"
              title={organization.website.label}
            >
              {organization.website.label}
            </span>
          </>
        ) : (
          <span className="shrink-0 font-medium text-foreground">
            No website to edit
          </span>
        )}
      </span>
      {organization.website ? <span lang="en">English</span> : null}
      {organization.testSystem === undefined ? null : (
        <Badge variant="outline" className="shrink-0">
          {organization.testSystem ? "Test system" : "Production"}
        </Badge>
      )}
    </p>
  );
}

function StudioUserMenu() {
  const { user } = useAuth();

  const {
    config: {
      admin: { routes },
      routes: { admin: adminRoute },
    },
  } = useConfig();

  const label = resolveUserLabel(user);
  // The organization this document works in (plan 5.2): one for the whole of
  // Web Studio, switched through the Web Studio chooser.
  const organization = useWebStudioOrganization();
  const pathname = useRoutePathname();

  const switchHref = withAppBasePath(
    `${WEB_STUDIO_CHOOSER_PATH}?next=${encodeURIComponent(pathname)}`,
  );

  const accountHref = formatAdminURL({ adminRoute, path: routes.account });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="sm" className="w-full">
            <UserRound aria-hidden="true" />
            <span className="hidden max-w-48 truncate xl:inline">
              {label ?? "Your account"}
            </span>
            <span className="sr-only xl:hidden">{label ?? "Your account"}</span>
            <span className="sr-only">, account menu</span>
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block truncate">{label ?? "Your account"}</span>
            {organization ? (
              <span className="block truncate font-normal text-muted-foreground">
                {organization.name}
              </span>
            ) : null}
          </DropdownMenuLabel>
          {organization?.website?.canSwitch ? (
            <DropdownMenuItem
              render={({ children, ...props }) => (
                <a
                  {...props}
                  href={withAppBasePath(
                    webStudioWebsiteChooserAddress("/web-studio"),
                  )}
                >
                  {children}
                </a>
              )}
            >
              <ArrowLeftRight aria-hidden="true" />
              Switch website
            </DropdownMenuItem>
          ) : null}
          {organization?.canSwitch ? (
            // A full document load: nothing of this organization's page
            // stays behind.
            <DropdownMenuItem
              render={({ children, ...props }) => (
                <a {...props} href={switchHref}>
                  {children}
                </a>
              )}
            >
              <ArrowLeftRight aria-hidden="true" />
              Switch organization
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem render={<Link href={accountHref} />}>
            <UserRoundCog aria-hidden="true" />
            Account
          </DropdownMenuItem>
          <DropdownMenuItem render={<MissionControlLink />}>
            <ChevronLeft aria-hidden="true" />
            Mission Control
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {/* Mission Control's own sign-out: the server ends the Supabase
              session (and clears the Web Studio cookie), then the login page
              loads as a new document. Payload's logout page, with its local
              strategy off, ends only Payload's side and would leave the
              person signed in (coordinator's ruling on the joined release). */}
          <DropdownMenuItem
            onClick={() => {
              if (user) {
                releaseOwnLocks(user.id);
              }

              clearPayloadClipboard();
              signOutClientSession().catch(globalThis.reportError);
            }}
          >
            <LogOut aria-hidden="true" />
            Log out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function StudioTopBar({
  sectionLabel,
  sectionHref: sectionHrefOverride,
  currentLabel,
  document,
  className,
}: StudioTopBarProps) {
  const sectionHref =
    sectionHrefOverride ??
    WEB_STUDIO_COLLECTIONS.find((entry) => entry.sectionLabel === sectionLabel)
      ?.listPath ??
    "/web-studio";

  const isHome = !sectionLabel;

  return (
    <header
      className={cn(
        "sticky top-0 z-30 flex min-h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-2 backdrop-blur supports-backdrop-filter:bg-background/80 sm:px-4",
        className,
      )}
    >
      <MissionControlLink
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "hidden sm:inline-flex",
        )}
      >
        <ChevronLeft aria-hidden="true" />
        Mission Control
      </MissionControlLink>
      <Separator orientation="vertical" className="hidden h-4 sm:flex" />

      <div className="flex min-w-0 flex-1 items-center gap-x-2 max-sm:flex-wrap">
        <div className="min-w-0 flex-1 px-1">
          {sectionLabel && currentLabel ? (
            <>
              <Link
                href={sectionHref}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "-ml-1 max-w-full sm:hidden",
                )}
              >
                <ChevronLeft aria-hidden="true" />
                <span className="truncate">{sectionLabel}</span>
              </Link>
              <div className="hidden sm:block lg:hidden">
                <Breadcrumb>
                  <BreadcrumbList className="flex-nowrap">
                    <BreadcrumbItem className="shrink-0">
                      <BreadcrumbLink
                        truncate
                        render={<Link href={sectionHref} />}
                      >
                        <span className="block max-w-40 truncate">
                          {sectionLabel}
                        </span>
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="shrink-0" />
                    <BreadcrumbItem className="min-w-0">
                      <BreadcrumbPage truncate>
                        <span
                          className="block max-w-48 truncate"
                          title={currentLabel ?? sectionLabel}
                        >
                          {currentLabel}
                        </span>
                      </BreadcrumbPage>
                    </BreadcrumbItem>
                  </BreadcrumbList>
                </Breadcrumb>
              </div>
            </>
          ) : (
            <div className="lg:hidden">
              <Breadcrumb>
                <BreadcrumbList className="flex-nowrap">
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage truncate>
                      <span
                        className="block max-w-48 truncate"
                        title={currentLabel ?? sectionLabel}
                      >
                        {currentLabel ?? sectionLabel ?? "Web Studio"}
                      </span>
                    </BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>
          )}
          <div className="hidden lg:block">
            <Breadcrumb>
              <BreadcrumbList className="flex-nowrap">
                <BreadcrumbItem className="shrink-0">
                  {isHome ? (
                    <BreadcrumbPage truncate>Web Studio</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink
                      truncate
                      render={<Link href="/web-studio" />}
                    >
                      Web Studio
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
                {sectionLabel ? (
                  <>
                    <BreadcrumbSeparator className="shrink-0" />
                    <BreadcrumbItem className="shrink-0">
                      {currentLabel ? (
                        <BreadcrumbLink
                          truncate
                          render={<Link href={sectionHref} />}
                        >
                          {sectionLabel}
                        </BreadcrumbLink>
                      ) : (
                        <BreadcrumbPage truncate>{sectionLabel}</BreadcrumbPage>
                      )}
                    </BreadcrumbItem>
                  </>
                ) : null}
                {document ? (
                  <>
                    <BreadcrumbSeparator className="shrink-0" />
                    <BreadcrumbItem className="min-w-0">
                      <BreadcrumbLink
                        truncate
                        render={<Link href={document.href} />}
                      >
                        <span
                          className="block max-w-60 truncate"
                          title={document.label}
                        >
                          {document.label}
                        </span>
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                  </>
                ) : null}
                {currentLabel ? (
                  <>
                    <BreadcrumbSeparator className="shrink-0" />
                    <BreadcrumbItem className="min-w-0">
                      <BreadcrumbPage truncate>
                        <span
                          className="block max-w-40 truncate sm:max-w-80"
                          title={currentLabel}
                        >
                          {currentLabel}
                        </span>
                      </BreadcrumbPage>
                    </BreadcrumbItem>
                  </>
                ) : null}
              </BreadcrumbList>
            </Breadcrumb>
          </div>
        </div>

        <StudioOrganizationName />
        <Badge variant="outline">Staff only</Badge>
      </div>
      <div className="shrink-0 max-sm:w-11">
        <StudioUserMenu />
      </div>
    </header>
  );
}
