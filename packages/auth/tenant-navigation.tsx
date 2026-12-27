"use client";

import { AssignmentWatch } from "@asym/database/assignment-watch";
import {
  appPathname,
  isServeUnderPathsEnabled,
  loadDocument,
  withAppBasePath,
} from "@asym/database/document-reload";
import { forgetDocumentReload } from "@asym/database/document-reload-claim";
import {
  DocumentScopeProvider,
  isDocumentScopeFixed,
  useDocumentScope,
} from "@asym/database/document-scope";
import type {
  DocumentScope,
  DocumentSegment,
} from "@asym/database/document-scope";
import {
  ScopeReloadNotice,
  useReloadStuck,
} from "@asym/database/scope-reload-notice";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { isText } from "./guards";
import {
  isOutsideTenantSegment,
  nameAddressSegmentOf,
  parseSubRoleAddress,
  parseTenantAddress,
  stripTenantAddress,
  withTenantAddress,
} from "./tenant-address";
import {
  isWebStudioPagePath,
  WEB_STUDIO_SEGMENT,
  webStudioEntryQuery,
  withWebStudioEntry,
} from "./web-studio";

import type { ComponentProps, MouseEvent, ReactNode } from "react";

function documentPrefixOf(pathname: string): string | null {
  const address = parseTenantAddress(pathname);

  if (address) {
    return address.prefix;
  }

  return isServeUnderPathsEnabled() ? nameAddressSegmentOf(pathname) : null;
}

const NAME_EMPTY_PREFIX_SEGMENT: DocumentSegment = {
  name: "/",
  contains: (pathname) => nameAddressSegmentOf(pathname) === "",
};

function loadedPathname(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  try {
    const [entry] = performance.getEntriesByType("navigation");

    if (!entry) {
      return undefined;
    }

    return appPathname(new URL(entry.name).pathname);
  } catch {
    return undefined;
  }
}

function loadedSegment(): string | null | undefined {
  const pathname = loadedPathname();

  if (pathname === undefined) {
    return undefined;
  }

  return documentPrefixOf(pathname);
}

function addressPathname(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  return appPathname(window.location.pathname);
}

const emptySubscribe = () => () => undefined;

export function TenantRecoveryLink({
  surface,
  className,
  children,
}: {
  surface: "admin" | "missionary";
  className: string;
  children: ReactNode;
}) {
  const pathname =
    useSyncExternalStore(emptySubscribe, addressPathname, () => undefined) ??
    "/";

  const address = isServeUnderPathsEnabled()
    ? parseSubRoleAddress(pathname)
    : parseTenantAddress(pathname);

  const home =
    address &&
    (surface === "admin" || !address.subRole) &&
    !isOutsideTenantSegment(address.innerPathname)
      ? address.prefix
      : "/";

  return (
    <a href={withAppBasePath(home)} className={className}>
      {children}
    </a>
  );
}

type SegmentBoundary = {
  crosses: (pathname: string) => boolean;
};

const SegmentContext = createContext<SegmentBoundary | null>(null);

function tenantSegmentOf(pathname: string): string | null {
  if (isWebStudioPagePath(pathname)) {
    return WEB_STUDIO_SEGMENT.name;
  }

  const address = parseTenantAddress(pathname);

  if (address) {
    return address.prefix;
  }

  if (isServeUnderPathsEnabled()) {
    return nameAddressSegmentOf(pathname);
  }

  return isOutsideTenantSegment(pathname) ? null : "unprefixed";
}

function addressSegmentOf(pathname: string): string | null {
  if (isWebStudioPagePath(pathname)) {
    return WEB_STUDIO_SEGMENT.name;
  }

  return documentPrefixOf(pathname);
}

function loadedAddressSegment(): string | null | undefined {
  const pathname = loadedPathname();

  return pathname === undefined ? undefined : addressSegmentOf(pathname);
}

