import { globSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as donationsGET } from "../../../../packages/api/src/donations";
import {
  POST as billingPOST,
  GET as billingGET,
} from "../../../../packages/api/src/donor-portal/billing";
import {
  GET as postsGET,
  POST as postsPOST,
} from "../../../../packages/api/src/posts/index";
import {
  PATCH as postPATCH,
  DELETE as postDELETE,
} from "../../../../packages/api/src/posts/post";
import { FEED_POST_SELECT } from "../../../../packages/api/src/posts/select";

const h = vi.hoisted(() => {
  const lookups: [string, string, unknown][] = [];

  return {
    getAuthContext: vi.fn(),
    getAdminClient: vi.fn(),
    resolveDonorPortalContext: vi.fn<
      (
        client: unknown,
        profile: string,
        tenant: string,
      ) => Promise<{
        profile: { id: string; display_name: string };
        donor: { id: string; stripe_customer_id: string | null };
      }>
    >(),
    lookups,
    touched: [] as string[],
    drafts: [] as [string, unknown][],
  };
});

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: h.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: h.getAdminClient,
}));

vi.mock("../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: h.resolveDonorPortalContext,
}));

const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

type RoleClass = "donor" | "missionary" | "staff";

function context(roleClass: RoleClass) {
  return {
    isAuthenticated: true,
    userId: `user-${roleClass}`,
    email: null,
    tenantId: TENANT,
    role: roleClass,
    profileId: PROFILE,
    memberships: [
      {
        tenantId: TENANT,
        role: roleClass,
        staffRole: roleClass === "staff" ? "development" : null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000b1",
      userId: `user-${roleClass}`,
      tenantId: TENANT,
      revision: "r1",
      membershipRole: roleClass,
      staffRole: roleClass === "staff" ? "development" : null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

function throwingClient() {
  return new Proxy(
    {},
    {
      get(_target, property) {
        h.touched.push(`client.${String(property)}`);
        throw new Error("the service-key client was used");
      },
    },
  );
}

function watchedRequest(url: string, method = "POST") {
  const request = new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
      cookie: "sb-a=b",
    },
    body: method === "GET" ? undefined : "{}",
  });

  for (const reader of ["text", "json", "arrayBuffer", "blob", "formData"]) {
    Object.defineProperty(request, reader, {
      value: () => {
        h.touched.push(`body.${reader}`);
        throw new Error("the body was read");
      },
    });
  }

  return request;
}

const unexpected: string[] = [];
const database = "https://database.example.test";
let access: "billing" | "gifts" | "drafts" | "none" = "none";

async function sessionRead(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const resource = url.pathname.slice("/rest/v1/".length);
  const params = url.searchParams;
  const verb = request.method;

  const expected = (values: Record<string, string>) =>
    params.size === Object.keys(values).length &&
    Object.entries(values).every(([key, value]) => params.get(key) === value);

  if (
    url.origin !== database ||
    !url.pathname.startsWith("/rest/v1/") ||
    request.headers.get("authorization") !== "Bearer fixture" ||
    request.headers.get("x-asym-tenant") !== TENANT ||
    request.headers.get("x-asym-assignment") !==
      "00000000-0000-4000-8000-0000000000b1"
  ) {
    throw new Error("Expected scoped caller session");
  }

  if (access === "billing" && verb === "GET") {
    if (
      resource === "account_links" &&
      expected({
        select: "party_id",
        tenant_id: `eq.${TENANT}`,
        user_id: "eq.user-donor",
      })
    ) {
      h.touched.push("session.from.account_links");
      h.lookups.push(
        [resource, "tenant_id", params.get("tenant_id")?.slice(3)],
        [resource, "user_id", params.get("user_id")?.slice(3)],
      );

      return Response.json([{ party_id: "party-1" }]);
    }

    if (
      resource === "donors" &&
      expected({
        select: "id",
        tenant_id: `eq.${TENANT}`,
        party_id: "eq.party-1",
        limit: "2",
      })
    ) {
      h.touched.push("session.from.donors");
      h.lookups.push(
        [resource, "tenant_id", params.get("tenant_id")?.slice(3)],
        [resource, "party_id", params.get("party_id")?.slice(3)],
      );

      return Response.json([{ id: "donor-1" }]);
    }
  }

  if (access === "gifts") {
    if (
      resource === "rpc/donor_own_donations" &&
      verb === "POST" &&
      params.size === 0 &&
      (await request.text()) === JSON.stringify({ p_limit: 20, p_offset: 0 })
    ) {
      h.touched.push("session.rpc.donor_own_donations");

      return Response.json([]);
    }

    if (
      resource === "field_policies" &&
      verb === "GET" &&
      ["donations", "missionaries"].some((record) =>
        expected({
          select:
            "record_type,field_key,surface,tenant_id,visible,editable,exportable,sensitivity_category",
          record_type: `eq.${record}`,
          surface: "eq.donor",
          tenant_id: "is.null",
        }),
      )
    ) {
      return Response.json([]);
    }
  }

  if (access === "drafts") {
    if (
      resource === "rpc/missionary_own_workspace_record" &&
      verb === "POST" &&
      expected({ select: "id" })
    ) {
      return Response.json({ id: "worker-missionary" });
    }

    if (
      resource === "posts" &&
      verb === "GET" &&
      expected({
        select: FEED_POST_SELECT.replaceAll(" ", ""),
        tenant_id: `eq.${TENANT}`,
        status: "eq.draft",
        order: "created_at.desc",
        offset: "0",
        limit: "10",
        ministry_assignment_id: "eq.worker-missionary",
        author_user_id: "eq.user-missionary",
      })
    ) {
      h.drafts.push(["author_user_id", params.get("author_user_id")?.slice(3)]);

      return Response.json([]);
    }
  }

  throw new Error(`Unexpected ${verb} ${url.pathname}${url.search}`);
}

beforeEach(() => {
  access = "none";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", database);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await sessionRead(input, init);
      } catch (error) {
        unexpected.push(String(error));

        throw error;
      }
    },
  );
  h.touched.length = 0;
  h.lookups.length = 0;
  h.drafts.length = 0;
  h.getAdminClient.mockReset();
  h.getAdminClient.mockReturnValue({
    client: throwingClient(),
    error: null,
  });
  h.getAuthContext.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join(", "));
  }
});

