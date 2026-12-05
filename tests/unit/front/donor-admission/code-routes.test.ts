import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { UNDERSCORE_NOT_FOUND_ROUTE } from "next/dist/shared/lib/entry-constants";
import { describe, expect, it } from "vitest";

import {
  DONOR_CODE_ROUTE_PATHS,
  DONOR_CODE_ROUTE_PREFIXES,
  DONOR_NOT_FOUND_ROUTE,
  isCatchAllOnlyPath,
} from "../../../../apps/donor/lib/route-policy";

const PUBLIC_CATCH_ALL = "[[...cmsSlug]]";

function routeSegments(dir: string, segments: string[] = []): string[][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) return [];
      const next = entry.name.startsWith("(")
        ? segments
        : [...segments, entry.name];
      return routeSegments(path.join(dir, entry.name), next);
    }
    return /^(page|route)\.tsx?$/.test(entry.name) ? [segments] : [];
  });
}

const ROUTES = routeSegments("apps/donor/app");
const CODE_ROUTES = ROUTES.filter(
  (segments) => !segments.includes(PUBLIC_CATCH_ALL),
);
const isDynamic = (segment: string) => segment.startsWith("[");
const asPath = (segments: string[]) => `/${segments.join("/")}`;

describe("the donor app's code routes are the list the proxy reads", () => {
  it("has one optional catch-all, the public pages' at the root", () => {
    expect(
      ROUTES.filter((segments) => segments.some((s) => s.startsWith("[["))),
    ).toEqual([[PUBLIC_CATCH_ALL]]);
  });

  it("names every static code route as a path or under a prefix", () => {
    for (const segments of CODE_ROUTES.filter((s) => !s.some(isDynamic))) {
      const route = asPath(segments);
      const listed =
        (DONOR_CODE_ROUTE_PATHS as readonly string[]).includes(route) ||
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
  it("is the framework's own not-found route, which renders app/global-not-found.tsx", () => {
    expect(DONOR_NOT_FOUND_ROUTE).toBe(UNDERSCORE_NOT_FOUND_ROUTE);
    expect(existsSync("apps/donor/app/global-not-found.tsx")).toBe(true);
    expect(readFileSync("apps/donor/next.config.ts", "utf8")).toMatch(
      /\bglobalNotFound:\s*true\b/,
    );
  });

  it("is no route file and no listed path, so an organization's name answers it as any missing page", () => {
    expect(ROUTES.map(asPath)).not.toContain(DONOR_NOT_FOUND_ROUTE);
    expect(DONOR_CODE_ROUTE_PATHS as readonly string[]).not.toContain(
      DONOR_NOT_FOUND_ROUTE,
    );
    expect(isCatchAllOnlyPath(DONOR_NOT_FOUND_ROUTE)).toBe(true);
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