function SegmentCrossingWatcher({
  documentSegment,
  onCrossed,
}: {
  documentSegment: string | null | undefined;
  onCrossed: (crossed: true) => void;
}) {
  const addressSegment = addressSegmentOf(usePathname() ?? "/");

  const crossed =
    documentSegment !== undefined && addressSegment !== documentSegment;

  useEffect(() => {
    if (crossed) {
      onCrossed(true);
    }
  }, [crossed, onCrossed]);

  return null;
}

export function TenantSegmentBoundary({ children }: { children: ReactNode }) {
  const documentSegment = useMemo(() => loadedAddressSegment(), []);

  const value = useMemo<SegmentBoundary>(
    () => ({
      crosses: (pathname) =>
        documentSegment !== undefined &&
        tenantSegmentOf(pathname) !== documentSegment,
    }),
    [documentSegment],
  );

  const [crossed, setCrossed] = useState(false);

  return (
    <SegmentContext.Provider value={value}>
      <Suspense fallback={null}>
        <SegmentCrossingWatcher
          documentSegment={documentSegment}
          onCrossed={setCrossed}
        />
      </Suspense>
      {crossed ? <ScopeReloadNotice /> : children}
    </SegmentContext.Provider>
  );
}

export function PathSegmentBoundary({
  segment,
  children,
}: {
  segment: string;
  children: ReactNode;
}) {
  if (!segment.startsWith("/") || segment.length < 2) {
    throw new TypeError(
      `A path segment is a page path such as /donor-dashboard, not "${segment}".`,
    );
  }

  const value = useMemo<SegmentBoundary>(() => {
    const segmentOf = (pathname: string) =>
      pathname === segment || pathname.startsWith(`${segment}/`)
        ? segment
        : null;

    const loaded = loadedPathname();

    const documentSegment =
      loaded === undefined ? undefined : segmentOf(loaded);

    return {
      crosses: (pathname) =>
        documentSegment !== undefined &&
        segmentOf(pathname) !== documentSegment,
    };
  }, [segment]);

  return (
    <SegmentContext.Provider value={value}>{children}</SegmentContext.Provider>
  );
}

function policyPageOf(pages: readonly string[], pathname: string): string {
  const inner = stripTenantAddress(pathname);

  return (
    pages.find((page) => inner === page || inner.startsWith(`${page}/`)) ?? ""
  );
}

function PolicyPageWatcher({
  pages,
  documentPage,
  onCrossed,
}: {
  pages: readonly string[];
  documentPage: string | undefined;
  onCrossed: (crossed: true) => void;
}) {
  const page = policyPageOf(pages, usePathname() ?? "/");
  const crossed = documentPage !== undefined && page !== documentPage;
  useEffect(() => {
    if (crossed) {
      onCrossed(true);
    }
  }, [crossed, onCrossed]);

  return null;
}

export function DocumentPolicyBoundary({
  pages,
  children,
}: {
  pages: readonly string[];
  children: ReactNode;
}) {
  const outer = useContext(SegmentContext);
  const loaded = useMemo(() => loadedPathname() ?? addressPathname(), []);

  const documentPage =
    loaded === undefined ? undefined : policyPageOf(pages, loaded);

  const value = useMemo<SegmentBoundary>(
    () => ({
      crosses: (pathname) =>
        Boolean(outer?.crosses(pathname)) ||
        (documentPage !== undefined &&
          policyPageOf(pages, pathname) !== documentPage),
    }),
    [outer, pages, documentPage],
  );

  const [crossed, setCrossed] = useState(false);

  return (
    <SegmentContext.Provider value={value}>
      <Suspense fallback={null}>
        <PolicyPageWatcher
          pages={pages}
          documentPage={documentPage}
          onCrossed={setCrossed}
        />
      </Suspense>
      {crossed ? <ScopeReloadNotice /> : children}
    </SegmentContext.Provider>
  );
}

export function ReloadAcrossSegment() {
  return <ScopeReloadNotice />;
}