describe.each([
  {
    route: "billing GET",
    call: () =>
      billingGET(
        watchedRequest(
          "https://donor.example.test/api/donor/payment-methods",
          "GET",
        ),
      ),
    status: 200,
    content: "not_linked",
  },
  {
    route: "billing POST",
    call: () =>
      billingPOST(
        watchedRequest("https://donor.example.test/api/donor/billing-portal"),
      ),
    status: 503,
    content: "billing_unavailable",
  },
])("$route", ({ route, call, status, content }) => {
  beforeEach(() => {
    h.resolveDonorPortalContext.mockResolvedValue({
      profile: { id: PROFILE, display_name: "Donor" },
      donor: { id: "donor-1", stripe_customer_id: null },
    });
  });

  it.each(["staff", "missionary"] as const)(
    "refuses a %s-only membership before donor data or billing access",
    async (role) => {
      h.getAuthContext.mockResolvedValue(context(role));
      const response = await call();
      expect(response.status, `${route} requires a donor membership`).toBe(403);

      const error: unknown = expect.stringContaining(
        "requires a donor membership",
      );

      await expect(response.json()).resolves.toMatchObject({ error });
      expect(
        h.touched,
        "no gift lookup, body read or service-key client use",
      ).toEqual([]);
      expect(h.resolveDonorPortalContext).toHaveBeenCalledTimes(0);
      expect(h.lookups).toEqual([]);
    },
  );

  it("serves the donor after looking up their account", async () => {
    access = "billing";

    const adminClient = throwingClient();
    h.getAdminClient.mockReturnValue({ client: adminClient, error: null });
    h.getAuthContext.mockResolvedValue(context("donor"));
    const response = await call();
    expect(response.status, `donor reaches ${route}`).toBe(status);
    await expect(response.text()).resolves.toContain(content);

    expect(h.lookups).toEqual([
      ["account_links", "tenant_id", TENANT],
      ["account_links", "user_id", "user-donor"],
      ["donors", "tenant_id", TENANT],
      ["donors", "party_id", "party-1"],
    ]);
    expect(h.getAdminClient).not.toHaveBeenCalled();
    expect(
      h.resolveDonorPortalContext.mock.calls.map(([, profile, tenant]) => [
        profile,
        tenant,
      ]),
      "the account lookup uses the caller's profile and tenant",
    ).toEqual(route.startsWith("billing") ? [] : [[PROFILE, TENANT]]);
    expect(
      h.resolveDonorPortalContext.mock.calls.every(
        ([client]) => client === adminClient,
      ),
      "the account lookup receives the acquired database client",
    ).toBe(true);
  });
});

