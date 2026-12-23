import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import * as publicPage from "@asym/lib/cms/public-page";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

const fetchPage = vi.fn<typeof fetch>(async () => {
  throw new Error("Unexpected release request");
});

const requestHeaders = vi.hoisted(() =>
  vi.fn(
    async () =>
      new Headers({
        host: "site-a.localhost",
        "x-asym-release-id": "00000000-0000-4000-8000-0000000000a1",
      }),
  ),
);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchPage);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (fetchPage.mock.calls.length > 0) {
    throw new Error("A reserved path reached the release transport");
  }
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The reserved slug check needs a forged release header before either page read, outside the Next request lifecycle.
vi.mock("next/headers", () => ({ headers: requestHeaders }));

const app = "apps/donor/app";
const route = "(public)/(solid)/[[...cmsSlug]]";

function firstSegments(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || /^[_[]/.test(entry.name)) {
      return [];
    }

    return entry.name.startsWith("(")
      ? firstSegments(path.join(dir, entry.name))
      : [entry.name];
  });
}

test("reserves every donor route, and /home, which the proxy answers now that next.config.ts redirects nothing (AL-2680 4e part 2b), while it owns that address", async () => {
  expect(readFileSync("apps/donor/next.config.ts", "utf-8")).not.toMatch(
    /redirects\s*\(/,
  );

  const { HOME_ALIAS_PATH } =
    await import("../../../apps/donor/lib/route-policy");

  const aliases = [HOME_ALIAS_PATH.slice(1)];
  expect(aliases).toEqual(["home"]);
  const owned = new Set([...firstSegments(app), ...aliases]);

  for (const name of owned) {
    expect(publicPage.isReservedPublicPageSlug(name), name).toBe(true);
  }
});

test("frees give and missionaries as one segment, and donate, which no route or redirect owns, and keeps every deeper give and missionaries address", () => {
  for (const slug of ["give", "missionaries", "donate", "donate/monthly"]) {
    expect(publicPage.isReservedPublicPageSlug(slug), slug).toBe(false);
  }

  for (const slug of ["give/monthly", "missionaries/x", "Missionaries/x/y"]) {
    expect(publicPage.isReservedPublicPageSlug(slug), slug).toBe(true);
  }

  for (const segment of ["give", "missionaries", "donate"]) {
    expect(publicPage.PERMANENT_PUBLIC_PAGE_SEGMENTS).not.toContain(segment);
  }
});

test("the route policy holds exactly the first segments a donor route serves", async () => {
  const policy = await import("../../../apps/donor/lib/route-policy");
  expect([...(policy.DONOR_ROUTED_FIRST_SEGMENTS ?? [])].sort()).toEqual(
    [...new Set(firstSegments(app))].sort(),
  );
});

describe("the reserved check reads a slug as the public lookup reads a request", () => {
  it.each([" admin", "api ", " /admin", "give /x", "%61dmin", "%41PI/x"])(
    "reserves %j: decoded once, each segment trimmed, empty segments dropped",
    (slug) => {
      expect(publicPage.isReservedPublicPageSlug(slug)).toBe(true);
    },
  );

  it.each(["about-us", "administration", "admins", " about-us", "give%20x"])(
    "does not reserve %j (guard)",
    (slug) => {
      expect(publicPage.isReservedPublicPageSlug(slug)).toBe(false);
    },
  );
});

describe("the public catch-all streams again, and still refuses a reserved slug before any read", () => {
  it("keeps its loading fallback and sets no instant export: the 404 is decided before rendering", async () => {
    const page =
      await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page");

    expect(existsSync(path.join(app, route, "loading.tsx"))).toBe(true);
    expect("instant" in page).toBe(false);
  });

  it.each([
    "api/nope",
    "auth/nope",
    "web-studio/x",
    "invite/x",
    "admin/x",
    "give/monthly",
    "missionaries/x",
  ])(
    "refuses %s, with a forged live release ID, before either the metadata or the document reads a release",
    async (slug) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");

      const page =
        await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page");

      const props = { params: Promise.resolve({ cmsSlug: slug.split("/") }) };
      await expect(page.generateMetadata(props)).resolves.toEqual({
        title: "Page not found",
      });
      await expect(page.default(props)).rejects.toMatchObject({
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
        message: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
      expect(fetchPage).not.toHaveBeenCalled();
      expect(requestHeaders).not.toHaveBeenCalled();
    },
  );
});
