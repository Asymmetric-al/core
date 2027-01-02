"use client";

import {
  isPlainClick,
  TenantFragmentLink,
  TenantLink as Link,
  useRoutePathname,
} from "@asym/auth/tenant-navigation";
import { useIsHydrated } from "@asym/lib/hooks/use-locale-format";
import type {
  MenuPurpose,
  PublicMenuItem,
  PublicMenuLink,
} from "@asym/lib/cms/public-menu";
import { ChevronDown, ExternalLink, Menu } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComponentProps, MouseEventHandler, ReactNode } from "react";

import { SkipLink } from "../primitives/skip-link";
import { FooterHeading, siteInitials } from "./footer";
import { Button, buttonVariants } from "../shadcn/button";
import { cn } from "../../lib/utils";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../shadcn/sheet";

export type NavLink = PublicMenuLink;

interface NavbarClientProps {
  navLinks?: readonly PublicMenuItem[];
  homeHref?: string;
  siteName?: string;
  shortName?: string;
}

const MOST_LINKS_IN_THE_BAR = 5;

const BAR_CLASS =
  "fixed top-0 z-50 w-full border-b border-border bg-background/95 py-2 backdrop-blur-md sm:py-3";

const PUBLIC_SKIP_LINK_CLASS =
  "focus:absolute focus:left-4 focus:outline-none focus:ring-2 focus:ring-ring";

const SkipLinkInLayout = createContext(false);
const PreviewingMenu = createContext(false);

function PublicSkipLink() {
  return useContext(SkipLinkInLayout) ? null : (
    <SkipLink targetId="main-content" className={PUBLIC_SKIP_LINK_CLASS} />
  );
}

export function SiteSkipLinkProvider({ children }: { children: ReactNode }) {
  return (
    <>
      <PublicSkipLink />
      <SkipLinkInLayout.Provider value={true}>
        {children}
      </SkipLinkInLayout.Provider>
    </>
  );
}

const BAR_ROW_CLASS =
  "container-responsive flex min-h-10 items-center justify-between gap-4";

function Brand({
  siteName,
  shortName,
  homeHref,
}: Pick<NavbarClientProps, "siteName" | "shortName" | "homeHref">) {
  if (siteName === undefined) {
    return null;
  }

  const mark = (
    <>
      {shortName ? (
        <div
          aria-hidden="true"
          className="size-8 shrink-0 rounded-lg flex items-center justify-center bg-primary text-primary-foreground font-bold text-sm shadow-sm transition-transform duration-[var(--duration-micro)] ease-[var(--ease-out-soft)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105"
        >
          {shortName}
        </div>
      ) : null}
      <span className="truncate font-bold text-lg tracking-tight text-foreground">
        {siteName}
      </span>
    </>
  );

  return homeHref === undefined ? (
    <div className="relative z-50 flex min-w-0 items-center gap-2">{mark}</div>
  ) : (
    <Link
      href={homeHref}
      className="group relative z-50 flex min-w-0 items-center gap-2"
    >
      {mark}
    </Link>
  );
}

function CurrentPathname({
  onChange,
}: {
  onChange: (pathname: string) => void;
}) {
  const pathname = useRoutePathname();
  useEffect(() => {
    onChange(pathname);
  }, [onChange, pathname]);

  return null;
}

function MenuLink({
  href,
  ...props
}: ComponentProps<typeof TenantFragmentLink>) {
  return href.includes("#") ? (
    <TenantFragmentLink href={href} {...props} />
  ) : (
    <Link href={href} {...props} />
  );
}

function MenuItemContent({ link }: { link: NavLink }) {
  if (link.opensInNewTab !== true) {
    return link.label;
  }

  return (
    <>
      {link.label}{" "}
      <ExternalLink aria-hidden="true" className="ml-1 inline-block size-4" />
      <span className="sr-only"> (opens in a new tab)</span>
    </>
  );
}

