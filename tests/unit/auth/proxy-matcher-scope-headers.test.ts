import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  ADDRESS_PREFIX_HEADER,
  ASSIGNMENT_HEADER,
  ROLE_CLASS_HEADER,
  TENANT_HEADER,
} from "../../../packages/auth/request-headers";
import { isText } from "../../../packages/auth/guards";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

/**
 * Council round 1, A3 (AL-2675, WP2b slice A): every path an app can answer
 * runs its proxy, so no scope header a client sends survives.
 *
 * The proxies' matcher skipped every path ending in `.json`, `.txt`, `.xml`
 * or an image extension. A dynamic page route still answers such a path
 * (`/care/directory/x.json`, `/contributions/x.json`,
 * `/support/tickets/x.json`), so there the page rendered with no proxy and
 * read the tenant, assignment, address prefix, role class and pathname
 * headers the client sent. Only Next.js assets and real static files are
 * skipped now. Each app's real proxy and `config`; only Supabase is doubled.
 */

const USER = "00000000-0000-4000-8000-0000000000f1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const FORGED_ROW = "00000000-0000-4000-8000-0000000000ff";
const PATHNAME_HEADER = "x-asym-pathname";
const RELEASE_ID_HEADER = "x-asym-release-id";
const SITE_ID_HEADER = "x-asym-site-id";
const NAME_GENERATION_HEADER = "x-asym-name-generation";
const ACCOUNT_TENANT = "x-asym-account-tenant";

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

interface MiddlewareState {
  userId: string | null;
  rows: unknown[];
}

const state = vi.hoisted((): MiddlewareState => ({
  userId: null,
  rows: [],
}));

beforeEach(() => {
  vi.stubGlobal("fetch", network.fetchSpy);

  return stubSupabasePublicEnv();
});

afterEach(() => {
  assert.deepEqual(network.reached.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The matcher matrix needs signed-in assignments on synthetic file and API paths while its network guard forbids every provider request. Supply the user independently of the forged scope headers.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: state.userId ? { id: state.userId } : null },
      }),
    },
    rpc: async () => ({ data: state.rows, error: null }),
  }),
}));

const PROXIES = {
  admin: () => import("../../../apps/admin/proxy"),
  missionary: () => import("../../../apps/missionary/proxy"),
  donor: () => import("../../../apps/donor/proxy"),
} as const;

/** Page paths a dynamic route of each app answers, ending in a static-file extension. */
const ROUTE_PATHS_WITH_EXTENSIONS: Record<keyof typeof PROXIES, string[]> = {
  admin: [
    "/care/directory/x.json",
    "/contributions/x.json",
    "/support/tickets/x.json",
    "/support/tickets/x.txt",
    "/crm/x.xml",
    `/${TA}/support/tickets/x.json`,
    `/${TA}~finance/contributions/x.png`,
    // Web Studio's API: the proxy refreshes the session there too, whatever
    // the path ends in (slice C's review; WP2a's "/api/:path*" entry did not
    // cover these paths).
    "/web-studio/api/collections/pages",
    "/web-studio/api/media/file/x.png",
    "/web-studio/api/globals/site.json",
  ],
  missionary: [
    "/donors/x.json",
    "/tasks/x.txt",
    "/feed/x.xml",
    `/${TA}/donors/x.json`,
  ],
  donor: ["/donor-dashboard/history/x.json", "/donor-dashboard/x.xml"],
};

const NEXT_FILES = [
  "/_next/static/chunks/main.js",
  "/_next/image",
  "/_next/data/build/page.json",
];

const ROOT_FILE_NAMES = [
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.webmanifest",
];

/** Next.js assets and one file name at the root with a static extension. */
const NEXT_AND_ROOT_FILES = [...NEXT_FILES, "/icon.svg", ...ROOT_FILE_NAMES];

/** The files of `public/maplibre`, the one public folder (Mission Control and the donor portal). */
const MAPLIBRE_FILES = [
  "/maplibre/maplibre-gl-worker.mjs",
  "/maplibre/maplibre-gl-shared.mjs",
  "/maplibre/style.json",
  "/maplibre/sprites/sprite.png",
];