function useCrossesSegment(): (href: string) => boolean {
  const segment = useContext(SegmentContext);

  return useCallback(
    (href: string) => {
      if (!segment || !href.startsWith("/") || href.startsWith("//")) {
        return false;
      }

      return segment.crosses(href.split(/[?#]/)[0] || "/");
    },
    [segment],
  );
}

export function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  const target = event.currentTarget.getAttribute("target");

  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    (!target || target === "_self") &&
    !event.currentTarget.hasAttribute("download")
  );
}

export class TenantScopeMismatchError extends Error {
  constructor(addressPrefix: string | null, scopePrefix: string) {
    super(
      `The page address prefix "${addressPrefix ?? "(none)"}" does not match ` +
        `the document's scope "${scopePrefix}". The page was rendered without ` +
        "the tenant its address names; if the server is bound to a loopback " +
        "IP address, the proxy rewrite left the server (record D-19).",
    );
    this.name = "TenantScopeMismatchError";
  }
}

function neverFixedScope(): boolean {
  return !isDocumentScopeFixed();
}

function isAtLoadedAddress(addressPrefix: string | null): boolean {
  if (typeof window === "undefined") {
    return true;
  }

  const loaded = loadedSegment();

  return loaded !== undefined && loaded === addressPrefix;
}

function loadedElsewhere(prefix: string): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const loaded = loadedSegment();

  return loaded !== undefined && loaded !== prefix;
}

export function TenantDocument({
  scope,
  children,
}: {
  scope: DocumentScope;
  children: ReactNode;
}) {
  const addressPrefix = documentPrefixOf(usePathname() ?? "/");
  const mismatch = addressPrefix !== scope.addressPrefix;

  if (mismatch && neverFixedScope() && isAtLoadedAddress(addressPrefix)) {
    throw new TenantScopeMismatchError(addressPrefix, scope.addressPrefix);
  }

  const enteredWithoutLoad =
    !mismatch && neverFixedScope() && loadedElsewhere(scope.addressPrefix);

  const reload = mismatch || enteredWithoutLoad;
  const stuck = useReloadStuck(reload, "crossing");

  useEffect(() => {
    if (!reload) {
      forgetDocumentReload();
    }
  }, [reload]);

  if (stuck) {
    throw new TenantScopeMismatchError(addressPrefix, scope.addressPrefix);
  }

  if (reload) {
    return <ScopeReloadNotice requestReload={false} />;
  }

  return (
    <DocumentScopeProvider
      scope={scope}
      segment={
        scope.addressPrefix === "" ? NAME_EMPTY_PREFIX_SEGMENT : undefined
      }
    >
      <span
        hidden
        data-tenant-scope={scope.addressPrefix}
        data-tenant-assignment={scope.assignmentId}
      />
      <AssignmentWatch />
      {children}
    </DocumentScopeProvider>
  );
}

export function useTenantHref(): (href: string) => string {
  const scope = useDocumentScope();

  return useCallback(
    (href: string) =>
      withWebStudioEntry(
        withTenantAddress(scope?.addressPrefix ?? null, href),
        scope,
      ),
    [scope],
  );
}

function withEntryQuery(
  query: Exclude<LinkHref, string>["query"],
  entry: Record<string, string>,
): Exclude<LinkHref, string>["query"] {
  if (isText(query)) {
    const params = new URLSearchParams(query);

    for (const [name, value] of Object.entries(entry)) {
      params.set(name, value);
    }

    return params.toString();
  }

  return { ...query, ...entry };
}

type LinkHref = ComponentProps<typeof Link>["href"];

export type TenantLinkHref =
  | string
  | (Exclude<LinkHref, string> & { href?: never });