const NEW_TAB_PROPS = {
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

function menuLinkTabProps(link: NavLink) {
  return link.opensInNewTab === true ? NEW_TAB_PROPS : null;
}

function currentPage(pathname: string | null, href: string) {
  if (pathname === href) {
    return "page";
  }

  return pathname?.startsWith(`${href}/`) === true ? "true" : undefined;
}

function itemKey(item: PublicMenuItem) {
  return "items" in item
    ? `group:${item.label}:${item.items[0]?.href}`
    : `${item.prominent ? "action" : "link"}:${item.href}:${item.label}`;
}

type Placement = "bar" | "drawer" | "footer" | "disclosure";

type Follow = MouseEventHandler<HTMLAnchorElement>;

const barLabel =
  "flex min-h-11 min-w-28 items-center justify-center text-center text-sm font-semibold tracking-tight whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground lg:min-w-32";

const linkStyles = {
  bar: barLabel,
  drawer:
    "text-xl font-bold text-foreground wrap-anywhere py-4 border-b border-border touch-target flex items-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
  footer:
    "flex min-h-11 items-center gap-1 text-sm font-medium text-invert-foreground/85 hover:text-invert-foreground wrap-anywhere",
  disclosure:
    "block min-h-11 rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-muted focus-visible:bg-muted wrap-anywhere",
};

function PreviewDestination({
  link,
  className,
}: {
  link: NavLink;
  className: string;
}) {
  const id = useId();

  return (
    <>
      <button
        type="button"
        aria-disabled="true"
        aria-describedby={id}
        className={className}
      >
        <MenuItemContent link={link} />
      </button>
      <span className="sr-only" id={id}>
        {link.href}
      </span>
    </>
  );
}

function PublicLink({
  link,
  pathname,
  placement,
  follow,
}: {
  link: NavLink;
  pathname: string | null;
  placement: Placement;
  follow?: Follow;
}) {
  const className = cn(
    link.prominent ? buttonVariants() : linkStyles[placement],
    link.prominent &&
      "h-auto min-h-11 max-w-full whitespace-normal wrap-anywhere",
    "aria-[current=page]:underline underline-offset-4",
  );

  if (useContext(PreviewingMenu)) {
    return <PreviewDestination link={link} className={className} />;
  }

  return (
    <MenuLink
      href={link.href}
      aria-current={currentPage(pathname, link.href)}
      onClick={follow}
      className={className}
      {...menuLinkTabProps(link)}
    >
      <MenuItemContent link={link} />
    </MenuLink>
  );
}

function GroupLinks({
  items,
  pathname,
  placement,
  follow,
}: {
  items: readonly NavLink[];
  pathname: string | null;
  placement: Placement;
  follow?: Follow;
}) {
  return (
    <ul className="p-0">
      {items.map((link) => (
        <li key={itemKey(link)}>
          <PublicLink
            link={link}
            pathname={pathname}
            placement={placement}
            follow={follow}
          />
        </li>
      ))}
    </ul>
  );
}

function GroupDisclosure({
  group,
  pathname,
}: {
  group: Extract<PublicMenuItem, { items: readonly NavLink[] }>;
  pathname: string | null;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const current = group.items.some((link) => currentPage(pathname, link.href));
  useEffect(() => {
    const details = ref.current;

    if (!details) {
      return () => undefined;
    }

    function dismiss(event: MouseEvent | KeyboardEvent) {
      if (!details?.open) {
        return;
      }

      const inside =
        event.target instanceof Node && details.contains(event.target);

      const keyboard = event instanceof KeyboardEvent;

      if (keyboard ? event.key !== "Escape" : inside) {
        return;
      }

      details.open = false;

      const interactive =
        event.target instanceof Element &&
        event.target.closest(
          'a[href], button, input, select, textarea, summary, label, [tabindex]:not([tabindex="-1"]), [contenteditable]',
        ) !== null;

      const focusLost =
        event.target === document.body &&
        document.activeElement === document.body;

      if (keyboard ? inside || focusLost : !interactive) {
        details.querySelector("summary")?.focus();
      }
    }

    document.addEventListener("click", dismiss);
    document.addEventListener("keydown", dismiss);

    return () => {
      document.removeEventListener("click", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);

  return (
    <details ref={ref} name="main-navigation" className="group relative">
      <summary
        aria-current={current ? "true" : undefined}
        className={cn(
          barLabel,
          "cursor-pointer list-none gap-1 underline-offset-4",
          current && "underline",
        )}
      >
        {group.label}
        <ChevronDown
          aria-hidden="true"
          className="size-4 group-open:rotate-180"
        />
      </summary>
      <div
        data-menu-disclosure=""
        className="absolute right-0 mt-2 max-h-60 w-60 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md"
      >
        <GroupLinks
          items={group.items}
          pathname={pathname}
          placement="disclosure"
          follow={(event) => {
            if (ref.current && isPlainClick(event)) {
              ref.current.open = false;
            }
          }}
        />
      </div>
    </details>
  );
}

interface FooterColumn {
  key: string;
  heading?: string;
  links: NavLink[];
}

function footerColumns(items: readonly PublicMenuItem[]) {
  const columns: FooterColumn[] = [];

  for (const item of items) {
    const key = itemKey(item);
    const last = columns.at(-1);

    if ("items" in item) {
      columns.push({ key, heading: item.label, links: [...item.items] });
    } else if (last && last.heading === undefined) {
      last.links.push(item);
    } else {
      columns.push({ key, links: [item] });
    }
  }

  return columns;
}

export function FooterNavigation({
  items,
}: {
  items: readonly PublicMenuItem[];
}) {
  const preview = useContext(PreviewingMenu);
  const isHydrated = useIsHydrated();
  const [pathname, setPathname] = useState<string | null>(null);

  if (items.length === 0) {
    return null;
  }

  return (
    <nav
      aria-label="Footer navigation"
      className="grid min-w-0 grid-cols-1 gap-8 sm:grid-cols-2 lg:flex-1 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none lg:gap-12"
    >
      {isHydrated && !preview ? (
        <CurrentPathname onChange={setPathname} />
      ) : null}
      {footerColumns(items).map(({ key, heading, links }) => (
        <div key={key} className="min-w-0">
          {heading ? <FooterHeading>{heading}</FooterHeading> : null}
          <GroupLinks items={links} pathname={pathname} placement="footer" />
        </div>
      ))}
    </nav>
  );
}

function MenuBar({
  navLinks,
  brand,
  siteName,
}: {
  navLinks: readonly PublicMenuItem[];
  brand: ReactNode;
  siteName?: string;
}) {
  const preview = useContext(PreviewingMenu);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const isHydrated = useIsHydrated();
  const [pathname, setPathname] = useState<string | null>(null);
  const canShowLinks = navLinks.length <= MOST_LINKS_IN_THE_BAR;
  const available = useRef<HTMLDivElement>(null);
  const links = useRef<HTMLUListElement>(null);
  const followed = useRef<string>(null);
  const [linksFit, setLinksFit] = useState(true);

  const follow: Follow = (event) => {
    followed.current = isPlainClick(event) ? event.currentTarget.href : null;
    setIsMobileMenuOpen(false);
  };

  useLayoutEffect(() => {
    const space = available.current;
    const list = links.current;

    if (
      !canShowLinks ||
      !space ||
      !list ||
      typeof ResizeObserver === "undefined"
    ) {
      return () => undefined;
    }

    const measure = () => {
      const fits =
        list.offsetWidth > 0 && list.offsetWidth <= space.clientWidth;

      setLinksFit(fits);

      if (fits) {
        setIsMobileMenuOpen(false);
      }
    };

    const observer = new ResizeObserver(measure);
    observer.observe(space);
    observer.observe(list);
    measure();

    return () => observer.disconnect();
  }, [canShowLinks]);

  return (
    <Sheet
      open={isMobileMenuOpen}
      onOpenChange={(open) => {
        followed.current = null;
        setIsMobileMenuOpen(open);
      }}
    >
      {isHydrated && !preview ? (
        <CurrentPathname onChange={setPathname} />
      ) : null}
      <header data-site-header="">
        {preview ? null : <PublicSkipLink />}
        <nav
          className={cn(BAR_CLASS, preview && "relative z-auto")}
          aria-label="Main navigation"
        >
          <div className={BAR_ROW_CLASS}>
            {brand}
            <div
              ref={available}
              className="relative ml-auto flex min-w-11 flex-1 items-center justify-end"
            >
              <ul
                ref={links}
                data-menu-list=""
                className={cn(
                  "hidden w-max shrink-0 items-center gap-2 p-0 lg:gap-4",
                  canShowLinks && "md:flex",
                  !linksFit && "invisible absolute right-0",
                )}
              >
                {navLinks.map((item) => (
                  <li key={itemKey(item)}>
                    {"items" in item ? (
                      <GroupDisclosure group={item} pathname={pathname} />
                    ) : (
                      <PublicLink
                        link={item}
                        pathname={pathname}
                        placement="bar"
                      />
                    )}
                  </li>
                ))}
              </ul>
              <SheetTrigger
                data-menu-trigger=""
                render={
                  <Button variant="ghost" size="icon-touch">
                    <Menu aria-hidden="true" />
                  </Button>
                }
                className={canShowLinks && linksFit ? "md:hidden" : undefined}
                aria-label="Open menu"
              />
            </div>
          </div>

          <SheetContent
            id="mobile-menu"
            side="left"
            className="w-full sm:max-w-none pointer-coarse:[&>button]:min-w-11"
            finalFocus={() =>
              followed.current !== window.location.href ||
              document.querySelector(":target") === null
            }
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Main navigation</SheetTitle>
              <SheetDescription>
                The pages of {siteName ?? "this site"}.
              </SheetDescription>
            </SheetHeader>
            <div className="container-responsive flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-20 pb-8">
              <ul className="flex flex-col gap-2 p-0">
                {navLinks.map((item) => (
                  <li key={itemKey(item)}>
                    {"items" in item ? (
                      <>
                        <h2 className="mt-4 mb-2 text-sm font-semibold text-muted-foreground wrap-anywhere">
                          {item.label}
                        </h2>
                        <GroupLinks
                          items={item.items}
                          pathname={pathname}
                          placement="drawer"
                          follow={follow}
                        />
                      </>
                    ) : (
                      <PublicLink
                        link={item}
                        pathname={pathname}
                        placement="drawer"
                        follow={follow}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </SheetContent>
        </nav>
      </header>
    </Sheet>
  );
}

const NO_NAV_LINKS: readonly PublicMenuItem[] = [];

export function NavbarClient({
  navLinks = NO_NAV_LINKS,
  homeHref,
  siteName,
  shortName,
}: NavbarClientProps) {
  const brand = (
    <Brand siteName={siteName} shortName={shortName} homeHref={homeHref} />
  );

  if (navLinks.length > 0) {
    return <MenuBar navLinks={navLinks} brand={brand} siteName={siteName} />;
  }

  const Bar = homeHref !== undefined && siteName !== undefined ? "nav" : "div";

  return (
    <header data-site-header="">
      <PublicSkipLink />
      <Bar
        className={BAR_CLASS}
        aria-label={Bar === "nav" ? "Main navigation" : undefined}
      >
        <div className={BAR_ROW_CLASS}>{brand}</div>
      </Bar>
    </header>
  );
}

export function MenuPreview({
  purpose,
  items,
  siteName,
}: {
  purpose: MenuPurpose;
  items: readonly PublicMenuItem[];
  siteName: string | null;
}) {
  if (!items.length) {
    return null;
  }

  return (
    <PreviewingMenu.Provider value={true}>
      {purpose === "footer" ? (
        <div className="bg-invert px-4 py-12 text-invert-foreground">
          <FooterNavigation items={items} />
        </div>
      ) : (
        <NavbarClient
          navLinks={items}
          siteName={siteName ?? undefined}
          shortName={siteName ? siteInitials(siteName) : undefined}
        />
      )}
    </PreviewingMenu.Provider>
  );
}