/** What each app's matcher skips. */
const STATIC_PATHS: Record<keyof typeof PROXIES, string[]> = {
  admin: [...NEXT_AND_ROOT_FILES, ...MAPLIBRE_FILES],
  donor: [
    "/_next/static/chunks/main.js",
    "/_next/image",
    "/icon.svg",
    "/og-image.png",
    ...MAPLIBRE_FILES,
  ],
  missionary: NEXT_AND_ROOT_FILES,
};

/**
 * Council round 2, AR7: paths under a public folder the app does not have.
 * Nothing static is there, so a route answers them (in the donor portal,
 * the public CMS pages' catch-all); they run the proxy.
 */
const NO_SUCH_FOLDER: Record<keyof typeof PROXIES, string[]> = {
  admin: ["/images/hero.webp", "/images/x"],
  donor: ["/images/hero.webp", "/images/x"],
  missionary: [
    "/images/hero.webp",
    "/maplibre/maplibre-gl-worker.mjs",
    "/maplibre/x",
  ],
};

/**
 * The public folders an app declares: the folders git tracks under its
 * `public`, and the one its own `next.config.ts` creates when it loads
 * (`copyMaplibreWorkerAssetsForApp`, which writes the folder the copy
 * script names). Read from git and the sources, never from the disk: the
 * created folder is gitignored and exists only once a config has loaded,
 * which CI's unit job never does (council round 3, AR13).
 */
