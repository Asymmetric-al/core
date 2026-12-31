import { readdirSync } from "node:fs";
import path from "node:path";

import { isAgentPath } from "@asym/auth/agent-paths";
import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  DONOR_CODE_ROUTE_PATHS,
  DONOR_CODE_ROUTE_PREFIXES,
  DONOR_NOT_FOUND_ROUTE,
  isCatchAllOnlyPath,
  isCodeOwnedPath,
} from "../../../../apps/donor/lib/route-policy";

const PUBLIC_CATCH_ALL = "[[...cmsSlug]]";

function routeSegments(dir: string, segments: string[] = []): string[][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) {
        return [];
      }

      const next = entry.name.startsWith("(")
        ? segments
        : [...segments, entry.name];

      return routeSegments(path.join(dir, entry.name), next);
    }

    return /^(page|route)\.tsx?$/.test(entry.name) ? [segments] : [];
  });
}

const ROUTES = routeSegments("apps/donor/app");

const staticPaths: readonly string[] = DONOR_CODE_ROUTE_PATHS;

const CODE_ROUTES = ROUTES.filter(
  (segments) => !segments.includes(PUBLIC_CATCH_ALL),
);

const isDynamic = (segment: string) => segment.startsWith("[");
const asPath = (segments: string[]) => `/${segments.join("/")}`;

describe("the donor app's code routes are the lists the proxy reads", () => {
  it("has one optional catch-all, the public pages' at the root", () => {
    expect(
      ROUTES.filter((segments) => segments.some((s) => s.startsWith("[["))),
    ).toEqual([[PUBLIC_CATCH_ALL]]);
  });

  it("names every static code route as a path, under a prefix or as a path for agents", () => {
    for (const segments of CODE_ROUTES.filter((s) => !s.some(isDynamic))) {
      const route = asPath(segments);

      const listed =
        staticPaths.includes(route) ||
        isAgentPath(route) ||
        DONOR_CODE_ROUTE_PREFIXES.some((prefix) => route.startsWith(prefix));

      expect(listed, route).toBe(true);
    }
  });

  it("keeps every dynamic code route under a prefix", () => {
    for (const segments of CODE_ROUTES.filter((s) => s.some(isDynamic))) {
      const route = asPath(segments);
      expect(
        DONOR_CODE_ROUTE_PREFIXES.some((prefix) => route.startsWith(prefix)),
        route,
      ).toBe(true);
    }
  });

  it("has a route file for every listed path", () => {
    const routes = CODE_ROUTES.map(asPath);

    for (const listed of DONOR_CODE_ROUTE_PATHS) {
      expect(routes, listed).toContain(listed);
    }
  });

  it("answers every child of a listed prefix with a required catch-all", () => {
    for (const prefix of DONOR_CODE_ROUTE_PREFIXES) {
      const segment = prefix.slice(1, -1);
      expect(
        CODE_ROUTES.some(
          (segments) =>
            segments.length === 2 &&
            segments[0] === segment &&
            /^\[\.\.\.[^\]]+\]$/.test(segments[1] ?? ""),
        ),
        prefix,
      ).toBe(true);
    }
  });
});

describe("the application's not-found route, which Core's names are rewritten to", () => {
  it("is a listed static code route under a first segment the donor app routes and no organization's page can take", () => {
    expect(DONOR_NOT_FOUND_ROUTE).toBe("/help/not-found");
    expect(CODE_ROUTES.map(asPath)).toContain(DONOR_NOT_FOUND_ROUTE);
    expect(staticPaths).toContain(DONOR_NOT_FOUND_ROUTE);
    expect(isCatchAllOnlyPath(DONOR_NOT_FOUND_ROUTE)).toBe(false);
    expect(isCodeOwnedPath(DONOR_NOT_FOUND_ROUTE)).toBe(true);
    expect(isReservedPublicPageSlug(DONOR_NOT_FOUND_ROUTE)).toBe(true);
  });

  it("sits outside the public pages' layouts, with no layout or boundary of its own but the not-found one beside its page", () => {
    const files = readdirSync("apps/donor/app/help/not-found").sort();
    expect(files).toEqual(["not-found.tsx", "page.tsx"]);
  });

  it("calls notFound() in its page, outside any boundary that would catch it on the server, so every render answers 404 before any byte is sent, under the application's not-found title", async () => {
    const page = await import("../../../../apps/donor/app/help/not-found/page");

    const globalPage =
      await import("../../../../apps/donor/app/global-not-found");

    expect(() => page.default()).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(page.metadata).toEqual(globalPage.metadata);
    expect(page.metadata.title).toEqual({ absolute: "Not Found | Give Hope" });
    expect(page.metadata.robots).toEqual({ index: false });
  });

  it("is a blocking route, since instant navigation cannot be validated on a segment that is never found", async () => {
    const page = await import("../../../../apps/donor/app/help/not-found/page");
    expect(page.instant).toBe(false);
  });

  it("renders in its boundary the very page app/global-not-found.tsx renders in its body", async () => {
    const boundary =
      await import("../../../../apps/donor/app/help/not-found/not-found");

    const globalPage =
      await import("../../../../apps/donor/app/global-not-found");

    const inBoundary = renderToStaticMarkup(createElement(boundary.default));
    const inGlobal = renderToStaticMarkup(createElement(globalPage.default));
    expect(inBoundary).toMatch(/^<main[\s>]/);
    expect(inBoundary).toContain("Page not found");
    expect(inBoundary).toContain('href="/"');
    expect(inGlobal).toContain(
      `<body class="m-0 bg-background font-sans text-foreground">${inBoundary}</body>`,
    );
  });
});

describe("isCatchAllOnlyPath", () => {
  it.each([
    "/",
    "/about-us",
    "/about-us/team",
    "/about",
    "/privacy/missing",
    "/help",
    "/help/x",
    "/checkout/x",
    "/donor-dashboard/x",
    "/api",
    "/auth",
    "/Privacy",
  ])("%s is answered by the public catch-all alone", (pathname) => {
    expect(isCatchAllOnlyPath(pathname)).toBe(true);
  });

  it.each([
    "/privacy",
    "/help/about",
    "/help/not-found",
    "/checkout",
    "/forgot-password/callback",
    "/donor-dashboard/wallet",
    "/no-access",
    "/api/health",
    "/api/nope/deeper",
    "/auth/callback",
    "/auth/nope",
  ])("%s is answered by a code route", (pathname) => {
    expect(isCatchAllOnlyPath(pathname)).toBe(false);
  });
});