describe("AL-2676 (record row WP2c, WP3): the donor app mounts only what a donor membership can pass (D-18, AL-2681 PR 2b: POST /api/donate is now the guest intake, which needs no membership; part C-2a: /api/donations serves GET only)", () => {
  it.each([
    [
      "GET",
      () =>
        donationsGET(
          watchedRequest("http://localhost:3000/api/donations", "GET"),
        ),
    ],
  ] as const)(
    "%s /api/donations refuses a staff-only membership with 403 'requires a donor membership' before any read",
    async (_method, call) => {
      h.getAuthContext.mockResolvedValue(context("staff"));
      const response = await call();
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).toContain(
        "requires a donor membership",
      );
      expect(h.touched).toEqual([]);
    },
  );

  it("the donor app mounts only the shared GET at /api/posts", async () => {
    const route = await import("../../../../apps/donor/app/api/posts/route");
    expect(Object.keys(route), "Donor /api/posts must export only GET").toEqual(
      ["GET"],
    );
    expect(route.GET, "Donor GET must use the shared posts handler").toBe(
      postsGET,
    );
  });

  it("the donor app mounts no /api/posts item route under any segment name", () => {
    const app = "apps/donor/app";

    const scanned = globSync("**/route.{ts,tsx,js,jsx}", {
      cwd: path.resolve(import.meta.dirname, "../../../..", app),
      followSymlinks: true,
    }).map((route) => route.split(path.sep).join("/"));

    expect(scanned, "the scan must find the donor posts list route").toContain(
      "api/posts/route.ts",
    );

    const routes = scanned
      .filter((route) => {
        const segments = route.split("/").slice(0, -1);

        const pathname = segments
          .filter(
            (segment) => !segment.startsWith("@") && !/^\(.*\)$/.test(segment),
          )
          .join("/");

        return /^api\/posts\/\[[^/]+\]$/.test(pathname);
      })
      .map((route) => `${app}/${route}`);

    expect(
      routes,
      "Donor /api/posts/[segment] item routes must be absent",
    ).toEqual([]);
  });

  it("the missionary app mounts the shared list, create, update and delete handlers", async () => {
    const posts =
      await import("../../../../apps/missionary/app/api/posts/route");

    const post =
      await import("../../../../apps/missionary/app/api/posts/[postId]/route");

    expect(
      { ...posts },
      "Missionary /api/posts must mount the shared GET and POST",
    ).toEqual({ GET: postsGET, POST: postsPOST });
    expect(
      { ...post },
      "Missionary /api/posts/[postId] must mount the shared PATCH and DELETE",
    ).toEqual({ PATCH: postPATCH, DELETE: postDELETE });
  });

  it("GET /api/posts?status=draft refuses a staff-only membership with 403", async () => {
    h.getAdminClient.mockReturnValue({
      client: throwingClient(),
      error: null,
    });
    h.getAuthContext.mockResolvedValue(context("staff"));

    const response = await postsGET(
      new NextRequest("http://localhost:3000/api/posts?status=draft", {
        headers: { authorization: "Bearer fixture" },
      }),
    );

    expect(response.status).toBe(403);
  });

  it.each([
    [
      "GET /api/donations",
      () =>
        donationsGET(
          watchedRequest("http://localhost:3000/api/donations", "GET"),
        ),
    ],
  ] as const)(
    "guard: a donor membership passes the gate of %s",
    async (_route, call) => {
      access = "gifts";
      h.getAuthContext.mockResolvedValue(context("donor"));
      const response = await call();
      expect([401, 403]).not.toContain(response.status);
      expect(h.touched).toContain("session.rpc.donor_own_donations");
      expect(h.getAdminClient).not.toHaveBeenCalled();
    },
  );

  it("guard: a missionary reads its own drafts (AL-2680: on the caller's own token, by the author's login)", async () => {
    h.getAdminClient.mockReturnValue({
      client: throwingClient(),
      error: null,
    });
    access = "drafts";
    h.getAuthContext.mockResolvedValue(context("missionary"));

    const response = await postsGET(
      new NextRequest("http://localhost:4000/api/posts?status=draft", {
        headers: { authorization: "Bearer fixture" },
      }),
    );

    expect(response.status).toBe(200);
    expect(h.drafts).toContainEqual(["author_user_id", "user-missionary"]);
  });

  it("guard: a donor asking for drafts gets 403", async () => {
    h.getAdminClient.mockReturnValue({
      client: throwingClient(),
      error: null,
    });
    h.getAuthContext.mockResolvedValue(context("donor"));

    const response = await postsGET(
      new NextRequest("http://localhost:3000/api/posts?status=draft", {
        headers: { authorization: "Bearer fixture" },
      }),
    );

    expect(response.status).toBe(403);
  });
});
