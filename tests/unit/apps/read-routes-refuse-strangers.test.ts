import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { globSync } from "glob";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const DATABASE = "https://database.example.test";
const USER = "00000000-0000-4000-8000-0000000000a1";
const RECORD = "00000000-0000-4000-8000-000000000001";

const APP_CLASS = {
  admin: "staff",
  donor: "donor",
  missionary: "missionary",
} as const;

type RoleClass = (typeof APP_CLASS)[keyof typeof APP_CLASS];

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string | string[]>> },
) => Promise<Response>;

const OPEN_TO_VISITORS = [
  "admin/app/(auth)/forgot-password/callback",
  "admin/app/(payload)/web-studio/api/[...slug]",
  "admin/app/api/auth/demo-account",
  "admin/app/api/auth/session",
  "admin/app/api/health",
  "admin/app/api/health/db",
  "admin/app/api/health/migrations",
  "admin/app/api/inngest",
  "admin/app/api/monitoring",
  "admin/app/api/operator/domains",
  "admin/app/api/operator/history",
  "admin/app/api/operator/mfa",
  "admin/app/api/playwright-ready",
  "admin/app/auth/callback",
  "admin/app/auth/link/[selector]",
  "donor/app/(auth)/forgot-password/callback",
  "donor/app/api/[...slug]",
  "donor/app/api/auth/demo-account",
  "donor/app/api/auth/session",
  "donor/app/api/health",
  "donor/app/api/health/migrations",
  "donor/app/api/monitoring",
  "donor/app/api/playwright-ready",
  "donor/app/auth/[...slug]",
  "donor/app/auth/callback",
  "donor/app/auth/hand-off",
  "donor/app/auth/link/[selector]",
  "missionary/app/api/auth/demo-account",
  "missionary/app/api/auth/session",
  "missionary/app/api/health",
  "missionary/app/api/health/migrations",
  "missionary/app/api/monitoring",
  "missionary/app/auth/callback",
  "missionary/app/auth/link/[selector]",
  "missionary/app/forgot-password/callback",
];

const ANSWERS_EVERY_SIGNED_IN_CLASS = [
  "admin/app/api/auth/activity",
  "admin/app/api/media/[assetId]",
  "donor/app/api/auth/activity",
  "donor/app/api/media/[assetId]",
  "missionary/app/api/auth/activity",
  "missionary/app/api/media/[assetId]",
];

const READS_ONLY_A_SUSPENDED_DONOR = "donor/app/api/donor/suspended/recurring";
const ANSWERS_NOT_FOUND_INSTEAD = "donor/app/api/donor/statements/[year]";

const routes = new Map<string, Handler>();
const reads: string[] = [];
let signedInAs: RoleClass = "donor";

function appOf(route: string) {
  const app = Object.entries(APP_CLASS).find(([name]) =>
    route.startsWith(`${name}/`),
  );

  if (!app) {
    throw new Error(`${route} is in no product app`);
  }

  return app[1];
}

function paramsOf(route: string) {
  const params: Record<string, string | string[]> = {};

  for (const [, rest, name] of route.matchAll(/\[(\.\.\.)?(\w+)\]/g)) {
    if (name) {
      const value = name === "year" ? "2025" : RECORD;
      params[name] = rest ? [value] : value;
    }
  }

  return params;
}

async function onlyIdentity(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { pathname, searchParams } = new URL(request.url);

  if (pathname === "/auth/v1/user") {
    return Response.json({ id: USER, email: "person@example.test" });
  }

  if (pathname === "/rest/v1/rpc/current_user_assignments") {
    return Response.json([
      {
        id: "00000000-0000-4000-8000-0000000000b1",
        tenant_id: "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
        user_id: USER,
        role: signedInAs,
        staff_role: signedInAs === "staff" ? "finance" : null,
        is_tenant_admin: false,
        updated_at: "r1",
      },
    ]);
  }

  if (
    pathname === "/rest/v1/profiles" &&
    searchParams.get("select") === "id" &&
    searchParams.get("user_id") === `eq.${USER}`
  ) {
    return Response.json({ id: USER });
  }

  reads.push(pathname);

  return Response.json({ message: "refused by the test" }, { status: 500 });
}

async function answers(names: string[], signedIn: boolean) {
  const found = new Map<string, { status: number; reads: string[] }>();

  for (const name of names) {
    const handler = routes.get(name);

    if (!handler) {
      throw new Error(`${name} has no GET handler`);
    }

    reads.length = 0;

    const headers = new Headers({ "x-asym-role-class": appOf(name) });

    if (signedIn) {
      headers.set("authorization", "Bearer fixture");
    }

    const response = await handler(
      new NextRequest("http://127.0.0.1:3000/api/read", { headers }),
      { params: Promise.resolve(paramsOf(name)) },
    );

    found.set(name, { status: response.status, reads: [...reads] });
  }

  return found;
}

function refusals(names: string[]) {
  return new Map(names.map((name) => [name, { status: 401, reads: [] }]));
}

describe("AL-3552: an app's read routes refuse a stranger before they read anything", () => {
  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", DATABASE);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    vi.stubGlobal("fetch", onlyIdentity);
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const files = globSync("apps/{admin,donor,missionary}/app/**/route.ts", {
      cwd: root,
    });

    for (const file of files.toSorted()) {
      const loaded = await vi.importActual<{ GET?: Handler }>(
        nodePath.join(root, file),
      );

      if (loaded.GET) {
        routes.set(
          file.replace(/^apps\//, "").replace(/\/route\.ts$/, ""),
          loaded.GET,
        );
      }
    }
  }, 180_000);

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function closedRoutes() {
    return [...routes.keys()].filter(
      (name) => !OPEN_TO_VISITORS.includes(name),
    );
  }

  it("names every route a visitor may call, and no route that has gone", () => {
    expect(
      [...OPEN_TO_VISITORS, ...ANSWERS_EVERY_SIGNED_IN_CLASS].filter(
        (name) => !routes.has(name),
      ),
    ).toEqual([]);
    expect(closedRoutes().length).toBeGreaterThan(100);
  });

  it("answers 401 to a signed-out visitor everywhere else", async () => {
    const closed = closedRoutes();

    await expect(answers(closed, false)).resolves.toEqual(refusals(closed));
  });

  it.each(["donor", "missionary"] as const)(
    "refuses a signed-in %s in every app that is not theirs",
    async (person) => {
      signedInAs = person;

      const foreign = closedRoutes().filter(
        (name) =>
          appOf(name) !== person &&
          !ANSWERS_EVERY_SIGNED_IN_CLASS.includes(name) &&
          name !== READS_ONLY_A_SUSPENDED_DONOR,
      );

      const expected = refusals(foreign);

      if (person !== "donor") {
        expected.set(ANSWERS_NOT_FOUND_INSTEAD, { status: 404, reads: [] });
      }

      await expect(answers(foreign, true)).resolves.toEqual(expected);
    },
  );

  it.each(["staff", "donor", "missionary"] as const)(
    "lets a signed-in %s past that check in their own app",
    async (person) => {
      signedInAs = person;

      const own = closedRoutes().filter(
        (name) =>
          appOf(name) === person && name !== READS_ONLY_A_SUSPENDED_DONOR,
      );

      const found = await answers(own, true);

      expect([...found].filter(([, { status }]) => status === 401)).toEqual([]);
    },
  );
});