function prefixLinkHref(
  href: LinkHref,
  toHref: (href: string) => string,
  scope: DocumentScope | null,
): LinkHref {
  if (isText(href)) {
    return toHref(href);
  }

  if (href instanceof URL) {
    throw new TypeError(
      "TenantLink does not take a URL object: pass the path of a page on this site, or use <a> for another site.",
    );
  }

  if (!isText(href.pathname)) {
    return href;
  }

  const pathname = withTenantAddress(
    scope?.addressPrefix ?? null,
    href.pathname,
  );

  const entry =
    !href.host &&
    !href.hostname &&
    !href.protocol &&
    isWebStudioPagePath(pathname)
      ? webStudioEntryQuery(scope)
      : null;

  if (!entry) {
    return { ...href, pathname };
  }

  if (isText(href.search)) {
    const search = new URLSearchParams(href.search);

    for (const [name, value] of Object.entries(entry)) {
      search.set(name, value);
    }

    return { ...href, pathname, search: `?${search.toString()}` };
  }

  return { ...href, pathname, query: withEntryQuery(href.query, entry) };
}

function linkPathname(href: LinkHref): string | null {
  if (isText(href)) {
    return href;
  }

  return isText(href.pathname) ? href.pathname : null;
}

function anchorAddress(anchor: HTMLAnchorElement): string | null {
  const url = new URL(anchor.href);

  if (url.origin !== window.location.origin) {
    return null;
  }

  return `${url.pathname}${url.search}${url.hash}`;
}

let crossingLoadBegun = false;

export function loadCrossing(address: string, replace: boolean): void {
  if (!crossingLoadBegun) {
    crossingLoadBegun = true;
    setTimeout(() => {
      crossingLoadBegun = false;
    }, 0);
  }

  loadDocument(address, { replace });
}

export function TenantLink({
  href,
  children,
  onClick,
  prefetch,
  replace,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & { href: TenantLinkHref }) {
  const toHref = useTenantHref();
  const scope = useDocumentScope();
  const crosses = useCrossesSegment();
  const prefixed = prefixLinkHref(href, toHref, scope);
  const pathname = linkPathname(prefixed);
  const crossing = pathname !== null && crosses(pathname);

  return (
    <Link
      href={prefixed}
      prefetch={crossing ? false : prefetch}
      replace={replace}
      onClick={(event) => {
        onClick?.(event);

        if (!crossing || event.defaultPrevented || !isPlainClick(event)) {
          return;
        }

        const address = anchorAddress(event.currentTarget);

        if (address === null) {
          return;
        }

        event.preventDefault();
        loadCrossing(address, replace === true);
      }}
      {...props}
    >
      {children}
    </Link>
  );
}

export function TenantFragmentLink({
  href,
  children,
  ...props
}: ComponentProps<"a"> & { href: string }) {
  const toHref = useTenantHref();

  return (
    <a {...props} href={withAppBasePath(toHref(href))}>
      {children}
    </a>
  );
}

type AppRouter = ReturnType<typeof useRouter>;

export function useTenantRouter(): AppRouter {
  const router = useRouter();
  const toHref = useTenantHref();
  const crosses = useCrossesSegment();

  return useMemo(
    () => ({
      ...router,
      push: (href, ...options) => {
        const target = toHref(href);

        if (crosses(target)) {
          loadCrossing(withAppBasePath(target), false);
        } else {
          router.push(target, ...options);
        }
      },
      replace: (href, ...options) => {
        const target = toHref(href);

        if (crosses(target)) {
          loadCrossing(withAppBasePath(target), true);
        } else {
          router.replace(target, ...options);
        }
      },
      prefetch: (href, ...options) => {
        const target = toHref(href);

        if (!crosses(target)) {
          router.prefetch(target, ...options);
        }
      },
      refresh: () => {
        if (!crossingLoadBegun) {
          router.refresh();
        }
      },
    }),
    [router, toHref, crosses],
  );
}

export function useCopiedLinkHref(): (href: string) => string {
  const scope = useDocumentScope();
  const toHref = useTenantHref();

  const carriesId =
    !!scope?.addressPrefix && parseTenantAddress(scope.addressPrefix) !== null;

  return useCallback(
    (href: string) =>
      isServeUnderPathsEnabled() && !carriesId ? href : toHref(href),
    [carriesId, toHref],
  );
}

export function useRoutePathname(): string {
  return stripTenantAddress(usePathname() ?? "/");
}
