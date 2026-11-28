import { safeNextParam } from "@asym/auth/demo-login";
import { afterEach, describe, expect, it, vi } from "vitest";

import { legacyRedirects as staffForwards } from "../../../apps/admin/lib/legacy-redirects";
import { legacyRedirects as workspaceForwards } from "../../../apps/missionary/lib/legacy-redirects";

vi.mock("../../../scripts/load-workspace-env.mjs", () => ({
  loadWorkspaceEnvironment: () => ({}),
}));

type Forward = { source: string; destination: string };

const T = "00000000-0000-0000-0000-000000000001";

const WHOLE_SUBTREE = /^(.*?)\/:\w+[*+]$/;

const REVIEWED_EXACT_ALIASES: Record<string, readonly string[]> = {
  staff: ["/mc", "/mc/"],
  workspace: [
    "/ministry-updates",
    "/:prefix/ministry-updates",
    "/email-studio",
    "/:prefix/email-studio",
  ],
  donor: ["/home", "/missionaries", "/donate", "/give"],
};

const REVIEWED_MIDDLEWARE_ALIASES = ["/web-studio/organization/x"];

const REFUSED_PAGES = [
  "login",
  "register",
  "forgot-password",
  "forgot-password/reset",
  "auth/callback?code=x",
  "invite/sel?v=secret",
  "api/x",
  `${T}/forgot-password`,
];

async function donorForwards(): Promise<Forward[]> {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL_TARGET_ENV", "");
  const config = (await import("../../../apps/donor/next.config")).default;
  return (await config.redirects?.()) ?? [];
}

function namedSource(source: string): string {
  return source.replace(/^\/:prefix\(.*\)(?=\/)/, "/:prefix");
}

function landing(destination: string): string {
  return destination.replace(/^\/:prefix(?=\/)/, `/${T}`);
}

function unseenSubtreeForwards(rows: readonly Forward[]): string[] {
  const unseen: string[] = [];
  for (const row of rows) {
    const source = WHOLE_SUBTREE.exec(row.source)?.[1];
    const destination = WHOLE_SUBTREE.exec(row.destination)?.[1];
    if (source === undefined || destination === undefined) continue;
    for (const page of REFUSED_PAGES) {
      if (safeNextParam(`${destination}/${page}`) !== null) continue;
      for (const spelling of [source, source.toUpperCase()])
        if (safeNextParam(`${spelling}/${page}`) !== null)
          unseen.push(`${spelling}/${page} lands on ${destination}/${page}`);
    }
  }
  return unseen;
}

async function tables(): Promise<Record<string, readonly Forward[]>> {
  return {
    staff: staffForwards,
    workspace: workspaceForwards,
    donor: await donorForwards(),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("next and the apps' own forwarding tables (N4 closing round, J1)", () => {
  it("every source that forwards a whole subtree is a form of next: what is refused where it lands is refused at the source, in any letter case", async () => {
    const all = await tables();
    expect(
      Object.values(all).some((rows) =>
        rows.some((row) => WHOLE_SUBTREE.test(row.source)),
      ),
    ).toBe(true);
    for (const [app, rows] of Object.entries(all))
      expect(unseenSubtreeForwards(rows), app).toEqual([]);
  });

  it.each([
    [
      "whose destination is itself a refused page",
      { source: "/old/:path*", destination: "/login" },
    ],
    [
      "under a parameterised organization prefix",
      {
        source:
          "/:prefix([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:~[a-z_]+)?)/old/:path*",
        destination: "/:prefix/:path*",
      },
    ],
  ] as const)(
    "the guard catches a new subtree forward %s, which the return-address check does not see through (N4 1b, issue 2877 item 7)",
    (_shape, forward) => {
      expect(unseenSubtreeForwards([forward])).not.toEqual([]);
    },
  );

  it("on, the staff dashboard's subtree forwards are checked under its base path too", () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    for (const row of staffForwards) {
      const source = WHOLE_SUBTREE.exec(row.source)?.[1];
      if (source === undefined) continue;
      for (const page of ["login", "auth/callback?code=x", "api/x"])
        expect(
          safeNextParam(`/admin${source.toUpperCase()}/${page}`),
        ).toBeNull();
    }
  });

  it("every other forward is an exact alias reviewed by name, and lands on a page next may name", async () => {
    for (const [app, rows] of Object.entries(await tables()))
      for (const row of rows) {
        if (WHOLE_SUBTREE.test(row.source)) continue;
        expect(REVIEWED_EXACT_ALIASES[app], `${app}: ${row.source}`).toContain(
          namedSource(row.source),
        );
        expect(
          safeNextParam(landing(row.destination)),
          `${app}: ${row.source} -> ${row.destination}`,
        ).not.toBeNull();
      }
    for (const alias of REVIEWED_MIDDLEWARE_ALIASES)
      expect(safeNextParam(alias)).toBe(alias);
  });
});
