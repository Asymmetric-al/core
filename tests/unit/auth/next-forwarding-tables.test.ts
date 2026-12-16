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

const REVIEWED_EXACT_ALIASES = new Map(
  Object.entries({
    staff: ["/mc", "/mc/"],
    workspace: [
      "/ministry-updates",
      "/:prefix/ministry-updates",
      "/email-studio",
      "/:prefix/email-studio",
    ],
    donor: [],
  }),
);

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

function organizationParameter(
  path: string,
): { name: string; rest: string } | null {
  const name = /^\/:(\w+)/.exec(path)?.[1];

  if (!name) {
    return null;
  }

  let end = 2 + name.length;

  if (path[end] === "(") {
    let depth = 0;

    for (; end < path.length; end += 1) {
      if (path[end] === "(") {
        depth += 1;
      } else if (path[end] === ")" && --depth === 0) {
        break;
      }
    }

    if (depth !== 0) {
      return null;
    }

    end += 1;
  }

  const rest = path.slice(end);

  return rest === "" || rest.startsWith("/") ? { name, rest } : null;
}

function withOrganization(path: string, organization: string | null): string {
  const parameter = organizationParameter(path);

  const expanded =
    parameter && parameter.name === organization
      ? `/${T}${parameter.rest}`
      : path;

  if (/:\w/.test(expanded)) {
    throw new Error(`the guard cannot expand ${path}`);
  }

  return expanded;
}

function landingOf(
  destination: string,
  page: string,
  organization: string | null,
): string {
  const subtree = WHOLE_SUBTREE.exec(destination)?.[1];

  return withOrganization(
    subtree === undefined ? destination : `${subtree}/${page}`,
    organization,
  );
}

function unseenSubtreeForwards(rows: readonly Forward[], base = ""): string[] {
  const unseen: string[] = [];

  for (const row of rows) {
    const prefix = WHOLE_SUBTREE.exec(row.source)?.[1];

    if (prefix === undefined) {
      continue;
    }

    const organization = organizationParameter(prefix)?.name ?? null;
    const source = withOrganization(prefix, organization);

    for (const page of REFUSED_PAGES) {
      const landed = landingOf(row.destination, page, organization);

      if (safeNextParam(landed) !== null) {
        continue;
      }

      for (const spelling of [source, source.toUpperCase()]) {
        const asked = `${base}${spelling}/${page}`;

        if (safeNextParam(asked) !== null) {
          unseen.push(`${asked} lands on ${landed}`);
        }
      }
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

    for (const [app, rows] of Object.entries(all)) {
      expect(unseenSubtreeForwards(rows), app).toEqual([]);
    }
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
    [
      "under an organization parameter of another name and shape (fix round R8)",
      {
        source: "/:org([0-9a-f-]{36})/old/:path*",
        destination: "/:org/:path*",
      },
    ],
  ] as const)(
    "the guard catches a new subtree forward %s, which the return-address check does not see through (N4 1b, issue 2877 item 7)",
    (_description, forward) => {
      expect(unseenSubtreeForwards([forward])).not.toEqual([]);
    },
  );

  it.each([
    [
      "a parameter that is not the organization's",
      { source: "/old/:section/:path*", destination: "/:section/:path*" },
    ],
    [
      "an organization parameter the destination names under another name",
      { source: "/:org/old/:path*", destination: "/:team/:path*" },
    ],
  ] as const)(
    "the guard fails on %s, which it cannot expand (fix round R8)",
    (_description, forward) => {
      expect(() => unseenSubtreeForwards([forward])).toThrow(/cannot expand/);
    },
  );

  it.each([
    ["staff", "/admin", staffForwards],
    ["missionary", "/missionary", workspaceForwards],
  ] as const)(
    "on, the %s dashboard's subtree forwards are checked under its own base path too (N4 1b, issue 2877 item 7: both dashboards)",
    (_app, base, rows) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      expect(unseenSubtreeForwards(rows, base)).toEqual([]);
      expect(
        unseenSubtreeForwards(
          [{ source: "/old/:path*", destination: "/:path*" }],
          base,
        ),
      ).not.toEqual([]);
    },
  );

  it("every other forward is an exact alias reviewed by name, and lands on a page next may name", async () => {
    for (const [app, rows] of Object.entries(await tables())) {
      for (const row of rows) {
        if (WHOLE_SUBTREE.test(row.source)) {
          continue;
        }

        expect(
          REVIEWED_EXACT_ALIASES.get(app),
          `${app}: ${row.source}`,
        ).toContain(namedSource(row.source));
        expect(
          safeNextParam(landing(row.destination)),
          `${app}: ${row.source} -> ${row.destination}`,
        ).not.toBeNull();
      }
    }

    for (const alias of REVIEWED_MIDDLEWARE_ALIASES) {
      expect(safeNextParam(alias)).toBe(alias);
    }
  });
});
