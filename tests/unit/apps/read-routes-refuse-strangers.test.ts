import "next/dist/server/node-environment-baseline";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { globSync } from "glob";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthRequests } from "../auth/next-auth-request";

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

type Answer = { status: number; reads: string[] };

const METHODS = ["GET", "HEAD"] as const;

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string | string[]>> },
) => Promise<Response>;

const HEALTH_CHECK = "/rest/v1/rpc/platform_health";

const OPEN_TO_VISITORS = {
  "admin/app/(auth)/forgot-password/callback": { status: 307, reads: [] },
  "admin/app/.well-known/oauth-authorization-server": {
    status: 404,
    reads: [],
  },
  "admin/app/api/auth/account-closure": { status: 200, reads: [] },
  "admin/app/api/auth/demo-account": { status: 200, reads: [] },
  "admin/app/api/auth/session": { status: 200, reads: [] },
  "admin/app/api/health": { status: 200, reads: [] },
  "admin/app/api/health/db": { status: 503, reads: ["/rest/v1/tenants"] },
  "admin/app/api/health/migrations": { status: 503, reads: [HEALTH_CHECK] },
  "admin/app/api/inngest": { status: 401, reads: [] },
  "admin/app/api/monitoring": { status: 405, reads: [] },
  "admin/app/api/playwright-ready": { status: 200, reads: [] },
  "admin/app/auth/callback": { status: 307, reads: [] },
  "admin/app/auth/link/[selector]": { status: 200, reads: [] },
  "admin/app/oauth/authorize": { status: 404, reads: [] },
  "donor/app/(auth)/forgot-password/callback": { status: 307, reads: [] },
  "donor/app/.well-known/oauth-protected-resource": { status: 404, reads: [] },
  "donor/app/.well-known/oauth-protected-resource/api/mcp": {
    status: 404,
    reads: [],
  },
  "donor/app/api/[...slug]": { status: 404, reads: [] },
  "donor/app/api/auth/account-closure": { status: 200, reads: [] },
  "donor/app/api/auth/demo-account": { status: 200, reads: [] },
  "donor/app/api/auth/session": { status: 200, reads: [] },
  "donor/app/api/health": { status: 200, reads: [] },
  "donor/app/api/health/migrations": { status: 503, reads: [HEALTH_CHECK] },
  "donor/app/api/mcp": { status: 404, reads: [] },
  "donor/app/api/monitoring": { status: 405, reads: [] },
  "donor/app/api/playwright-ready": { status: 200, reads: [] },
  "donor/app/auth/[...slug]": { status: 404, reads: [] },
  "donor/app/auth/callback": { status: 307, reads: [] },
  "donor/app/auth/hand-off": { status: 303, reads: [] },
  "donor/app/auth/link/[selector]": { status: 200, reads: [] },
  "missionary/app/api/auth/account-closure": { status: 200, reads: [] },
  "missionary/app/api/auth/demo-account": { status: 200, reads: [] },
  "missionary/app/api/auth/session": { status: 200, reads: [] },
  "missionary/app/api/health": { status: 200, reads: [] },
  "missionary/app/api/health/migrations": {
    status: 503,
    reads: [HEALTH_CHECK],
  },
  "missionary/app/api/monitoring": { status: 405, reads: [] },
  "missionary/app/auth/callback": { status: 307, reads: [] },
  "missionary/app/auth/link/[selector]": { status: 200, reads: [] },
  "missionary/app/forgot-password/callback": { status: 307, reads: [] },
} satisfies Record<string, Answer>;

const NEEDS_THE_CMS_DATABASE = {
  route: "admin/app/(payload)/web-studio/api/[...slug]",
  reason:
    "only with CORE_SERVE_UNDER_PATHS on: without it Payload answers, and Payload needs its own Postgres, which a unit test has not",
};

const HIDDEN_FROM_EVERYONE_BUT_AN_OPERATOR = [
  "admin/app/api/operator/domains",
  "admin/app/api/operator/history",
  "admin/app/api/operator/mfa",
  "admin/app/api/operator/support-access",
  "admin/app/api/operator/support-access/[grantId]/[resource]",
  "admin/app/api/operator/tenants",
];

const ANSWERS_EVERY_SIGNED_IN_CLASS = [
  "admin/app/api/auth/activity",
  "admin/app/api/media/[assetId]",
  "donor/app/api/auth/activity",
  "donor/app/api/media/[assetId]",
  "missionary/app/api/auth/activity",
  "missionary/app/api/media/[assetId]",
];

const ANSWERS_NOT_FOUND_INSTEAD = "donor/app/api/donor/statements/[year]";

const SENDS_BACK_INSTEAD = [
  "admin/app/api/admin/accounting/connection/quickbooks/callback",
  "admin/app/api/admin/accounting/connection/xero/callback",
];

