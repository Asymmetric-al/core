import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Source-text guards for the donor static shell.
 *
 * Under Cache Components every public route's crawler-visible HTML depends on
 * request reads staying out of shared chrome. Each regression below produces a
 * perfectly green build while silently emptying the prerendered HTML, so a
 * build gate cannot catch them — only these assertions can.
 *
 * The `(dashboard)` assertions ride along rather than living in a separate
 * suite: the same class of silent regression applies to the Suspense boundary
 * this change added above the dashboard's auth-gated layout.
 */
const readRaw = (relativePath: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../${relativePath}`, import.meta.url)),
    "utf-8",
  );

/**
 * The files below document *why* each banned API is banned, so a naive text
 * match would trip on its own explanation. Assert against code only.
 */
const stripComments = (source: string) =>
  source
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .replaceAll(/(^|[^:])\/\/.*$/gm, "$1");

const read = (relativePath: string) => stripComments(readRaw(relativePath));

describe("donor shell contract: public static shell + dashboard gate ordering", () => {
  it("ships no install manifest or service worker for public organization names", () => {
    expect(
      existsSync(
        fileURLToPath(
          new URL("../../../../public/manifest.webmanifest", import.meta.url),
        ),
      ),
    ).toBe(false);
    expect(
      existsSync(
        fileURLToPath(
          new URL(
            "../../../../apps/donor/public/manifest.webmanifest",
            import.meta.url,
          ),
        ),
      ),
    ).toBe(false);

    for (const file of [
      "apps/donor/app/layout.tsx",
      "apps/donor/app/(public)/layout.tsx",
    ]) {
      const source = read(file);
      expect(source).not.toMatch(
        /manifest.webmanifest|rel=["']manifest["']|serviceWorker/,
      );
    }
  });

  it("ships a neutral donor icon with no text element", () => {
    const icon = readRaw("apps/donor/public/icon.svg");
    expect(icon).not.toMatch(/<text\b/i);
  });

  it("keeps Core identity metadata defaults out of the donor root layout", () => {
    const source = read("apps/donor/app/layout.tsx");
    expect(source).not.toMatch(
      /\b(keywords|authors|creator|publisher|verification|ogImage|msvalidate\.01|openGraph|twitter)\b/,
    );
  });

  it("keeps the donor root layout free of a Suspense boundary", () => {
    const source = read("apps/donor/app/layout.tsx");

    // A boundary here excludes every route below it from the static shell —
    // including siblings that never suspend — so all public HTML ends up inside
    // <div hidden> and only appears once inline JS runs.
    expect(source).not.toMatch(/<Suspense/);
    expect(source).not.toMatch(/from\s+["']react["'][\s\S]*Suspense/);
    expect(source).not.toMatch(/\bSuspense\b/);
  });

  it("keeps the public navbar free of URL reads", () => {
    const source = read("packages/ui/components/public/navbar-client.tsx");

    // usePathname() in shared chrome is request data: it blocks prerendering
    // for every public route with a dynamic param. The current-page mark reads
    // it only in a reader mounted after hydration; shadscan-navbar.test.tsx
    // proves the server render makes no read.
    // The read goes through the tenant helper (council round 1, A10).
    expect(source.match(/useRoutePathname\(/g)).toHaveLength(1);
    expect(source.match(/<CurrentPathname /g)).toHaveLength(2);
    expect(
      source.match(/isHydrated && !preview \?\s*\(\s*<CurrentPathname /g),
    ).toHaveLength(2);
    expect(source).not.toMatch(/HERO_PAGES/);
    expect(source).not.toMatch(
      /NavbarVariant|isHeroPage|variant === "hero"|scrollY|"scroll"/,
    );
  });

  it("keeps the route view-transition template free of URL reads", () => {
    const source = read(
      "packages/ui/components/view-transitions/route-main-template.tsx",
    );

    // The remount key must come from template.tsx, not from the pathname.
    expect(source).not.toMatch(/usePathname/);
    expect(source).not.toMatch(/key=\{pathname\}/);
  });

  it("streams the served Site's header and footer in the one public layout, each behind a fallback in the static shell", () => {
    const layout = read("apps/donor/app/(public)/layout.tsx");
    expect(layout).toMatch(
      /<Suspense fallback=\{<SiteNavbar site=\{null\} \/>\}>\s*<SiteHeader \/>\s*<\/Suspense>/,
    );
    expect(layout).toMatch(
      /<Suspense fallback=\{<Footer credit=\{null\} \/>\}>\s*<SiteFooter \/>\s*<\/Suspense>/,
    );
    expect(layout).not.toMatch(/headers\(\)|readPublicSite/);
    expect(
      existsSync(
        fileURLToPath(
          new URL(
            "../../../../apps/donor/app/(public)/(solid)/layout.tsx",
            import.meta.url,
          ),
        ),
      ),
    ).toBe(false);
  });

  it("keeps every public page inside a navbar route group", () => {
    const publicRoot = fileURLToPath(
      new URL("../../../../apps/donor/app/(public)", import.meta.url),
    );

    const pages = readdirSync(publicRoot, {
      recursive: true,
      encoding: "utf-8",
    })
      // readdirSync returns backslash-separated paths on Windows.
      .map((entry) => entry.replaceAll("\\", "/"))
      .filter((entry) => entry.endsWith("page.tsx"));

    // Only (solid) pins a navbar variant. A page added directly under
    // (public) renders with no navbar at all, and nothing else would catch it.
    expect(pages.length).toBeGreaterThan(0);

    for (const page of pages) {
      expect(page).toMatch(/^\(solid\)\//);
    }
  });

  it("lets host metadata wait for a request without blocking the page shell", () => {
    const source = read("apps/donor/app/request-host-metadata.tsx");

    expect(source).toMatch(/await connection\(\)/);
    expect(source).toMatch(
      /<Suspense fallback=\{null\}>\s*<RequestHostMetadataMarker \/>\s*<\/Suspense>/,
    );
  });

  it.each([
    "(dashboard)/donor-dashboard/portal-page.tsx",
    "(auth)/forgot-password/page.tsx",
    "(auth)/forgot-password/address/page.tsx",
    "no-access/page.tsx",
  ])("streams the request for host-specific metadata in %s", (route) => {
    const source = read(`apps/donor/app/${route}`);

    expect(source).toContain("<RequestHostMetadata />");
  });

  it("puts every dashboard page inside the server check for a linked donor", () => {
    const root = "apps/donor/app/(dashboard)/donor-dashboard";

    const pages = readdirSync(
      fileURLToPath(new URL(`../../../../${root}`, import.meta.url)),
      { recursive: true, encoding: "utf-8" },
    ).filter((path) => /(?:^|[\\/])page\.[jt]sx?$/.test(path));

    expect(pages).toContain("page.tsx");

    for (const path of pages) {
      const source = read(`${root}/${path.replaceAll("\\", "/")}`);
      expect(source, path).toMatch(
        /import \{ PortalPage \} from ".*\/portal-page";/,
      );
      expect(source, path).toMatch(/return \(\s*<PortalPage fallback=\{/);
    }
  });

  it("keeps the dashboard group's Suspense boundary in place", () => {
    const source = read("apps/donor/app/(dashboard)/layout.tsx");

    // The nested donor-dashboard layout awaits getAuthContext() behind its own
    // boundary (WP2b, AL-2675); this group boundary stays as the backstop, as
    // a loading.tsx cannot wrap its own segment's layout.
    expect(source).toMatch(/<Suspense/);
    expect(source).toMatch(/DashboardShellSkeleton/);
  });

  it("leaves the sign-in notice for the destination when the dashboard redirects", () => {
    expect(read("apps/donor/app/(dashboard)/layout.tsx")).not.toContain(
      "SignedInNotice",
    );
  });

  it.each([
    "no-access/page.tsx",
    "auth/monthly-gifts/page.tsx",
    "auth/claim/page.tsx",
  ])("keeps the sign-in notice at the private arrival %s", (file) => {
    expect(read(`apps/donor/app/${file}`)).toContain("<SignedInNotice");
  });

  it("keeps the notice off public websites, including their checkout", () => {
    expect(read("apps/donor/app/layout.tsx")).not.toContain("SignedInNotice");

    const page = read("apps/donor/app/(public)/(solid)/checkout/page.tsx");
    expect(page).toContain("<CheckoutSignInNotice />");
    expect(page).toMatch(/coreName\s*\?\s*<SignedInNotice/);
  });

  it("keeps the donor dashboard role gate in the layout", () => {
    const source = read(
      "apps/donor/app/(dashboard)/donor-dashboard/layout.tsx",
    );

    // Defence in depth. Since WP2b (AL-2675) it wraps the portal's header and
    // pages inside the portal's document scope; the footer stays in the static
    // shell. That is only safe while the edge below is the primary gate — the
    // two assertions have to move together.
    expect(source).toMatch(/await readPortalAdmission\(\)/);

    const admission = read(
      "apps/donor/app/(dashboard)/donor-dashboard/portal-page.tsx",
    );

    expect(admission).toMatch(/hasAnyContextRole/);
    expect(admission).toMatch(/redirect\("\/no-access"\)/);
  });

  it("gives every live Navbar consumer a real main skip target", () => {
    const solid = read("apps/donor/app/(public)/layout.tsx");

    const dashboard = read(
      "apps/donor/app/(dashboard)/donor-dashboard/layout.tsx",
    );

    expect(solid).toMatch(/<main\b[^>]*\bid=["']main-content["']/);
    expect(dashboard).toMatch(/<main\b[^>]*\bid=["']main-content["']/);
    expect(solid).not.toMatch(/<div id=["']main-content["']/);
  });

  it("keeps the edge as the primary role gate for the dashboard", () => {
    const source = read("apps/donor/proxy.ts");

    // A sibling gate redirects *after* children render, so a wrong-role visitor
    // must never reach the app at all. Losing any one of these silently demotes
    // the dashboard to the redirect-only gate above.
    expect(source).toMatch(
      /protectedRoutePrefixes:\s*\[[^\]]*"\/donor-dashboard"/,
    );
    expect(source).toMatch(/allowedRoles:\s*\[[^\]]*"donor"/);
    expect(source).toMatch(/resolveUserRole:\s*resolveUserRoleFromDatabase/);

    // publicRoutes is checked before authentication and returns early, so an
    // entry here would cancel every check above it.
    const publicRoutes = /publicRoutes:\s*\[([\s\S]*?)\]/.exec(source)?.[1];
    expect(publicRoutes).toBeTruthy();
    expect(publicRoutes).not.toMatch(/"\/donor-dashboard"/);
  });
});