function declaredPublicFolders(app: keyof typeof PROXIES): Set<string> {
  const publicDir = `apps/${app}/public/`;

  const tracked = execFileSync("git", ["ls-files", "--", publicDir], {
    encoding: "utf-8",
  })
    .split("\n")
    .flatMap((file) => {
      if (!file.startsWith(publicDir)) {
        return [];
      }

      const rest = file.slice(publicDir.length);
      const slash = rest.indexOf("/");

      return slash === -1 ? [] : [rest.slice(0, slash)];
    });

  const config = readFileSync(`apps/${app}/next.config.ts`, "utf-8");

  const copyScript = readFileSync(
    "scripts/copy-maplibre-worker-assets.mjs",
    "utf-8",
  );

  const copied = /path\.join\(publicDir, "([\w-]+)"\)/.exec(copyScript)?.[1];

  assert.isDefined(copied, "the folder the copy script writes");

  const created = /\bcopyMaplibreWorkerAssetsForApp\s*\(/.test(config)
    ? [copied]
    : [];

  return new Set([...tracked, ...created]);
}

test("reads each app's declared public folders from git and its own config", () => {
  expect(declaredPublicFolders("admin")).toEqual(new Set(["maplibre"]));
  expect(declaredPublicFolders("donor")).toEqual(new Set(["maplibre"]));
  expect(declaredPublicFolders("missionary")).toEqual(new Set());
});

describe.each(Object.keys(PROXIES))("the %s proxy's matcher", (app) => {
  if (app !== "admin" && app !== "donor" && app !== "missionary") {
    throw new Error(`Unexpected proxy ${app}`);
  }

  it.each(ROUTE_PATHS_WITH_EXTENSIONS[app])(
    "runs on %s, which a dynamic route answers",
    async (url) => {
      const { config } = await PROXIES[app]();
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );

  it.each(STATIC_PATHS[app])("skips the static path %s", async (url) => {
    const { config } = await PROXIES[app]();
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  });

  it.each(NO_SUCH_FOLDER[app])(
    "runs on %s, under a public folder the app does not have",
    async (url) => {
      const { config } = await PROXIES[app]();
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );

  it("skips no folder the app does not declare in its public directory", async () => {
    const { config } = await PROXIES[app]();

    const folders = [
      ...config.matcher
        .map((matcher) => (isText(matcher) ? matcher : matcher.source))
        .join("\n")
        .replaceAll("|api/monitoring$|", "|")
        .matchAll(/(?:\(\?!|\|)([\w-]+(?:\/[\w-]+)*)\//g),
    ].flatMap(([, folder]) => {
      assert.isDefined(folder);

      if (
        folder === "_next" ||
        (app === "donor" &&
          (folder === "admin/_next" || folder === "missionary/_next"))
      ) {
        return [];
      }

      return [folder];
    });

    const declared = declaredPublicFolders(app);

    for (const folder of folders) {
      expect(declared.has(folder), folder).toBe(true);
    }
  });
});

/** Every scope header, as a client might forge it. */
const FORGED = {
  [TENANT_HEADER]: TB,
  [ASSIGNMENT_HEADER]: FORGED_ROW,
  [ADDRESS_PREFIX_HEADER]: `/${TB}~finance`,
  [ROLE_CLASS_HEADER]: "donor",
  [PATHNAME_HEADER]: "/forged",
  [RELEASE_ID_HEADER]: FORGED_ROW,
  [SITE_ID_HEADER]: FORGED_ROW,
  [NAME_GENERATION_HEADER]: "999",
  [ACCOUNT_TENANT]: TB,
};

describe.each([
  [
    "Mission Control",
    "admin" as const,
    "staff",
    "development",
    "/support/tickets/x.json",
  ],
  [
    "the missionary workspace",
    "missionary" as const,
    "missionary",
    null,
    "/donors/x.json",
  ],
])(
  "%s: a client-sent scope header on a page path that ends in an extension",
  (_label, app, role, staffRole, page) => {
    const row = {
      id: "00000000-0000-4000-8000-0000000000f2",
      user_id: USER,
      tenant_id: TA,
      role,
      staff_role: staffRole,
      is_tenant_admin: false,
      updated_at: "2026-11-18T00:00:00.000000+00:00",
    };

    beforeEach(() => {
      state.userId = USER;
      state.rows = [row];
    });

    it.each(Object.keys(FORGED))(
      "is ignored for %s under the tenant address",
      async (header) => {
        const forged = Object.entries(FORGED).find(([key]) => key === header);
        assert.isDefined(forged);
        const { proxy, config } = await PROXIES[app]();
        const address = `/${TA}${page}`;
        expect(unstable_doesMiddlewareMatch({ config, url: address })).toBe(
          true,
        );

        const response = await proxy(
          new NextRequest(new URL(address, "http://localhost:3330"), {
            headers: { [header]: forged[1] },
          }),
        );

        const forwarded = response.headers.get(
          `x-middleware-request-${header}`,
        );

        expect(forwarded).not.toBe(forged[1]);

        const decided = {
          [TENANT_HEADER]: TA,
          [ASSIGNMENT_HEADER]: row.id,
          [ADDRESS_PREFIX_HEADER]: `/${TA}`,
          [ROLE_CLASS_HEADER]: role,
          [PATHNAME_HEADER]: address,
          [RELEASE_ID_HEADER]: null,
          [SITE_ID_HEADER]: null,
          [NAME_GENERATION_HEADER]: null,
          [ACCOUNT_TENANT]: null,
        };

        const decision = Object.entries(decided).find(
          ([key]) => key === header,
        );

        assert.isDefined(decision);
        expect(forwarded).toBe(decision[1]);
      },
    );

    it.each(Object.keys(FORGED))(
      "never reaches the page for %s without the tenant address",
      async (header) => {
        const forged = Object.entries(FORGED).find(([key]) => key === header);
        assert.isDefined(forged);
        const { proxy, config } = await PROXIES[app]();
        expect(unstable_doesMiddlewareMatch({ config, url: page })).toBe(true);

        const response = await proxy(
          new NextRequest(new URL(page, "http://localhost:3330"), {
            headers: { [header]: forged[1] },
          }),
        );

        // The person is sent to their tenant address; the page is not served
        // with the client's header.
        expect(response.status).toBe(307);
        expect(response.headers.get("x-middleware-rewrite")).toBeNull();
        expect(response.headers.get(`x-middleware-request-${header}`)).not.toBe(
          forged[1],
        );
      },
    );
  },
);

describe.each(["admin", "missionary", "donor"] as const)(
  "the %s proxy: a client-sent donor account organization",
  (app) => {
    it.each(["/login", "/api/session", "/api/x/y.json", "/auth/callback"])(
      "reaches nothing on %s, signed in or not",
      async (path) => {
        const { proxy } = await PROXIES[app]();

        for (const cookie of [undefined, "asym-session=x"]) {
          state.userId = cookie ? USER : null;

          const response = await proxy(
            new NextRequest(new URL(path, "http://localhost:3330"), {
              headers: { [ACCOUNT_TENANT]: TB, ...(cookie && { cookie }) },
            }),
          );

          expect(
            response.headers.get(`x-middleware-request-${ACCOUNT_TENANT}`),
          ).toBeNull();
          expect(
            response.headers.get("x-middleware-override-headers")?.split(",") ??
              [],
          ).not.toContain(ACCOUNT_TENANT);
        }
      },
    );
  },
);

describe("the donor proxy's matcher on a root file name no file holds", () => {
  it.each([...ROOT_FILE_NAMES, "/_next/data/build/page.json"])(
    "runs on %s",
    async (url) => {
      const { config } = await PROXIES.donor();
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );
});

describe("Y2: special forwards strip client-supplied x-asym-site-id and x-asym-name-generation", () => {
  it("strips both headers on no-session Web Studio API forwards while keeping API scope claims", async () => {
    state.userId = null;
    state.rows = [];
    const { proxy } = await PROXIES.admin();

    const response = await proxy(
      new NextRequest(
        new URL("/web-studio/api/collections/pages", "http://localhost:3330"),
        {
          headers: {
            [SITE_ID_HEADER]: FORGED_ROW,
            [NAME_GENERATION_HEADER]: "999",
            [RELEASE_ID_HEADER]: FORGED_ROW,
            [TENANT_HEADER]: TA,
          },
        },
      ),
    );

    expect(
      response.headers.get(`x-middleware-request-${SITE_ID_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${NAME_GENERATION_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${RELEASE_ID_HEADER}`),
    ).toBeNull();
    expect(response.headers.get(`x-middleware-request-${TENANT_HEADER}`)).toBe(
      TA,
    );
  });

  it("strips both headers on admitExemptRequest for /api/ routes while keeping API scope claims", async () => {
    const { admitExemptRequest } = await import("../../../packages/auth/front");

    const response = await admitExemptRequest(
      new NextRequest("http://admin.localhost/api/health/migrations", {
        headers: {
          host: "admin.localhost",
          [SITE_ID_HEADER]: FORGED_ROW,
          [NAME_GENERATION_HEADER]: "999",
          [RELEASE_ID_HEADER]: FORGED_ROW,
          [TENANT_HEADER]: TA,
        },
      }),
      "/api/health/migrations",
      "staff",
    );

    expect(
      response.headers.get(`x-middleware-request-${SITE_ID_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${NAME_GENERATION_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${RELEASE_ID_HEADER}`),
    ).toBeNull();
    expect(response.headers.get(`x-middleware-request-${TENANT_HEADER}`)).toBe(
      TA,
    );
  });

  it("strips both headers on routeToDashboard forwards while keeping API scope claims", async () => {
    const { routeToDashboard } = await import("../../../packages/auth/front");

    const env = {
      CORE_SERVE_UNDER_PATHS: "1",
      FRONT_ADMIN_ORIGIN: "http://localhost:25161",
      FRONT_MISSIONARY_ORIGIN: "http://localhost:25162",
      FRONT_STAMP_KEY_ADMIN: "12345678901234567890123456789012",
      FRONT_STAMP_KEY_MISSIONARY: "abcdefghijklmnopqrstuvwxyz123456",
    };

    const response = await routeToDashboard(
      new NextRequest("http://localhost:25160/admin/api/health", {
        headers: {
          host: "localhost:25160",
          [SITE_ID_HEADER]: FORGED_ROW,
          [NAME_GENERATION_HEADER]: "999",
          [RELEASE_ID_HEADER]: FORGED_ROW,
          [TENANT_HEADER]: TA,
        },
      }),
      env,
    );

    assert.isNotNull(response);
    expect(
      response.headers.get(`x-middleware-request-${SITE_ID_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${NAME_GENERATION_HEADER}`),
    ).toBeNull();
    expect(
      response.headers.get(`x-middleware-request-${RELEASE_ID_HEADER}`),
    ).toBeNull();
    expect(response.headers.get(`x-middleware-request-${TENANT_HEADER}`)).toBe(
      TA,
    );
  });
});