const handlers = new Map<string, Handler>();
const reads: string[] = [];
const requests = createAuthRequests();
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

  const assignment = {
    id: "00000000-0000-4000-8000-0000000000b1",
    tenant_id: "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
    user_id: USER,
    role: signedInAs,
    staff_role: signedInAs === "staff" ? "finance" : null,
    is_tenant_admin: false,
    updated_at: "r1",
  };

  if (pathname === "/rest/v1/rpc/current_user_assignments") {
    return Response.json([assignment]);
  }

  if (pathname === "/rest/v1/rpc/current_user_suspended_donor_assignments") {
    return Response.json(signedInAs === "donor" ? [assignment] : []);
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

const nameOf = (handler: string) => handler.slice(handler.indexOf(" ") + 1);

async function answers(called: string[], signedIn: boolean) {
  const found = new Map<string, Answer>();

  for (const key of called) {
    const handler = handlers.get(key);

    if (!handler) {
      throw new Error(`${key} is not a read handler`);
    }

    const name = nameOf(key);
    const method = key.slice(0, key.indexOf(" "));
    reads.length = 0;

    const headers = new Headers({ "x-asym-role-class": appOf(name) });

    if (signedIn) {
      headers.set("authorization", "Bearer fixture");
    }

    const request = new NextRequest("http://127.0.0.1:3000/api/read", {
      headers,
      method,
    });

    const response = await requests.inRequest(
      request,
      async () =>
        await handler(request, { params: Promise.resolve(paramsOf(name)) }),
    );

    await requests.settle();

    found.set(key, { status: response.status, reads: [...reads] });
  }

  return found;
}

function refusals(called: string[], notFound: string[] = []) {
  const hidden = new Set([
    ...HIDDEN_FROM_EVERYONE_BUT_AN_OPERATOR,
    ...notFound,
  ]);

  const statusOf = (name: string) => {
    if (SENDS_BACK_INSTEAD.includes(name)) {
      return 303;
    }

    return hidden.has(name) ? 404 : 401;
  };

  return new Map(
    called.map((key): [string, Answer] => [
      key,
      { status: statusOf(nameOf(key)), reads: [] },
    ]),
  );
}

describe("AL-3552: every GET and HEAD route handler of a product app refuses a stranger before it reads anything", () => {
  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", DATABASE);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    vi.stubEnv("INNGEST_SIGNING_KEY", "signkey-test-00");
    vi.stubEnv("INNGEST_DEV", undefined);
    vi.stubGlobal("fetch", onlyIdentity);
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const files = globSync("apps/*/app/**/route.{ts,tsx,js,jsx}", {
      cwd: root,
      dot: true,
      ignore: ["**/node_modules/**"],
    });

    for (const file of files.toSorted()) {
      const loaded = await vi.importActual<
        Partial<Record<(typeof METHODS)[number], Handler>>
      >(nodePath.join(root, file));

      const name = file.replace(/^apps\//, "").replace(/\/route\.[jt]sx?$/, "");

      for (const method of METHODS) {
        const handler = loaded[method];

        if (handler) {
          handlers.set(`${method} ${name}`, handler);
        }
      }
    }
  }, 180_000);

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const closed = () =>
    [...handlers.keys()].filter(
      (key) =>
        !(nameOf(key) in OPEN_TO_VISITORS) &&
        nameOf(key) !== NEEDS_THE_CMS_DATABASE.route,
    );

  it("lists no route that has gone", () => {
    const served = new Set([...handlers.keys()].map(nameOf));

    expect(
      [
        ...Object.keys(OPEN_TO_VISITORS),
        ...HIDDEN_FROM_EVERYONE_BUT_AN_OPERATOR,
        ...ANSWERS_EVERY_SIGNED_IN_CLASS,
        NEEDS_THE_CMS_DATABASE.route,
        ANSWERS_NOT_FOUND_INSTEAD,
        ...SENDS_BACK_INSTEAD,
      ].filter((name) => !served.has(name)),
    ).toEqual([]);
    expect(closed().length).toBeGreaterThan(100);
  });

  it("gives a signed-out visitor of each open route the listed answer and no record", async () => {
    const listed = Object.entries(OPEN_TO_VISITORS).flatMap(([name, answer]) =>
      METHODS.map((method): [string, Answer] => [`${method} ${name}`, answer]),
    );

    const open = new Map(listed.filter(([key]) => handlers.has(key)));

    await expect(answers([...open.keys()], false)).resolves.toEqual(open);
  });

  it(`refuses a signed-out visitor of ${NEEDS_THE_CMS_DATABASE.route} before Payload runs (${NEEDS_THE_CMS_DATABASE.reason})`, async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");

    const key = `GET ${NEEDS_THE_CMS_DATABASE.route}`;

    try {
      await expect(answers([key], false)).resolves.toEqual(
        new Map([[key, { status: 401, reads: [] }]]),
      );
    } finally {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
    }
  });

  it("answers 401 to a signed-out visitor everywhere else, and 404 where only an operator may look", async () => {
    await expect(answers(closed(), false)).resolves.toEqual(refusals(closed()));
  });

  it.each(["staff", "donor", "missionary"] as const)(
    "refuses a signed-in %s in every app that is not theirs",
    async (person) => {
      signedInAs = person;

      const foreign = closed().filter(
        (key) =>
          appOf(nameOf(key)) !== person &&
          !ANSWERS_EVERY_SIGNED_IN_CLASS.includes(nameOf(key)),
      );

      await expect(answers(foreign, true)).resolves.toEqual(
        refusals(foreign, [ANSWERS_NOT_FOUND_INSTEAD]),
      );
    },
  );

  it.each(["staff", "donor", "missionary"] as const)(
    "lets a signed-in %s past that check in their own app",
    async (person) => {
      signedInAs = person;

      const own = closed().filter((key) => appOf(nameOf(key)) === person);

      const found = await answers(own, true);

      expect([...found].filter(([, { status }]) => status === 401)).toEqual([]);
    },
  );
});
